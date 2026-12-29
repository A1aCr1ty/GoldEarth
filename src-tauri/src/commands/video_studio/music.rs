use super::{model::*, planner::music_energy};

pub struct Selection {
    pub id: String,
    pub start: f64,
    pub energy: Vec<f64>,
    pub reason: String,
    pub platform: Option<String>,
}

// Older GoldEarth exports have a separate local track record. Only use the
// exact current output of that job, never a path supplied by the record alone.
pub(super) async fn saved_tracks(
    jobs_root: &std::path::Path,
    jobs: &[VideoJob],
    cfg: &VideoConfig,
    chart: &[String],
    previous: Option<&str>,
) -> Vec<VideoAsset> {
    let mut result = Vec::new();
    if chart.is_empty() && previous.is_none() {
        return result;
    }
    let Ok(root) = jobs_root.canonicalize() else {
        return result;
    };
    for job in jobs.iter().filter(|j| j.status == "ready") {
        if uuid::Uuid::parse_str(&job.id).is_err() {
            continue;
        }
        let id = format!("job-audio-{}", job.id);
        if previous.is_some_and(|old| old != id) {
            continue;
        }
        let Some(file) = job.output_path.as_ref() else {
            continue;
        };
        let record = root.join(&job.id).join("douyin_bgm_output.json");
        let Ok(raw) = std::fs::read(record) else {
            continue;
        };
        let Ok(info) = serde_json::from_slice::<serde_json::Value>(&raw) else {
            continue;
        };
        let Some(name) = info["bgm_title"].as_str().or(info["bgm_name"].as_str()) else {
            continue;
        };
        if previous.is_none() && !chart.iter().any(|s| s == name) {
            continue;
        }
        let Ok(path) = std::path::Path::new(file).canonicalize() else {
            continue;
        };
        if !super::delivery::is_job_output(&root, &path, &job.id)
            || info["output_path"]
                .as_str()
                .and_then(|s| std::path::Path::new(s).canonicalize().ok())
                .as_ref()
                != Some(&path)
        {
            continue;
        }
        let Ok(Some((Some(seconds), _, _, true))) = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            super::store::probe(cfg, &path),
        )
        .await
        else {
            continue;
        };
        result.push(VideoAsset {
            id,
            name: name.to_owned(),
            path: super::store::display_path(&path),
            kind: AssetKind::Audio,
            duration: Some(seconds),
            has_audio: true,
            size: path.metadata().map_or(0, |m| m.len()),
            modified: job.updated_at.clone(),
            width: None,
            height: None,
            digest: None,
            duplicate_of: None,
            media_attached: false,
            source: "本地已保存成片音轨".into(),
            source_url: None,
            license: Some("预览使用，发布前核对平台授权".into()),
            attribution: info["bgm_author"].as_str().map(str::to_owned),
        });
        if result.len() == 12 {
            break;
        }
    }
    result
}

