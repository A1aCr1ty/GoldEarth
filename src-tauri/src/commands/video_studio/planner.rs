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
    plan.bgm_start_seconds = 0.;
    plan.platform_bgm = None;
    plan.bgm_reason.clear();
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
    if plan.bgm_asset_id.as_deref() != Some(id) || plan.bgm_reason.is_empty() {
        plan.bgm_start_seconds = 0.;
        plan.bgm_reason = format!("本地音频：{}；连续播放，片尾淡出", bgm.name);
    }
    plan.bgm_asset_id = Some(bgm.id.clone());
    Ok(bgm)
}

pub(super) async fn sample_video_edges(ffmpeg: &str, path: &str, start: f64, length: f64) -> Vec<u8> {
    sample(ffmpeg, path, start, length.min(2.),
        &["-an", "-vf", "fps=4,scale=90:160", "-pix_fmt", "gray", "-f", "rawvideo"]).await
}

async fn sample(
    ffmpeg: &str,
    path: &str,
    start: f64,
    seconds: f64,
    filters: &[&str],
) -> Vec<u8> {
    let mut cmd = tokio::process::Command::new(super::store::tool_path(ffmpeg, "ffmpeg"));
    cmd.kill_on_drop(true).args(["-v", "error", "-nostdin"]);
    if start > 0.0 {
        cmd.arg("-ss").arg(start.to_string());
    }
    cmd.arg("-i")
        .arg(path)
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
    chroma: [u8; 2],
    subject: bool,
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
    let options = [
        (format!("{motif}散记"), format!("起初只想看一眼{motif}。看完又按了回放，这次，想看看刚才漏掉了什么。")),
        (format!("{motif}，慢一点"), format!("看{motif}的时候，心里还在赶时间。看到后来，倒希望这几秒再长一点。")),
        (format!("关于{motif}的小问题"), format!("说起{motif}，你会先想起哪一帧？我选了半天，又改了主意。")),
        (format!("舍不得剪掉的{motif}"), format!("剪到{motif}，忽然有点舍不得。多留一秒吧，就一秒。")),
        (format!("{motif}放映中"), format!("从第一秒到最后一秒，你最喜欢哪一幕{motif}？")),
        (format!("暂停在{motif}"), format!("看完{motif}，有点意犹未尽。想把最喜欢的那一帧，单独存起来。")),
        (format!("{motif}的片刻"), format!("留一小段时间给{motif}。心里那些排着队要做的事，先让它们等一等。")),
        (format!("从头看{motif}"), format!("第一次看{motif}，好奇接下来会怎样。第二次看，最喜欢的却是开头。")),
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
    chart: &[String],
) -> Result<VideoPlan, String> {
    let target = cfg.duration_seconds as f64;
    let music = if cfg.edit_style.montage() {
        super::music::choose(cfg, assets, chart).await
    } else { None };
    let energy = music.as_ref().map_or(&[][..], |m| m.energy.as_slice());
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
        let color = cfg.edit_style.montage();
        let pix_fmt = if color { "yuv420p" } else { "gray" };
        let raw = sample(
            &cfg.ffmpeg_path,
            &asset.path,
            base,
            24.,
            &["-an", "-vf", filter, "-pix_fmt", pix_fmt, "-f", "rawvideo"],
        )
        .await;
        const Y: usize = 36 * 64;
        let planes: Vec<_> = raw.chunks_exact(if color { Y * 3 / 2 } else { Y }).collect();
        let frames: Vec<_> = planes.iter().map(|f| &f[..Y]).collect();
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
                let fit = if fit > 0 && cfg.auto_select_assets && super::library::filmed(cfg, asset) {
                    fit + 3
                } else { fit };
                let light = (group[group.len() / 2]
                    .iter()
                    .map(|v| *v as usize)
                    .sum::<usize>()
                    / group[0].len()) as u8;
                let mut chroma = [128; 2];
                for (dest, plane) in chroma.iter_mut().zip(planes[(from+to)/2][Y..].chunks_exact(Y/4)) {
                    *dest = (plane.iter().map(|&p| p as usize).sum::<usize>() / plane.len()) as u8;
                }
                shots.push(Shot {
                    chroma,
                    subject: super::library::subject(asset, cfg),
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
                        .filter(|g| !g.is_empty())
                        .or_else(|| std::path::Path::new(&asset.path).parent()
                            .map(|p| p.to_string_lossy().into_owned()))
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
        quick_cut(shots.clone(), target, energy, cfg, usage)
    } else {
        let variants = if cfg.edit_mode == EditMode::Director {
            3
        } else {
            1
        };
        (0..variants)
            .map(|v| fine_cut(&shots, target, energy, cfg, usage, v))
            .max_by(|a, b| a.2.total_cmp(&b.2))
            .map(|(clips, time, _)| (clips, time))
            .unwrap_or_default()
    };
    if clips.is_empty() {
        return Err("未找到可用镜头，请检查 FFmpeg、素材曝光和时长".into());
    }
    let mut plan = VideoPlan {
        edit_style: cfg.edit_style,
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
    if let Some(track) = &music {
        if let Some(bgm) = assets.iter().find(|a| a.id == track.id) {
            let pcm = sample(&cfg.ffmpeg_path, &bgm.path, track.start, elapsed,
                &["-vn","-ac","1","-ar","16000","-f","s16le"]).await;
            if let Ok(peaks) = tokio::task::spawn_blocking(move || super::music::attacks(&pcm)).await {
                align_montage(&mut plan, &shots, &peaks);
            }
        }
    }
    validate_plan(&mut plan, assets, cfg.duration_seconds)?;
    if let Some(music) = music {
        plan.bgm_asset_id = Some(music.id);
        plan.bgm_start_seconds = music.start;
        plan.platform_bgm = music.platform;
        plan.bgm_reason = music.reason;
    }
    Ok(plan)
}

// Choose boundaries jointly so a strong attack cannot steal time from the
// next short shot. Every candidate must fit its original scene, at 30 fps.
fn align_montage(plan: &mut VideoPlan, shots: &[Shot], peaks: &[(i32,f64)]) {
    if peaks.is_empty() || plan.clips.len() < 2 { return; }
    let quick = plan.edit_style == EditStyle::Moments;
    let radius = if quick { 6 } else { 13 };
    let mut states = vec![(0, 0., Vec::<i32>::new())];
    let mut bounds = vec![];
    let mut at = 0;
    for (i,clip) in plan.clips.iter().enumerate() {
        let Some(shot) = shots.iter().find(|s| s.id == clip.asset_id
            && s.start <= clip.start_seconds + 1e-6
            && s.start + s.available >= clip.end_seconds - 1e-6) else { return };
        let length = ((clip.end_seconds - clip.start_seconds)*30.).round() as i32;
        at += length;
        let last = i+1 == plan.clips.len();
        let mut options = vec![(at, 0.)];
        if !last {
            for &(frame, strength) in peaks {
                let drift = (frame-at).abs();
                if drift <= radius {
                    options.push((frame, strength - 1.25*drift as f64 / radius as f64));
                }
            }
        }
        let min = if i == 0 { length.min(54) } else if quick {18} else {30};
        let cap = if quick && i > 0 && !last { length.max(30) } else {120};
        let max = cap.min((shot.available*30.+1e-6).floor() as i32);
        let mut next = Vec::new();
        for (end, reward) in options {
            if let Some(best) = states.iter().filter(|(start,_,_)| (min..=max).contains(&(end-start)))
                .map(|(start,score,path)| {
                    let mut path = path.clone();
                    path.push(end-start);
                    (end, score + reward - 0.02*((end-start)-length).abs() as f64, path)
                }).max_by(|a,b| a.1.total_cmp(&b.1)) {
                next.push(best);
            }
        }
        if next.is_empty() { return; }
        states = next;
        bounds.push(shot.start + shot.available);
    }
    for ((clip,limit), &frames) in plan.clips.iter_mut().zip(bounds).zip(&states[0].2) {
        let duration = frames as f64 / 30.;
        clip.start_seconds = clip.start_seconds.min(limit-duration).max(0.);
        clip.end_seconds = clip.start_seconds+duration;
    }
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
        EditStyle::Vista if index == 0 => 2.1,
        EditStyle::Vista if progress < 0.75 => [1.7, 1.2, 1.2][(index - 1) % 3],
        EditStyle::Vista => 2.2,
    }
}

#[test]
fn vista_groups_short_cuts_between_longer_views() {
    let hold = |i, progress| styled_seconds(EditStyle::Vista, progress, i, 1.);
    assert!(hold(0, 0.) > hold(1, 0.2));
    assert!(hold(1, 0.2) > hold(2, 0.3));
    assert_eq!(hold(2, 0.3), hold(3, 0.4));
    assert!(hold(4, 0.5) > hold(3, 0.4));
    assert!(hold(5, 0.8) > hold(4, 0.5));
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
    let mut len = if style.montage() {
        // Only move to a real attack inside the legal trim range. Clamping
        // an out-of-range attack would create a cut off the music.
        let radius = if style == EditStyle::Moments { 0.17 } else { 0.26 };
        let mut best = (0., ideal);
        for (i, w) in energy.windows(2).enumerate() {
            let time = (i+1) as f64 / 20. - elapsed;
            let delta = (time - ideal).abs();
            let strength = (w[1] - w[0]) * (1. - 0.65 * delta / radius);
            if time >= min && time <= limit && delta <= radius && strength > best.0 {
                best = (strength, time);
            }
        }
        best.1.clamp(min, limit)
    } else {
        (cut_at(energy, elapsed + ideal) - elapsed).clamp(min, limit)
    };
    if remaining <= max && remaining - len < hold {
        len = remaining;
    } else if remaining - len < hold && remaining - hold >= min {
        len = remaining - hold;
    }
    ((len * 30.).round() / 30.).min(max)
}

// Scene bits 0..8 describe concrete motifs, excluding generic travel tags.
fn style_match(style: EditStyle, prev: Option<&Shot>, s: &Shot) -> i32 {
    if !style.montage() { return 0; }
    let bridge = prev.map_or(0, |p| {
        let d = p.chroma[0].abs_diff(s.chroma[0]) as i32 + p.chroma[1].abs_diff(s.chroma[1]) as i32;
        7 - (d / 3).min(16) + 6 * i32::from(p.subject != s.subject)
    });
    bridge + match (style, prev) {
        (EditStyle::Moments, None) => {
            if s.image || s.available < 2. { 0 }
            else if (5.0..=42.).contains(&s.motion) { 18 + 26 * i32::from(s.subject) }
            else { 8 }
        }
        (EditStyle::Moments, Some(p)) => {
            let contrast = (p.motion > 5.) != (s.motion > 5.);
            9 * i32::from(contrast) + 4 * i32::from(p.light.abs_diff(s.light) <= 35)
        }
        (EditStyle::Vista, None) => 8 * i32::from(!s.image && s.available >= 2. && s.motion < 24.)
            + 19 * i32::from(s.scene & (8 | 32) != 0),
        (EditStyle::Vista, Some(p)) => {
            let shared = p.scene & s.scene & 0xff != 0;
            let change = (p.scene ^ s.scene) & 0xff != 0;
            8 * i32::from(shared) + 5 * i32::from(shared && change)
                + 4 * i32::from((p.motion - s.motion).abs() <= 5.)
        }
        _ => 0,
    }
}

// At 2 fps, favour a readable first frame with immediate, continuous movement.
// Downweight black leaders and abrupt jumps. Keep the requested musical cut length.
fn opening_score(frames: &[Vec<u8>]) -> f64 {
    let Some(first) = frames.first() else { return 0. };
    let clarity = quality(first);
    if clarity < 0.5 { return -12.; }
    let motion = frames.windows(2).take(3)
        .map(|p| distance(&p[0], &p[1])).fold(0., f64::max);
    clarity.min(12.) * 0.5 + motion.min(10.) - (motion - 25.).max(0.).min(30.)
}

fn best_start(shot: &Shot, len: f64, opening: bool) -> f64 {
    let span = ((len * 2.).ceil() as usize).clamp(1, shot.frames.len());
    let window_score = |w: &[Vec<u8>]| {
        let sharp = w.iter().map(|f| quality(f)).sum::<f64>() / w.len() as f64;
        let jump = w.windows(2).map(|p| distance(&p[0], &p[1])).fold(0., f64::max);
        sharp - (jump - 32.).max(0.) * 0.5 + if opening { opening_score(w) } else { 0. }
    };
    let offset = shot.frames.windows(span).enumerate()
        .max_by(|(_, a), (_, b)| window_score(a).total_cmp(&window_score(b)))
        .unwrap().0;
    shot.start + (offset as f64 * 0.5).min((shot.available - len).max(0.))
}

#[test]
fn opening_rewards_visible_motion_without_flash() {
    let frame = vec![80, 110, 80, 110];
    let score = |next| opening_score(&[frame.clone(), next]);
    assert!(score(vec![89, 119, 89, 119]) > score(frame.clone()));
    assert!(score(frame.clone()) > score(vec![220; 4]));
    assert!(score(frame.clone()) > opening_score(&[vec![0; 4], frame.clone()]));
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
        let want_photo = !clips.is_empty() && clips.len() % 3 != 2
            && !matches!(cfg.edit_style, EditStyle::Moments | EditStyle::Vista);
        let idx = shots
            .iter()
            .enumerate()
            .min_by_key(|(_, s)| {
                (
                    s.fit == 0,
                    chosen.iter().any(|c| c.id == s.id),
                    usage.get(&s.id).copied().unwrap_or_default(),
                    std::cmp::Reverse(s.fit),
                    std::cmp::Reverse(style_match(cfg.edit_style, chosen.last(), s) + if chosen.is_empty() { opening_score(&s.frames) as i32 } else { 0 }),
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
        let short_take = chosen.is_empty() && remaining <= 3.5;
        let max = remaining.min(if photo { 3.5 } else if short_take { shot.available } else {
            shot.available.min(if style == EditStyle::Balanced { 1.8 } else { 4. })
        });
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
        let start = if photo { 0. } else if chosen.is_empty() { best_start(&shot, duration, true) } else { shot.start };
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
        let cut = if i < frames.len() && (mode != EditMode::Quick || style != EditStyle::Balanced) {
            let change = distance(frames[i-1],frames[i]);
            change > 34. || (style.montage() && change > 18. && i >= 2 && i+1 < frames.len()
                && change > 2. * distance(frames[i-2],frames[i-1]).max(distance(frames[i],frames[i+1])))
        } else { false };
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
            let fit_weight = if cfg.edit_style.montage() { 3. } else { 5. };
            let mut score = s.score.min(28.) + s.fit.min(5) as f64 * fit_weight + s.available * 2.
                - repeated as f64 * 45.;
            if let Some(prev) = last {
                score -= prev.light.abs_diff(s.light) as f64 * 0.09;
                if prev.id == s.id {
                    score -= 90.;
                }
                if !s.group.is_empty() && prev.group == s.group {
                    score += 3.;
                }
                if cfg.edit_style != EditStyle::Vista && (prev.motion - s.motion).abs() > 5. {
                    score += 4.;
                }
            }
            if let Some(first) = chosen.first() {
                if first.scene & s.scene & 0xff != 0 { score += 10.; }
                if !first.group.is_empty() && first.group == s.group { score += 12.; }
            } else {
                score += opening_score(&s.frames);
            }
            score += style_match(cfg.edit_style, last, s) as f64;
            if cfg.edit_style.montage() {
                if s.image { score -= 12.; }
                if s.motion < 0.7 { score -= 9.; }
                if closing && remaining <= 2.5 {
                    if let Some(open) = chosen.first() {
                        score += (10. - open.light.abs_diff(s.light) as f64 / 6.).max(0.);
                    }
                    score += if s.subject == (cfg.edit_style == EditStyle::Moments) { 7. } else { 0. };
                }
            }
            match cfg.edit_style {
                EditStyle::Sunset => {
                    score -= s.motion.min(30.) * 0.55;
                    if let Some(prev) = last {
                        score -= prev.light.abs_diff(s.light) as f64 * 0.12;
                    }
                }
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
        let start = best_start(shot, len, chosen.is_empty());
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
            if candidate[0] != 0 { continue; }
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

pub(super) async fn music_energy(
    cfg: &VideoConfig,
    music: &str,
    target: f64,
) -> Result<Vec<f64>, String> {
    let pcm = sample(
        &cfg.ffmpeg_path,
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
pub fn sync_order(cfg: &VideoConfig, assets: &[VideoAsset], plan: &mut VideoPlan, energy: &[f64]) {
    if cfg.edit_mode == EditMode::Quick || cfg.edit_style == EditStyle::Sunset {
        return;
    }
    let mut cursor = 0.;
    for i in 1..plan.clips.len() {
        let (left, right) = plan.clips.split_at_mut(i);
        let a = &mut left[i - 1];
        let b = &mut right[0];
        let da = a.end_seconds - a.start_seconds;
        let db = b.end_seconds - b.start_seconds;
        let at = cursor + da;
        let shift = (cut_at(energy, at) * 30.).round() / 30. - at;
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
                chroma: [128; 2], subject: false,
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
                    assert!(quick.iter().all(|c| c.still_at.is_none()) && quick.len() >= 14);
                }
                EditStyle::Vista => {
                    assert!((9..=13).contains(&clips.len()));
                    let (quick, _) = quick_cut(shots.clone(), target, &[], &cfg, &Default::default());
                    assert!(quick.iter().all(|c| c.still_at.is_none()));
                }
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
                chroma: [128; 2], subject: false,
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
                chroma: [128; 2], subject: false,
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
