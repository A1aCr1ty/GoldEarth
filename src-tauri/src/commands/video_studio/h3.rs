use super::{model::VideoPlan, store, RunGuard, VideoAsset, VideoConfig, VideoJob, RUNNING};
use std::{path::PathBuf, process::Stdio, sync::atomic::Ordering};
use tokio::{io::AsyncWriteExt, process::Command};

#[tauri::command]
pub async fn video_studio_h3(
    app: tauri::AppHandle,
    prompt: String,
    portrait: bool,
    seconds: u8,
    source_id: Option<String>,
) -> Result<VideoAsset, String> {
    let prompt = prompt.trim();
    if prompt.is_empty() || prompt.chars().count() > 2000 || !matches!(seconds, 2 | 5) {
        return Err("请输入 1–2000 字的提示词并选择 2 秒或 5 秒".into());
    }
    let config = store::config(&app);
    let root = PathBuf::from(&config.source_dir);
    if !root.is_dir() {
        return Err("请先选择有效的素材目录".into());
    }
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "视频工作室正在制作，请稍后再试")?;
    let _guard = RunGuard;
    generate_asset(
        &app,
        &config,
        prompt,
        portrait,
        seconds,
        source_id.as_deref(),
        0.0,
    )
    .await
}

pub(super) const ENGINE: &str = "minimax-h3";

pub(super) async fn animate_plan(
    app: &tauri::AppHandle,
    config: &VideoConfig,
    job: &mut VideoJob,
    plan: &mut VideoPlan,
    candidates: &mut Vec<VideoAsset>,
) -> Result<(), String> {
    let total = plan.clips.len();
    let moves = ["镜头缓慢推进", "镜头平稳横移", "镜头缓慢拉远"];
    for (index, clip) in plan.clips.iter_mut().enumerate() {
        let number = index + 1;
        job.title = format!("H3 正在生成镜头 {number}/{total} · {}", plan.title);
        super::update_job(app, job, "h3")?;
        let duration = clip.end_seconds - clip.start_seconds;
        let start = clip.still_at.unwrap_or(clip.start_seconds);
        let prompt = format!(
            "以首帧为准，保持主体、构图和光线一致。{}，自然流畅的环境运动，单一连续镜头，保留环境音，无字幕、无配乐。氛围参考：{}",
            moves[index % moves.len()], config.topic
        );
        let asset = generate_asset(
            app,
            config,
            &prompt,
            true,
            if duration <= 2.3 { 2 } else { 5 },
            Some(&clip.asset_id),
            start,
        )
        .await
        .map_err(|error| format!("H3 第 {number}/{total} 个镜头失败：{error}"))?;
        if asset.duration.unwrap_or_default() + 0.05 < duration {
            return Err(format!("H3 第 {number} 个镜头时长不足，已停止导出"));
        }
        job.h3_sources
            .insert(asset.id.clone(), clip.asset_id.clone());
        clip.asset_id = asset.id.clone();
        clip.start_seconds = 0.;
        clip.end_seconds = duration;
        clip.still_at = None;
        clip.focus_x = None;
        candidates.push(asset);
    }
    plan.visual_review = Some(format!(
        "MiniMax H3 本地生成了 {total} 个动态镜头，按原配乐节奏剪辑。"
    ));
    Ok(())
}

async fn generate_asset(
    app: &tauri::AppHandle,
    config: &VideoConfig,
    prompt: &str,
    portrait: bool,
    seconds: u8,
    source_id: Option<&str>,
    start: f64,
) -> Result<VideoAsset, String> {
    let root = PathBuf::from(&config.source_dir);
    if store::config(app).source_dir != config.source_dir {
        return Err("生成期间素材目录已更改".into());
    }
    let portable = std::env::var_os("MINIMAX_H3_PORTABLE")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("../services/minimax-h3/ComfyUI_windows_portable")
        });
    let python = portable.join("python_embeded/python.exe");
    if !python.is_file() {
        return Err(
            "未找到本地 H3 环境，请将 MINIMAX_H3_PORTABLE 指向 ComfyUI_windows_portable 目录"
                .into(),
        );
    }
    let prefix = format!("GoldEarth-H3-{}", uuid::Uuid::new_v4());
    let (long, short, frames) = if seconds == 2 {
        (384, 224, 56)
    } else {
        (608, 352, 124)
    };
    let mut input = serde_json::json!({
        "prompt": prompt, "prefix": prefix, "frames": frames,
        "width": if portrait {short} else {long},
        "height": if portrait {long} else {short},
    });
    if let Some(id) = source_id {
        if config.catalog.get(id).is_some_and(|entry| entry.removed) {
            return Err("所选素材已移出素材库".into());
        }
        let (_, path) = super::library::visual_source(app, config, id)?;
        input["start"] = serde_json::json!(start);
        input["source"] = serde_json::json!(path);
        input["ffmpeg"] = serde_json::json!(store::tool_path(&config.ffmpeg_path, "ffmpeg"));
    }
    let mut command = Command::new(python);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .current_dir(&portable)
        .args(["-X", "utf8", "-s", "-c", include_str!("h3.py")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动 H3 失败：{e}"))?;
    child
        .stdin
        .take()
        .ok_or("无法写入提示词")?
        .write_all(input.to_string().as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    let output = child.wait_with_output().await.map_err(|e| e.to_string())?;
    if !output.status.success() {
        let log = String::from_utf8_lossy(&output.stderr);
        let reason = log
            .lines()
            .rev()
            .find(|s| !s.trim().is_empty())
            .unwrap_or("请检查显存和本地模型");
        return Err(format!(
            "H3 生成失败：{}",
            reason.chars().take(400).collect::<String>()
        ));
    }
    let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if !name.starts_with(&prefix) || !name.ends_with(".mp4") || name.contains(['/', '\\']) {
        return Err("H3 返回了无效文件名".into());
    }
    let source = portable.join("ComfyUI/output/video").join(&name);
    if store::config(app).source_dir != config.source_dir {
        return Err(format!("素材目录已更改，视频保存在 {}", source.display()));
    }
    let temp = root.join(format!("{prefix}.part"));
    let destination = root.join(&name);
    let save = async {
        tokio::fs::copy(&source, &temp).await?;
        tokio::fs::rename(&temp, &destination).await
    }
    .await;
    if let Err(err) = save {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(format!("导入失败：{err}。原片在 {}", source.display()));
    }
    store::scan(app, config)
        .await?
        .into_iter()
        .find(|asset| asset.name == name)
        .ok_or_else(|| {
            format!(
                "已保存 {}，素材未被索引，请检查 ffprobe 和素材上限",
                destination.display()
            )
        })
}
