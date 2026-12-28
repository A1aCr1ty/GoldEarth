use super::{model::*, store};
use base64::Engine;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    time::Duration,
};

pub fn digest(path: &Path) -> Option<String> {
    let mut input = std::fs::File::open(path).ok()?;
    let mut hash = Sha256::new();
    std::io::copy(&mut input, &mut hash).ok()?;
    Some(format!("{:x}", hash.finalize()))
}
pub fn mark_duplicate(a: &mut VideoAsset, seen: &mut HashMap<String, String>) {
    if let Some(hash) = &a.digest {
        let original = seen.entry(hash.clone()).or_insert_with(|| a.id.clone());
        a.duplicate_of = (original != &a.id).then(|| original.clone());
    }
}

// Newest first. The most recent five works get decreasing cooldown priority.
#[derive(Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct Usage {
    cooldown: usize,
    pub count: usize,
    last: i64,
}

pub fn usage(jobs: &[VideoJob]) -> HashMap<String, Usage> {
    let mut map: HashMap<String, Usage> = HashMap::new();
    for (age, j) in jobs.iter().filter(|j| j.status == "ready").enumerate() {
        let Some(plan) = &j.plan else { continue };
        let date = chrono::DateTime::parse_from_rfc3339(&j.created_at)
            .map(|t| t.timestamp())
            .unwrap_or(0);
        let mut used = HashSet::new();
        for id in plan.clips.iter().flat_map(|clip| {
            std::iter::once(&clip.asset_id).chain(j.h3_sources.get(&clip.asset_id))
        }) {
            if used.insert(id) {
                let stat = map.entry(id.clone()).or_default();
                stat.cooldown = stat.cooldown.max(5usize.saturating_sub(age));
                stat.count += 1;
                stat.last = stat.last.max(date);
            }
        }
    }
    map
}
// Metadata narrows the 36-shot analysis window. Unknown files remain eligible.
const SCENES: &[&[&str]] = &[
    &[
        "海边", "海岸", "沙滩", "海浪", "海岛", "大海", "海滩", "海面", "海湾", "ocean", "beach",
    ],
    &["日落", "落日", "夕阳", "晚霞", "黄昏", "暮色", "sunset"],
    &["晨光", "日出", "清晨", "朝霞", "黎明", "sunrise"],
    &[
        "山峰", "雪山", "峡谷", "山脉", "山川", "山顶", "高山", "mountain",
    ],
    &["湖泊", "湖面", "湖畔", "河流", "瀑布", "溪流", "lake"],
    &["天空", "云海", "云层", "蓝天", "星空", "sky"],
    &["森林", "树林", "草原", "草地", "树木", "林间", "forest"],
    &[
        "城市", "街道", "街头", "建筑", "古镇", "古城", "人文", "city",
    ],
    &[
        "旅行",
        "风景",
        "旅游",
        "旅途",
        "风光",
        "景色",
        "航拍",
        "自然",
        "landscape",
    ],
    &[
        "游戏",
        "动漫",
        "二次元",
        "英雄联盟",
        "lol壁纸",
        "原神",
        "源计划",
        "光明哨兵",
        "破败军团",
    ],
];
fn scenes(text: &str) -> u16 {
    SCENES.iter().enumerate().fold(0, |mask, (i, words)| {
        if words.iter().any(|word| text.contains(word)) {
            mask | (1 << i)
        } else {
            mask
        }
    })
}
pub fn affinity(a: &VideoAsset, cfg: &VideoConfig, topic: &str) -> (u8, u16) {
    let entry = cfg.catalog.get(&a.id);
    let meta = format!(
        "{} {} {} {}",
        a.name,
        a.path,
        entry.map_or("", |e| e.group.as_str()),
        entry.map_or("", |e| e.alias.as_str())
    )
    .to_lowercase();
    let topic = topic.to_lowercase();
    let intent = scenes(&topic);
    let scene = scenes(&meta);
    let exact = topic
        .split(|c: char| !c.is_alphanumeric())
        .any(|t| t.chars().count() >= 2 && meta.contains(t));
    let common = (intent & scene & 0xff).count_ones() as u8;
    let conflict = intent & 511 != 0 && intent & 512 == 0 && scene & 512 != 0;
    let fit = if conflict {
        0
    } else if exact || common > 0 {
        4 + common
    } else if intent & scene != 0 {
        3
    } else {
        2
    };
    (fit, scene)
}

pub fn rank(visuals: &mut Vec<VideoAsset>, jobs: &[VideoJob], cfg: &VideoConfig, automatic: bool) {
    let counts = usage(jobs);
    let mut seen = HashSet::new();
    visuals.sort_by_key(|a| a.duplicate_of.is_some());
    visuals.retain(|a| a.digest.as_ref().is_none_or(|d| seen.insert(d.clone())));
    let relevance: HashMap<_, _> = visuals
        .iter()
        .map(|a| (a.id.clone(), affinity(a, cfg, &cfg.topic).0))
        .collect();
    visuals.sort_by_key(|a| {
        let history = counts.get(&a.id).copied().unwrap_or_default();
        (
            relevance[&a.id] == 0,
            history,
            std::cmp::Reverse(relevance[&a.id]),
            a.kind != AssetKind::Image,
            a.height < a.width,
            a.height.unwrap_or_default() < 1080,
            std::cmp::Reverse(a.modified.clone()),
        )
    });
    if automatic && visuals.len() > 36 {
        use std::hash::{Hash, Hasher};
        let seed = jobs.iter().find(|j| j.status == "ready").map(|j| &j.id);
        for tier in visuals.chunk_by_mut(|a, b| {
            relevance[&a.id] == relevance[&b.id]
                && counts.get(&a.id) == counts.get(&b.id)
                && (a.height < a.width) == (b.height < b.width)
                && (a.height >= Some(1080)) == (b.height >= Some(1080))
        }) {
            tier.sort_by_cached_key(|a| {
                let mut hash = std::collections::hash_map::DefaultHasher::new();
                (seed, &a.id).hash(&mut hash);
                hash.finish()
            });
        }
        if cfg.auto_select_assets && visuals[..36].iter().all(|a| a.kind == AssetKind::Image) {
            let mut pos = 24;
            for i in 36..visuals.len() {
                if visuals[i].kind == AssetKind::Video
                    && relevance[&visuals[i].id] >= relevance[&visuals[pos].id]
                    && !counts.contains_key(&visuals[i].id)
                {
                    visuals.swap(i, pos);
                    pos += 1;
                    if pos == 36 {
                        break;
                    }
                }
            }
        }
    }
    if automatic && cfg.auto_manage_assets {
        visuals.truncate(cfg.asset_pool_target as usize);
    }
}

