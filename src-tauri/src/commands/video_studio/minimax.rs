use super::model::{AssetKind, VideoAsset, VideoConfig, VideoPlan};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const MAX_ATTACHMENTS: usize = 10;
const MAX_TOTAL_BYTES: u64 = 96 * 1024 * 1024;

pub fn mcode_path(configured: &str) -> PathBuf {
    let configured = configured.trim();
    if !configured.is_empty() {
        let path = PathBuf::from(configured);
        if path.is_dir() {
            #[cfg(target_os = "windows")]
            return path.join("mcode.cmd");
            #[cfg(not(target_os = "windows"))]
            return path.join("mcode");
        }
        return path;
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(app_data) = std::env::var_os("APPDATA") {
            let candidate = PathBuf::from(app_data).join("npm/mcode.cmd");
            if candidate.is_file() {
                return candidate;
            }
        }
        if let Some(home) = std::env::var_os("USERPROFILE") {
            let candidate = PathBuf::from(home).join(".minimax/bin/mcode.cmd");
            if candidate.is_file() {
                return candidate;
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            for directory in std::env::split_paths(&path) {
                for executable in ["mcode.cmd", "mcode.exe"] {
                    let candidate = directory.join(executable);
                    if candidate.is_file() {
                        return candidate;
                    }
                }
            }
        }
    }
    PathBuf::from("mcode")
}

fn batch_file(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("cmd") | Some("bat")
    )
}

fn command(path: &Path, args: &[String], cwd: &Path) -> Command {
    #[cfg(target_os = "windows")]
    if batch_file(path) {
        let mut line = format!("\"\"{}\"", path.display());
        for arg in args {
            line.push_str(&format!(" \"{}\"", arg.replace('"', "\"\"")));
        }
        line.push('"');
        let mut command = Command::new("cmd.exe");
        command
            .raw_arg("/D")
            .raw_arg("/S")
            .raw_arg("/C")
            .raw_arg(line)
            .current_dir(cwd);
        return command;
    }
    let mut command = Command::new(path);
    command.args(args).current_dir(cwd);
    command
}

async fn run(
    path: &Path,
    args: &[String],
    cwd: &Path,
    input: Option<String>,
) -> Result<std::process::Output, String> {
    let mut child = command(path, args, cwd)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动 MiniMax Code CLI（{}）：{e}", path.display()))?;
    if let Some(input) = input {
        child
            .stdin
            .as_mut()
            .ok_or("无法向 MiniMax Code 传递任务")?
            .write_all(input.as_bytes())
            .await
            .map_err(|e| format!("发送 MiniMax Code 任务失败：{e}"))?;
    }
    child
        .wait_with_output()
        .await
        .map_err(|e| format!("MiniMax Code 运行失败：{e}"))
}

pub async fn mcode_version(config: &VideoConfig) -> Option<String> {
    let cwd = std::env::temp_dir();
    let output = tokio::time::timeout(
        Duration::from_secs(15),
        run(
            &mcode_path(&config.mcode_path),
            &["--version".into()],
            &cwd,
            None,
        ),
    )
    .await
    .ok()?
    .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()?
        .trim()
        .chars()
        .take(120)
        .collect::<String>()
        .into()
}

fn attachable(asset: &VideoAsset) -> bool {
    asset.kind != AssetKind::Audio && asset.size > 0 && asset.size <= MAX_TOTAL_BYTES
}

fn metadata(asset: &VideoAsset) -> Value {
    json!({
        "assetId": asset.id,
        "name": asset.name,
        "kind": asset.kind,
        "duration": asset.duration,
        "width": asset.width,
        "height": asset.height,
        "source": asset.source,
        "license": asset.license,
        "mediaAttached": asset.media_attached,
    })
}

fn extract_json(content: &str) -> Result<VideoPlan, String> {
    let content = content.trim();
    let content = content
        .strip_prefix("```json")
        .or_else(|| content.strip_prefix("```"))
        .and_then(|value| value.strip_suffix("```"))
        .unwrap_or(content)
        .trim();
    let start = content.find('{').ok_or("MiniMax Code 没有返回剪辑 JSON")?;
    let end = content
        .rfind('}')
        .ok_or("MiniMax Code 返回的剪辑 JSON 不完整")?;
    serde_json::from_str(&content[start..=end])
        .map_err(|e| format!("MiniMax Code 剪辑方案格式无效：{e}"))
}

