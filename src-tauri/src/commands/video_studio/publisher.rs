use super::{
    model::{VideoAsset, VideoJob},
    store::{self, save_job},
};
use std::{
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::AppHandle;

static DOUYIN_RUNNING: AtomicBool = AtomicBool::new(false);
static XHS_RUNNING: AtomicBool = AtomicBool::new(false);
static XHS_LOGIN_RUNNING: AtomicBool = AtomicBool::new(false);
const DOUYIN_TIMEOUT_SECS: u64 = 15 * 60;

struct DouyinGuard;
impl Drop for DouyinGuard {
    fn drop(&mut self) {
        DOUYIN_RUNNING.store(false, Ordering::SeqCst);
    }
}

struct XhsGuard;
impl Drop for XhsGuard {
    fn drop(&mut self) {
        XHS_RUNNING.store(false, Ordering::SeqCst);
    }
}

struct XhsLoginGuard;
impl Drop for XhsLoginGuard {
    fn drop(&mut self) {
        XHS_LOGIN_RUNNING.store(false, Ordering::SeqCst);
    }
}

#[derive(Default)]
enum Quote {
    #[default]
    None,
    Single,
    Double,
}

pub fn split_args(template: &str) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    let mut current = String::new();
    let mut started = false;
    let mut quote = Quote::None;
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Quote::None => match ch {
                c if c.is_whitespace() => {
                    if started {
                        args.push(std::mem::take(&mut current));
                        started = false;
                    }
                }
                '\'' => {
                    quote = Quote::Single;
                    started = true;
                }
                '"' => {
                    quote = Quote::Double;
                    started = true;
                }
                _ => {
                    current.push(ch);
                    started = true;
                }
            },
            Quote::Single => {
                if ch == '\'' {
                    quote = Quote::None;
                } else {
                    current.push(ch);
                }
            }
            Quote::Double => {
                if ch == '"' {
                    quote = Quote::None;
                } else if ch == '\\' && chars.peek() == Some(&'"') {
                    chars.next();
                    current.push('"');
                } else {
                    current.push(ch);
                }
            }
        }
    }
    if !matches!(quote, Quote::None) {
        return Err("参数模板存在未闭合的引号，请检查双引号或单引号".into());
    }
    if started {
        args.push(current);
    }
    Ok(args)
}

pub fn build_douyin_args(
    template: &str,
    job: &VideoJob,
    assets: &[VideoAsset],
    bgm: &str,
) -> Result<Vec<String>, String> {
    if !template.contains("{video}") {
        return Err("参数模板需包含 {video} 占位符，用于指定成片 MP4 路径".into());
    }
    let tokens = split_args(template)?;
    if tokens.is_empty() {
        return Err("请填写抖音 CLI 参数模板".into());
    }
    let description = publish_description(job, assets);
    let caption = format!("{}\n\n{}", job.title, description);
    let tags = job
        .tags
        .iter()
        .map(|tag| tag.trim_start_matches('#').to_string())
        .collect::<Vec<_>>()
        .join(",");
    let video = job.output_path.clone().unwrap_or_default();
    let cover = job.cover_path.clone().unwrap_or_default();
    Ok(tokens
        .into_iter()
        .map(|token| {
            token
                .replace("{video}", &video)
                .replace("{cover}", &cover)
                .replace("{caption}", &caption)
                .replace("{title}", &job.title)
                .replace("{body}", &job.description)
                .replace("{desc}", &description)
                .replace("{bgm}", bgm)
                .replace("{tags}", &tags)
        })
        .collect())
}

fn tail_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let count = trimmed.chars().count();
    trimmed.chars().skip(count.saturating_sub(max_chars)).collect()
}

