use super::model::{ProducedClip, VideoConfig};
use super::store::{data_dir, display_path};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::AppHandle;

const ENGINE: &str = include_str!("../../../scripts/jianying_render.py");

fn python(config: &VideoConfig) -> PathBuf {
    if !config.python_path.trim().is_empty() {
        return PathBuf::from(config.python_path.trim());
    }
    std::env::var_os("GOLDEARTH_PYTHON")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("python"))
}

pub fn executable(config: &VideoConfig) -> PathBuf {
    if !config.jianying_path.trim().is_empty() {
        return PathBuf::from(config.jianying_path.trim());
    }
    if let Some(path) = std::env::var_os("GOLDEARTH_JIANYING") {
        return PathBuf::from(path);
    }
    let known = PathBuf::from(r"D:\JianyingPro\JianyingPro.exe");
    if known.is_file() {
        return known;
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let candidate = PathBuf::from(local).join("JianyingPro/JianyingPro.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    known
}

fn engine_path(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = data_dir(app)?.join("engine");
    std::fs::create_dir_all(&directory).map_err(|e| format!("创建剪映引擎目录失败：{e}"))?;
    let path = directory.join("jianying_render.py");
    std::fs::write(&path, ENGINE).map_err(|e| format!("写入剪映引擎失败：{e}"))?;
    Ok(path)
}

fn command(config: &VideoConfig, script: &Path, action: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(python(config));
    command
        .arg(script)
        .arg(action)
        .env("PYTHONIOENCODING", "utf-8")
        .env("GOLDEARTH_JIANYING", executable(config))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    command
}

fn error_detail(output: &std::process::Output) -> String {
    let detail = String::from_utf8_lossy(&output.stderr);
    detail
        .chars()
        .rev()
        .take(3000)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}

pub async fn status(app: &AppHandle, config: &VideoConfig) -> (bool, String) {
    let result = async {
        let script = engine_path(app)?;
        let output = tokio::time::timeout(
            Duration::from_secs(20),
            command(config, &script, "status").output(),
        )
        .await
        .map_err(|_| "剪映环境检测超时".to_string())?
        .map_err(|e| format!("无法启动 Python：{e}"))?;
        if !output.status.success() {
            return Err(error_detail(&output));
        }
        let value: Value = serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("剪映环境检测结果无效：{e}"))?;
        if value["ready"].as_bool() != Some(true) {
            return Err(format!(
                "{}（{}）",
                value["message"].as_str().unwrap_or("剪映专业版不可用"),
                value["executable"].as_str().unwrap_or("路径未知")
            ));
        }
        Ok(format!(
            "剪映专业版 · pyJianYingDraft {} · UI Automation {}",
            value["draftVersion"].as_str().unwrap_or("未知"),
            value["automationVersion"].as_str().unwrap_or("未知")
        ))
    }
    .await;
    match result {
        Ok(message) => (true, message),
        Err(error) => (
            false,
            format!(
                "{error}。请安装剪映专业版，并执行 pip install pyJianYingDraft==0.3.1 uiautomation"
            ),
        ),
    }
}

fn detected_volume(stderr: &str, kind: &str) -> Option<f32> {
    stderr.lines().find_map(|line| {
        line.split(&format!("{kind}_volume:"))
            .nth(1)?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

async fn validate_output(config: &VideoConfig, path: &Path) -> Result<(), String> {
    let probe =
        tokio::process::Command::new(super::store::tool_path(&config.ffmpeg_path, "ffprobe"))
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type",
                "-of",
                "json",
            ])
            .arg(path)
            .output()
            .await
            .map_err(|e| format!("无法检查剪映成片：{e}"))?;
    let data: Value =
        serde_json::from_slice(&probe.stdout).map_err(|e| format!("剪映成片媒体信息无效：{e}"))?;
    let streams = data["streams"].as_array().ok_or("剪映成片没有媒体轨")?;
    if !streams.iter().any(|stream| stream["codec_type"] == "video")
        || !streams.iter().any(|stream| stream["codec_type"] == "audio")
    {
        return Err("剪映成片必须同时包含画面和 BGM 音轨".into());
    }
    let detection =
        tokio::process::Command::new(super::store::tool_path(&config.ffmpeg_path, "ffmpeg"))
            .args(["-hide_banner", "-i"])
            .arg(path)
            .args(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"])
            .output()
            .await
            .map_err(|e| format!("无法检查剪映成片音量：{e}"))?;
    let stderr = String::from_utf8_lossy(&detection.stderr);
    let maximum = detected_volume(&stderr, "max").ok_or("无法读取剪映成片音量")?;
    if maximum <= -70.0 {
        return Err(format!(
            "剪映成片接近静音（最大音量 {maximum} dB），已停止交付"
        ));
    }
    Ok(())
}

pub async fn render(
    app: &AppHandle,
    config: &VideoConfig,
    directory: &Path,
    clips: &[ProducedClip],
    bgm_path: &str,
) -> Result<String, String> {
    let script = engine_path(app)?;
    let input = directory.join("jianying-input.json");
    super::store::write_json(
        &input,
        &json!({
            "jobId": directory.file_name().and_then(|value| value.to_str()).ok_or("剪映草稿名称无效")?,
            "directory": display_path(directory),
            "clips": clips,
            "bgmPath": bgm_path,
            "jianyingPath": display_path(&executable(config)),
        }),
    )?;
    let output = tokio::time::timeout(
        Duration::from_secs(1260),
        command(config, &script, "render")
            .arg(&input)
            .current_dir(directory)
            .output(),
    )
    .await
    .map_err(|_| "剪映导出超过 21 分钟，已停止等待；请检查剪映窗口".to_string())?
    .map_err(|e| format!("无法启动剪映导出引擎：{e}"))?;
    if !output.status.success() {
        return Err(format!("剪映草稿或导出失败：{}", error_detail(&output)));
    }
    let result: Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("剪映导出结果无法读取：{e}"))?;
    let path = result["outputPath"]
        .as_str()
        .ok_or("剪映没有返回成片路径")?;
    if !Path::new(path).is_file() {
        return Err("剪映返回的成片文件不存在".into());
    }
    validate_output(config, Path::new(path)).await?;
    Ok(path.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_uses_continuous_audio_and_no_text_track() {
        assert!(ENGINE.contains("source_timerange=draft.trange(0, cursor)"));
        assert!(ENGINE.contains("materials\", {}).get(\"texts\")"));
        assert!(ENGINE.contains("volume=0.0"));
        assert!(!ENGINE.contains("allow_replace=True"));
        assert!(ENGINE.contains("GetForegroundWindow"));
        assert!(ENGINE.contains("剪映未处于前台"));
    }

    #[test]
    fn volume_validation_reads_ffmpeg_output() {
        let log = "[Parsed_volumedetect_0] mean_volume: -27.5 dB\n[Parsed_volumedetect_0] max_volume: -4.2 dB";
        assert_eq!(detected_volume(log, "mean"), Some(-27.5));
        assert_eq!(detected_volume(log, "max"), Some(-4.2));
        assert_eq!(detected_volume("no audio", "max"), None);
    }
}
