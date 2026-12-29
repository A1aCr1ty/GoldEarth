use super::model::{AssetKind, VideoAsset, VideoConfig, VideoJob};
use crate::AppState;
use md5::{Digest, Md5};
use once_cell::sync::Lazy;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{AppHandle, Manager};

static STORE_LOCK: Lazy<parking_lot::Mutex<()>> = Lazy::new(|| parking_lot::Mutex::new(()));
const MAX_ASSET_POOL_TARGET: usize = 500;

pub fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let root = app
        .try_state::<AppState>()
        .ok_or("应用存储尚未就绪")?
        .storage
        .root()
        .join("data/video-studio");
    fs::create_dir_all(&root).map_err(|e| format!("无法创建视频工作目录：{e}"))?;
    Ok(root)
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("config.json"))
}

fn jobs_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("jobs.json"))
}

fn sources_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("online-sources.json"))
}

fn assets_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("assets.json"))
}

pub fn cached_assets(app: &AppHandle) -> Vec<VideoAsset> {
    read_json(&assets_path(app).expect("video data directory"), Vec::new()).unwrap_or_default()
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path, default: T) -> Result<T, String> {
    if !path.exists() {
        return Ok(default);
    }
    let bytes = fs::read(path).map_err(|e| format!("读取 {} 失败：{e}", path.display()))?;
    serde_json::from_slice(&bytes).map_err(|e| format!("{} 内容损坏：{e}", path.display()))
}

pub fn write_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let temp = path.with_extension("tmp");
    fs::write(&temp, bytes).map_err(|e| format!("写入 {} 失败：{e}", temp.display()))?;
    if path.exists() {
        fs::remove_file(path).map_err(|e| format!("替换旧数据失败：{e}"))?;
    }
    fs::rename(&temp, path).map_err(|e| format!("保存 {} 失败：{e}", path.display()))
}

pub fn config(app: &AppHandle) -> VideoConfig {
    let mut config: VideoConfig = read_json(
        &config_path(app).expect("video data directory"),
        VideoConfig::default(),
    )
    .unwrap_or_default();
    super::publisher::hydrate_cli_config(app, &mut config);
    config.normalized()
}

pub fn save_config(app: &AppHandle, config: VideoConfig) -> Result<VideoConfig, String> {
    let mut config = config.normalized();
    super::publisher::hydrate_cli_config(app, &mut config);
    if config.mail_enabled && !super::delivery::valid(&config.mail_address) {
        return Err("请填写有效的 QQ、163 或 Gmail 邮箱地址".into());
    }
    if config.bgm_asset_id.as_deref() == Some("picked-audio") {
        let path = config
            .music_file
            .as_ref()
            .and_then(|s| Path::new(s).canonicalize().ok())
            .filter(|p| p.is_file() && kind_of(p) == Some(AssetKind::Audio))
            .ok_or("请选择可用的音频文件")?;
        let name = display_path(&path);
        config.bgm_asset_id = Some(asset_id(&name));
        config.music_file = Some(name);
    }
    write_json(&config_path(app)?, &config)?;
    Ok(config)
}

pub fn jobs(app: &AppHandle) -> Vec<VideoJob> {
    let mut jobs =
        read_json(&jobs_path(app).expect("video data directory"), Vec::new()).unwrap_or_default();
    jobs.sort_by(|a: &VideoJob, b: &VideoJob| b.created_at.cmp(&a.created_at));
    jobs
}

pub fn save_job(app: &AppHandle, job: &VideoJob) -> Result<(), String> {
    let _guard = STORE_LOCK.lock();
    let path = jobs_path(app)?;
    let mut all: Vec<VideoJob> = read_json(&path, Vec::new())?;
    if let Some(existing) = all.iter_mut().find(|item| item.id == job.id) {
        *existing = job.clone();
    } else {
        all.push(job.clone());
    }
    all.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let mut history = 0;
    all.retain(|j| {
        if matches!(
            j.mail_state.as_deref(),
            Some("pending" | "sending" | "failed")
        ) {
            return true;
        }
        history += 1;
        history <= 60
    });
    write_json(&path, &all)
}

pub fn remembered_sources(app: &AppHandle) -> Vec<VideoAsset> {
    read_json(
        &sources_path(app).expect("video data directory"),
        Vec::new(),
    )
    .unwrap_or_default()
}

