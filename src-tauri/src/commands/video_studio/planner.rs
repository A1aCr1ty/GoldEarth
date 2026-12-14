use super::model::*;
use std::collections::HashMap;
pub fn validate_plan(
    plan: &mut VideoPlan,
    assets: &[VideoAsset],
    target: u32,
) -> Result<(), String> {
    let visuals: HashMap<String, VideoAsset> = assets
        .iter()
        .filter(|asset| asset.kind != AssetKind::Audio)
        .map(|asset| (asset.id.clone(), asset.clone()))
        .collect();
    if plan.clips.is_empty() || plan.clips.len() > 20 {
        return Err("本地剪辑 返回的镜头数量无效，请重新生成".into());
    }
    for clip in &mut plan.clips {
        let asset = visuals
            .get(&clip.asset_id)
            .ok_or_else(|| "本地剪辑 选择了未附带或不存在画面素材，已停止导出".to_string())?;
        if !clip.start_seconds.is_finite() || !clip.end_seconds.is_finite() {
            return Err("本地剪辑 返回了无效镜头时间".into());
        }
        if let Some(t) = clip.still_at {
            if asset.kind != AssetKind::Video
                || !t.is_finite()
                || t < 0.
                || t >= asset.duration.unwrap_or_default()
            {
                return Err("定格位置无效".into());
            }
        }
        if asset.kind == AssetKind::Image || clip.still_at.is_some() {
            clip.start_seconds = 0.0;
            clip.end_seconds = clip.end_seconds.clamp(1.0, 8.0);
        } else {
            clip.start_seconds = clip.start_seconds.max(0.0);
            if let Some(duration) = asset.duration {
                if clip.end_seconds > duration + 0.05 {
                    return Err(format!("本地剪辑 给 {} 安排的镜头超过原片时长", asset.name));
                }
                clip.end_seconds = clip.end_seconds.min(duration);
            }
            if clip.end_seconds - clip.start_seconds < 0.4
                || clip.end_seconds - clip.start_seconds > 20.0
            {
                return Err(format!("本地剪辑 给 {} 安排的镜头时长无效", asset.name));
            }
        }
        clip.caption.clear();
    }
    plan.title = plan
        .title
        .trim()
        .trim_matches(['#', ' '])
        .chars()
        .take(20)
        .collect();
    if plan.title.is_empty() {
        return Err("本地剪辑 没有返回有效标题".into());
    }
    plan.description = plan.description.trim().chars().take(900).collect();
    plan.tags = plan
        .tags
        .iter()
        .map(|tag| {
            tag.trim()
                .trim_matches('#')
                .chars()
                .take(24)
                .collect::<String>()
        })
        .filter(|tag| !tag.is_empty())
        .take(8)
        .collect();
    plan.bgm_asset_id = None;
    plan.bgm_reason = "等待绑定用户选定的授权音频，由FFmpeg连续配乐".into();
    plan.search_queries = plan
        .search_queries
        .iter()
        .map(|query| query.trim().chars().take(100).collect())
        .filter(|query: &String| !query.is_empty())
        .take(5)
        .collect();
    if target < 12 {
        return Err("目标时长无效".into());
    }
    Ok(())
}

pub fn apply_bgm(
    plan: &mut VideoPlan,
    assets: &[VideoAsset],
    configured_id: Option<&str>,
) -> Result<VideoAsset, String> {
    let id = configured_id.ok_or(
        "请先在创作设置中选择一首有权使用的 BGM；不会从抖音视频提取音乐，也不会导出静音成片",
    )?;
    let bgm = assets
        .iter()
        .find(|asset| asset.kind == AssetKind::Audio && asset.id == id)
        .cloned()
        .ok_or("选定的 BGM 不在夸克素材目录中，请重新扫描并选择")?;
    plan.bgm_asset_id = Some(bgm.id.clone());
    plan.bgm_reason = format!("授权音频：{}；本地单轨连续播放，片尾淡出", bgm.name);
    Ok(bgm)
}

async fn sample(
    cfg: &VideoConfig,
    asset: &VideoAsset,
    start: f64,
    seconds: f64,
    filters: &[&str],
) -> Vec<u8> {
    let mut cmd = tokio::process::Command::new(super::store::tool_path(&cfg.ffmpeg_path, "ffmpeg"));
    cmd.kill_on_drop(true).args(["-v", "error", "-nostdin"]);
    if start > 0.0 {
        cmd.arg("-ss").arg(start.to_string());
    }
    cmd.arg("-i")
        .arg(&asset.path)
        .arg("-t")
        .arg(seconds.to_string())
        .args(filters)
        .arg("-");
    match tokio::time::timeout(std::time::Duration::from_secs(30), cmd.output()).await {
        Ok(Ok(out)) if out.status.success() => out.stdout,
        _ => Vec::new(),
    }
}

fn quality(frame: &[u8]) -> f64 {
    let mean = frame.iter().map(|&x| x as f64).sum::<f64>() / frame.len() as f64;
    if !(18.0..=239.0).contains(&mean) {
        return 0.0;
    }
    let edges = frame
        .windows(2)
        .map(|p| p[0].abs_diff(p[1]) as f64)
        .sum::<f64>()
        / frame.len() as f64;
    edges.min(40.0) * (1.0 - (mean - 128.).abs() / 180.)
}