fn apply_bgm_output(
    app: &AppHandle,
    job: &mut VideoJob,
    source_video: &std::path::Path,
    started_at: std::time::SystemTime,
) -> bool {
    let Some(parent) = source_video.parent() else {
        return false;
    };
    let sidecar = parent.join("douyin_bgm_output.json");
    let Ok(meta) = std::fs::metadata(&sidecar) else {
        return false;
    };
    let Ok(mtime) = meta.modified() else {
        return false;
    };
    let fresh = started_at
        .checked_sub(Duration::from_secs(5))
        .map(|threshold| mtime >= threshold)
        .unwrap_or(true);
    if !fresh {
        return false;
    }
    let Ok(raw) = std::fs::read_to_string(&sidecar) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return false;
    };
    let Some(out_str) = value.get("output_path").and_then(|v| v.as_str()) else {
        return false;
    };
    let Ok(jobs_root) = store::data_dir(app).map(|dir| dir.join("jobs")) else {
        return false;
    };
    let (Ok(root_c), Ok(path_c)) = (
        jobs_root.canonicalize(),
        std::path::PathBuf::from(out_str).canonicalize(),
    ) else {
        return false;
    };
    if !super::delivery::is_job_output(&root_c, &path_c, &job.id) || !path_c.is_file() {
        return false;
    }
    job.output_path = Some(path_c.to_string_lossy().to_string());
    true
}

pub async fn upload_douyin(
    app: &AppHandle,
    mut job: VideoJob,
    bgm_override: Option<String>,
) -> Result<VideoJob, String> {
    if job.status != "ready" {
        return Err("请先等待成片导出完成再上传抖音".into());
    }
    let source_video = std::path::PathBuf::from(
        job.output_path
            .as_deref()
            .filter(|path| std::path::Path::new(path).is_file())
            .ok_or("找不到成片文件，请检查本地文件是否存在")?,
    );
    let config = store::config(app);
    if config.douyin_cli_path.trim().is_empty() {
        return Err("请先在创作设置中配置抖音 CLI 程序路径或命令".into());
    }
    let bgm_keyword = bgm_override
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| config.douyin_bgm.trim().to_string());
    let args = build_douyin_args(
        &config.douyin_cli_args,
        &job,
        &store::remembered_sources(app),
        &bgm_keyword,
    )?;
    DOUYIN_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有抖音 CLI 上传任务正在执行，请等待完成")?;
    let _guard = DouyinGuard;

    job.publish_status = "uploading".into();
    job.publish_message = Some("正在通过 CLI 上传抖音视频和文案…".into());
    job.updated_at = chrono::Local::now().to_rfc3339();
    save_job(app, &job)?;

    let mut command = tokio::process::Command::new(config.douyin_cli_path.trim());
    command
        .args(&args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    let started_at = std::time::SystemTime::now();
    let result = tokio::time::timeout(Duration::from_secs(DOUYIN_TIMEOUT_SECS), command.output()).await;
    let bgm_saved = apply_bgm_output(app, &mut job, &source_video, started_at);
    let bgm_note = if bgm_saved {
        "；BGM 成片已保留并设为当前预览与邮件版本"
    } else {
        ""
    };
    let now = chrono::Local::now().to_rfc3339();
    job.updated_at = now.clone();
    match result {
        Err(_) => {
            let message = "抖音 CLI 上传超时（15 分钟），已终止本地进程。重试前请先到抖音确认是否已发布，避免重复。".to_string();
            job.publish_status = "publish_failed".into();
            job.publish_message = Some(message.clone());
            save_job(app, &job)?;
            Err(message)
        }
        Ok(Err(error)) => {
            let message = format!("无法启动抖音 CLI（{}）：{error}", config.douyin_cli_path);
            job.publish_status = "publish_failed".into();
            job.publish_message = Some(message.clone());
            save_job(app, &job)?;
            Err(message)
        }
        Ok(Ok(output)) if output.status.success() => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let summary = stdout
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .next_back()
                .map(|line| tail_chars(line, 120))
                .unwrap_or_default();
            job.publish_status = "published".into();
            job.published_at = Some(now);
            let mut message = if summary.is_empty() {
                "抖音 CLI 上传成功（退出码 0），已按本地状态记录为已发布".to_string()
            } else {
                format!("抖音 CLI 上传成功（退出码 0）：{summary}")
            };
            message.push_str(bgm_note);
            job.publish_message = Some(message);
            save_job(app, &job)?;
            Ok(job)
        }
        Ok(Ok(output)) => {
            let stderr = tail_chars(&String::from_utf8_lossy(&output.stderr), 900);
            let stdout = tail_chars(&String::from_utf8_lossy(&output.stdout), 300);
            let detail = [stderr, stdout]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            let code = output
                .status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "异常终止".into());
            let message = if detail.is_empty() {
                format!("抖音 CLI 上传失败（退出码 {code}），请检查登录状态、参数模板或网络后重试")
            } else {
                format!("抖音 CLI 上传失败（退出码 {code}）：{detail}")
            };
            job.publish_status = "publish_failed".into();
            job.published_at = None;
            job.publish_message = Some(message);
            save_job(app, &job)?;
            Ok(job)
        }
    }
}