pub fn remember_source(app: &AppHandle, asset: &VideoAsset) -> Result<(), String> {
    let path = sources_path(app)?;
    let mut all: Vec<VideoAsset> = read_json(&path, Vec::new())?;
    all.retain(|item| item.path != asset.path);
    all.push(asset.clone());
    write_json(&path, &all)
}

pub fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    #[cfg(target_os = "windows")]
    {
        if let Some(unc) = value.strip_prefix("\\\\?\\UNC\\") {
            return format!("\\\\{unc}");
        }
        return value.strip_prefix("\\\\?\\").unwrap_or(&value).to_string();
    }
    #[cfg(not(target_os = "windows"))]
    value.into_owned()
}

fn asset_id(path: &str) -> String {
    #[cfg(target_os = "windows")]
    let path = path.to_ascii_lowercase();
    format!("{:x}", Md5::digest(path.as_bytes()))
}

pub(super) fn kind_of(path: &Path) -> Option<AssetKind> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    match extension.as_str() {
        "mp4" | "mov" | "mkv" | "avi" | "webm" | "m4v" => Some(AssetKind::Video),
        "jpg" | "jpeg" | "png" | "webp" | "gif" => Some(AssetKind::Image),
        "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" | "opus" => Some(AssetKind::Audio),
        _ => None,
    }
}

fn collect(
    root: &Path,
    current: &Path,
    depth: usize,
    files: &mut Vec<PathBuf>,
) -> std::io::Result<()> {
    if depth > 5 {
        return Ok(());
    }
    for entry in fs::read_dir(current)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            collect(root, &path, depth + 1, files)?;
        } else if kind.is_file() && kind_of(&path).is_some() {
            files.push(path.strip_prefix(root).unwrap_or(&path).to_path_buf());
        }
    }
    Ok(())
}

pub fn tool_path(configured: &str, tool: &str) -> PathBuf {
    let configured = configured.trim();
    if configured.is_empty() {
        return PathBuf::from(tool);
    }
    let path = PathBuf::from(configured);
    if path.is_dir() {
        #[cfg(target_os = "windows")]
        return path.join(format!("{tool}.exe"));
        #[cfg(not(target_os = "windows"))]
        return path.join(tool);
    }
    if tool == "ffprobe" {
        let file = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("");
        if file.to_ascii_lowercase().starts_with("ffmpeg") {
            #[cfg(target_os = "windows")]
            return path.with_file_name("ffprobe.exe");
            #[cfg(not(target_os = "windows"))]
            return path.with_file_name("ffprobe");
        }
    }
    path
}

pub(super) async fn probe(
    config: &VideoConfig,
    path: &Path,
) -> Option<(Option<f64>, Option<u32>, Option<u32>, bool)> {
    let output = tokio::process::Command::new(tool_path(&config.ffmpeg_path, "ffprobe"))
        .args([
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height,duration",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
        ])
        .arg(path)
        .kill_on_drop(true)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let data: Value = serde_json::from_slice(&output.stdout).ok()?;
    let duration = data["format"]["duration"]
        .as_str()
        .and_then(|value| value.parse::<f64>().ok())
        .or_else(|| data["streams"][0]["duration"].as_str()?.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value > 0.0);
    let video = data["streams"]
        .as_array()?
        .iter()
        .find(|stream| stream["codec_type"] == "video");
    let width = video
        .and_then(|stream| stream["width"].as_u64())
        .map(|value| value as u32);
    let height = video
        .and_then(|stream| stream["height"].as_u64())
        .map(|value| value as u32);
    let has_audio = data["streams"]
        .as_array()?
        .iter()
        .any(|stream| stream["codec_type"] == "audio");
    Some((duration, width, height, has_audio))
}

static SYNC_STATUS: Lazy<parking_lot::Mutex<String>> =
    Lazy::new(|| parking_lot::Mutex::new("等待刷新".into()));