fn normalized(s: &str) -> String {
    s.chars()
        .filter(|c| c.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

// Names are hints only. The platform supplies popularity order, never audio.
fn theme_score(style: EditStyle, topic: &str, name: &str) -> i32 {
    let cues: &[&str] = if style == EditStyle::Moments {
        &[
            "日常", "瞬间", "日记", "夏", "青春", "微风", "明媚", "节奏", "轻快", "分享", "阳光",
            "回忆", "清晨", "晚风", "漫步",
        ]
    } else {
        &[
            "天空", "远方", "起风", "日落", "山", "海", "云", "星", "光", "钢琴", "梦境", "氛围",
            "自由", "温暖", "留白", "旷野",
        ]
    };
    let mut score = 0;
    for cue in cues {
        if name.contains(cue) {
            score += if topic.contains(cue) { 5 } else { 2 };
        }
    }
    // Reject seasonal or spoken clips unless the subject calls for them.
    for word in ["圣诞", "新年", "语录", "铃声", "儿歌", "童谣"] {
        if word == "圣诞" && style == EditStyle::Vista && topic.contains("雪") {
            score += 3;
            continue;
        }
        if name.contains(word) && !topic.contains(word) {
            score -= 8;
        }
    }
    if style == EditStyle::Vista
        && name
            .to_ascii_lowercase()
            .split(|c: char| !c.is_alphabetic())
            .any(|s| matches!(s, "sun" | "sky" | "mountain" | "ocean" | "clouds"))
    {
        score += 3;
    }
    if ["悬疑", "搞笑", "滑稽", "派对", "趣味", "幽默"]
        .iter()
        .any(|v| name.contains(v))
    {
        score -= 8;
    }
    score
}

fn matches_title(file: &str, title: &str) -> bool {
    let stem = std::path::Path::new(file)
        .file_stem()
        .and_then(|v| v.to_str())
        .unwrap_or(file);
    let title = normalized(title);
    !title.is_empty()
        && (normalized(stem) == title || stem.split(" - ").any(|s| normalized(s) == title))
}

// Find a continuous passage whose transients fit the intended cut spacing.
// Ignore long quiet introductions. Penalize constant loudness and dead air.
fn passage(energy: &[f64], length: usize, style: EditStyle) -> (usize, f64) {
    let peak = energy.iter().copied().fold(0.0, f64::max);
    if peak <= 0. || energy.len() < length || length < 20 {
        return (0, 0.);
    }
    let mut best = (0, f64::NEG_INFINITY);
    let step = if style == EditStyle::Moments { 16 } else { 28 };
    for (start, w) in energy.windows(length).enumerate() {
        let avg = w.iter().sum::<f64>() / length as f64;
        if avg < peak * 0.08 {
            continue;
        }
        let mut total = 0.;
        let mut n = 0;
        for i in (40..length.saturating_sub(10)).step_by(step) {
            let strength = w[i - 4..(i + 4).min(length)]
                .windows(2)
                .map(|v| (v[1] - v[0]) / avg)
                .fold(0., f64::max);
            total += strength.min(1.8) * if i == 40 { 2. } else { 1. };
            n += 1;
        }
        let silent = w
            .chunks(10)
            .filter(|chunk| chunk.iter().all(|v| *v < peak * 0.05))
            .count();
        let score = total / n.max(1) as f64 + 0.4 * avg / peak - silent as f64 * 0.25;
        if score > best.1 {
            best = (start, score);
        }
    }
    if best.1.is_finite() {
        best
    } else {
        (0, 0.)
    }
}

pub async fn choose(
    cfg: &VideoConfig,
    assets: &[VideoAsset],
    chart: &[String],
) -> Option<Selection> {
    let auto = cfg.auto_bgm && cfg.edit_style.montage();
    let mut ranked: Vec<&str> = chart
        .iter()
        .map(String::as_str)
        .filter(|s| !s.trim().is_empty())
        .collect();
    ranked.sort_by_cached_key(|name| {
        std::cmp::Reverse(theme_score(cfg.edit_style, &cfg.topic, name))
    });
    let hint = cfg.douyin_bgm.trim();
    let original = matches!(
        hint.to_lowercase().as_str(),
        "原声" | "保留原声" | "原始音轨" | "无" | "keep" | "none" | "off" | "original"
    );
    if !hint.is_empty() {
        ranked = if original { vec![] } else { vec![hint] };
    }
    let mut pool: Vec<_> = assets
        .iter()
        .filter(|a| {
            a.kind == AssetKind::Audio
                && !cfg.catalog.get(&a.id).is_some_and(|e| e.removed)
                && (Some(&a.id) == cfg.bgm_asset_id.as_ref()
                    || (auto && a.duration.unwrap_or(0.) >= cfg.duration_seconds as f64))
        })
        .map(|a| {
            let hit = ranked.iter().position(|name| matches_title(&a.name, name));
            let score = theme_score(cfg.edit_style, &cfg.topic, &a.name)
                + hit.map_or(0, |i| 100 - i.min(40) as i32)
                + if a.id == "builtin-valley-v1" { -6 } else { 0 };
            (score, hit, a)
        })
        .collect();
    pool.sort_by_key(|(score, _, _)| std::cmp::Reverse(*score));
    let target = cfg.duration_seconds as usize * 20;
    let mut best = None;
    let mut high = f64::NEG_INFINITY;
    for (fit, hit, asset) in pool.into_iter().take(6) {
        let seconds = cfg.duration_seconds as f64 + if auto { 90. } else { 0. };
        let Ok(mut energy) = music_energy(cfg, &asset.path, seconds).await else {
            continue;
        };
        let (start, rhythm) = if auto {
            passage(&energy, target, cfg.edit_style)
        } else {
            (0, 0.)
        };
        let score = fit as f64
            + rhythm
                * if cfg.edit_style == EditStyle::Moments {
                    5.
                } else {
                    1.5
                };
        if score <= high {
            continue;
        }
        high = score;
        energy = energy.into_iter().skip(start).take(target).collect();
        let offset = start as f64 / 20.;
        let platform = if auto && !original {
            ranked.get(hit.unwrap_or(0)).map(|s| s.to_string())
        } else {
            None
        };
        let source = if asset.id.starts_with("job-audio-") {
            "热门榜 · 已保存作品音轨（发布前核对授权）"
        } else if !auto {
            "固定配乐"
        } else if hit.is_some() {
            if hint.is_empty() {
                "热门榜同名本地曲"
            } else {
                "指定曲名匹配本地库"
            }
        } else {
            "本地节奏匹配"
        };
        let mut reason = format!(
            "{source} · {} · 从 {offset:.2} 秒起连续播放，片尾淡出",
            asset.name
        );
        if auto && !original && hit.is_none() {
            if let Some(name) = &platform {
                reason.push_str(&format!(
                    "。抖音候选《{name}》未在本地匹配，预览使用上述配乐"
                ));
            } else {
                reason.push_str("。未取得实时榜单，上传时再按画面主题选热门曲");
            }
        }
        best = Some(Selection {
            id: asset.id.clone(),
            start: offset,
            energy,
            reason,
            platform,
        });
    }
    best
}

// Compare log spectra every 10 ms. A piano or consonant can start while
// overall loudness is falling. Sample every fourth bin to bound the cost.
pub(super) fn attacks(pcm: &[u8]) -> Vec<(i32, f64)> {
    use std::f32::consts::TAU;
    const N: usize = 640;
    let samples: Vec<_> = pcm
        .chunks_exact(2)
        .map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.)
        .collect();
    let basis: Vec<Vec<_>> = (1..N / 2)
        .step_by(4)
        .map(|bin| {
            (0..N)
                .map(|i| {
                    let w = 0.5 - 0.5 * (TAU * i as f32 / (N - 1) as f32).cos();
                    let (sin, cos) = (TAU * (i * bin) as f32 / N as f32).sin_cos();
                    (sin * w, cos * w)
                })
                .collect()
        })
        .collect();
    let mut previous = vec![0f32; basis.len()];
    let mut flux = vec![];
    for (index, block) in samples.windows(N).step_by(160).enumerate() {
        let mut change = 0.;
        for (old, bin) in previous.iter_mut().zip(&basis) {
            let (mut x, mut y) = (0., 0.);
            for (&v, &(s, c)) in block.iter().zip(bin) {
                x += v * s;
                y += v * c;
            }
            let level = (5.0 * x.hypot(y)).ln_1p();
            change += (level - *old).max(0.);
            *old = level;
        }
        if index != 0 {
            flux.push(change as f64);
        }
    }
    let mean = flux.iter().sum::<f64>() / flux.len().max(1) as f64;
    if mean < 1e-6 {
        return vec![];
    }
    let mut peaks = vec![];
    for (i, &value) in flux.iter().enumerate() {
        if value >= 1.6 * mean
            && flux[i.saturating_sub(9)..(i + 10).min(flux.len())]
                .iter()
                .all(|x| *x <= value)
        {
            peaks.push((
                ((i as f64 + 1.5) * 0.3).round() as i32,
                (value / mean).min(3.),
            ));
        }
    }
    peaks
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn onset_time_is_in_video_frames() {
        let mut pcm = vec![0; 64000];
        assert!(attacks(&pcm[..3200]).is_empty());
        pcm[32000..32002].copy_from_slice(&i16::MAX.to_le_bytes());
        assert!(attacks(&pcm)
            .iter()
            .any(|(frame, _)| (29..=31).contains(frame)));
    }
    #[test]
    fn distinguish_landscape_and_daily_topics() {
        let score = |style, name| theme_score(style, "旅行", name);
        assert!(score(EditStyle::Vista, "Clouds") > score(EditStyle::Vista, "圣诞星"));
        assert!(score(EditStyle::Moments, "明媚夏日") > score(EditStyle::Moments, "云海"));
        assert!(score(EditStyle::Vista, "天空") > score(EditStyle::Vista, "天空语录"));
    }
    #[test]
    fn avoid_silent_intro_and_match_whole_titles() {
        let mut e = vec![0.; 800];
        e[400..].fill(50.);
        for i in (424..800).step_by(16) {
            e[i] = 150.;
        }
        let (start, _) = passage(&e, 260, EditStyle::Moments);
        assert!((390..=540).contains(&start));
        assert!(matches_title("日常 - Blue Sky.mp3", "blue sky"));
        assert!(!matches_title("天空之外.mp3", "天空"));
        assert_eq!(passage(&[0.; 300], 260, EditStyle::Moments).0, 0);
    }
}