pub fn build_xhs_args(
    template: &str,
    job: &VideoJob,
    assets: &[VideoAsset],
) -> Result<Vec<String>, String> {
    build_douyin_args(template, job, assets, "")
}

pub async fn upload_xiaohongshu(app: &AppHandle, mut job: VideoJob) -> Result<VideoJob, String> {
    if job.status != "ready" {
        return Err("请先等待成片导出完成再上传小红书".into());
    }
    job.output_path
        .as_deref()
        .filter(|path| std::path::Path::new(path).is_file())
        .ok_or("找不到成片文件，请检查本地文件是否存在")?;
    if XHS_LOGIN_RUNNING.load(Ordering::SeqCst) {
        return Err("小红书登录窗口尚未关闭，请先完成扫码登录后再上传".into());
    }
    let config = store::config(app);
    if config.xhs_cli_path.trim().is_empty() {
        return Err("请先在小红书 CLI 设置中配置程序路径与参数模板".into());
    }
    let args = build_xhs_args(&config.xhs_cli_args, &job, &store::remembered_sources(app))?;
    XHS_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有小红书上传任务正在执行，请等待完成")?;
    let _guard = XhsGuard;

    job.xhs_publish_status = "uploading".into();
    job.xhs_publish_message = Some("正在通过小红书专用持久化会话上传（单次发布防风控，请勿关闭弹出窗口）…".into());
    job.updated_at = chrono::Local::now().to_rfc3339();
    save_job(app, &job)?;

    let mut command = tokio::process::Command::new(config.xhs_cli_path.trim());
    command
        .args(&args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    let result = tokio::time::timeout(Duration::from_secs(DOUYIN_TIMEOUT_SECS), command.output()).await;
    job.updated_at = chrono::Local::now().to_rfc3339();
    match result {
        Err(_) => {
            job.xhs_publish_status = "publish_failed".into();
            job.xhs_publish_message = Some("小红书上传超时（15 分钟），已终止本地进程；重试前请先到小红书「笔记管理」核实是否已发布".into());
            save_job(app, &job)?;
            return Err(job.xhs_publish_message.clone().unwrap());
        }
        Ok(Err(error)) => {
            let message = format!("无法启动小红书 CLI（{}）：{error}", config.xhs_cli_path);
            job.xhs_publish_status = "publish_failed".into();
            job.xhs_publish_message = Some(message.clone());
            save_job(app, &job)?;
            return Err(message);
        }
        Ok(Ok(output)) if output.status.success() => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let summary = stdout
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .next_back()
                .map(|line| tail_chars(line, 120))
                .unwrap_or_default();
            job.xhs_publish_status = "published".into();
            job.xhs_publish_message = Some(if summary.is_empty() {
                "小红书上传成功（退出码 0）".into()
            } else {
                format!("小红书上传成功：{summary}")
            });
        }
        Ok(Ok(output)) => {
            let stderr = tail_chars(&String::from_utf8_lossy(&output.stderr), 600);
            let stdout = tail_chars(&String::from_utf8_lossy(&output.stdout), 600);
            let detail = if stderr.is_empty() { stdout } else { stderr };
            let code = output
                .status
                .code()
                .map(|code| code.to_string())
                .unwrap_or_else(|| "异常终止".into());
            job.xhs_publish_status = "publish_failed".into();
            job.xhs_publish_message = Some(if detail.is_empty() {
                format!("小红书上传未完成（退出码 {code}），请检查登录态或是否触发安全验证")
            } else {
                format!("小红书上传未完成（退出码 {code}）：{detail}")
            });
        }
    }
    save_job(app, &job)?;
    Ok(job)
}