pub fn sync_status() -> String {
    SYNC_STATUS.lock().clone()
}
pub async fn scan(app: &AppHandle, config: &VideoConfig) -> Result<Vec<VideoAsset>, String> {
    let mut skipped = 0;
    let mut overflow = 0;
    let result = scan_inner(app, config, &mut skipped, &mut overflow).await;
    *SYNC_STATUS.lock() = match &result {
        Ok(items) => format!(
            "{} · 已索引 {} 项 · BGM {} 首 · {} 份重复 · {} 项待解析 · {} 项超出上限",
            chrono::Local::now().format("%H:%M:%S"),
            items.len(),
            items.iter().filter(|a| a.kind == AssetKind::Audio).count(),
            items.iter().filter(|a| a.duplicate_of.is_some()).count(),
            skipped,
            overflow
        ),
        Err(err) => format!("刷新失败，保留上次索引：{err}"),
    };
    result
}
async fn scan_inner(
    app: &AppHandle,
    config: &VideoConfig,
    skipped: &mut usize,
    overflow: &mut usize,
) -> Result<Vec<VideoAsset>, String> {
    static SCAN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = SCAN.lock().await;
    if config.source_dir.is_empty() {
        write_json(&assets_path(app)?, &Vec::<VideoAsset>::new())?;
        return Ok(Vec::new());
    }
    let assets = index_directory(
        config,
        cached_assets(app),
        remembered_sources(app),
        skipped,
        overflow,
    )
    .await?;
    if self::config(app).source_dir != config.source_dir {
        return Err("扫描期间素材目录已变更".into());
    }
    if serde_json::to_value(&assets).ok() != serde_json::to_value(cached_assets(app)).ok() {
        write_json(&assets_path(app)?, &assets)?;
    }
    Ok(assets)
}

async fn index_directory(
    config: &VideoConfig,
    cached: Vec<VideoAsset>,
    remembered: Vec<VideoAsset>,
    skipped: &mut usize,
    overflow: &mut usize,
) -> Result<Vec<VideoAsset>, String> {
    let root = PathBuf::from(&config.source_dir)
        .canonicalize()
        .map_err(|e| format!("无法访问夸克同步目录：{e}"))?;
    if !root.is_dir() {
        return Err("夸克素材位置必须是文件夹".into());
    }
    let cache: HashMap<_, _> = cached.into_iter().map(|a| (a.path.clone(), a)).collect();
    let mut relative = Vec::new();
    collect(&root, &root, 0, &mut relative)
        .map_err(|e| format!("目录读取不完整，保留上次索引：{e}"))?;
    relative.sort();
    let limit = MAX_ASSET_POOL_TARGET;
    relative.sort_by_cached_key(|p| {
        std::cmp::Reverse(fs::metadata(root.join(p)).and_then(|m| m.modified()).ok())
    });
    // A large 4K folder can push every portrait collection out of the index.
    // Keep recent files within each folder and retain indexed catalog entries.
    if config.edit_style.montage() && relative.len() > limit {
        spread_folders(&mut relative, &root, config);
    }
    if !config.auto_select_assets {
        relative.sort_by_cached_key(|p| !cache.contains_key(&display_path(&root.join(p))));
    }
    let sources: HashMap<String, VideoAsset> = remembered
        .into_iter()
        .map(|asset| (asset.path.clone(), asset))
        .collect();
    let mut assets = Vec::new();
    if let Some(music) = config
        .music_file
        .as_ref()
        .and_then(|p| Path::new(p).canonicalize().ok())
    {
        if music.is_file()
            && kind_of(&music) == Some(AssetKind::Audio)
            && !relative.iter().any(|p| root.join(p) == music)
        {
            relative.push(music);
        }
    }
    let mut sizes = HashMap::<u64, usize>::new();
    for rel in &relative {
        if let Ok(meta) = fs::metadata(root.join(rel)) {
            *sizes.entry(meta.len()).or_default() += 1;
        }
    }
    let mut seen = HashMap::new();
    let mut unique = 0;
    for relative in relative {
        let path = root.join(relative);
        let Ok(metadata) = fs::metadata(&path) else {
            *skipped += 1;
            continue;
        };
        let path_string = display_path(&path);
        let name = path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("素材")
            .to_string();
        let kind = kind_of(&path).expect("collected media kind");
        let modified = metadata
            .modified()
            .ok()
            .map(|time| chrono::DateTime::<chrono::Local>::from(time).to_rfc3339())
            .unwrap_or_default();
        if kind != AssetKind::Audio && unique >= limit {
            *overflow += 1;
            continue;
        }
        if metadata.len() == 0 {
            *skipped += 1;
            continue;
        }
        let mut asset = if let Some(old) = cache.get(&path_string).filter(|a| {
            !modified.is_empty()
                && a.modified == modified
                && a.size == metadata.len()
                && (a.width.is_some() || (a.has_audio && a.duration.is_some()))
        }) {
            old.clone()
        } else {
            let Ok(Some((duration, width, height, has_audio))) =
                tokio::time::timeout(std::time::Duration::from_secs(15), probe(config, &path))
                    .await
            else {
                *skipped += 1;
                continue;
            };
            let valid = match kind {
                AssetKind::Audio => has_audio && duration.is_some(),
                AssetKind::Video => {
                    width > Some(0) && height > Some(0) && duration.is_some_and(|d| d >= 0.4)
                }
                AssetKind::Image => width > Some(0) && height > Some(0),
            };
            if !valid
                || !fs::metadata(&path).is_ok_and(|m| {
                    m.len() == metadata.len() && m.modified().ok() == metadata.modified().ok()
                })
            {
                *skipped += 1;
                continue;
            }
            let remembered = sources.get(&path_string);
            let generated = name.starts_with("GoldEarth-H3-");
            VideoAsset {
                id: asset_id(&path_string),
                path: path_string.clone(),
                name,
                kind,
                size: metadata.len(),
                modified,
                duration,
                width,
                height,
                has_audio,
                media_attached: false,
                digest: None,
                duplicate_of: None,
                source: remembered
                    .map(|asset| asset.source.clone())
                    .unwrap_or_else(|| if generated { "本地 MiniMax H3" } else { "夸克同步目录" }.into()),
                source_url: remembered.and_then(|asset| asset.source_url.clone()),
                license: remembered.and_then(|asset| asset.license.clone()),
                attribution: remembered.and_then(|asset| asset.attribution.clone()),
            }
        };
        asset.duplicate_of = None;
        if asset.kind != AssetKind::Audio {
            if sizes.get(&asset.size).copied().unwrap_or(0) > 1 {
                if asset.digest.is_none() {
                    let input = path.clone();
                    asset.digest =
                        tokio::task::spawn_blocking(move || super::library::digest(&input))
                            .await
                            .ok()
                            .flatten();
                    if asset.digest.is_none()
                        || !fs::metadata(&path).is_ok_and(|m| {
                            m.len() == metadata.len()
                                && m.modified().ok() == metadata.modified().ok()
                        })
                    {
                        *skipped += 1;
                        continue;
                    }
                }
                super::library::mark_duplicate(&mut asset, &mut seen);
            }
            if asset.duplicate_of.is_none() {
                unique += 1;
            }
        }
        assets.push(asset);
    }
    assets.sort_by(|a, b| b.modified.cmp(&a.modified));
    Ok(assets)
}