pub(super) fn visual_source(
    app: &tauri::AppHandle,
    cfg: &VideoConfig,
    id: &str,
) -> Result<(VideoAsset, std::path::PathBuf), String> {
    let a = store::cached_assets(app)
        .into_iter()
        .find(|a| a.id == id && a.kind != AssetKind::Audio)
        .ok_or("素材已失效")?;
    let root = Path::new(&cfg.source_dir)
        .canonicalize()
        .map_err(|_| "目录不可用")?;
    let path = Path::new(&a.path)
        .canonicalize()
        .map_err(|_| "文件不可用")?;
    if cfg.source_dir.is_empty() || !path.starts_with(root) || !path.is_file() {
        return Err("文件不在素材目录".into());
    }
    Ok((a, path))
}

pub async fn thumbnail(app: &tauri::AppHandle, id: &str) -> Result<String, String> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let _permit = SLOTS.acquire().await.map_err(|_| "预览已关闭")?;
    let cfg = store::config(app);
    let (a, path) = visual_source(app, &cfg, id)?;
    let mut cmd = tokio::process::Command::new(store::tool_path(&cfg.ffmpeg_path, "ffmpeg"));
    cmd.kill_on_drop(true).args([
        "-nostdin",
        "-v",
        "error",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file,pipe",
    ]);
    if a.kind == AssetKind::Video {
        cmd.arg("-ss")
            .arg((a.duration.unwrap_or_default() * 0.33).min(5.).to_string());
    }
    let out = tokio::time::timeout(
        Duration::from_secs(12),
        cmd.arg("-i")
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                "scale=240:240:force_original_aspect_ratio=decrease",
                "-c:v",
                "mjpeg",
                "-q:v",
                "5",
                "-f",
                "image2pipe",
                "pipe:1",
            ])
            .output(),
    )
    .await
    .map_err(|_| "预览超时")?
    .map_err(|_| "预览失败")?;
    if !out.status.success() || out.stdout.is_empty() {
        return Err("无法读取预览".into());
    }
    Ok(format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(out.stdout)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(id: &str) -> VideoAsset {
        VideoAsset {
            id: id.into(),
            name: id.into(),
            path: id.into(),
            kind: AssetKind::Video,
            size: 4,
            modified: String::new(),
            duration: Some(5.),
            width: Some(720),
            height: Some(1280),
            has_audio: false,
            media_attached: false,
            source: String::new(),
            source_url: None,
            license: None,
            attribution: None,
            digest: None,
            duplicate_of: None,
        }
    }
    #[test]
    fn verifies_equal_sizes_before_excluding_copies() {
        let path = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let mut seen = HashMap::new();
        let mut assets = Vec::new();
        for (id, content) in [("a", "lake"), ("b", "lake"), ("c", "wave")] {
            std::fs::write(&path, content).unwrap();
            let mut a = sample(id);
            a.digest = digest(&path);
            mark_duplicate(&mut a, &mut seen);
            assets.push(a);
        }
        std::fs::remove_file(path).unwrap();
        assert_eq!(assets[1].duplicate_of.as_deref(), Some("a"));
        assert_eq!(assets[2].duplicate_of, None);
        rank(&mut assets, &[], &VideoConfig::default(), true);
        assert_eq!(assets.len(), 2);
    }

    #[test]
    fn unused_first_and_manual_selection_not_truncated() {
        let mut job = VideoJob::new(None);
        job.status = "ready".into();
        job.plan = Some(VideoPlan {
            clips: vec![
                VideoClip {
                    asset_id: "0".into(),
                    ..Default::default()
                };
                3
            ],
            ..Default::default()
        });
        let jobs = vec![job];
        assert_eq!(usage(&jobs)["0"].count, 1);
        let cfg = VideoConfig {
            auto_manage_assets: true,
            asset_pool_target: 50,
            ..Default::default()
        };
        let mut all: Vec<_> = (0..80).map(|i| sample(&i.to_string())).collect();
        rank(&mut all, &jobs, &cfg, false);
        assert_eq!(all.len(), 80);
        let mut restricted = vec![sample("0"), sample("1")];
        rank(
            &mut restricted,
            &jobs,
            &VideoConfig {
                quark_share: "enabled".into(),
                ..Default::default()
            },
            true,
        );
        assert_eq!(restricted.len(), 2);
        assert_eq!(restricted[1].id, "0");
        assert_eq!(restricted[0].id, "1");
        assert_eq!(all.last().unwrap().id, "0");
        rank(&mut all, &jobs, &cfg, true);
        assert_eq!(all.len(), 50);
        assert!(!all.iter().any(|a| a.id == "0"));
    }
}
