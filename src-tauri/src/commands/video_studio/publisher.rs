use super::{
    model::{VideoAsset, VideoConfig, VideoJob},
    store::{self, save_job},
};
use once_cell::sync::Lazy;
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager};

static DOUYIN_RUNNING: AtomicBool = AtomicBool::new(false);
static XHS_RUNNING: AtomicBool = AtomicBool::new(false);
static XHS_LOGIN_RUNNING: AtomicBool = AtomicBool::new(false);
static DOUYIN_LOGIN_RUNNING: AtomicBool = AtomicBool::new(false);
static ENV_SETUP_LOCK: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));
static SYSTEM_PYTHON_CACHE: Lazy<parking_lot::Mutex<Option<PathBuf>>> =
    Lazy::new(|| parking_lot::Mutex::new(None));
const DOUYIN_TIMEOUT_SECS: u64 = 15 * 60;
const DOUYIN_SCRIPT_NAME: &str = "douyin_upload_cli.py";
const XHS_SCRIPT_NAME: &str = "xhs_upload_cli.py";
const DOUYIN_ACCOUNT: &str = "main";

struct DouyinLoginGuard;
impl Drop for DouyinLoginGuard {
    fn drop(&mut self) {
        DOUYIN_LOGIN_RUNNING.store(false, Ordering::SeqCst);
    }
}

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
    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.douyin_cli_path, DOUYIN_SCRIPT_NAME).await?;
    config.douyin_cli_path = python;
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

    let mut command = publisher_command(app, &config.douyin_cli_path, &args)?;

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
    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.xhs_cli_path, XHS_SCRIPT_NAME).await?;
    config.xhs_cli_path = python;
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

    let mut command = publisher_command(app, &config.xhs_cli_path, &args)?;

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

fn script_path_from_template(template: &str, label: &str) -> Result<PathBuf, String> {
    let tokens = split_args(template)?;
    let script = tokens
        .first()
        .map(PathBuf::from)
        .ok_or_else(|| format!("请在{label}参数模板首位填写上传脚本路径"))?;
    if !script.is_file() {
        return Err(format!("未找到{label}脚本文件：{}", script.display()));
    }
    Ok(script)
}

fn flag_value(template: &str, flag: &str, fallback: &str) -> String {
    if let Ok(tokens) = split_args(template) {
        if let Some(index) = tokens.iter().position(|token| token == flag) {
            if let Some(value) = tokens.get(index + 1).filter(|value| !value.trim().is_empty()) {
                return value.trim().to_string();
            }
        }
    }
    fallback.to_string()
}

fn publisher_command(
    app: &AppHandle,
    program: &str,
    args: &[String],
) -> Result<tokio::process::Command, String> {
    let data_dir = store::data_dir(app)?;
    let mut command = tokio::process::Command::new(program.trim());
    command
        .args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("GOLDEARTH_VIDEO_DATA_DIR", data_dir)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    Ok(command)
}

async fn run_probe(program: &str, args: &[&str], timeout_secs: u64) -> std::io::Result<std::process::Output> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    match tokio::time::timeout(Duration::from_secs(timeout_secs), command.output()).await {
        Ok(result) => result,
        Err(_) => Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "command timed out")),
    }
}

async fn run_setup_step(program: &str, args: &[String], timeout_secs: u64) -> Result<std::process::Output, String> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUNBUFFERED", "1")
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    tokio::time::timeout(Duration::from_secs(timeout_secs), command.output())
        .await
        .map_err(|_| format!("环境初始化步骤超时：{program}"))?
        .map_err(|error| format!("无法启动 {program}：{error}"))
}

pub async fn login_xiaohongshu(app: &AppHandle) -> Result<String, String> {
    if XHS_RUNNING.load(Ordering::SeqCst) {
        return Err("小红书上传任务正在执行，请完成后再扫码登录".into());
    }
    XHS_LOGIN_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "小红书登录窗口已经打开，请在浏览器窗口中扫码")?;
    let _guard = XhsLoginGuard;

    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.xhs_cli_path, XHS_SCRIPT_NAME).await?;
    config.xhs_cli_path = python;
    if config.xhs_cli_path.trim().is_empty() {
        return Err("请先在小红书 CLI 设置中配置程序路径".into());
    }
    let script = script_path_from_template(&config.xhs_cli_args, "小红书")?;
    let args = vec![
        script.to_string_lossy().to_string(),
        "--login".into(),
        "--timeout".into(),
        "300".into(),
    ];
    let mut command = publisher_command(app, &config.xhs_cli_path, &args)?;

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
    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.xhs_cli_path, XHS_SCRIPT_NAME).await?;
    config.xhs_cli_path = python;
    if config.xhs_cli_path.trim().is_empty() {
        return Err("请先在小红书 CLI 设置中配置程序路径".into());
    }
    let script = script_path_from_template(&config.xhs_cli_args, "小红书")?;
    let args = vec![script.to_string_lossy().to_string(), "--check".into()];
    let mut command = publisher_command(app, &config.xhs_cli_path, &args)?;
    let output = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "检查小红书登录状态超时".to_string())?
        .map_err(|e| format!("无法启动小红书状态检查：{e}"))?;
    Ok(output.status.success())
}