pub async fn ffmpeg_version(config: &VideoConfig) -> Option<String> {
    let output = tokio::process::Command::new(tool_path(&config.ffmpeg_path, "ffmpeg"))
        .arg("-version")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()?
        .lines()
        .next()
        .map(|line| line.chars().take(120).collect())
}

#[test]
fn sync_index_follows_files_without_touching_originals() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    let original = root.join("sample.mp4");
    fs::write(&original, b"demo").unwrap();
    let mut files = vec![];
    collect(&root, &root, 0, &mut files).unwrap();
    assert_eq!(files, vec![PathBuf::from("sample.mp4")]);
    fs::rename(&original, root.join("sample.tmp")).unwrap();
    files.clear();
    collect(&root, &root, 0, &mut files).unwrap();
    assert!(files.is_empty());
    assert_eq!(fs::read(root.join("sample.tmp")).unwrap(), b"demo");
    fs::remove_file(root.join("sample.tmp")).unwrap();
    fs::remove_dir(&root).unwrap();
    assert!(collect(&root, &root, 0, &mut files).is_err());
}

#[test]
fn folder_spread_keeps_recent_order_without_starving_smaller_collections() {
    let mut files = ["a/new.mp4","a/old.mp4","b/sub/view.mp4","c/track.mp3"].map(PathBuf::from);
    spread_folders(&mut files,Path::new("."),&VideoConfig::default());
    assert_eq!(files,["c/track.mp3","a/new.mp4","b/sub/view.mp4","a/old.mp4"].map(PathBuf::from));
}