fn cut_at(energy: &[f64], ideal: f64) -> f64 {
    let mut best = (0.0, ideal);
    for (i, w) in energy.windows(2).enumerate() {
        let time = (i + 1) as f64 / 20.;
        let delta = (time - ideal).abs();
        let score = (w[1] - w[0]) / (1. + delta);
        if delta <= 0.32 && score > best.0 {
            best = (score, time);
        }
    }
    best.1
}

struct Shot {
    id: String,
    start: f64,
    available: f64,
    score: f64,
    image: bool,
    best: f64,
    frame: Vec<u8>,
}

fn normalized_title(title: &str) -> String {
    title
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '#')
        .collect::<String>()
        .to_lowercase()
}

fn local_copy(topic: &str, previous_titles: &[String]) -> (String, String, Vec<String>) {
    let motif = topic
        .split(|c: char| c.is_whitespace() || "，、。；,;/｜|与和".contains(c))
        .map(str::trim)
        .map(|part| part.trim_start_matches("治愈系").trim_start_matches("治愈"))
        .filter(|part| !part.is_empty())
        .filter(|part| !["旅行", "旅游", "风景", "影像", "记录", "vlog"].contains(part))
        .next()
        .unwrap_or("旅途")
        .chars()
        .take(8)
        .collect::<String>();
    let options = vec![
        (
            format!("{motif}散记"),
            format!("远景铺开，近处有了细节。{motif}在光影里明明灭灭，像一页被风翻动的旅行手记。"),
        ),
        (
            format!("路过{motif}"),
            format!(
                "{motif}落在画面中，光也落在沿途。没有安排盛大的情节，只记录这一刻真实的颜色。"
            ),
        ),
        (
            format!("{motif}，恰好入镜"),
            format!("从一处光影到另一处光影，{motif}时远时近。画面之外，是还没有走完的路。"),
        ),
        (
            format!("在{motif}里停留"),
            format!("一帧留白，一帧人间。{motif}从眼前缓缓经过，把寻常时刻衬得清澈。"),
        ),
        (
            format!("一帧{motif}"),
            format!("镜头收下{motif}，也收下沿途细小的声响。待画面渐暗，余意仍停在原地。"),
        ),
        (
            format!("{motif}的留白"),
            format!("路向前延伸，{motif}在身后慢慢远去。留下这几秒，给匆匆的日子一道柔软的折痕。"),
        ),
        (
            format!("此程有{motif}"),
            format!("不追赶下一处风景，先看{motif}如何在光里舒展。平凡的片刻，也有自己的韵律。"),
        ),
        (
            format!("与{motif}相逢"),
            format!("沿途的轮廓渐渐清晰，{motif}成了这一页的主线。其余的话，交给画面慢慢说。"),
        ),
    ];
    let recent: std::collections::HashSet<String> = previous_titles
        .iter()
        .take(options.len())
        .map(|title| normalized_title(title))
        .collect();
    let start = previous_titles.len() % options.len();
    let index = (0..options.len())
        .map(|offset| (start + offset) % options.len())
        .find(|index| !recent.contains(&normalized_title(&options[*index].0)))
        .unwrap_or(start);
    let (title, description) = options[index].clone();
    (title, description, vec![motif, "影像记录".into()])
}

pub fn refine_copy(plan: &mut VideoPlan, topic: &str, previous_titles: &[String]) {
    let (title, description, tags) = local_copy(topic, previous_titles);
    plan.title = title;
    plan.description = description;
    plan.tags = tags;
}

pub fn avoid_repeated_title(plan: &mut VideoPlan, topic: &str, previous_titles: &[String]) {
    let title = normalized_title(&plan.title);
    if previous_titles
        .iter()
        .any(|previous| normalized_title(previous) == title)
    {
        plan.title = local_copy(topic, previous_titles).0;
    }
}

