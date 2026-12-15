use super::model::{VideoAsset, VideoConfig};
use std::{fs, path::Path};
#[cfg(windows)]
fn recycle_file(path: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        SHFileOperationW, FOF_ALLOWUNDO, FOF_WANTNUKEWARNING, FO_DELETE, SHFILEOPSTRUCTW,
    };
    let source: Vec<u16> = path.as_os_str().encode_wide().chain([0, 0]).collect();
    let mut operation = SHFILEOPSTRUCTW {
        wFunc: FO_DELETE,
        pFrom: source.as_ptr(),
        fFlags: (FOF_ALLOWUNDO | FOF_WANTNUKEWARNING) as u16,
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

pub fn manual(config: &VideoConfig, asset: &VideoAsset) -> Result<(), String> {
    let root = Path::new(&config.source_dir)
        .canonicalize()
        .map_err(|_| "目录不可用")?;
    let path = Path::new(&asset.path);
    let actual = path.canonicalize().map_err(|_| "素材不存在")?;
    let meta = fs::symlink_metadata(path).map_err(|_| "无法检查素材")?;
    if config.source_dir.is_empty()
        || !actual.starts_with(root)
        || !meta.is_file()
        || meta.len() != asset.size
        || meta
            .modified()
            .ok()
            .map(|v| chrono::DateTime::<chrono::Local>::from(v).to_rfc3339())
            .as_deref()
            != Some(asset.modified.as_str())
    {
        return Err("素材或目录已变化，请重新扫描".into());
    }
    #[cfg(windows)]
    if path.to_string_lossy().starts_with(r"\") {
        return Err("不支持网络目录或扩展路径".into());
    }
    recycle_file(path)
}

#[test]
fn refuses_files_outside_catalog_and_changed_metadata() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&root).unwrap();
    let path = root.join("sample.jpg");
    std::fs::write(&path, b"test").unwrap();
    let asset: VideoAsset=serde_json::from_value(serde_json::json!({"id":"demo","path":path,"name":"sample.jpg","kind":"image","size":1,"modified":"stale","hasAudio":false,"mediaAttached":false,"source":"test"})).unwrap();
    let cfg = VideoConfig {
        source_dir: root.to_string_lossy().into_owned(),
        ..Default::default()
    };
    assert!(manual(&cfg, &asset).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), b"test");
    std::fs::remove_file(path).unwrap();
    std::fs::remove_dir(root).unwrap();
}
