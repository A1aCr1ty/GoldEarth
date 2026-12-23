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
            clip.end_seconds = clip.end_seconds.clamp(0.6, 8.0);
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
    if target < 7 {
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
    plan.bgm_reason = format!("授权音频：{}；连续播放，片尾淡出", bgm.name);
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

#[derive(Clone)]
struct Shot {
    motion: f64,
    frames: Vec<Vec<u8>>,
    fit: u8,
    scene: u16,
    light: u8,
    group: String,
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
    usage: &HashMap<String, super::library::Usage>,
) -> Result<VideoPlan, String> {
    let music = assets
        .iter()
        .find(|a| a.kind == AssetKind::Audio && Some(&a.id) == cfg.bgm_asset_id.as_ref())
        .ok_or("请选择授权音乐")?;
    let target = (cfg.duration_seconds as f64).min(music.duration.unwrap_or_default());
    if target < 1. {
        return Err("音乐太短".into());
    }
    let energy = music_energy(cfg, music, target).await?;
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
        let base = sample_start(length, usage.get(&asset.id).map_or(0, |u| u.count));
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
        for (from, to) in scene_ranges(&frames, cfg.edit_mode, cfg.edit_style) {
            let group = &frames[from..to];
            let start = base + from as f64 * 0.5;
            let available = if image {
                length
            } else {
                (length - start).min(group.len() as f64 / 2.)
            };
            let score = group.iter().map(|f| quality(f)).sum::<f64>() / group.len() as f64;
            if available >= 1. && score > 0.5 && quality(group[0]) > 0. {
                let (fit, scene) = super::library::affinity(asset, cfg, topic);
                let light = (group[group.len() / 2]
                    .iter()
                    .map(|v| *v as usize)
                    .sum::<usize>()
                    / group[0].len()) as u8;
                shots.push(Shot {
                    motion: group.windows(2).map(|w| distance(w[0], w[1])).sum::<f64>()
                        / (group.len().saturating_sub(1).max(1) as f64),
                    frames: group.iter().map(|f| f.to_vec()).collect(),
                    fit,
                    scene,
                    light,
                    group: cfg
                        .catalog
                        .get(&asset.id)
                        .map(|e| e.group.clone())
                        .unwrap_or_default(),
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
    let (clips, elapsed) = if cfg.edit_mode == EditMode::Quick && cfg.edit_style != EditStyle::Sunset {
        quick_cut(shots, target, &energy, cfg, usage)
    } else {
        let variants = if cfg.edit_mode == EditMode::Director {
            3
        } else {
            1
        };
        (0..variants)
            .map(|v| fine_cut(&shots, target, &energy, cfg, usage, v))
            .max_by(|a, b| a.2.total_cmp(&b.2))
            .map(|(clips, time, _)| (clips, time))
            .unwrap_or_default()
    };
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

fn sample_start(length: f64, uses: usize) -> f64 {
    (length - 24.).max(0.) * [0.5, 0., 1., 0.25, 0.75][uses % 5]
}

// Style timings are editing defaults, not measured beat grids. Leave room
// for longer holds when the requested duration exceeds the 20-shot budget.
fn styled_seconds(style: EditStyle, progress: f64, index: usize, base: f64) -> f64 {
    match style {
        EditStyle::Balanced => base,
        EditStyle::Sunset => 10.,
        EditStyle::Moments if index == 0 => 2.,
        EditStyle::Moments => [0.8, 0.9, 0.7, 0.8][index % 4],
        EditStyle::Vista if progress < 0.25 => 1.8,
        EditStyle::Vista if progress < 0.8 => 1.35,
        EditStyle::Vista => 2.,
    }
}

fn min_hold(style: EditStyle) -> f64 {
    if style == EditStyle::Moments { 0.6 } else { 1. }
}

fn snap_length(style: EditStyle, energy: &[f64], elapsed: f64, ideal: f64,
               min: f64, max: f64, remaining: f64) -> f64 {
    let hold = min_hold(style);
    let limit = if style == EditStyle::Moments && elapsed > 0. && ideal <= 1. {
        max.min(1.).max(min)
    } else { max };
    let mut len = (cut_at(energy, elapsed + ideal) - elapsed).clamp(min, limit);
    if remaining <= max && remaining - len < hold {
        len = remaining;
    } else if remaining - len < hold && remaining - hold >= min {
        len = remaining - hold;
    }
    ((len * 30.).round() / 30.).min(max)
}

fn quick_cut(
    mut shots: Vec<Shot>,
    target: f64,
    energy: &[f64],
    cfg: &VideoConfig,
    usage: &HashMap<String, super::library::Usage>,
) -> (Vec<VideoClip>, f64) {
    let mut chosen: Vec<Shot> = Vec::new();
    let mut clips = Vec::new();
    let mut elapsed = 0.;
    while !shots.is_empty() && clips.len() < 20 && target - elapsed >= min_hold(cfg.edit_style) - 1e-8 {
        let want_photo = clips.len() % 3 != 2 && !(cfg.edit_style == EditStyle::Moments && clips.is_empty());
        let idx = shots
            .iter()
            .enumerate()
            .min_by_key(|(_, s)| {
                (
                    s.fit == 0,
                    chosen.iter().any(|c| c.id == s.id),
                    usage.get(&s.id).copied().unwrap_or_default(),
                    std::cmp::Reverse(s.fit),
                    chosen
                        .last()
                        .is_some_and(|c| c.light.abs_diff(s.light) > 75),
                    chosen.last().is_some_and(|c| {
                        (s.group.is_empty() || s.group != c.group) && (c.scene & s.scene & 255) == 0
                    }),
                    std::cmp::Reverse((s.score.min(30.) / 4.) as u8),
                    s.image != want_photo,
                    chosen.last().is_some_and(|c| c.id == s.id),
                )
            })
            .unwrap()
            .0;
        let shot = shots.remove(idx);
        if cfg.auto_select_assets && shot.fit == 0 && !chosen.is_empty() && chosen[0].fit > 0 {
            break;
        }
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
        let remaining = (target - elapsed).max(min_hold(cfg.edit_style));
        let style = cfg.edit_style;
        let max = remaining.min(if photo { 3.5 } else { shot.available.min(if style == EditStyle::Balanced { 1.8 } else { 4. }) });
        let ideal = if photo {
            [2.4, 2.85, 2.6][clips.len() % 3]
        } else {
            1.45
        };
        let ideal = styled_seconds(style, elapsed / target, clips.len(), ideal)
            .max(remaining / (20 - clips.len()) as f64).min(max);
        let duration = if remaining <= max && (style == EditStyle::Balanced || ideal >= max) {
            max
        } else {
            snap_length(style, energy, elapsed, ideal, min_hold(style), max, remaining)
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
    (clips, elapsed)
}

fn scene_ranges(frames: &[&[u8]], mode: EditMode, style: EditStyle) -> Vec<(usize, usize)> {
    let limit = if style == EditStyle::Sunset { 20 } else { 8 };
    let mut ranges = Vec::new();
    let mut begin = 0;
    for i in 1..=frames.len() {
        let cut =
            i < frames.len() && (mode != EditMode::Quick || style == EditStyle::Sunset) && distance(frames[i - 1], frames[i]) > 34.;
        if cut || i == frames.len() || i - begin == limit {
            // Keep a half-second guard before a detected edit at 2 fps.
            let end = if cut { i - 1 } else { i };
            if end > begin {
                ranges.push((begin, end));
            }
            begin = i;
        }
    }
    ranges
}

fn distance(a: &[u8], b: &[u8]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(x, y)| x.abs_diff(*y) as f64)
        .sum::<f64>()
        / a.len().max(1) as f64
}

// Compare temporal samples as well as the centre, so a moving wave alone
// does not turn an otherwise identical view into a new scene.
fn similar(a: &Shot, b: &Shot) -> bool {
    let limit = if a.id == b.id { 22. } else { 9. };
    distance(&a.frame, &b.frame) < limit
        || (distance(&a.frames[0], &b.frames[0])
            + distance(a.frames.last().unwrap(), b.frames.last().unwrap()))
            < limit * 2.
}

fn fine_cut(
    shots: &[Shot],
    target: f64,
    energy: &[f64],
    cfg: &VideoConfig,
    usage: &HashMap<String, super::library::Usage>,
    variant: usize,
) -> (Vec<VideoClip>, f64, f64) {
    let mut chosen: Vec<&Shot> = Vec::new();
    let mut clips = Vec::new();
    let mut elapsed = 0.;
    let mut merit = 0.;
    while target - elapsed >= min_hold(cfg.edit_style) - 1e-8 && clips.len() < 20 {
        let remaining = (target - elapsed).max(min_hold(cfg.edit_style));
        let last = chosen.last().copied();
        let closing = remaining <= 4.01;
        let mut options: Vec<_> = shots
            .iter()
            .filter(|s| {
                !(cfg.auto_select_assets && s.fit == 0 && chosen.first().is_some_and(|c| c.fit > 0))
                    && !chosen.iter().any(|c| similar(c, s))
            })
            .collect();
        if cfg.edit_style == EditStyle::Sunset && options.iter().any(|s| {
            !s.image && s.available >= remaining.min(10.) && (!cfg.auto_select_assets || s.fit > 0)
        }) {
            options.retain(|s| !s.image && s.available >= remaining.min(10.));
        }
        let rank = |s: &Shot| {
            let repeated = chosen.iter().filter(|c| c.id == s.id).count();
            let mut score = s.score.min(28.) + s.fit.min(5) as f64 * 5. + s.available * 2.
                - repeated as f64 * 45.;
            if let Some(prev) = last {
                score -= prev.light.abs_diff(s.light) as f64 * 0.09;
                if prev.id == s.id {
                    score -= 90.;
                }
                if !s.group.is_empty() && prev.group == s.group {
                    score -= 9.;
                }
                if (prev.motion - s.motion).abs() > 5. {
                    score += 4.;
                }
            }
            match cfg.edit_style {
                EditStyle::Sunset => {
                    score -= s.motion.min(30.) * 0.55;
                    if let Some(prev) = last {
                        score -= prev.light.abs_diff(s.light) as f64 * 0.12;
                    }
                }
                EditStyle::Moments if last.is_some_and(|p| (p.motion > 5.) != (s.motion > 5.)) => score += 9.,
                EditStyle::Vista => {
                    if let Some(prev) = last {
                        // Match broad light/dark shapes and the speed of movement.
                        score -= distance(&prev.frame, &s.frame) * 0.12;
                        score -= (prev.motion - s.motion).abs().min(30.) * 0.35;
                    }
                    if (0.35..0.75).contains(&(elapsed / target)) {
                        score += s.motion.min(20.) * 0.7;
                    }
                }
                _ => {}
            }
            if closing {
                score -= s.motion.min(35.) * 0.45;
            } else if chosen.is_empty() {
                score += s.motion.min(20.) * [0.45, 0.9, 0.1][variant];
            }
            if s.motion > 42. {
                score -= 14.;
            }
            score
        };
        let mut longest = options.clone();
        let priority = |s: &Shot| {
            (
                cfg.auto_select_assets && s.fit == 0,
                chosen.iter().any(|c| c.id == s.id),
                usage.get(&s.id).copied().unwrap_or_default(),
            )
        };
        if let Some(best) = options.iter().map(|s| priority(s)).min() {
            options.retain(|s| priority(s) == best);
        }
        if closing
            && options
                .iter()
                .any(|s| s.available >= remaining && !chosen.iter().any(|c| c.id == s.id))
        {
            options.retain(|s| s.available >= remaining);
        }
        options.sort_by(|a, b| rank(b).total_cmp(&rank(a)));
        let Some(&shot) = options.first() else { break };
        // Reserve enough time to reach target with the remaining distinct sources.
        let mut reserve = vec![shot];
        let mut capacity = 0.;
        longest.sort_by(|a, b| b.available.total_cmp(&a.available));
        for other in longest {
            if reserve.len() >= 20 - clips.len() || capacity >= remaining {
                break;
            }
            if reserve
                .iter()
                .any(|s| s.id == other.id || similar(s, other))
            {
                continue;
            }
            reserve.push(other);
            capacity += other.available;
        }
        let max = shot.available.min(remaining);
        let avg = remaining / (20 - clips.len()) as f64;
        let pace: f64 = if shot.motion > 15. {
            1.65
        } else if shot.motion > 5. {
            2.35
        } else {
            3.05
        };
        let style = cfg.edit_style;
        let min = (remaining - capacity).clamp(min_hold(style), max);
        let ideal = styled_seconds(style, elapsed / target, clips.len(), pace * [1., 0.8, 1.18][variant])
            .max(avg).clamp(min, max);
        let len = if (style == EditStyle::Balanced && remaining <= max + 0.001) || ideal >= max - 0.05 {
            max
        } else {
            snap_length(style, energy, elapsed, ideal, min, max, remaining)
        };
        // Slide the trim window through the shot and avoid blurred endpoints and abrupt internal cuts.
        let span = ((len * 2.).ceil() as usize).clamp(1, shot.frames.len());
        let window_score = |w: &[Vec<u8>]| {
            let sharp = w.iter().map(|f| quality(f)).sum::<f64>() / w.len() as f64;
            let jump = w
                .windows(2)
                .map(|p| distance(&p[0], &p[1]))
                .fold(0., f64::max);
            sharp - (jump - 32.).max(0.) * 0.5
        };
        let offset = shot
            .frames
            .windows(span)
            .enumerate()
            .max_by(|(_, a), (_, b)| window_score(a).total_cmp(&window_score(b)))
            .unwrap()
            .0;
        let start = shot.start + (offset as f64 * 0.5).min((shot.available - len).max(0.));
        clips.push(VideoClip {
            asset_id: shot.id.clone(),
            start_seconds: start,
            end_seconds: start + len,
            still_at: None,
            caption: String::new(),
            focus_x: None,
        });
        merit += rank(shot);
        elapsed += len;
        chosen.push(shot);
    }
    // Keep the opening action and the planned timing curve in place.
    if cfg.edit_style != EditStyle::Balanced {
        let score = merit / clips.len().max(1) as f64 - 30. * (target - elapsed).abs();
        return (clips, elapsed, score);
    }
    // Compare cyclic starts and closing shots. Keep trims intact and avoid
    // placing two excerpts from the same source next to one another.
    let mut order: Vec<_> = (0..clips.len()).collect();
    let mut best = f64::NEG_INFINITY;
    for start in 0..clips.len() {
        let mut candidate: Vec<_> = (0..clips.len()).collect();
        candidate.rotate_left(start);
        let last = clips.len() - 1;
        for end in (0..=last).rev() {
            candidate.swap(end, last);
            let mut value = 0.;
            let mut at = 0.;
            for pair in candidate.windows(2) {
                let (a, b) = (chosen[pair[0]], chosen[pair[1]]);
                if a.id == b.id {
                    value -= 80.;
                }
                value -= a.light.abs_diff(b.light) as f64 * 0.025;
                at += clips[pair[0]].end_seconds - clips[pair[0]].start_seconds;
                value -= (cut_at(energy, at) - at).abs() * 2.;
            }
            let closing = &clips[candidate[last]];
            let seconds = closing.end_seconds - closing.start_seconds;
            value -= (2.6 - seconds).max(0.) * 8. + chosen[candidate[last]].motion.min(30.) * 0.14;
            if candidate[0] != 0 {
                value -= 2.;
            }
            if value > best {
                best = value;
                order.clone_from(&candidate);
            }
            candidate.swap(end, last);
        }
    }
    let clips: Vec<_> = order.into_iter().map(|i| clips[i].clone()).collect();
    let score = merit / clips.len().max(1) as f64 - 30. * (target - elapsed).abs() + best;
    (clips, elapsed, score)
}

async fn music_energy(
    cfg: &VideoConfig,
    music: &VideoAsset,
    target: f64,
) -> Result<Vec<f64>, String> {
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
    let energy: Vec<f64> = pcm
        .chunks_exact(800)
        .map(|b| {
            b.chunks_exact(2)
                .map(|s| i16::from_le_bytes([s[0], s[1]]).unsigned_abs() as f64)
                .sum::<f64>()
        })
        .collect();
    Ok(energy)
}

// Move a boundary without changing the length of the sequence or extending a source.
pub async fn sync_order(cfg: &VideoConfig, assets: &[VideoAsset], plan: &mut VideoPlan) {
    if cfg.edit_mode == EditMode::Quick || matches!(cfg.edit_style, EditStyle::Sunset | EditStyle::Moments) {
        return;
    }
    let Some(music) = assets
        .iter()
        .find(|a| Some(&a.id) == cfg.bgm_asset_id.as_ref())
    else {
        return;
    };
    let Ok(energy) = music_energy(cfg, music, cfg.duration_seconds as f64).await else {
        return;
    };
    let mut cursor = 0.;
    for i in 1..plan.clips.len() {
        let (left, right) = plan.clips.split_at_mut(i);
        let a = &mut left[i - 1];
        let b = &mut right[0];
        let da = a.end_seconds - a.start_seconds;
        let db = b.end_seconds - b.start_seconds;
        let at = cursor + da;
        let shift = (cut_at(&energy, at) * 30.).round() / 30. - at;
        let cap = |c: &VideoClip| {
            assets
                .iter()
                .find(|x| x.id == c.asset_id)
                .map(|x| {
                    if x.kind == AssetKind::Image {
                        8.
                    } else {
                        x.duration.unwrap_or_default()
                    }
                })
                .unwrap_or_default()
        };
        if da + shift >= 1.
            && db - shift >= 1.
            && a.end_seconds + shift <= cap(a)
            && b.end_seconds - shift <= cap(b)
            && da + shift <= 4.
            && db - shift <= 4.
        {
            a.end_seconds += shift;
            b.end_seconds -= shift;
        }
        cursor += a.end_seconds - a.start_seconds;
    }
}

#[cfg(test)]
mod edit_tests {
    use super::*;
    #[test]
    fn cuts_do_not_bridge_unrelated_scenes() {
        let frames: Vec<&[u8]> = vec![&[24]; 5]
            .into_iter()
            .chain(vec![&[160]; 5])
            .map(|v| v.as_slice())
            .collect();
        assert_eq!(scene_ranges(&frames, EditMode::Fine, EditStyle::Balanced), vec![(0, 4), (5, 10)]);
        assert_eq!(
            scene_ranges(&frames, EditMode::Quick, EditStyle::Balanced),
            vec![(0, 8), (8, 10)]
        );
    }
    #[test]
    fn style_timelines_keep_an_opening_and_hit_the_requested_duration() {
        let frames = vec![&[24u8][..]; 16];
        assert_eq!(scene_ranges(&frames, EditMode::Fine, EditStyle::Sunset), vec![(0, 16)]);
        let shots: Vec<_> = (0u8..20).map(|i| {
            let v = i * 12;
            Shot {
                motion: 3., frames: vec![vec![v; 16]; 16], fit: 1, scene: 0,
                light: v, group: String::new(), id: i.to_string(), start: 0.,
                available: 8., score: 10., image: false, best: 2., frame: vec![v; 16],
            }
        }).collect();
        for (edit_style, target) in [(EditStyle::Sunset, 8.), (EditStyle::Moments, 13.), (EditStyle::Vista, 17.)] {
            let cfg = VideoConfig { edit_style, ..Default::default() };
            let (clips, seconds, _) = fine_cut(&shots, target, &[], &cfg, &Default::default(), 0);
            assert!((seconds - target).abs() < 0.034, "{edit_style:?}: {seconds}");
            match edit_style {
                EditStyle::Sunset => assert_eq!(clips.len(), 1),
                EditStyle::Moments => {
                    assert!((14..=17).contains(&clips.len()));
                    assert_eq!(clips[0].end_seconds - clips[0].start_seconds, 2.);
                    assert!(clips[1..].iter().all(|c| c.end_seconds - c.start_seconds >= 0.599));
                    let (quick, _) = quick_cut(shots.clone(), target, &[], &cfg, &Default::default());
                    assert!(quick[0].still_at.is_none() && quick.len() >= 14);
                }
                EditStyle::Vista => assert!((9..=13).contains(&clips.len())),
                _ => unreachable!(),
            }
        }
    }

    #[test]
    fn successive_cuts_rotate_even_high_scoring_sources() {
        use super::super::{
            library,
            model::{VideoJob, VideoPlan},
        };
        assert_eq!(sample_start(12., 1), 0.);
        assert_eq!(
            (0..3).map(|i| sample_start(96., i)).collect::<Vec<_>>(),
            [36., 0., 72.]
        );
        let shots: Vec<_> = (1u8..=6)
            .map(|v| Shot {
                motion: 3.,
                frames: vec![vec![v * 35; 16]; 8],
                fit: 7 - v,
                scene: 0,
                light: v * 35,
                group: String::new(),
                id: v.to_string(),
                start: 0.,
                available: 4.,
                score: 30. / v as f64,
                image: false,
                best: 2.,
                frame: vec![v * 35; 16],
            })
            .collect();
        for quick in [true, false] {
            let mut jobs = Vec::new();
            for _ in 0..6 {
                let usage = library::usage(&jobs);
                let clips = if quick {
                    quick_cut(shots.clone(), 3., &[], &Default::default(), &usage).0
                } else {
                    fine_cut(&shots, 3., &[], &Default::default(), &usage, 0).0
                };
                assert_eq!(clips.len(), 1);
                assert!(!usage.contains_key(&clips[0].asset_id));
                let mut job = VideoJob::new(None);
                job.status = "ready".into();
                job.plan = Some(VideoPlan {
                    clips,
                    ..Default::default()
                });
                jobs.insert(0, job);
            }
        }
    }
    #[test]
    fn local_cut_preserves_motion_and_variety() {
        let shots: Vec<_> = [("a", 40), ("copy", 42), ("b", 100), ("c", 170)]
            .into_iter()
            .map(|(id, v)| Shot {
                motion: 3.,
                frames: vec![vec![v; 16]; 8],
                fit: 1,
                scene: 0,
                light: v,
                group: String::new(),
                id: id.into(),
                start: 1.,
                available: 4.,
                score: 10.,
                image: false,
                best: 2.,
                frame: vec![v; 16],
            })
            .collect();
        let (clips, seconds, _) = fine_cut(
            &shots,
            12.,
            &[],
            &Default::default(),
            &Default::default(),
            0,
        );
        assert_eq!(clips.len(), 3);
        assert_eq!(seconds, 12.);
        assert!(clips
            .iter()
            .all(|c| c.still_at.is_none() && c.start_seconds >= 1. && c.end_seconds <= 5.));
    }
    #[test]
    fn quiet_music_keeps_timing_and_nearby_onsets_snap() {
        let mut e = vec![0.; 80];
        assert_eq!(cut_at(&e, 2.), 2.);
        e[43] = 20.;
        assert_eq!(cut_at(&e, 2.), 2.15);
    }
}