pub async fn login_douyin(app: &AppHandle) -> Result<String, String> {
    if DOUYIN_RUNNING.load(Ordering::SeqCst) {
        return Err("抖音上传任务正在执行，请完成后再扫码登录".into());
    }
    DOUYIN_LOGIN_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "抖音登录窗口已经打开，请在浏览器窗口中扫码")?;
    let _guard = DouyinLoginGuard;

    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.douyin_cli_path, DOUYIN_SCRIPT_NAME).await?;
    config.douyin_cli_path = python;
    let script = script_path_from_template(&config.douyin_cli_args, "抖音")?;
    let account = flag_value(&config.douyin_cli_args, "--account", DOUYIN_ACCOUNT);
    let args = vec![
        script.to_string_lossy().to_string(),
        "--account".into(),
        account,
        "--login".into(),
        "--timeout".into(),
        "300".into(),
        "--headed".into(),
    ];
    let mut command = publisher_command(app, &config.douyin_cli_path, &args)?;
    let result = tokio::time::timeout(Duration::from_secs(330), command.output()).await;
    match result {
        Err(_) => Err("抖音扫码登录超时（5 分半），已关闭登录进程；请确认窗口已关闭后重试".into()),
        Ok(Err(error)) => Err(format!("无法启动抖音登录流程：{error}")),
        Ok(Ok(output)) if output.status.success() => {
            Ok("抖音扫码登录成功，专用浏览器登录档案已更新".into())
        }
        Ok(Ok(output)) => {
            let stdout = String::from_utf8_lossy(&output.stdout);
            let last_log = stdout
                .lines()
                .map(str::trim)
                .filter(|line| line.contains("[douyin-upload]"))
                .next_back()
                .map(|line| tail_chars(line, 160))
                .unwrap_or_else(|| tail_chars(&String::from_utf8_lossy(&output.stderr), 160));
            Err(format!("抖音登录未完成：{last_log}"))
        }
    }
}

pub async fn check_douyin_auth(app: &AppHandle) -> Result<bool, String> {
    if DOUYIN_RUNNING.load(Ordering::SeqCst) || DOUYIN_LOGIN_RUNNING.load(Ordering::SeqCst) {
        return Err("抖音上传或登录窗口正在运行，请完成后再检查登录状态".into());
    }
    let mut config = store::config(app);
    let python = ensure_cli_python(app, &config, &config.douyin_cli_path, DOUYIN_SCRIPT_NAME).await?;
    config.douyin_cli_path = python;
    let script = script_path_from_template(&config.douyin_cli_args, "抖音")?;
    let account = flag_value(&config.douyin_cli_args, "--account", DOUYIN_ACCOUNT);
    let args = vec![
        script.to_string_lossy().to_string(),
        "--account".into(),
        account,
        "--check".into(),
    ];
    let mut command = publisher_command(app, &config.douyin_cli_path, &args)?;
    let output = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "检查抖音登录状态超时".to_string())?
        .map_err(|e| format!("无法启动抖音状态检查：{e}"))?;
    Ok(output.status.success())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublisherEnvStatus {
    pub python_path: String,
    pub script_dir: String,
    pub playwright_ready: bool,
    pub message: String,
}

fn clean_path(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let value = path.to_string_lossy();
        if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(disk) = value.strip_prefix(r"\\?\") {
            if disk.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(disk);
            }
        }
    }
    path
}

fn publisher_script_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(resources) = app.path().resource_dir() {
        candidates.push(clean_path(resources).join("resources").join("video-publisher"));
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/video-publisher"));
    for dir in &candidates {
        if dir.join(DOUYIN_SCRIPT_NAME).is_file() && dir.join(XHS_SCRIPT_NAME).is_file() {
            return Ok(clean_path(dir.clone()));
        }
    }
    Err(format!(
        "未找到内置发布脚本目录（已检查：{}），请重新安装或拉取完整代码",
        candidates
            .iter()
            .map(|path| path.display().to_string())
            .collect::<Vec<_>>()
            .join("；")
    ))
}