fn spread_folders(files: &mut [PathBuf], root: &Path, cfg: &VideoConfig) {
    let mut counts = HashMap::<PathBuf, usize>::new();
    let mut ranked = Vec::with_capacity(files.len());
    for path in files.iter_mut() {
        let p = std::mem::take(path);
        let priority = if kind_of(&p) == Some(AssetKind::Audio)
            || cfg.catalog.contains_key(&asset_id(&display_path(&root.join(&p))))
        {
            0
        } else {
            let parent = p.parent().unwrap_or(Path::new(""));
            let folder = parent.iter().next().map(PathBuf::from).unwrap_or_default();
            let n = counts.entry(folder).or_default();
            *n += 1;
            *n
        };
        ranked.push((priority, p));
    }
    ranked.sort_by_key(|item| item.0);
    for (slot, (_, p)) in files.iter_mut().zip(ranked) {
        *slot = p;
    }
}

pub fn ensure_music(
    dir: &Path,
    config: &mut VideoConfig,
    assets: &mut Vec<VideoAsset>,
) -> Result<(), String> {
    if assets
        .iter()
        .any(|a| a.kind == AssetKind::Audio && Some(&a.id) == config.bgm_asset_id.as_ref())
    {
        return Ok(());
    }
    if config
        .bgm_asset_id
        .as_deref()
        .is_some_and(|id| id != "builtin-valley-v1")
    {
        return Err("已选 BGM 不存在或无法解析，请刷新素材后重新选择音乐".into());
    }
    let bytes = include_bytes!("valley.mp3");
    let path = dir.join("builtin-valley-v1.mp3");
    if !path.exists() {
        fs::write(&path, bytes).map_err(|e| e.to_string())?;
    }
    let id = "builtin-valley-v1".to_owned();
    config.bgm_asset_id = Some(id.clone());
    assets.push(VideoAsset {
        id,
        path: display_path(&path),
        name: "山间微光（内置）".into(),
        kind: AssetKind::Audio,
        size: bytes.len() as u64,
        modified: String::new(),
        duration: Some(61.),
        width: None,
        height: None,
        has_audio: true,
        media_attached: false,
        digest: None,
        duplicate_of: None,
        source: "GoldEarth".into(),
        source_url: None,
        license: None,
        attribution: None,
    });
    Ok(())
}

pub fn removed_slots(app: &AppHandle) -> Vec<String> {
    data_dir(app)
        .and_then(|dir| read_json(&dir.join("removed-slots.json"), Vec::new()))
        .unwrap_or_default()
}

pub fn delete_records(app: &AppHandle, id: Option<String>) -> Result<(), String> {
    let _guard = STORE_LOCK.lock();
    let path = jobs_path(app)?;
    let mut list: Vec<VideoJob> = read_json(&path, Vec::new())?;
    let mut slots = removed_slots(app);
    list.retain(|job| {
        if id.as_ref().is_some_and(|v| *v != job.id) {
            return true;
        }
        if let Some(slot) = &job.slot_key {
            slots.push(slot.clone());
        }
        false
    });
    slots.sort();
    slots.dedup();
    write_json(&data_dir(app)?.join("removed-slots.json"), &slots)?;
    write_json(&path, &list)
}

// Only the disposable frame previews created by vision::direct, never source media or exported clips.
pub fn clean_previews(root: &Path) {
    let Ok(root) = root.canonicalize() else {
        return;
    };
    let Ok(entries) = fs::read_dir(&root) else {
        return;
    };
    for e in entries.flatten() {
        if uuid::Uuid::parse_str(&e.file_name().to_string_lossy()).is_err() {
            continue;
        }
        let dir = e.path().join("vision");
        if dir.canonicalize().ok().as_ref() != Some(&dir) {
            continue;
        }
        let Ok(files) = fs::read_dir(&dir) else {
            continue;
        };
        for item in files.flatten() {
            let name = item.file_name();
            let Some(i) = name
                .to_str()
                .and_then(|n| n.strip_prefix("shot-"))
                .and_then(|n| n.strip_suffix(".jpg"))
                .and_then(|n| n.parse::<usize>().ok())
            else {
                continue;
            };
            if i >= 20 || !item.file_type().is_ok_and(|t| t.is_file()) {
                continue;
            }
            if item
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d.as_secs() >= 86400)
            {
                if let Err(e) = fs::remove_file(item.path()) {
                    eprintln!("清理过期分析帧失败：{e}");
                }
            }
        }
    }
}