pub async fn create_plan(
    cfg: &VideoConfig,
    assets: &[VideoAsset],
    topic: &str,
) -> Result<VideoPlan, String> {
    let music = assets
        .iter()
        .find(|a| a.kind == AssetKind::Audio && Some(&a.id) == cfg.bgm_asset_id.as_ref())
        .ok_or("请选择授权音乐")?;
    let target = (cfg.duration_seconds as f64).min(music.duration.unwrap_or_default());
    if target < 1. {
        return Err("音乐太短".into());
    }
    let pcm = sample(
        cfg,
        music,
        0.,
        target,
        &["-vn", "-ac", "1", "-ar", "8000", "-f", "s16le"],
    )
    .await;
    if pcm.is_empty() {
        return Err("无法解码授权音乐".into());
    }
    let energy: Vec<_> = pcm
        .chunks_exact(800)
        .map(|b| {
            b.chunks_exact(2)
                .map(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs() as f64)
                .sum::<f64>()
        })
        .collect();
    let mut shots = Vec::new();
    for asset in assets
        .iter()
        .filter(|a| a.kind != AssetKind::Audio)
        .take(36)
    {
        let image = asset.kind == AssetKind::Image;
        let length = if image {
            3.5
        } else {
            asset.duration.unwrap_or_default()
        };
        let base = ((length - 24.) * 0.5).max(0.);
        let filter = if image {
            "scale=36:64:force_original_aspect_ratio=increase,crop=36:64"
        } else {
            "fps=2,scale=36:64:force_original_aspect_ratio=increase,crop=36:64"
        };
        let raw = sample(
            cfg,
            asset,
            base,
            24.,
            &["-an", "-vf", filter, "-pix_fmt", "gray", "-f", "rawvideo"],
        )
        .await;
        let frames: Vec<_> = raw.chunks_exact(36 * 64).collect();
        for (i, group) in frames.chunks(8).enumerate() {
            let start = base + i as f64 * 4.;
            let available = if image {
                length
            } else {
                (length - start).min(group.len() as f64 / 2.)
            };
            let score = group.iter().map(|f| quality(f)).sum::<f64>() / group.len() as f64;
            if available >= 1. && score > 0.5 && quality(group[0]) > 0. {
                shots.push(Shot {
                    id: asset.id.clone(),
                    start,
                    available,
                    score,
                    image,
                    best: start
                        + group
                            .iter()
                            .enumerate()
                            .max_by(|(_, a), (_, b)| quality(a).total_cmp(&quality(b)))
                            .unwrap()
                            .0 as f64
                            * 0.5,
                    frame: group[group.len() / 2].to_vec(),
                });
            }
        }
    }
    shots.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut chosen: Vec<Shot> = Vec::new();
    let mut clips = Vec::new();
    let mut elapsed = 0.;
    while !shots.is_empty() && clips.len() < 20 && target - elapsed >= 1. {
        let want_photo = clips.len() % 3 != 2;
        let idx = shots
            .iter()
            .enumerate()
            .min_by_key(|(_, s)| {
                (
                    s.image != want_photo,
                    chosen.last().is_some_and(|c| c.id == s.id),
                    chosen.iter().any(|c| c.id == s.id),
                )
            })
            .unwrap()
            .0;
        let shot = shots.remove(idx);
        if chosen.iter().any(|c| {
            c.frame
                .iter()
                .zip(&shot.frame)
                .map(|(a, b)| a.abs_diff(*b) as usize)
                .sum::<usize>()
                < 5 * shot.frame.len()
        }) {
            continue;
        }
        let still_at = (!shot.image && want_photo).then_some(shot.best);
        let photo = shot.image || still_at.is_some();
        let remaining = target - elapsed;
        let max = remaining.min(if photo { 3.5 } else { shot.available.min(1.8) });
        let ideal = if photo {
            [2.4, 2.85, 2.6][clips.len() % 3]
        } else {
            1.45
        };
        let duration = if remaining <= max {
            max
        } else {
            (cut_at(&energy, elapsed + ideal) - elapsed).clamp(1., max)
        };
        let start = if photo { 0. } else { shot.start };
        clips.push(VideoClip {
            asset_id: shot.id.clone(),
            start_seconds: start,
            end_seconds: start + duration,
            still_at,
            caption: String::new(),
            focus_x: None,
        });
        elapsed += duration;
        chosen.push(shot);
    }
    if clips.is_empty() {
        return Err("未找到可用镜头，请检查 FFmpeg、素材曝光和时长".into());
    }
    let mut plan = VideoPlan {
        title: topic.into(),
        description: format!(
            "{topic}\n把这 {} 个片段，留在这 {:.0} 秒里。",
            clips.len(),
            elapsed
        ),
        tags: vec!["影像记录".into()],
        clips,
        ..Default::default()
    };
    validate_plan(&mut plan, assets, cfg.duration_seconds)?;
    Ok(plan)
}

#[test]
fn rejects_black_and_snaps_nearby_accents() {
    assert_eq!(quality(&[0; 100]), 0.);
    assert!(quality(&[60, 180, 60, 180]) > 0.);
    assert_eq!(cut_at(&[0., 0., 20.], 0.25), 0.1);
    assert_eq!(cut_at(&[0., 0., 20.], 2.), 2.);
}

#[test]
fn local_copy_changes_titles_and_stays_on_topic() {
    let topic = "治愈系旅行、天空与沿途人文";
    let (first_title, first_description, _) = local_copy(topic, &[]);
    let (second_title, second_description, _) = local_copy(topic, &[first_title.clone()]);
    assert_eq!(first_title, "天空散记");
    assert_ne!(first_title, second_title);
    assert_ne!(first_description, second_description);
    assert!(first_description.contains("天空"));
    assert!(second_description.contains("天空"));
}

#[test]
fn repeated_agent_title_is_replaced_by_an_unused_local_title() {
    let recent = vec!["天空散记".to_string(), "路过天空".to_string()];
    let mut plan = VideoPlan {
        title: "路过天空".into(),
        description: "云从画面上经过。".into(),
        ..Default::default()
    };
    avoid_repeated_title(&mut plan, "天空与沿途人文", &recent);
    assert!(!recent.contains(&plan.title));
    assert_eq!(plan.description, "云从画面上经过。");
}