fn venv_python_path(env_dir: &Path) -> PathBuf {
    #[cfg(windows)]
    return env_dir.join("Scripts").join("python.exe");
    #[cfg(not(windows))]
    return env_dir.join("bin").join("python");
}

fn where_paths(command: &str) -> Vec<PathBuf> {
    let mut cmd = std::process::Command::new("where");
    cmd.arg(command)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let Ok(output) = cmd.output() else {
        return Vec::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.to_ascii_lowercase().contains("windowsapps"))
        .map(PathBuf::from)
        .collect()
}

fn system_python_path() -> PathBuf {
    if let Some(cached) = SYSTEM_PYTHON_CACHE.lock().clone() {
        return cached;
    }
    let resolved = std::env::var("GOLDEARTH_PYTHON")
        .ok()
        .map(|value| PathBuf::from(value.trim()))
        .filter(|path| !value_is_empty(path))
        .or_else(|| {
            if cfg!(windows) {
                where_paths("python").into_iter().next()
            } else {
                where_paths("python3").into_iter().next()
            }
        })
        .unwrap_or_else(|| PathBuf::from(if cfg!(windows) { "python" } else { "python3" }));
    *SYSTEM_PYTHON_CACHE.lock() = Some(resolved.clone());
    resolved
}

fn value_is_empty(path: &Path) -> bool {
    path.as_os_str().is_empty()
}

fn default_python_path(app: &AppHandle) -> PathBuf {
    if let Ok(data_dir) = store::data_dir(app) {
        let venv = venv_python_path(&data_dir.join("publisher-env"));
        if venv.is_file() {
            return clean_path(venv);
        }
    }
    system_python_path()
}

fn default_douyin_args(script: &Path) -> String {
    format!(
        "\"{}\" --account {DOUYIN_ACCOUNT} --file \"{{video}}\" --title \"{{title}}\" --desc \"{{body}}\" --tags \"{{tags}}\" --bgm \"{{bgm}}\" --headed",
        clean_path(script.to_path_buf()).display()
    )
}

fn default_xhs_args(script: &Path) -> String {
    format!(
        "\"{}\" --file \"{{video}}\" --title \"{{title}}\" --desc \"{{body}}\" --tags \"{{tags}}\"",
        clean_path(script.to_path_buf()).display()
    )
}

fn broken_executable(value: &str) -> bool {
    let value = value.trim();
    if value.is_empty() {
        return true;
    }
    if value.contains('\\') || value.contains('/') || value.contains(':') {
        !Path::new(value).is_file()
    } else {
        false
    }
}

fn script_template_broken(template: &str, script_name: &str) -> bool {
    if template.trim().is_empty() {
        return true;
    }
    if !template.contains(script_name) {
        return false;
    }
    match split_args(template).ok().and_then(|tokens| tokens.first().map(PathBuf::from)) {
        Some(path) => !path.is_file(),
        None => true,
    }
}

pub fn hydrate_cli_config(app: &AppHandle, config: &mut VideoConfig) {
    let Ok(dir) = publisher_script_dir(app) else {
        return;
    };
    if script_template_broken(&config.douyin_cli_args, DOUYIN_SCRIPT_NAME) {
        config.douyin_cli_args = default_douyin_args(&dir.join(DOUYIN_SCRIPT_NAME));
    }
    if script_template_broken(&config.xhs_cli_args, XHS_SCRIPT_NAME) {
        config.xhs_cli_args = default_xhs_args(&dir.join(XHS_SCRIPT_NAME));
    }
    if broken_executable(&config.douyin_cli_path) {
        config.douyin_cli_path = default_python_path(app).to_string_lossy().to_string();
    }
    if broken_executable(&config.xhs_cli_path) {
        config.xhs_cli_path = default_python_path(app).to_string_lossy().to_string();
    }
}

async fn python_has_playwright(program: &str) -> bool {
    if program.trim().is_empty() {
        return false;
    }
    run_probe(program.trim(), &["-c", "import playwright"], 30)
        .await
        .map(|output| output.status.success())
        .unwrap_or(false)
}

async fn is_valid_base_python(program: &str) -> bool {
    run_probe(
        program,
        &["-c", "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)"],
        30,
    )
    .await
    .map(|output| output.status.success())
    .unwrap_or(false)
}

