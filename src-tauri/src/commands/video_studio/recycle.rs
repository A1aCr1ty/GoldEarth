use super::model::{AssetKind, VideoAsset, VideoClip, VideoConfig};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct RecycleReport {
    pub asset_ids: Vec<String>,
    pub failures: Vec<String>,
}

#[cfg(windows)]
fn recycle_file(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FO_DELETE,
        SHFILEOPSTRUCTW,
    };
    let source: Vec<u16> = path.as_os_str().encode_wide().chain([0, 0]).collect();
    let mut operation = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: source.as_ptr(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        ..Default::default()
    };
    let result = unsafe { SHFileOperationW(&mut operation) };
    if result == 0 && operation.fAnyOperationsAborted == 0 && !path.exists() {
        Ok(())
    } else {
        Err(format!("Windows 回收站操作失败（代码 {result}）"))
    }
}

#[cfg(not(windows))]
fn recycle_file(_: &Path) -> Result<(), String> {
    Err("当前系统不支持移入回收站".into())
}

fn managed_path(root: &Path, asset: &VideoAsset) -> Option<PathBuf> {
    let path = Path::new(&asset.path).canonicalize().ok()?;
    if !path.starts_with(root) || !fs::metadata(&path).is_ok_and(|meta| meta.is_file()) {
        return None;
    }
    Some(path)
}

pub fn recycle_used_assets(
    config: &VideoConfig,
    assets: &[VideoAsset],
    clips: &[VideoClip],
) -> Result<RecycleReport, String> {
    if !config.auto_manage_assets {
        return Ok(RecycleReport::default());
    }
    let root = PathBuf::from(&config.source_dir)
        .canonicalize()
        .map_err(|error| format!("无法检查夸克素材目录：{error}"))?;
    if !root.is_dir() {
        return Err("夸克素材位置必须是文件夹".into());
    }
    let used: HashSet<&str> = clips.iter().map(|clip| clip.asset_id.as_str()).collect();
    let mut report = RecycleReport::default();
    for asset in assets
        .iter()
        .filter(|asset| asset.kind != AssetKind::Audio && used.contains(asset.id.as_str()))
    {
        let Some(path) = managed_path(&root, asset) else {
            continue;
        };
        match recycle_file(&path) {
            Ok(()) => report.asset_ids.push(asset.id.clone()),
            Err(error) => report.failures.push(format!("{}：{error}", asset.name)),
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asset(path: &Path, kind: AssetKind) -> VideoAsset {
        VideoAsset {
            id: "asset-1".into(),
            path: path.to_string_lossy().into_owned(),
            name: "sample.mp4".into(),
            kind,
            size: 4,
            modified: String::new(),
            duration: Some(1.0),
            width: Some(1080),
            height: Some(1920),
            has_audio: false,
            media_attached: true,
            source: "夸克同步目录".into(),
            source_url: None,
            license: None,
            attribution: None,
        }
    }

    #[test]
    fn disabled_management_never_touches_source_files() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let path = root.join("sample.mp4");
        fs::write(&path, b"demo").unwrap();
        let config = VideoConfig {
            source_dir: root.to_string_lossy().into_owned(),
            auto_manage_assets: false,
            ..Default::default()
        };
        let report = recycle_used_assets(
            &config,
            &[asset(&path, AssetKind::Video)],
            &[VideoClip {
                asset_id: "asset-1".into(),
                ..Default::default()
            }],
        )
        .unwrap();
        assert!(report.asset_ids.is_empty());
        assert_eq!(fs::read(&path).unwrap(), b"demo");
        fs::remove_file(path).unwrap();
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn managed_sources_must_be_files_inside_the_configured_root() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let inside = root.join("inside.mp4");
        fs::write(&inside, b"demo").unwrap();
        let outside = std::env::temp_dir().join(format!("{}.mp4", uuid::Uuid::new_v4()));
        fs::write(&outside, b"demo").unwrap();
        let canonical_root = root.canonicalize().unwrap();
        assert!(managed_path(&canonical_root, &asset(&inside, AssetKind::Video)).is_some());
        assert!(managed_path(&canonical_root, &asset(&outside, AssetKind::Video)).is_none());
        fs::remove_file(inside).unwrap();
        fs::remove_file(outside).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