#[test]
fn cleanup_keeps_sources_and_recent_frames() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let job = dir.join(uuid::Uuid::new_v4().to_string());
    let vision = job.join("vision");
    fs::create_dir_all(&vision).unwrap();
    for name in ["shot-0.jpg", "shot-1.jpg", "original.jpg"] {
        let f = fs::File::create(vision.join(name)).unwrap();
        if name != "shot-1.jpg" {
            f.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(90000))
                .unwrap();
        }
    }
    clean_previews(&dir);
    assert!(!vision.join("shot-0.jpg").exists());
    for name in ["shot-1.jpg", "original.jpg"] {
        fs::remove_file(vision.join(name)).unwrap();
    }
    fs::remove_dir(vision).unwrap();
    fs::remove_dir(job).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[cfg(test)]
mod music_tests {
    use super::*;

    #[test]
    fn missing_music_does_not_silently_change_the_soundtrack() {
        let mut cfg = VideoConfig {
            bgm_asset_id: Some("missing".into()),
            ..Default::default()
        };
        assert!(ensure_music(&std::env::temp_dir(), &mut cfg, &mut vec![])
            .unwrap_err()
            .contains("BGM"));
    }

    #[tokio::test]
    async fn nested_audio_can_be_selected_and_reloaded() {
        let Ok(ffmpeg_path) = std::env::var("GOLDEARTH_TEST_FFMPEG") else {
            return;
        };
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let folder = root.join("旅行精选/03_BGM");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("轻快旅行.MP3"), include_bytes!("valley.mp3")).unwrap();
        let mut cfg = VideoConfig {
            source_dir: display_path(&root),
            ffmpeg_path,
            ..Default::default()
        };
        let mut items = index_directory(&cfg, vec![], vec![], &mut 0, &mut 0)
            .await
            .unwrap();
        assert_eq!(items.len(), 1);
        let track = items[0].clone();
        assert!(track.kind == AssetKind::Audio && track.has_audio && track.duration > Some(1.));
        cfg.bgm_asset_id = Some(track.id.clone());
        cfg = serde_json::from_str::<VideoConfig>(&serde_json::to_string(&cfg).unwrap())
            .unwrap()
            .normalized();
        items = index_directory(&cfg, items, vec![], &mut 0, &mut 0)
            .await
            .unwrap();
        ensure_music(&root, &mut cfg, &mut items).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, track.id);
        assert_eq!(cfg.bgm_asset_id, Some(track.id));
        fs::remove_file(folder.join("轻快旅行.MP3")).unwrap();
        fs::remove_dir(folder).unwrap();
        fs::remove_dir(root.join("旅行精选")).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires an explicit local video studio directory"]
    async fn inspect_local_music_index() {
        let root = PathBuf::from(std::env::var("GOLDEARTH_INSPECT_STUDIO").unwrap());
        let cfg: VideoConfig = read_json(&root.join("config.json"), Default::default()).unwrap();
        let old = read_json(&root.join("assets.json"), vec![]).unwrap();
        let sources = read_json(&root.join("online-sources.json"), vec![]).unwrap();
        let mut skipped = 0;
        let assets = index_directory(&cfg, old, sources, &mut skipped, &mut 0)
            .await
            .unwrap();
        let tracks: Vec<_> = assets
            .iter()
            .filter(|a| a.kind == AssetKind::Audio)
            .collect();
        println!(
            "{} tracks, {} total, {} skipped",
            tracks.len(),
            assets.len(),
            skipped
        );
        for track in &tracks {
            println!("{} {:?}", track.name, track.duration);
            let mut selected = cfg.clone();
            selected.bgm_asset_id = Some(track.id.clone());
            let mut batch = assets.clone();
            ensure_music(&root, &mut selected, &mut batch).unwrap();
            assert_eq!(
                super::super::planner::apply_bgm(
                    &mut Default::default(),
                    &batch,
                    selected.bgm_asset_id.as_deref()
                )
                .unwrap()
                .id,
                track.id
            );
        }
        assert!(!tracks.is_empty());
        let out =
            std::env::temp_dir().join(format!("goldearth-music-{}.json", uuid::Uuid::new_v4()));
        write_json(&out, &assets).unwrap();
        println!("Index: {}", out.display());
    }
}