fn well_known_python_dirs() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push(PathBuf::from(local).join("Programs/Python"));
    }
    if let Some(pf) = std::env::var_os("ProgramFiles") {
        roots.push(PathBuf::from(pf));
    }
    let mut found = Vec::new();
    for root in roots {
        if let Ok(entries) = std::fs::read_dir(root) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with("Python3") {
                    let exe = entry.path().join("python.exe");
                    if exe.is_file() {
                        found.push(exe);
                    }
                }
            }
        }
    }
    found.sort_by(|a, b| b.cmp(a));
    found
}

async fn find_base_python(hint: &str) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    for value in [
        hint.trim().to_string(),
        std::env::var("GOLDEARTH_PYTHON").unwrap_or_default(),
    ] {
        if !value.is_empty() {
            candidates.push(value);
        }
    }
    candidates.extend(where_paths("python").into_iter().map(|p| p.to_string_lossy().to_string()));
    if let Ok(output) = run_probe("py", &["-3", "-c", "import sys; print(sys.executable)"], 15).await {
        let line = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .last()
            .unwrap_or("")
            .to_string();
        if !line.is_empty() {
            candidates.push(line);
        }
    }
    candidates.extend(well_known_python_dirs().into_iter().map(|p| p.to_string_lossy().to_string()));
    if cfg!(not(windows)) {
        candidates.push("python3".into());
    }

    let mut non_managed = Vec::new();
    let mut managed = Vec::new();
    for item in candidates {
        if item.contains("publisher-env") {
            managed.push(item);
        } else {
            non_managed.push(item);
        }
    }
    non_managed.extend(managed);
    let mut seen = std::collections::HashSet::new();
    for candidate in non_managed {
        if !seen.insert(candidate.clone()) {
            continue;
        }
        if is_valid_base_python(&candidate).await {
            return Some(candidate);
        }
    }
    None
}

async fn bootstrap_managed_env(app: &AppHandle, hint: &str) -> Result<PathBuf, String> {
    let _guard = ENV_SETUP_LOCK.lock().await;
    let data_dir = store::data_dir(app)?;
    let env_dir = data_dir.join("publisher-env");
    let venv_py = clean_path(venv_python_path(&env_dir));
    let venv_str = venv_py.to_string_lossy().to_string();
    if venv_py.is_file() && python_has_playwright(&venv_str).await {
        return Ok(venv_py);
    }

    let base = match find_base_python(hint).await {
        Some(base) => base,
        None => {
            #[cfg(windows)]
            {
                let winget_args = [
                    "install", "--exact", "--id", "Python.Python.3.12", "--scope", "user", "--silent",
                    "--accept-package-agreements", "--accept-source-agreements",
                ];
                let _ = run_probe("winget", &winget_args, 900).await;
                *SYSTEM_PYTHON_CACHE.lock() = None;
                if let Some(found) = find_base_python(hint).await {
                    found
                } else {
                    return Err("未找到 Python 3.9+，且通过 winget 自动安装 Python 3.12 未成功。请先安装 Python 3.12（勾选 Add to PATH），再点击「一键初始化/修复上传环境」".into());
                }
            }
            #[cfg(not(windows))]
            {
                return Err("未找到 Python 3.9+，请先安装 Python 3（如 sudo apt install python3-venv）后重试".into());
            }
        }
    };

    if !venv_py.is_file() {
        let args = vec!["-m".into(), "venv".into(), env_dir.to_string_lossy().to_string()];
        let output = run_setup_step(&base, &args, 300).await?;
        if !output.status.success() {
            return Err(format!(
                "创建 Python 虚拟环境失败：{}",
                tail_chars(&String::from_utf8_lossy(&output.stderr), 500)
            ));
        }
    }

    if !python_has_playwright(&venv_str).await {
        let pip_args = vec![
            "-m".into(),
            "pip".into(),
            "install".into(),
            "--disable-pip-version-check".into(),
            "playwright>=1.40,<2".into(),
        ];
        let first = run_setup_step(&venv_str, &pip_args, 900).await;
        let pip_ok = match &first {
            Ok(output) => output.status.success(),
            Err(_) => false,
        };
        if !pip_ok {
            let mirror_args = vec![
                "-m".into(),
                "pip".into(),
                "install".into(),
                "--disable-pip-version-check".into(),
                "-i".into(),
                "https://pypi.tuna.tsinghua.edu.cn/simple".into(),
                "playwright>=1.40,<2".into(),
            ];
            let second = run_setup_step(&venv_str, &mirror_args, 900).await.map_err(|error| format!("安装 Playwright 失败：{error}"))?;
            if !second.status.success() {
                return Err(format!(
                    "安装 Playwright 失败（官方源与清华镜像均未成功）：{}",
                    tail_chars(&String::from_utf8_lossy(&second.stderr), 500)
                ));
            }
        }
    }

    let browser_args = vec![
        "-m".into(),
        "playwright".into(),
        "install".into(),
        "chromium".into(),
    ];
    let _ = run_setup_step(&venv_str, &browser_args, 900).await;
    *SYSTEM_PYTHON_CACHE.lock() = None;

    if !python_has_playwright(&venv_str).await {
        return Err("Python 虚拟环境已创建，但 Playwright 仍无法导入，请重试「一键初始化/修复上传环境」".into());
    }
    Ok(venv_py)
}

