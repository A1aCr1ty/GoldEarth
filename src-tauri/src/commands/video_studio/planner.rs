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
    cue: Option<f64>,
    action: bool,
    subjects: u8,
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

// Use small, concrete subjects. Location names, directory names and
// boilerplate in downloaded filenames must never become a caption.
fn motif(label: &str) -> Option<&'static str> {
    [
        "滑翔伞", "皮划艇", "蒸汽火车", "滑沙", "小鹿", "山羊", "马群", "白马",
        "麦穗", "麦田", "天鹅", "白鹿", "飞机", "冲浪", "花瓣", "极光", "松林", "岩洞", "雪地", "小猪",
        "骑马", "蜂鸟", "海豹", "飞鸟", "海鸥", "小狗", "滑板", "骑行", "车窗", "马儿",
        "脚尖", "指尖", "推门", "列车", "火车", "帆船", "小船", "摩天轮", "灯塔",
        "海浪", "浪花", "沙滩", "海岸", "云海", "雪山", "瀑布", "火山", "峡谷",
        "花田", "草尖", "草坡", "绿叶", "花海", "红叶", "树影", "倒影", "湖面",
        "日落", "日出", "晚霞", "落日", "森林", "蓝天", "星空", "街灯", "街道",
        "沙丘", "冰川", "海岛", "车流", "钟楼", "小镇", "天空",
    ].into_iter().find(|word| label.contains(word))
}

fn shot_copy(plan: &VideoPlan, cfg: &VideoConfig, assets: &[VideoAsset], previous: &[String])
    -> Option<(String, String, Vec<String>)> {
    let mut elapsed = 0.;
    let mut subjects = Vec::new();
    let mut headline = None;
    let mut details = Vec::new();
    for clip in &plan.clips {
        let start = elapsed;
        elapsed += clip.end_seconds - clip.start_seconds;
        if start >= 5. { break; }
        let Some(a) = assets.iter().find(|a| a.id == clip.asset_id) else { continue; };
        let cue = super::library::cue(a, cfg);
        let label = if let Some(cue) = cue {
            // A cue in another scene from the same raw file says nothing
            // about this particular trim.
            if clip.still_at.is_some() || cue.at < clip.start_seconds || cue.at >= clip.end_seconds
                || start + cue.at - clip.start_seconds >= 5. { continue; }
            let line = cue.label.split('｜').next().unwrap_or_default().trim();
            if (3..=16).contains(&line.chars().count())
                && line.chars().all(|c| c.is_alphanumeric() || "，、".contains(c)) {
                if headline.is_none() && subjects.is_empty() {
                    headline = Some(line);
                } else if line.chars().count() >= 6 && Some(line) != headline && !details.contains(&line) {
                    details.push(line);
                }
            }
            &cue.label
        } else {
            cfg.catalog.get(&a.id).map(|e| &e.alias).filter(|s| !s.is_empty()).unwrap_or(&a.name)
        };
        let word = motif(label).or_else(|| {
            if cue.is_some() { return None; }
            // Only use a known subject from the immediate collection name.
            let folder = std::path::Path::new(&a.path).parent()?.file_name()?.to_str()?;
            motif(folder)
        });
        if let Some(word) = word {
            if !subjects.contains(&word) { subjects.push(word); }
        }
    }
    let first = subjects.first().copied();
    let second = subjects.get(1).copied();
    let mut options = Vec::new();
    if let Some(line) = headline { options.push(line.to_owned()); }
    if let Some(noun) = first {
        if let Some(next) = second { options.push(format!("从{noun}到{next}")); }
        options.extend([format!("想和你一起看{noun}"), format!("{noun}，再看一眼")]);
    }
    let title = options.iter().find(|title| {
        title.chars().count() <= 20 && !previous.iter().take(12)
            .any(|t| normalized_title(t) == normalized_title(title))
    })?;
    // Two verified shot descriptions give a more specific caption than
    // inserting unrelated nouns into the same invitation on every post.
    details.retain(|line| *line != title.as_str());
    details.truncate(2);
    let description = match (first, second) {
        _ if !details.is_empty() => format!("{}。", details.join("。")),
        (Some("蒸汽火车" | "车窗"), Some("瀑布")) =>
            "车窗边刚冒起一团白，下一秒，白色就挂在了山上。".to_owned(),
        (Some("倒影"), Some("雪山")) =>
            "脚下的水和远处的山尖，接住了同一种颜色。".to_owned(),
        (Some("指尖" | "绿叶"), Some("瀑布")) =>
            "手刚从叶子上移开，就看见了远处的瀑布。".to_owned(),
        (Some("皮划艇"), _) => "第一眼就盯住了那条皮划艇。你呢？".to_owned(),
        (Some("滑沙"), Some("湖面" | "沙丘")) =>
            "一边是金色的沙，一边是藏在沙丘里的水。你先看到了哪一种颜色？".to_owned(),
        (Some("滑沙"), _) => "目光跟着脚下的沙，一路滑到坡底。".to_owned(),
        (Some("小鹿"), Some("雪山" | "湖面")) => "本来在看远处的山，视线却跟着这双耳朵跑了。".to_owned(),
        (Some("小狗"), _) => "每次重看，目光都会跟着小狗走。".to_owned(),
        (Some("天鹅"), Some("倒影" | "湖面")) => "天鹅动了一下，水里的那只也跟着动了。".to_owned(),
        (Some("麦穗" | "麦田"), Some("红叶")) => "从一片麦黄走到一树红，风好像一直没停。".to_owned(),
        (Some(a), Some(b)) => format!("先看{a}，再看{b}。你在哪一秒停了下来？"),
        (Some(a), _) => format!("看见{a}的那一刻，很想碰一下你的肩膀，叫你也看。"),
        _ => "这几秒里，你最想停在哪一帧？".to_owned(),
    };
    let mut tags: Vec<String> = subjects.iter().take(2).map(|s| s.to_string()).collect();
    if cfg.topic.contains("风景") || cfg.topic.contains("旅行") {
        tags.push(if cfg.topic.contains("治愈") { "治愈系风景" } else { "旅行" }.into());
    }
    Some((title.clone(), description, tags))
}