fn xhs_script_path(config: &super::model::VideoConfig) -> Result<std::path::PathBuf, String> {
    let tokens = split_args(&config.xhs_cli_args)?;
    let script = tokens
        .first()
        .map(std::path::PathBuf::from)
        .ok_or("请在小红书参数模板中填写上传脚本路径")?;
    if !script.is_file() {
        return Err(format!("未找到小红书脚本文件：{}", script.display()));
    }
    Ok(script)
}

pub async fn login_xiaohongshu(app: &AppHandle) -> Result<String, String> {
    if XHS_RUNNING.load(Ordering::SeqCst) {
        return Err("小红书上传任务正在执行，请完成后再扫码登录".into());
    }
    XHS_LOGIN_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "小红书登录窗口已经打开，请在浏览器窗口中扫码")?;
    let _guard = XhsLoginGuard;

    let config = store::config(app);
    if config.xhs_cli_path.trim().is_empty() {
        return Err("请先在小红书 CLI 设置中配置程序路径".into());
    }
    let script = xhs_script_path(&config)?;
    let mut command = tokio::process::Command::new(config.xhs_cli_path.trim());
    command
        .arg(script)
        .args(["--login", "--timeout", "300"])
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);

    let result = tokio::time::timeout(Duration::from_secs(330), command.output()).await;
    match result {
        Err(_) => Err("小红书扫码登录超时（5 分半），已关闭登录进程；如浏览器窗口仍在请手动关闭后重试".into()),
        Ok(Err(error)) => Err(format!("无法启动小红书登录流程：{error}")),
        Ok(Ok(output)) if output.status.success() => {
            Ok("小红书扫码登录成功，专用浏览器登录档案已更新".into())
        }
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let last_log = stdout
                .lines()
                .map(str::trim)
                .filter(|line| line.contains("[xhs-upload]"))
                .next_back()
                .map(|line| tail_chars(line, 160))
                .unwrap_or_else(|| tail_chars(&String::from_utf8_lossy(&output.stderr), 160));
            Err(format!("小红书登录未完成：{last_log}"))
        }
    }
}

pub async fn check_xiaohongshu_auth(app: &AppHandle) -> Result<bool, String> {
    if XHS_RUNNING.load(Ordering::SeqCst) || XHS_LOGIN_RUNNING.load(Ordering::SeqCst) {
        return Err("小红书上传或登录窗口正在运行，请完成后再检查登录状态".into());
    }
    let config = store::config(app);
    if config.xhs_cli_path.trim().is_empty() {
        return Err("请先在小红书 CLI 设置中配置程序路径".into());
    }
    let script = xhs_script_path(&config)?;
    let mut command = tokio::process::Command::new(config.xhs_cli_path.trim());
    command
        .arg(script)
        .arg("--check")
        .env("PYTHONIOENCODING", "utf-8")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "检查小红书登录状态超时".to_string())?
        .map_err(|e| format!("无法启动小红书状态检查：{e}"))?;
    Ok(output.status.success())
}

