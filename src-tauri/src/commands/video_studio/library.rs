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
        "海边", "海岸", "沙滩", "海浪", "海岛", "大海", "海滩", "海面", "海湾", "海水", "峡湾", "浪花", "浅海", "ocean", "beach",
    ],
    &["日落", "落日", "夕阳", "晚霞", "黄昏", "暮色", "sunset"],
    &["晨光", "日出", "清晨", "朝霞", "黎明", "sunrise"],
    &[
        "山峰", "雪山", "峡谷", "山脉", "山川", "山顶", "高山", "山谷", "火山", "冰川", "山脊", "mountain",
    ],
    &["湖泊", "湖面", "湖畔", "河流", "瀑布", "溪流", "倒影", "盐沼", "湖水", "湖边", "水面", "水花", "lake"],
    &["天空", "云海", "云层", "蓝天", "星空", "滑翔", "山云", "彩云", "云雾", "sky"],
    &["森林", "树林", "草原", "草地", "树木", "林间", "草坡", "花田", "草尖", "绿叶", "松林", "麦田", "麦穗", "红叶", "花瓣", "forest"],
    &[
        "城市", "街道", "街头", "建筑", "古镇", "古城", "人文", "列车", "火车", "小镇", "车窗", "街景", "车流", "city",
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
pub fn valid_cue(a: &VideoAsset, cue: &VisualCue) -> bool {
    a.kind == AssetKind::Video && !a.modified.is_empty() && a.modified == cue.modified
        && cue.at.is_finite() && cue.at >= 0. && cue.at < a.duration.unwrap_or_default()
        && cue.focus_x.is_none_or(|x| (0.0..=1.0).contains(&x))
}

pub fn cue<'a>(a: &VideoAsset, cfg: &'a VideoConfig) -> Option<&'a VisualCue> {
    cfg.catalog.get(&a.id)?.cue.as_ref().filter(|c| valid_cue(a, c))
}

pub fn affinity(a: &VideoAsset, cfg: &VideoConfig, topic: &str) -> (u8, u16) {
    shot_affinity(a, cfg, topic, cue(a, cfg))
}