pub fn refine_copy(plan: &mut VideoPlan, cfg: &VideoConfig, assets: &[VideoAsset], previous_titles: &[String]) {
    let (title, description, tags) = shot_copy(plan, cfg, assets, previous_titles)
        .unwrap_or_else(|| {
            // A mixed brief is not evidence that its first keyword appears
            // on screen. Keep the fallback broad when the opener is unknown.
            let topic = if cfg.topic.contains("旅行") && cfg.topic.contains(['、', '与', '，']) {
                "旅途"
            } else { &cfg.topic };
            local_copy(topic, previous_titles)
        });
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

fn marked_focus(clip: &VideoClip, cfg: &VideoConfig, assets: &[VideoAsset]) -> Option<f64> {
    let a = assets.iter().find(|a| a.id == clip.asset_id)?;
    let cue = super::library::cue(a, cfg)?;
    if clip.still_at.is_some() || cue.at < clip.start_seconds || cue.at >= clip.end_seconds {
        return None;
    }
    cue.focus_x
}

pub(super) fn apply_framing(plan: &mut VideoPlan, cfg: &VideoConfig, assets: &[VideoAsset]) {
    for clip in &mut plan.clips {
        if let Some(focus) = marked_focus(clip, cfg, assets) {
            clip.focus_x = Some(focus);
        }
    }
}

pub async fn create_plan(
    cfg: &VideoConfig,
    assets: &[VideoAsset],
    topic: &str,
    history: &[VideoJob],
    chart: &[String],
) -> Result<VideoPlan, String> {
    let usage = &super::library::usage(history);
    let target = cfg.duration_seconds as f64;
    let music = if cfg.edit_style.montage() || (cfg.edit_style == EditStyle::Balanced && cfg.auto_bgm) {
        super::music::choose(cfg, assets, chart, history).await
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
        let cue = super::library::cue(asset, cfg);
        // Keep the marked action inside one four-second window. An arbitrary
        // window boundary in a long recording must not bisect the gesture.
        let base = cue.map_or_else(
            || sample_start(length, usage.get(&asset.id).map_or(0, |u| u.count)),
            |c| (c.at - 2.5).max(0.),
        );
        let prefix = if image { "" } else { "fps=2," };
        let mut filter = format!("{prefix}scale=36:64:force_original_aspect_ratio=increase,crop=36:64");
        if let Some(focus) = cue.and_then(|m| m.focus_x) {
            filter.push_str(&format!(":x=clip(iw*{focus}-ow/2\\,0\\,iw-ow)"));
        }
        let color = cfg.edit_style != EditStyle::Sunset;
        let pix_fmt = if color { "yuv420p" } else { "gray" };
        let raw = sample(
            &cfg.ffmpeg_path,
            &asset.path,
            base,
            24.,
            &["-an", "-vf", &filter, "-pix_fmt", pix_fmt, "-f", "rawvideo"],
        )
        .await;
        const Y: usize = 36 * 64;
        let planes: Vec<_> = raw.chunks_exact(if color { Y * 3 / 2 } else { Y }).collect();
        let frames: Vec<_> = planes.iter().map(|f| &f[..Y]).collect();
        let first_shot = shots.len();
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
                let marker = cue.filter(|c| start <= c.at && c.at < start + available);
                let (fit, scene) = super::library::shot_affinity(asset, cfg, topic, marker);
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
                    cue: marker.map(|c| c.at),
                    action: marker.is_some_and(|m| m.action),
                    subjects: marker.map_or(0, |m| super::library::subject_groups(&m.label)),
                    chroma,
                    subject: (cue.is_none() || marker.is_some()) && super::library::subject(asset, cfg),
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
        // Keep other scenes as a fallback for short libraries. Never give
        // them the same priority as a valid, reviewed shot from this file.
        let current = &mut shots[first_shot..];
        if current.iter().any(|s| s.cue.is_some()) {
            for s in current.iter_mut().filter(|s| s.cue.is_none()) {
                s.fit = s.fit.min(1);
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
    if let Some(track) = music.as_ref().filter(|_| cfg.edit_style.montage()) {
        if let Some(bgm) = assets.iter().find(|a| a.id == track.id) {
            let pcm = sample(&cfg.ffmpeg_path, &bgm.path, track.start, elapsed,
                &["-vn","-ac","1","-ar","16000","-f","s16le"]).await;
            if let Ok(peaks) = tokio::task::spawn_blocking(move || super::music::attacks(&pcm)).await {
                align_montage(&mut plan, &shots, &peaks);
            }
        }
    }
    validate_plan(&mut plan, assets, cfg.duration_seconds)?;
    apply_framing(&mut plan, cfg, assets);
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
        let min = if i == 0 { length.min(54) } else if last { length.min(33) }
            else if quick { 18 } else { 30 };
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
        bounds.push(shot);
    }
    for (index, ((clip, shot), &frames)) in plan.clips.iter_mut().zip(bounds).zip(&states[0].2).enumerate() {
        let duration = frames as f64 / 30.;
        clip.start_seconds = if shot.cue.is_some() {
            best_start(shot, duration, index == 0)
        } else {
            clip.start_seconds.min(shot.start + shot.available - duration).max(shot.start)
        };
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
        EditStyle::Moments if progress >= 0.90 => 1.25,
        EditStyle::Moments => [0.8, 0.9, 0.7, 0.8][index % 4],
        EditStyle::Vista if index == 0 => 2.2,
        EditStyle::Vista if progress < 0.75 => [1.35, 1.0, 1.0][(index - 1) % 3],
        EditStyle::Vista => 1.75,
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
    if elapsed > 0. && remaining <= max && match style {
        EditStyle::Moments => remaining <= 1.65,
        EditStyle::Vista => remaining <= 2.4,
        _ => false,
    } {
        return remaining;
    }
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

// For equally fresh sources, start with a reviewed action when possible.
fn cue_priority(cfg: &VideoConfig, opening: bool, s: &Shot) -> u8 {
    if !cfg.auto_select_assets || cfg.edit_style == EditStyle::Sunset {
        return 0;
    }
    // Among equally fresh sources, keep a reviewed action for the lead of
    // the next film. Short libraries can still use it to complete this one.
    match (opening, s.cue.is_some(), s.action) {
        (true, _, _) if s.image || s.available < 1.8 => 3,
        (true, true, true) | (false, true, false) => 0,
        (true, true, false) | (false, false, _) => 1,
        _ => 2,
    }
}

// Compare colour, movement and subject continuity over the first five seconds.
fn lead_in(style: EditStyle, first: Option<&Shot>, prev: Option<&Shot>, s: &Shot, elapsed: f64) -> f64 {
    if style == EditStyle::Sunset { return 0.; }
    let marked = s.cue.is_some();
    let Some(open) = first else {
        let len = styled_seconds(style, 0., 0, 2.).min(s.available);
        let from = ((best_start(s, len, true) - s.start) * 2.).floor().max(0.) as usize;
        let to = (from + (len * 2.).ceil() as usize).min(s.frames.len());
        let clarity = opening_score(s.frames.get(from..to).unwrap_or(&[]));
        if s.image || s.available < 1.8 { return clarity - 25.; }
        let motion = if (1.0..=30.).contains(&s.motion) { 7. } else { -6. };
        let anchor = match (marked, s.subject) {
            (true, true) => 35.,
            (true, false) => 14.,
            (false, true) if s.motion > 1. => 9.,
            _ => 0.,
        };
        let action = if s.action && s.cue.is_some_and(|at| at - s.start >= 0.45) { 46. }
            else if s.action { 18. } else { 0. };
        return clarity + motion + anchor + action;
    };
    let related = open.subjects & s.subjects != 0;
    if elapsed >= 5. {
        return 7. * u8::from(marked) as f64 + 9. * u8::from(related) as f64;
    }
    let marker = if marked { 16. } else { 0. };
    let prev = prev.unwrap_or(open);
    let shared = (s.scene & (open.scene | prev.scene) & 0xff) != 0;
    let delta = prev.chroma[0].abs_diff(s.chroma[0]) as u16
        + prev.chroma[1].abs_diff(s.chroma[1]) as u16;
    let colour = (12. - delta as f64 / 2.5).max(0.);
    // An actual boat, paddle or cave is a better continuation for a boat
    // than a different mountain that only shares its landscape category.
    let motif = if related { 44. } else if shared { 22. } else { 0. };
    let change = if prev.subject != s.subject || (prev.motion - s.motion).abs() > 4. { 6. } else { 0. };
    let reveal = if prev.id == open.id && prev.start == open.start && s.light > open.light.saturating_add(14)
        && s.light < 218 && !s.image { 8. } else { 0. };
    marker + colour + motif + change + reveal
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
            else if (5.0..=42.).contains(&s.motion) {
                18 + 26 * i32::from(s.subject) + 12 * i32::from((12.0..=26.).contains(&s.motion))
            }
            else { 8 }
        }
        (EditStyle::Moments, Some(p)) => {
            let contrast = (p.motion > 5.) != (s.motion > 5.);
            9 * i32::from(contrast) + 4 * i32::from(p.light.abs_diff(s.light) <= 35)
        }
        (EditStyle::Vista, None) => 8 * i32::from(!s.image && s.available >= 2. && s.motion < 24.)
            + 12 * i32::from(s.scene & (8 | 32) != 0)
            + 14 * (s.scene & 0x3f).count_ones().min(2) as i32
            + 14 * i32::from(s.subject && s.motion >= 1.),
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
    let mut movement = frames.windows(2).take(4).map(|p| distance(&p[0], &p[1]));
    let start = movement.next().unwrap_or(0.);
    let mut peak = start;
    let mut follow = 0.;
    for speed in movement {
        peak = peak.max(speed);
        follow += speed.min(9.);
    }
    clarity.min(12.) * 0.5 + start.min(10.) + follow * 0.38
        - (peak - 25.).clamp(0., 30.)
}

fn best_start(shot: &Shot, len: f64, opening: bool) -> f64 {
    if let Some(at) = shot.cue {
        // Let viewers see the result of an action before cutting away.
        // Reserve room on both sides, respecting the original scene bounds.
        let lead = if opening && shot.action { (0.54 * len).min(1.20) }
            else if opening { 0.76 * len } else { 0.52 * len };
        return (at - lead).clamp(shot.start, shot.start + (shot.available - len).max(0.));
    }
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
        let want_photo = elapsed >= 5. && clips.len() % 3 != 2
            && !matches!(cfg.edit_style, EditStyle::Moments | EditStyle::Vista);
        let idx = shots
            .iter()
            .enumerate()
            .min_by_key(|(_, s)| {
                (
                    s.fit == 0,
                    chosen.iter().any(|c| c.id == s.id),
                    usage.get(&s.id).copied().unwrap_or_default(),
                    cfg.auto_select_assets && s.fit == 1,
                    cue_priority(cfg, chosen.is_empty(), s),
                    std::cmp::Reverse(style_match(cfg.edit_style, chosen.last(), s)
                        + lead_in(cfg.edit_style, chosen.first(), chosen.last(), s, elapsed) as i32
                        + 4 * i32::from(s.fit)),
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
        let still_at = (!shot.image && want_photo && shot.cue.is_none()).then_some(shot.best);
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
        let start = if photo { 0. } else { best_start(&shot, duration, chosen.is_empty()) };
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
            // A fast continuous pan or a hand filling the frame can have
            // high motion on both sides. A cut is usually an isolated spike.
            if i >= 2 && i + 1 < frames.len() {
                let adjacent = distance(frames[i-2], frames[i-1]).max(distance(frames[i], frames[i+1]));
                change > 48. || (change > 30. && change > 1.4 * adjacent)
                    || (style.montage() && change > 18. && change > 2. * adjacent)
            } else { change > 34. }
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
                if closing && first.subjects & s.subjects != 0 { score += 20.; }
                if !first.group.is_empty() && first.group == s.group { score += 12.; }
            }
            score += lead_in(cfg.edit_style, chosen.first().copied(), last, s, elapsed);
            if cfg.edit_style == EditStyle::Sunset && chosen.is_empty() {
                score += opening_score(&s.frames);
            }
            score += style_match(cfg.edit_style, last, s) as f64;
            if cfg.edit_style.montage() {
                if s.image { score -= 12.; }
                if s.motion < 0.7 { score -= 9.; }
                if closing && remaining <= 2.5 {
                    if let Some(open) = chosen.first() {
                        score += (10. - open.light.abs_diff(s.light) as f64 / 6.).max(0.);
                        if open.scene & s.scene & 0xff != 0 { score += 12.; }
                    }
                    if s.subject && s.motion >= 1. { score += 10.; }
                    if s.action { score += 12.; }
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
            if closing && !cfg.edit_style.montage() {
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
                cfg.auto_select_assets && s.fit == 1,
                cue_priority(cfg, chosen.is_empty(), s),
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
        // Computing the best opening window is relatively expensive. Score
        // each candidate once and preserve the first choice on exact ties.
        let Some((shot, score)) = options.iter().rev().map(|&s| (s, rank(s)))
            .max_by(|a, b| a.1.total_cmp(&b.1)) else { break };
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
        merit += score;
        elapsed += len;
        chosen.push(shot);
    }
    // Keep the opening action and the planned timing curve in place.
    if cfg.edit_style != EditStyle::Balanced {
        let score = merit / clips.len().max(1) as f64 - 30. * (target - elapsed).abs();
        return (clips, elapsed, score);
    }
    // Keep the first five seconds intact while comparing closing shots.
    let mut order: Vec<_> = (0..clips.len()).collect();
    let mut best = 0.;
    if !clips.is_empty() {
        let mut candidate = order.clone();
        let mut protected = 0;
        let mut intro = 0.;
        for c in &clips {
            if intro >= 5. { break; }
            intro += c.end_seconds - c.start_seconds;
            protected += 1;
        }
        let last = clips.len() - 1;
        for end in (protected.min(last)..=last).rev() {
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
            if chosen[candidate[last]].subjects & chosen[0].subjects != 0 { value += 9.; }
            if chosen[candidate[last]].scene & chosen[0].scene & 0xff != 0 { value += 3.; }
            let seconds = closing.end_seconds - closing.start_seconds;
            value -= (2.6 - seconds).max(0.) * 8. + chosen[candidate[last]].motion.min(30.) * 0.14;
            if end == last || value > best {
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
    music_energy_at(cfg, music, 0., target).await
}

pub(super) async fn music_energy_at(
    cfg: &VideoConfig,
    music: &str,
    start: f64,
    target: f64,
) -> Result<Vec<f64>, String> {
    let pcm = sample(
        &cfg.ffmpeg_path,
        music,
        start,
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
        let keeps_marker = |c: &VideoClip, delta: f64| {
            assets.iter().find(|x| x.id == c.asset_id)
                .and_then(|x| super::library::cue(x, cfg))
                .is_none_or(|m| {
                    let tail: f64 = if m.action { 0.65 } else { 1. / 30. };
                    m.at < c.start_seconds || m.at >= c.end_seconds
                        || m.at + tail.min(c.end_seconds - m.at) <= c.end_seconds + delta + 1e-6
                })
        };
        if keeps_marker(a, shift) && keeps_marker(b, -shift)
            && da + shift >= 1.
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

    fn marked(id: &str, level: u8, at: f64) -> Shot {
        Shot {
            id: id.into(), start: 0., available: 4., cue: Some(at), action: true, subjects: 0,
            chroma: [124, 134], subject: true, motion: 5., fit: 3, scene: 16,
            light: level, group: String::new(), score: 7., image: false, best: at,
            frames: vec![vec![level, level + 15]; 8], frame: vec![level, level + 15],
        }
    }

    #[test]
    fn automatic_edits_save_spare_actions_for_later_openings() {
        let mut shots = vec![marked("one", 26, 1.7), marked("two", 195, 1.9)];
        for n in 0..8 {
            let mut view = marked(&format!("view{n}"), 46 + 18*n, 1.5);
            view.action = false;
            shots.push(view);
        }
        let mut cfg = VideoConfig { edit_style: EditStyle::Moments, ..Default::default() };
        let usage = Default::default();
        let (quick, _) = quick_cut(shots.clone(), 7., &[], &cfg, &usage);
        let (fine, _, _) = fine_cut(&shots, 7., &[], &cfg, &usage, 0);
        for clips in [quick, fine] {
            assert!(clips.len() >= 3);
            assert!(matches!(clips[0].asset_id.as_str(), "one" | "two"));
            assert!(clips.iter().skip(1).all(|c| c.asset_id.starts_with("view")));
        }
        let (short, _, _) = fine_cut(&shots[..2], 6., &[], &cfg, &usage, 0);
        assert_eq!(short.len(), 2);
        cfg.auto_select_assets = false;
        assert_eq!(cue_priority(&cfg, false, &shots[0]), cue_priority(&cfg, false, &shots[2]));
        cfg.auto_select_assets = true;
        cfg.edit_style = EditStyle::Sunset;
        assert_eq!(cue_priority(&cfg, true, &shots[0]), cue_priority(&cfg, true, &shots[2]));
    }

    #[test]
    fn opening_finishes_the_action_and_continues_its_subject() {
        let mut open = marked("boat", 100, 2.5);
        open.subjects = super::super::library::subject_groups("小船从岩洞旁划过");
        let mut next = marked("bow", 150, 1.);
        next.subjects = super::super::library::subject_groups("船头对着山间的灯火");
        next.scene = 1;
        next.action = false;
        let mut distant = marked("cloud", 164, 2.);
        distant.scene = open.scene;
        distant.action = false;
        assert!(lead_in(EditStyle::Balanced, Some(&open), Some(&open), &next, 2.)
            > lead_in(EditStyle::Balanced, Some(&open), Some(&open), &distant, 2.));
        for len in [1.8, 2.03, 2.6] {
            let start = best_start(&open, len, true);
            assert!(start >= 0. && start + len <= open.available + 1e-6);
            assert!(start + len - open.cue.unwrap() >= 0.65);
        }
    }

    #[test]
    fn action_survives_music_adjustments_and_the_next_view_shares_a_motif() {
        let open = marked("a", 100, 2.5);
        let mut reveal = marked("b", 142, 3.9);
        reveal.action = false;
        reveal.subject = false;
        let mut unrelated = marked("c", 165, 0.);
        unrelated.action = false;
        unrelated.scene = 2;
        unrelated.chroma = [80, 170];
        for style in [EditStyle::Moments, EditStyle::Vista, EditStyle::Balanced] {
            assert!(lead_in(style, None, None, &open, 0.) > lead_in(style, None, None, &unrelated, 0.));
            assert!(lead_in(style, Some(&open), Some(&open), &reveal, 2.)
                > lead_in(style, Some(&open), Some(&open), &unrelated, 2.));
        }
        let shots = [unrelated, reveal, open];
        let cfg = VideoConfig { edit_style: EditStyle::Moments, ..Default::default() };
        let (clips, total, _) = fine_cut(&shots, 7., &[], &cfg, &Default::default(), 0);
        assert_eq!(clips[0].asset_id, "a");
        assert_eq!(clips[1].asset_id, "b");
        let mut plan = VideoPlan { clips, edit_style: cfg.edit_style, ..Default::default() };
        align_montage(&mut plan, &shots, &[(55, 5.), (100, 4.)]);
        let mut duration = 0.;
        for c in plan.clips {
            let s = shots.iter().find(|s| s.id == c.asset_id).unwrap();
            assert!((c.start_seconds..c.end_seconds).contains(&s.cue.unwrap()));
            assert!(c.start_seconds >= s.start && c.end_seconds <= s.start + s.available + 1e-6);
            duration += c.end_seconds - c.start_seconds;
        }
        assert!((total - duration).abs() < 0.001);
    }

    #[test]
    fn reviewed_copy_follows_the_cut_and_ignores_keyword_suffixes() {
        let mut cfg = VideoConfig::default();
        let mut assets: Vec<VideoAsset> = Vec::new();
        let mut plan = VideoPlan::default();
        for (i, line) in ["小船从岩洞旁划过｜水花", "崖顶的公路绕了个弯｜山脊",
            "阳光越过一层层云海｜山脉", "后面才出现的灯塔"].iter().enumerate() {
            let id = i.to_string();
            assets.push(serde_json::from_value(serde_json::json!({
                "id":id,"path":"folder/video.mp4","name":"x","source":"local","kind":"video",
                "size":40,"modified":"v","duration":3.,"hasAudio":false,"mediaAttached":false
            })).unwrap());
            cfg.catalog.entry(id.clone()).or_default().cue = Some(VisualCue {
                at: 0.5, modified:"v".into(), label:line.to_string(), action:i==0, focus_x:None
            });
            plan.clips.push(VideoClip { asset_id:id, end_seconds:2., ..Default::default() });
        }
        let (title, copy, _) = shot_copy(&plan, &cfg, &assets, &[]).unwrap();
        assert_eq!(title, "小船从岩洞旁划过");
        assert_eq!(copy, "崖顶的公路绕了个弯。阳光越过一层层云海。");
        plan.clips.remove(1);
        plan.clips[0].end_seconds = 3.;
        assert_eq!(shot_copy(&plan, &cfg, &assets, &[]).unwrap().1, "阳光越过一层层云海。");
    }

    #[test]
    fn copy_requires_a_marker_visible_inside_the_first_five_seconds() {
        let asset: VideoAsset = serde_json::from_value(serde_json::json!({
            "id":"asset","path":"folder/video.mp4","name":"001.mp4","source":"local","kind":"video",
            "size":40,"modified":"v1","duration":10.,"hasAudio":false,"mediaAttached":false
        })).unwrap();
        let mut cfg = VideoConfig::default();
        cfg.catalog.entry(asset.id.clone()).or_default().cue = Some(VisualCue {
            modified: "v1".into(), at: 7., label: "推门看湖｜湖面".into(), action: true, focus_x: Some(0.64),
        });
        let assets = [asset];
        let mut plan = VideoPlan { clips: vec![VideoClip {
            asset_id: "asset".into(), start_seconds: 6., end_seconds: 8., ..Default::default()
        }], ..Default::default() };
        let title = shot_copy(&plan, &cfg, &assets, &[]).unwrap().0;
        assert_eq!(marked_focus(&plan.clips[0], &cfg, &assets), Some(0.64));
        plan.clips[0].focus_x = Some(0.28);
        apply_framing(&mut plan, &cfg, &assets);
        assert_eq!(plan.clips[0].focus_x, Some(0.64));
        assert_eq!(title, "推门看湖");
        assert_ne!(shot_copy(&plan, &cfg, &assets, &[title.clone()]).unwrap().0, title);
        plan.clips[0].end_seconds = 7.;
        assert_eq!(marked_focus(&plan.clips[0], &cfg, &assets), None);
        assert!(shot_copy(&plan, &cfg, &assets, &[]).is_none());
        plan.clips[0].end_seconds = 8.;
        plan.clips[0].still_at = Some(6.);
        assert!(shot_copy(&plan, &cfg, &assets, &[]).is_none());
        plan.clips[0].still_at = None;
        plan.clips.insert(0, VideoClip { end_seconds: 4., ..Default::default() });
        assert!(shot_copy(&plan, &cfg, &assets, &[]).is_none());
    }

    #[test]
    fn continuous_motion_keeps_the_gesture_but_an_isolated_spike_splits() {
        let contiguous = [[40u8], [69], [104], [132], [159], [183], [206], [223]];
        let raw: Vec<_> = contiguous.iter().map(|v| v.as_slice()).collect();
        assert_eq!(scene_ranges(&raw, EditMode::Fine, EditStyle::Moments), [(0, 8)]);
        let jump = [[40u8], [55], [70], [84], [117], [139], [166], [185]];
        let raw: Vec<_> = jump.iter().map(|v| v.as_slice()).collect();
        assert_eq!(scene_ranges(&raw, EditMode::Fine, EditStyle::Moments), [(0, 3), (4, 8)]);
    }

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
                cue: None,
                action: false,
                subjects: 0,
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
                cue: None,
                action: false,
                subjects: 0,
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
                cue: None,
                action: false,
                subjects: 0,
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