pub fn publish_description(job: &VideoJob, assets: &[super::model::VideoAsset]) -> String {
    let tags = if job.tags.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n{}",
            job.tags
                .iter()
                .map(|tag| format!("#{tag}"))
                .collect::<Vec<_>>()
                .join(" ")
        )
    };
    let mut credits = String::new();
    if let Some(plan) = &job.plan {
        let ids: Vec<String> = plan
            .clips
            .iter()
            .map(|clip| clip.asset_id.clone())
            .chain(plan.bgm_asset_id.clone())
            .collect();
        let items: Vec<String> = assets
            .iter()
            .filter(|asset| ids.contains(&asset.id) && asset.source == "Wikimedia Commons")
            .map(|asset| {
                let author: String = asset
                    .attribution
                    .as_deref()
                    .unwrap_or("作者见来源页")
                    .chars()
                    .take(50)
                    .collect();
                let license: String = asset
                    .license
                    .as_deref()
                    .unwrap_or("授权见来源页")
                    .chars()
                    .take(30)
                    .collect();
                format!(
                    "{author}｜{license}｜{}",
                    asset.source_url.as_deref().unwrap_or("")
                )
            })
            .collect();
        if !items.is_empty() {
            credits = format!("\n\n公开素材来源：\n{}", items.join("\n"));
        }
    }
    let reserved = tags.chars().count() + credits.chars().count();
    let description: String = job
        .description
        .chars()
        .take(1000usize.saturating_sub(reserved))
        .collect();
    format!("{description}{tags}{credits}")
}

pub fn mark_published(app: &AppHandle, mut job: VideoJob) -> Result<VideoJob, String> {
    if !matches!(
        job.publish_status.as_str(),
        "ready"
            | "uploading"
            | "publishing"
            | "review"
            | "verification"
            | "unknown"
            | "publish_failed"
            | "published"
    ) {
        return Err("请先把完整成片交给小红书创作者页".into());
    }
    job.publish_status = "published".into();
    job.published_at = Some(chrono::Local::now().to_rfc3339());
    job.publish_message = Some("由用户确认已在小红书发布；此处仅记录本地状态".into());
    job.updated_at = chrono::Local::now().to_rfc3339();
    save_job(app, &job)?;
    Ok(job)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_job() -> VideoJob {
        let mut job = VideoJob::new(None);
        job.title = "山谷晨光".into();
        job.description = "云雾散开的时候".into();
        job.tags = vec!["#风景".into(), "治愈".into()];
        job.output_path = Some("D:\\成片目录\\final video.mp4".into());
        job.cover_path = Some("D:\\成片目录\\cover.jpg".into());
        job
    }

    #[test]
    fn split_args_handles_quotes_spaces_and_escaped_quotes() {
        let args = split_args(r#"douyin upload --file "{video}" --tag 'a b' --empty="" --note="say \"hi\"" plain"#).unwrap();
        assert_eq!(
            args,
            vec![
                "douyin", "upload", "--file", "{video}", "--tag", "a b", "--empty=",
                "--note=say \"hi\"", "plain"
            ]
        );
    }

    #[test]
    fn split_args_rejects_unclosed_quotes() {
        assert!(split_args(r#"--file "D:\video.mp4"#).is_err());
    }

    #[test]
    fn build_args_keeps_paths_with_spaces_as_single_argument() {
        let job = sample_job();
        let args = build_douyin_args(
            r#"douyin upload-video --file "{video}" --title "{title}" --tags "{tags}" --desc "{desc}" --bgm "{bgm}""#,
            &job,
            &[],
            "卡农 钢琴",
        )
        .unwrap();
        assert_eq!(args[0], "douyin");
        assert_eq!(args[3], "D:\\成片目录\\final video.mp4");
        assert_eq!(args[5], "山谷晨光");
        assert_eq!(args[7], "风景,治愈");
        assert!(args[9].contains("云雾散开的时候"));
        assert!(args[9].contains("#风景 #治愈"));
        assert_eq!(args[11], "卡农 钢琴");
    }

    #[test]
    fn build_args_requires_video_placeholder() {
        let job = sample_job();
        assert!(build_douyin_args("--title {title}", &job, &[], "纯音乐").is_err());
    }
}