pub fn shot_affinity(a: &VideoAsset, cfg: &VideoConfig, topic: &str, marker: Option<&VisualCue>) -> (u8, u16) {
    let entry = cfg.catalog.get(&a.id);
    let meta = format!(
        "{} {} {} {} {}",
        a.name,
        a.path,
        entry.map_or("", |e| e.group.as_str()),
        entry.map_or("", |e| e.alias.as_str()),
        marker.map_or("", |c| c.label.as_str())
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
    // A folder of traffic B-roll is weak evidence for a travel story. Keep
    // it available when the user asks for a city edit or selects it by hand.
    let incidental = marker.is_none() && meta.contains("车流")
        && ["旅行", "风景", "天空", "自然"].iter().any(|word| topic.contains(word))
        && !["车流", "公路", "城市", "交通", "街景", "都市", "通勤", "夜景"]
            .iter().any(|word| topic.contains(word));
    let fit = if conflict {
        0
    } else if incidental {
        1
    } else if exact || common > 0 {
        4 + common
    } else if intent & scene != 0 {
        3
    } else {
        2
    };
    // A marked shot may show a different subject from the rest of a compilation.
    let specific = marker.map_or(0, |m| scenes(&m.label.to_lowercase()) & 0xff);
    (fit, if specific == 0 { scene } else { specific })
}

// Only the reviewed scene can establish these links. Folder names often
// describe an entire compilation rather than the particular shot in use.
pub(super) fn subject_groups(label: &str) -> u8 {
    let groups: &[&[&str]] = &[
        &["船", "舟", "划艇", "划桨", "帆影", "码头"],
        &["岩洞", "洞口", "山洞", "洞穴", "石拱门"],
        &["小猪", "小狗", "小猫", "小鹿", "海豹", "山羊", "白鹿", "小羊"],
        &["海浪", "浪花", "冲浪", "海水", "浅海", "水花", "海面", "浪尖"],
        &["火山", "岩浆", "火焰", "火苗", "火光"],
        &["手心", "指尖", "指缝", "麦穗", "麦田", "草尖", "花瓣"],
        &["脚尖", "脚步", "走过", "踏过", "背影", "走向"],
        &["天鹅", "飞鸟", "海鸥", "蜂鸟", "白鹭", "鸟群"],
    ];
    groups.iter().enumerate().fold(0, |mask, (i, words)| {
        if words.iter().any(|word| label.contains(word)) { mask | (1 << i) } else { mask }
    })
}

pub fn subject(a: &VideoAsset, cfg: &VideoConfig) -> bool {
    if cue(a, cfg).is_some_and(|c| c.action) { return true; }
    let e = cfg.catalog.get(&a.id);
    let label = format!("{} {} {} {} {}", a.name,
        Path::new(&a.path).parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy(),
        e.map_or("", |v| v.alias.as_str()), e.map_or("", |v| v.group.as_str()),
        cue(a, cfg).map_or("", |c| c.label.as_str()));
    ["人物","行人","背影","徒步","漫步","骑马","女孩","奔跑","脚步","列车","火车","机车","车窗","飞鸟","海鸥","船","滑翔","飞机","热气球","冲浪","小狗",
     "滑沙","皮划艇","秋千","脚尖","指尖","推门","小鹿","山羊","马群","海豹","蜂鸟","骑行","滑板","挥手","挥杆","划桨","步行","海豚","鲨鱼",
     "天鹅","白鹿","白马","小猪"]
        .iter().any(|word| label.contains(word))
}

// A manual declaration applies to this file version only.
pub fn filmed(cfg: &VideoConfig, asset: &VideoAsset) -> bool {
    !asset.modified.is_empty() && cfg.catalog.get(&asset.id)
        .is_some_and(|e| !e.removed && e.filmed == asset.modified)
}

pub fn filter_sources(cfg: &VideoConfig, assets: &mut Vec<VideoAsset>) {
    if cfg.own_footage_only {
        assets.retain(|a| a.kind == AssetKind::Audio || filmed(cfg, a));
    }
}

pub fn rank(visuals: &mut Vec<VideoAsset>, jobs: &[VideoJob], cfg: &VideoConfig, automatic: bool) {
    let counts = usage(jobs);
    let mut seen = HashSet::new();
    visuals.sort_by_key(|a| (automatic && !filmed(cfg, a), a.duplicate_of.is_some()));
    visuals.retain(|a| a.digest.as_ref().is_none_or(|d| seen.insert(d.clone())));
    let relevance: HashMap<_, _> = visuals
        .iter()
        .map(|a| (a.id.clone(), affinity(a, cfg, &cfg.topic).0))
        .collect();
    visuals.sort_by_key(|a| {
        let history = counts.get(&a.id).copied().unwrap_or_default();
        (
            relevance[&a.id] == 0,
            automatic && !filmed(cfg, a),
            automatic && relevance[&a.id] == 1,
            history,
            automatic && cue(a, cfg).is_none(),
            std::cmp::Reverse(relevance[&a.id]),
            a.kind == AssetKind::Image,
            a.height < a.width,
            a.height.unwrap_or_default() < 1080,
            std::cmp::Reverse(a.modified.clone()),
        )
    });
    if automatic && visuals.len() > 36 {
        use std::hash::{Hash, Hasher};
        let seed = jobs.iter().find(|j| j.status == "ready").map(|j| &j.id);
        for tier in visuals.chunk_by_mut(|a, b| {
            filmed(cfg, a) == filmed(cfg, b)
                && cue(a, cfg).is_some() == cue(b, cfg).is_some()
                && a.kind == b.kind
                && relevance[&a.id] == relevance[&b.id]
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
                    && (!filmed(cfg, &visuals[pos]) || filmed(cfg, &visuals[i]))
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
    if automatic && (cfg.edit_style.montage() || cfg.edit_style == EditStyle::Balanced) {
        // Reserve a share of the analysis budget for moving subjects. Even a
        // precise topic can otherwise fill all 36 places with similar scenery.
        let mut active = Vec::new();
        let mut views = Vec::new();
        for asset in visuals.drain(..) {
            let pool = if subject(&asset, cfg) { &mut active } else { &mut views };
            pool.push(asset);
        }
        for pool in [&mut views, &mut active] {
            pool.sort_by_cached_key(|a| (
                relevance[&a.id] == 0,
                !filmed(cfg, a),
                relevance[&a.id] == 1,
                counts.get(&a.id).copied().unwrap_or_default(),
                a.kind != AssetKind::Video,
                a.width.unwrap_or_default().min(a.height.unwrap_or_default()) < 720,
                a.height < a.width,
                !cue(a, cfg).is_some_and(|c| c.action),
                cue(a, cfg).is_none(),
                std::cmp::Reverse(relevance[&a.id]),
            ));
        }
        let mut active = active.into_iter();
        let mut views = views.into_iter();
        let every = match cfg.edit_style {
            EditStyle::Moments => 2,
            EditStyle::Vista => 4,
            _ => 3,
        };
        loop {
            let next = if visuals.len() % every == 0 {
                active.next().or_else(|| views.next())
            } else {
                views.next().or_else(|| active.next())
            };
            let Some(asset) = next else { break };
            visuals.push(asset);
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

pub async fn thumbnail(app: &tauri::AppHandle, id: &str, at: Option<f64>) -> Result<String, String> {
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
        let duration = a.duration.unwrap_or_default();
        if at.is_some_and(|t| !t.is_finite() || t < 0. || t >= duration) {
            return Err("请在视频时长内选择预览时间".into());
        }
        let time = at.unwrap_or_else(|| (duration * 0.33).min(5.));
        cmd.arg("-ss").arg(time.to_string());
    }
    let out = tokio::time::timeout(
        Duration::from_secs(12),
        cmd.arg("-i")
            .arg(path)
            .args([
                "-frames:v",
                "1",
                "-vf",
                if at.is_some() { "scale=640:420:force_original_aspect_ratio=decrease" }
                else { "scale=240:240:force_original_aspect_ratio=decrease" },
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
    fn only_the_current_version_can_supply_a_visual_cue() {
        let mut a = sample("v01");
        a.modified = "version1".into();
        let mut cfg = VideoConfig::default();
        let marker = VisualCue {
            modified: a.modified.clone(), at: 0., label: "指尖拨开绿叶｜瀑布".into(), action: true, focus_x: None,
        };
        cfg.catalog.entry(a.id.clone()).or_default().cue = Some(marker.clone());
        assert!(subject(&a, &cfg));
        assert_eq!(cue(&a, &cfg).unwrap().at, 0.);
        assert_ne!(affinity(&a, &cfg, "瀑布").1 & 16, 0);
        assert_eq!(shot_affinity(&a, &cfg, "瀑布", None).1, 0);
        for at in [-0.01, 5., f64::NAN, f64::INFINITY] {
            assert!(!valid_cue(&a, &VisualCue { at, ..marker.clone() }));
        }
        for x in [-0.01, 1.1, f64::NAN, f64::INFINITY] {
            assert!(!valid_cue(&a, &VisualCue { focus_x: Some(x), ..marker.clone() }));
        }
        let legacy = serde_json::to_value(&marker).unwrap();
        assert!(legacy.get("focusX").is_none());
        assert!(serde_json::from_value::<VisualCue>(legacy).unwrap().focus_x.is_none());
        let shifted = VisualCue { focus_x: Some(0.41), ..marker.clone() };
        assert_eq!(serde_json::to_value(shifted).unwrap()["focusX"], 0.41);
        a.modified = "version2".into();
        assert!(!subject(&a, &cfg));
        assert!(cue(&a, &cfg).is_none());
        assert!(!filmed(&cfg, &a));
        a.modified = marker.modified.clone();
        a.kind = AssetKind::Image;
        assert!(!valid_cue(&a, &marker));
    }

    #[test]
    fn traffic_folder_does_not_fill_the_action_quota_for_landscapes() {
        let cfg = VideoConfig::default();
        let car = sample("自然风景/车流/004.mp4");
        assert!(!subject(&car, &cfg));
        assert_eq!(affinity(&car, &cfg, &cfg.topic).0, 1);
        assert!(affinity(&car, &cfg, "城市车流").0 >= 4);
        let mut assets: Vec<_> = (0..60).map(|i| sample(&format!("风景/车流/{i}.mp4"))).collect();
        assets.extend((0..40).map(|i| sample(&format!("草地与湖面{i}"))));
        rank(&mut assets, &[], &cfg, true);
        assert!(assets[..36].iter().all(|a| !a.path.contains("车流")));
    }
    #[test]
    fn portrait_montage_keeps_room_for_people_and_views() {
        let mut assets: Vec<_> = (0..55).map(|i| sample(&format!("雪山{i}"))).collect();
        assets.extend((0..15).map(|i| sample(&format!("列车{i}"))));
        let cfg = VideoConfig { edit_style: EditStyle::Vista, topic: "雪山".into(), ..Default::default() };
        rank(&mut assets, &[], &cfg, true);
        assert_eq!(assets[..36].iter().filter(|a| subject(a,&cfg)).count(),9);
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

    #[test]
    fn only_confirmed_file_versions_and_music_pass() {
        let mut cfg = VideoConfig { own_footage_only: true, ..Default::default() };
        let mut video = sample("v");
        video.modified = "today".into();
        cfg.catalog.entry("v".into()).or_default().filmed = "today".into();
        let mut music = sample("m");
        music.kind = AssetKind::Audio;
        let mut assets = vec![video, sample("other"), music];
        filter_sources(&cfg, &mut assets);
        assert_eq!(assets.len(), 2);
        assets[0].modified = "tomorrow".into();
        filter_sources(&cfg, &mut assets);
        assert_eq!(assets[0].id, "m");
        assert_eq!(assets.len(), 1);
    }

}