pub fn validate_plan(
    plan: &mut VideoPlan,
    assets: &[VideoAsset],
    target: u32,
) -> Result<(), String> {
    let visuals: HashMap<String, VideoAsset> = assets
        .iter()
        .filter(|asset| asset.kind != AssetKind::Audio && asset.media_attached)
        .map(|asset| (asset.id.clone(), asset.clone()))
        .collect();
    if plan.clips.is_empty() || plan.clips.len() > 20 {
        return Err("MiniMax Code 返回的镜头数量无效，请重新生成".into());
    }
    for clip in &mut plan.clips {
        let asset = visuals
            .get(&clip.asset_id)
            .ok_or_else(|| "MiniMax Code 选择了未附带或不存在画面素材，已停止导出".to_string())?;
        if !clip.start_seconds.is_finite() || !clip.end_seconds.is_finite() {
            return Err("MiniMax Code 返回了无效镜头时间".into());
        }
        if asset.kind == AssetKind::Image {
            clip.start_seconds = 0.0;
            clip.end_seconds = clip.end_seconds.clamp(1.0, 8.0);
        } else {
            clip.start_seconds = clip.start_seconds.max(0.0);
            if let Some(duration) = asset.duration {
                if clip.end_seconds > duration + 0.05 {
                    return Err(format!(
                        "MiniMax Code 给 {} 安排的镜头超过原片时长",
                        asset.name
                    ));
                }
                clip.end_seconds = clip.end_seconds.min(duration);
            }
            if clip.end_seconds - clip.start_seconds < 0.4
                || clip.end_seconds - clip.start_seconds > 20.0
            {
                return Err(format!("MiniMax Code 给 {} 安排的镜头时长无效", asset.name));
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
        return Err("MiniMax Code 没有返回有效标题".into());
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
    plan.bgm_reason = "等待绑定用户选定的授权音频，由剪映专业版连续配乐".into();
    plan.search_queries = plan
        .search_queries
        .iter()
        .map(|query| query.trim().chars().take(100).collect())
        .filter(|query: &String| !query.is_empty())
        .take(5)
        .collect();
    if target < 15 {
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
    plan.bgm_asset_id = Some(bgm.id.clone());
    plan.bgm_reason = format!("授权音频：{}；剪映内单轨连续播放，片尾淡出", bgm.name);
    Ok(bgm)
}

pub async fn create_plan(
    config: &VideoConfig,
    candidates: &[VideoAsset],
    topic: &str,
    work_dir: &Path,
) -> Result<VideoPlan, String> {
    let mut attached = Vec::new();
    let mut total_bytes = 0;
    for asset in candidates.iter().filter(|asset| attachable(asset)) {
        if attached.len() == MAX_ATTACHMENTS {
            break;
        }
        if total_bytes + asset.size > MAX_TOTAL_BYTES {
            continue;
        }
        let mut asset = asset.clone();
        asset.media_attached = true;
        total_bytes += asset.size;
        attached.push(asset);
    }
    if attached.is_empty() {
        return Err(
            "没有可交给 MiniMax Code 的素材。单批画面附件需不超过 96 MB，请缩小文件或分批选择。"
                .into(),
        );
    }
    let audio: Vec<Value> = candidates
        .iter()
        .filter(|asset| asset.kind == AssetKind::Audio)
        .take(20)
        .map(metadata)
        .collect();
    let attached_metadata: Vec<Value> = attached.iter().map(metadata).collect();
    let prompt = format!(
        "你是旅行短视频剪辑导演。真实理解本次附带的画面素材，为小红书制作一条原创竖屏视频。主题：{topic}。目标总时长约 {} 秒。风格约束：{}\n\n只能使用 mediaAttached=true 的 assetId 编排画面，不得虚构素材内容或引用未提供的镜头。附件文件名与 assetId 的对应关系见下方元数据。视频 startSeconds/endSeconds 必须在原片时长内，单个镜头 0.4–20 秒；图片 startSeconds=0，endSeconds 表示展示时长 1–8 秒。前 2 秒安排最强视觉钩子，镜头长短有变化，画面内禁止任何字幕、标题贴纸或文字覆盖，所有 clips[].caption 必须为空字符串。完成镜头选择后，title、description 和 tags 必须逐项对照最终镜头内容生成，不得只套主题，不编造旅行经历、地点、人物或数据。BGM 不由 M4 选择，bgmAssetId 固定为 null；应用随后绑定用户选定的授权音频，并由剪映专业版连续配乐。tags 不含 #。searchQueries 给出需要补充素材时的 Wikimedia Commons 英文搜索词，最多3条。\n\n画面附件元数据：{}\n\n音频候选：{}\n\n只输出一个 JSON 对象，不要 Markdown 或解释：{{\"title\":\"20字内标题\",\"description\":\"真实克制的正文\",\"tags\":[\"旅行\"],\"clips\":[{{\"assetId\":\"...\",\"startSeconds\":0,\"endSeconds\":2.5,\"caption\":\"\"}}],\"bgmAssetId\":null,\"bgmReason\":\"\",\"searchQueries\":[\"sky landscape\"]}}",
        config.duration_seconds,
        config.style_notes,
        serde_json::to_string(&attached_metadata).map_err(|e| e.to_string())?,
        serde_json::to_string(&audio).map_err(|e| e.to_string())?
    );
    std::fs::create_dir_all(work_dir)
        .map_err(|e| format!("创建 MiniMax Code 任务目录失败：{e}"))?;
    let mut args = vec![
        "exec".into(),
        "--input".into(),
        "-".into(),
        "--input-format".into(),
        "json".into(),
        "--output-format".into(),
        "json".into(),
        "--cwd".into(),
        work_dir.to_string_lossy().into_owned(),
        "--model".into(),
        config.mcode_model.clone(),
        "--effort".into(),
        "high".into(),
        "--prompt-mode".into(),
        "work".into(),
        "--permission".into(),
        "off".into(),
        "--timeout".into(),
        "10m".into(),
        "--max-steps".into(),
        "6".into(),
    ];
    for asset in &attached {
        args.push("--file".into());
        args.push(asset.path.clone());
    }
    let output = run(
        &mcode_path(&config.mcode_path),
        &args,
        work_dir,
        Some(serde_json::to_string(&json!({"prompt": prompt})).map_err(|e| e.to_string())?),
    )
    .await?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let data: Value = serde_json::from_str(stdout.trim()).map_err(|_| {
        let detail = String::from_utf8_lossy(&output.stderr);
        format!(
            "MiniMax Code 返回了不可解析的结果：{}",
            detail.chars().take(2000).collect::<String>()
        )
    })?;
    if data["status"] != "succeeded" {
        let message = data["error"]["message"]
            .as_str()
            .or_else(|| data["error"].as_str())
            .map(str::to_string)
            .unwrap_or_else(|| {
                String::from_utf8_lossy(&output.stderr)
                    .chars()
                    .take(2000)
                    .collect()
            });
        let raw_output = data["output"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| data["output"].to_string());
        let detail = if raw_output.is_empty() || raw_output == "null" {
            String::new()
        } else {
            format!(
                "；原始输出：{}",
                raw_output.chars().take(1200).collect::<String>()
            )
        };
        return Err(format!(
            "MiniMax Code 剪辑失败（{}）：{message}{detail}",
            data["status"].as_str().unwrap_or("failed")
        ));
    }
    let mut plan = if let Some(text) = data["output"].as_str() {
        extract_json(text)?
    } else if data["output"].is_object() {
        serde_json::from_value(data["output"].clone())
            .map_err(|e| format!("MiniMax Code 剪辑方案格式无效：{e}"))?
    } else {
        return Err("MiniMax Code 没有返回剪辑方案".into());
    };
    let mut known_assets = attached;
    known_assets.extend(
        candidates
            .iter()
            .filter(|asset| asset.kind == AssetKind::Audio)
            .cloned(),
    );
    validate_plan(&mut plan, &known_assets, config.duration_seconds)?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_fenced_plan_and_rejects_unknown_assets() {
        let mut plan = extract_json("```json\n{\"title\":\"天空\",\"clips\":[{\"assetId\":\"missing\",\"startSeconds\":0,\"endSeconds\":2}]}\n```").unwrap();
        assert!(validate_plan(&mut plan, &[], 28).is_err());
    }

    #[test]
    fn bgm_requires_an_explicit_audio_asset() {
        let audio = VideoAsset {
            id: "music".into(),
            path: "music.mp3".into(),
            name: "授权音乐.mp3".into(),
            kind: AssetKind::Audio,
            size: 1024,
            modified: String::new(),
            duration: Some(60.0),
            width: None,
            height: None,
            has_audio: true,
            media_attached: false,
            source: "用户素材".into(),
            source_url: None,
            license: None,
            attribution: None,
        };
        let mut plan = VideoPlan::default();
        assert!(apply_bgm(&mut plan, &[audio.clone()], None).is_err());
        assert!(apply_bgm(&mut plan, &[audio.clone()], Some("missing")).is_err());
        apply_bgm(&mut plan, &[audio], Some("music")).unwrap();
        assert_eq!(plan.bgm_asset_id.as_deref(), Some("music"));
        assert!(plan.bgm_reason.contains("连续播放"));
    }

    #[test]
    fn attachment_limits_are_enforced() {
        let asset = VideoAsset {
            id: "a".into(),
            path: "a.mp3".into(),
            name: "a.mp3".into(),
            kind: AssetKind::Audio,
            size: 1024,
            modified: String::new(),
            duration: Some(5.0),
            width: None,
            height: None,
            has_audio: true,
            media_attached: false,
            source: String::new(),
            source_url: None,
            license: None,
            attribution: None,
        };
        assert!(!attachable(&asset));
    }
}