async fn ensure_cli_python(
    app: &AppHandle,
    config: &VideoConfig,
    configured_program: &str,
    script_name: &str,
) -> Result<String, String> {
    let uses_builtin = if script_name == DOUYIN_SCRIPT_NAME {
        config.douyin_cli_args.contains(DOUYIN_SCRIPT_NAME)
    } else {
        config.xhs_cli_args.contains(XHS_SCRIPT_NAME)
    };
    if !uses_builtin {
        return Ok(configured_program.trim().to_string());
    }
    if python_has_playwright(configured_program).await {
        return Ok(configured_program.trim().to_string());
    }
    let venv = bootstrap_managed_env(app, configured_program).await?;
    let venv_str = venv.to_string_lossy().to_string();
    let mut saved = store::config(app);
    if saved.douyin_cli_args.contains(DOUYIN_SCRIPT_NAME) {
        saved.douyin_cli_path = venv_str.clone();
    }
    if saved.xhs_cli_args.contains(XHS_SCRIPT_NAME) {
        saved.xhs_cli_path = venv_str.clone();
    }
    let _ = store::save_config(app, saved);
    Ok(venv_str)
}

pub async fn setup_publisher_env(app: &AppHandle) -> Result<PublisherEnvStatus, String> {
    let script_dir = publisher_script_dir(app)?;
    let venv = bootstrap_managed_env(app, "python").await?;
    let venv_str = venv.to_string_lossy().to_string();
    let mut saved = store::config(app);
    if saved.douyin_cli_args.contains(DOUYIN_SCRIPT_NAME) {
        saved.douyin_cli_path = venv_str.clone();
    }
    if saved.xhs_cli_args.contains(XHS_SCRIPT_NAME) {
        saved.xhs_cli_path = venv_str.clone();
    }
    store::save_config(app, saved)?;
    Ok(PublisherEnvStatus {
        python_path: venv_str,
        script_dir: script_dir.to_string_lossy().to_string(),
        playwright_ready: true,
        message: "上传环境已就绪：托管 Python venv + Playwright 可用，浏览器优先复用本机 Chrome / Edge，登录档案保存在应用数据目录".into(),
    })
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

    #[test]
    fn builtin_defaults_parse_into_complete_invocations() {
        let dir = Path::new("D:\\发布工具目录\\内置脚本");
        let douyin = default_douyin_args(&dir.join(DOUYIN_SCRIPT_NAME));
        let tokens = split_args(&douyin).unwrap();
        assert_eq!(tokens[0], "D:\\发布工具目录\\内置脚本\\douyin_upload_cli.py");
        assert_eq!(flag_value(&douyin, "--account", ""), "main");
        let job = sample_job();
        let expanded = build_douyin_args(&douyin, &job, &[], "").unwrap();
        assert!(expanded.contains(&"D:\\成片目录\\final video.mp4".to_string()));
        assert!(expanded.windows(2).any(|pair| pair == ["--bgm", ""]));

        let xhs = default_xhs_args(&dir.join(XHS_SCRIPT_NAME));
        let xhs_tokens = split_args(&xhs).unwrap();
        assert_eq!(xhs_tokens[0], "D:\\发布工具目录\\内置脚本\\xhs_upload_cli.py");
        assert!(!script_template_broken("custom-tool --file {video}", DOUYIN_SCRIPT_NAME));
        assert!(script_template_broken(&xhs, XHS_SCRIPT_NAME));
    }

    #[test]
    fn broken_executable_detects_paths_but_allows_path_commands() {
        assert!(broken_executable(""));
        assert!(broken_executable("C:\\nonexistent-goldearth-dir\\python.exe"));
        assert!(!broken_executable("python"));
        assert!(!broken_executable("py"));
    }
}
