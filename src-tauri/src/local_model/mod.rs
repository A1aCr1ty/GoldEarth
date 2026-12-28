//! 本地模型接入（Strata）。
//!
//! Strata 是一个本地推理服务端：它把装好的模型（比如 Qwen4）跑成一个
//! OpenAI 兼容的 HTTP 服务。这里只做三件事：
//!
//! 1. **发现**：装了哪些模型、保存了哪些运行配置（profile）、哪个正在服务；
//! 2. **启停**：用 `strata runtime start/stop` 拉起或停掉由 App 拥有的实例；
//! 3. **对话**：走 `/v1/chat/completions` 流式接口，把增量交给 Agent 事件。
//!
//! 启动出来的实例带 `--die-with-pid <App 进程号>`：App 退出时模型服务跟着停，
//! 不会在后台留一个占着显存/内存的进程。
//!
//! 本模块不依赖 Tauri 状态，命令层在 `commands/local_model.rs`；
//! Agent 侧入口是 [`spawn_local_run`]。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;
use tokio::sync::oneshot;

use crate::agents::{RunRegistry, StreamEvent, StreamPump, DONE_EVENT, STREAM_EVENT};
use crate::db::models::{Agent, AgentRun, AgentRunStatus};

/// 一轮本地对话最多带多少轮历史（每轮 = 一问一答）。
const HISTORY_TURNS: usize = 6;
/// 发现类命令（列模型、列配置、查状态）单次最多等多久。
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(45);
/// 停止实例要等它把在跑的推理排空，给足时间。
const STOP_TIMEOUT: Duration = Duration::from_secs(180);

// ===== 对外数据结构（前端直接消费） =====

/// Strata 里装好的一个模型。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelInfo {
    pub id: String,
    pub name: String,
    pub display_name: Option<String>,
    pub base_model: Option<String>,
    pub display_family: Option<String>,
    /// present / missing 之类；缺失时模型跑不起来。
    pub component_status: Option<String>,
    pub missing: Vec<String>,
    pub custom_bytes: Option<u64>,
}

/// 一个保存好的运行配置（Strata 叫 profile）：决定跑哪个模型、多大上下文、哪个端口。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProfileInfo {
    pub id: String,
    pub revision: Option<String>,
    pub source_config: Option<String>,
    /// 这个配置跑的模型 id。
    pub model_name: Option<String>,
    pub host: String,
    pub port: u16,
    /// 没在运行时也能算出来的地址，界面上用来展示「启动后会监听哪里」。
    pub base_url: String,
    pub max_context: Option<u64>,
    /// ready / stopped / starting / unknown
    pub state: String,
    pub model_state: Option<String>,
    pub api_url: Option<String>,
    pub owner_id: Option<String>,
    pub instance_id: Option<String>,
    /// 服务实际报告的模型 id（就绪后从 `/v1/models` 读）。
    pub served_model: Option<String>,
    pub error: Option<String>,
}

/// Agent 页「本地模型」面板的完整快照。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelOverview {
    pub cli_found: bool,
    pub cli_path: Option<String>,
    pub version: Option<String>,
    pub models: Vec<LocalModelInfo>,
    pub profiles: Vec<LocalProfileInfo>,
    pub error: Option<String>,
}

/// `strata runtime status` 的原始字段。
#[derive(Clone, Debug, Default, Deserialize)]
struct RuntimeStatus {
    #[serde(default)]
    state: String,
    #[serde(default)]
    api_url: Option<String>,
    #[serde(default)]
    owner_id: Option<String>,
    #[serde(default)]
    instance_id: Option<String>,
    #[serde(default)]
    model_state: Option<String>,
}

// ===== 命令行定位与调用 =====

/// 找到 `strata` 可执行文件。
///
/// 顺序：环境变量 `STRATA_CLI` → Windows 默认安装位置 → PATH。
/// 不复用「外部 Agent 可执行文件地址」那个设置：那是给 codex / kimi 用的，
/// 填成别的程序时会把 Strata 也带歪。
pub fn strata_program() -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("STRATA_CLI") {
        let path = PathBuf::from(raw);
        if path.is_file() {
            return Some(path);
        }
    }

    #[cfg(windows)]
    {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            for name in ["strata.cmd", "strata.exe", "strata.bat"] {
                let candidate = PathBuf::from(&local)
                    .join("Strata")
                    .join("terminal")
                    .join("current")
                    .join("bin")
                    .join(name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
    let path = std::env::var_os("PATH").unwrap_or_default();
    for dir in std::env::split_paths(&path) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        for ext in exts.split(';').filter(|e| !e.is_empty()) {
            let candidate = dir.join(format!("strata{ext}"));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let bare = dir.join("strata");
        if bare.is_file() {
            return Some(bare);
        }
    }
    None
}

/// `.cmd` / `.bat` 只能交给 cmd.exe 跑，命令行拼法与外部 Agent 保持一致。
fn strata_command(program: &Path, args: &[String]) -> Command {
    if crate::agents::is_batch_file(program) {
        crate::agents::build_via_cmd(program, args, None)
    } else {
        let mut command = Command::new(program);
        command.args(args);
        command
    }
}

fn truncate(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max).collect();
    format!("{head}…")
}

/// Strata 的 `--json` 输出有时前后带提示行，这里只把 JSON 那一段取出来。
pub fn parse_json_payload(stdout: &str) -> Option<Value> {
    let trimmed = stdout.trim();
    if let Ok(value) = serde_json::from_str::<Value>(trimmed) {
        return Some(value);
    }
    let start = trimmed.find('{')?;
    let end = trimmed.rfind('}')?;
    if end <= start {
        return None;
    }
    serde_json::from_str::<Value>(&trimmed[start..=end]).ok()
}

/// 跑一次 strata 并把 `--json` 结果解析出来；`ok: false` 视为失败。
async fn run_strata_json(
    program: &Path,
    args: &[String],
    timeout: Duration,
) -> Result<Value, String> {
    let mut command = strata_command(program, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let output = tokio::time::timeout(timeout, command.output())
        .await
        .map_err(|_| format!("strata 命令超时（{} 秒）：{}", timeout.as_secs(), args.join(" ")))?
        .map_err(|e| format!("无法运行 strata：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let value = parse_json_payload(&stdout).ok_or_else(|| {
        let detail = if stderr.trim().is_empty() { stdout } else { stderr };
        format!("strata 返回了无法解析的结果：{}", truncate(&detail, 400))
    })?;
    if value.get("ok").and_then(Value::as_bool) == Some(false) {
        let message = value
            .pointer("/error/message")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        return Err(message.to_string());
    }
    Ok(value)
}

/// 跑一次 strata，只要它的文本输出（`--version` 这类没有 JSON 的命令）。
async fn run_strata_text(program: &Path, args: &[String], timeout: Duration) -> Result<String, String> {
    let mut command = strata_command(program, args);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let output = tokio::time::timeout(timeout, command.output())
        .await
        .map_err(|_| format!("strata 命令超时（{} 秒）", timeout.as_secs()))?
        .map_err(|e| format!("无法运行 strata：{e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    let text = if stdout.trim().is_empty() { stderr } else { stdout };
    Ok(text.trim().to_string())
}

fn string_field(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|s| !s.is_empty())
}

// ===== 发现 =====

fn parse_models(value: &Value) -> Vec<LocalModelInfo> {
    value
        .get("models")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| LocalModelInfo {
                    id: string_field(item, "/id").unwrap_or_default(),
                    name: string_field(item, "/name").unwrap_or_default(),
                    display_name: string_field(item, "/display_name"),
                    base_model: string_field(item, "/base_model"),
                    display_family: string_field(item, "/display_family"),
                    component_status: string_field(item, "/component_status"),
                    missing: item
                        .get("missing")
                        .and_then(Value::as_array)
                        .map(|list| {
                            list.iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default(),
                    custom_bytes: item.get("custom_bytes").and_then(Value::as_u64),
                })
                .collect()
        })
        .unwrap_or_default()
}

async fn runtime_status(program: &Path, profile: &str) -> RuntimeStatus {
    let args = vec![
        "runtime".to_string(),
        "status".to_string(),
        "--profile".to_string(),
        profile.to_string(),
        "--json".to_string(),
    ];
    match run_strata_json(program, &args, DISCOVERY_TIMEOUT).await {
        Ok(value) => RuntimeStatus {
            state: string_field(&value, "/state").unwrap_or_else(|| "unknown".to_string()),
            api_url: string_field(&value, "/api_url"),
            owner_id: string_field(&value, "/owner_id"),
            instance_id: string_field(&value, "/instance_id"),
            model_state: string_field(&value, "/model_state"),
        },
        Err(_) => RuntimeStatus {
            state: "unknown".to_string(),
            ..RuntimeStatus::default()
        },
    }
}

/// 问服务本身「你跑的是哪个模型」。服务没起来就返回 `None`，不算错误。
async fn served_model_id(base_url: &str) -> Option<String> {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?;
    let url = format!("{}/v1/models", base_url.trim_end_matches('/'));
    let mut request = client.get(url);
    if let Some(key) = api_key() {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let value: Value = response.json().await.ok()?;
    string_field(&value, "/data/0/id")
}

/// 某个配置的完整状态：地址、模型、是否就绪。
pub async fn profile_info(program: &Path, profile: &str) -> Result<LocalProfileInfo, String> {
    let profile = profile.trim();
    if profile.is_empty() {
        return Err("没有指定本地模型配置".into());
    }
    let show_args = vec![
        "profile".to_string(),
        "show".to_string(),
        profile.to_string(),
        "--effective".to_string(),
        "--json".to_string(),
    ];
    let shown = run_strata_json(program, &show_args, DISCOVERY_TIMEOUT).await?;

    let host = string_field(&shown, "/profile/overrides/host")
        .or_else(|| string_field(&shown, "/plan/effective/host"))
        .unwrap_or_else(|| "127.0.0.1".to_string());
    let port = shown
        .pointer("/profile/overrides/port")
        .or_else(|| shown.pointer("/plan/effective/port"))
        .and_then(Value::as_u64)
        .unwrap_or(8080) as u16;
    let max_context = shown
        .pointer("/plan/engine_argv")
        .and_then(Value::as_array)
        .and_then(|argv| {
            argv.iter()
                .position(|item| item.as_str() == Some("--max-context"))
                .and_then(|index| argv.get(index + 1))
                .and_then(Value::as_str)
                .and_then(|raw| raw.parse::<u64>().ok())
        });

    let status = runtime_status(program, profile).await;
    let api_url = status.api_url.clone();
    let base_url = api_url
        .clone()
        .unwrap_or_else(|| format!("http://{host}:{port}"));
    let served_model = if status.state == "ready" {
        served_model_id(&base_url).await
    } else {
        None
    };

    Ok(LocalProfileInfo {
        id: profile.to_string(),
        revision: string_field(&shown, "/revision"),
        source_config: string_field(&shown, "/profile/source_config"),
        model_name: string_field(&shown, "/plan/model_name"),
        host,
        port,
        base_url,
        max_context,
        state: status.state,
        model_state: status.model_state,
        api_url,
        owner_id: status.owner_id,
        instance_id: status.instance_id,
        served_model,
        error: None,
    })
}

/// Agent 页要的全部信息：模型、配置、各配置状态。
pub async fn overview() -> LocalModelOverview {
    let Some(program) = strata_program() else {
        return LocalModelOverview {
            cli_found: false,
            error: Some(
                "未找到 Strata 命令行（strata）。请先安装 Strata，或用环境变量 STRATA_CLI 指定可执行文件路径。"
                    .to_string(),
            ),
            ..LocalModelOverview::default()
        };
    };

    let version = run_strata_text(&program, &["--version".to_string()], DISCOVERY_TIMEOUT)
        .await
        .ok()
        .and_then(|text| text.lines().next().map(str::to_string));

    let models = match run_strata_json(
        &program,
        &["models".to_string(), "list".to_string(), "--json".to_string()],
        DISCOVERY_TIMEOUT,
    )
    .await
    {
        Ok(value) => parse_models(&value),
        Err(_) => Vec::new(),
    };

    let profile_ids: Vec<String> = match run_strata_json(
        &program,
        &["profile".to_string(), "list".to_string(), "--json".to_string()],
        DISCOVERY_TIMEOUT,
    )
    .await
    {
        Ok(value) => value
            .get("profiles")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| string_field(item, "/id"))
                    .collect()
            })
            .unwrap_or_default(),
        Err(error) => {
            return LocalModelOverview {
                cli_found: true,
                cli_path: Some(program.display().to_string()),
                version,
                models,
                error: Some(error),
                ..LocalModelOverview::default()
            }
        }
    };

    // 每个配置都要问两次命令行，串行会让面板打开慢好几秒，这里并发查。
    let mut tasks = tokio::task::JoinSet::new();
    for id in profile_ids {
        let program = program.clone();
        tasks.spawn(async move { profile_info(&program, &id).await });
    }
    let mut profiles = Vec::new();
    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok(Ok(info)) => profiles.push(info),
            Ok(Err(error)) => profiles.push(LocalProfileInfo {
                state: "unknown".to_string(),
                error: Some(error),
                ..LocalProfileInfo::default()
            }),
            Err(_) => {}
        }
    }
    profiles.sort_by(|a, b| a.id.cmp(&b.id));

    LocalModelOverview {
        cli_found: true,
        cli_path: Some(program.display().to_string()),
        version,
        models,
        profiles,
        error: None,
    }
}

// ===== 启停 =====

/// 拉起一个配置并等它就绪。`wait_seconds` 是给 Strata 的就绪等待上限。
pub async fn start_profile(profile: &str, wait_seconds: u64) -> Result<LocalProfileInfo, String> {
    let program = strata_program().ok_or_else(|| {
        "未找到 Strata 命令行（strata）。请先安装 Strata，或用环境变量 STRATA_CLI 指定可执行文件路径。"
            .to_string()
    })?;
    let profile = profile.trim();
    if profile.is_empty() {
        return Err("没有指定要启动的本地模型配置".into());
    }
    let wait = wait_seconds.clamp(30, 3600);
    let args = vec![
        "runtime".to_string(),
        "start".to_string(),
        "--profile".to_string(),
        profile.to_string(),
        // App 退出时实例跟着停（先排空再退），不留后台进程占显存。
        "--die-with-pid".to_string(),
        std::process::id().to_string(),
        "--wait".to_string(),
        wait.to_string(),
        "--json".to_string(),
    ];
    run_strata_json(&program, &args, Duration::from_secs(wait + 120)).await?;
    profile_info(&program, profile).await
}

/// 停掉一个配置（会先把在跑的推理排空）。
pub async fn stop_profile(profile: &str) -> Result<LocalProfileInfo, String> {
    let program = strata_program().ok_or_else(|| {
        "未找到 Strata 命令行（strata）。请先安装 Strata，或用环境变量 STRATA_CLI 指定可执行文件路径。"
            .to_string()
    })?;
    let profile = profile.trim();
    if profile.is_empty() {
        return Err("没有指定要停止的本地模型配置".into());
    }
    let args = vec![
        "runtime".to_string(),
        "stop".to_string(),
        "--profile".to_string(),
        profile.to_string(),
        "--json".to_string(),
    ];
    run_strata_json(&program, &args, STOP_TIMEOUT).await?;
    profile_info(&program, profile).await
}

// ===== 对话 =====

/// 本地模型服务默认不校验密钥；用户自己给服务加了密钥时用环境变量传进来。
fn api_key() -> Option<String> {
    std::env::var("STRATA_API_KEY")
        .ok()
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty())
}

/// 按字节攒行：模型回复是按块来的，一个多字节汉字可能跨两块，
/// 先按 `\n` 切字节再解码才不会把字拆坏。
#[derive(Default)]
pub struct LineBuffer {
    buf: Vec<u8>,
}

impl LineBuffer {
    /// 喂进一块数据，返回这次能切出来的完整行。
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut lines = Vec::new();
        while let Some(pos) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            lines.push(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_string());
        }
        lines
    }

    /// 流结束时把最后一行没有换行符的尾巴也交出去。
    pub fn take_rest(&mut self) -> Option<String> {
        if self.buf.is_empty() {
            return None;
        }
        let rest = std::mem::take(&mut self.buf);
        Some(String::from_utf8_lossy(&rest).trim_end_matches(['\r', '\n']).to_string())
    }
}

/// 一条 `data:` 载荷里解析出来的东西。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SseChunk {
    pub content: Option<String>,
    pub reasoning: Option<String>,
    pub finish_reason: Option<String>,
    pub done: bool,
    pub error: Option<String>,
}

/// 解析一条 SSE `data:` 载荷。`[DONE]` 是流结束标记。
pub fn parse_sse_data(payload: &str) -> SseChunk {
    let payload = payload.trim();
    if payload == "[DONE]" {
        return SseChunk {
            done: true,
            ..SseChunk::default()
        };
    }
    let Ok(value) = serde_json::from_str::<Value>(payload) else {
        return SseChunk::default();
    };
    if let Some(message) = value
        .pointer("/error/message")
        .and_then(Value::as_str)
        .or_else(|| value.get("error").and_then(Value::as_str))
    {
        return SseChunk {
            error: Some(message.to_string()),
            ..SseChunk::default()
        };
    }
    let delta = value.pointer("/choices/0/delta");
    let pick = |key: &str| {
        delta
            .and_then(|d| d.get(key))
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    SseChunk {
        content: pick("content"),
        // Strata 把思考过程放在 reasoning_content；别的服务端可能叫 reasoning。
        reasoning: pick("reasoning_content").or_else(|| pick("reasoning")),
        finish_reason: value
            .pointer("/choices/0/finish_reason")
            .and_then(Value::as_str)
            .map(str::to_string),
        done: false,
        error: None,
    }
}

/// 模型回复里的两类增量。
pub enum ChatDelta {
    Reasoning(String),
    Content(String),
}

/// 一轮流式对话的结果。
#[derive(Clone, Debug, Default)]
pub struct ChatOutcome {
    pub text: String,
    pub reasoning: String,
    pub cancelled: bool,
    pub finish_reason: Option<String>,
}

async fn fetch_model_id(client: &reqwest::Client, base_url: &str) -> Result<String, String> {
    let url = format!("{}/v1/models", base_url.trim_end_matches('/'));
    let mut request = client.get(&url);
    if let Some(key) = api_key() {
        request = request.bearer_auth(key);
    }
    let response = request.send().await.map_err(|e| {
        format!("无法连接本地模型服务（{base_url}）：{e}。请先在 Agent 页启动本地模型。")
    })?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "本地模型服务返回 HTTP {status}：{}",
            truncate(&body, 300)
        ));
    }
    let value: Value = response
        .json()
        .await
        .map_err(|e| format!("读取本地模型列表失败：{e}"))?;
    string_field(&value, "/data/0/id").ok_or_else(|| "本地模型服务没有报告任何模型".to_string())
}

/// 对着本地模型服务跑一轮流式对话。
///
/// `on_delta` 每收到一段增量就被调用一次；`cancel` 被触发时立刻收手，
/// 已收到的内容保留在返回值里。
pub async fn stream_chat(
    base_url: &str,
    model: Option<&str>,
    messages: Vec<Value>,
    on_delta: &mut (dyn FnMut(ChatDelta) + Send),
    mut cancel: oneshot::Receiver<()>,
) -> Result<ChatOutcome, String> {
    let base_url = base_url.trim_end_matches('/');
    // 整轮生成可能跑很久，所以只限制建连时间；想中断走取消按钮。
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .map_err(|e| format!("无法创建本地模型请求：{e}"))?;

    let model = match model.map(str::trim).filter(|m| !m.is_empty()) {
        Some(model) => model.to_string(),
        None => fetch_model_id(&client, base_url).await?,
    };

    let mut request = client
        .post(format!("{base_url}/v1/chat/completions"))
        .json(&json!({
            "model": model,
            "stream": true,
            "messages": messages,
        }));
    if let Some(key) = api_key() {
        request = request.bearer_auth(key);
    }

    let response = tokio::select! {
        _ = &mut cancel => return Ok(ChatOutcome { cancelled: true, ..ChatOutcome::default() }),
        sent = request.send() => sent.map_err(|e| format!("请求本地模型失败：{e}"))?,
    };
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "本地模型服务返回 HTTP {status}：{}",
            truncate(&body, 400)
        ));
    }

    let mut response = response;
    let mut lines = LineBuffer::default();
    let mut outcome = ChatOutcome::default();
    let mut finished = false;

    'outer: loop {
        let chunk = tokio::select! {
            _ = &mut cancel => {
                outcome.cancelled = true;
                break 'outer;
            }
            chunk = response.chunk() => chunk.map_err(|e| format!("读取本地模型回复失败：{e}"))?,
        };
        let Some(chunk) = chunk else { break 'outer };
        for line in lines.push(&chunk) {
            let Some(payload) = line.strip_prefix("data:") else { continue };
            let parsed = parse_sse_data(payload);
            if let Some(error) = parsed.error {
                return Err(format!("本地模型返回错误：{error}"));
            }
            if let Some(reasoning) = parsed.reasoning {
                outcome.reasoning.push_str(&reasoning);
                on_delta(ChatDelta::Reasoning(reasoning));
            }
            if let Some(content) = parsed.content {
                outcome.text.push_str(&content);
                on_delta(ChatDelta::Content(content));
            }
            if parsed.finish_reason.is_some() {
                outcome.finish_reason = parsed.finish_reason;
            }
            if parsed.done {
                finished = true;
                break 'outer;
            }
        }
    }

    if !finished {
        if let Some(rest) = lines.take_rest() {
            if let Some(payload) = rest.strip_prefix("data:") {
                let parsed = parse_sse_data(payload);
                if let Some(content) = parsed.content {
                    outcome.text.push_str(&content);
                    on_delta(ChatDelta::Content(content));
                }
            }
        }
    }

    Ok(outcome)
}

// ===== Agent 侧入口 =====

/// 这一轮属于哪个对话作用域（和存储里的分区规则一致）。
fn run_scope(run: &AgentRun) -> Option<&str> {
    if let Some(plan_id) = run.stock_plan_id.as_deref().filter(|id| !id.is_empty()) {
        return Some(plan_id);
    }
    run.note_id
        .as_deref()
        .or(run.stock_code.as_deref())
        .or(run.stock_account_id.as_deref())
        .or(run.library_id.as_deref())
        .filter(|scope| !scope.is_empty())
}

/// 本地模型没有「会话 ID」这回事，续聊靠把同一作用域的历史问答一起发过去。
pub fn build_messages(
    storage: &crate::db::Storage,
    agent: &Agent,
    run: &AgentRun,
    effective_prompt: &str,
) -> Vec<Value> {
    let mut messages: Vec<Value> = Vec::new();
    if let Some(scope) = run_scope(run) {
        let mut history = storage.list_runs_for_scope(scope, &agent.id, HISTORY_TURNS + 1);
        history.retain(|item| item.id != run.id);
        history.truncate(HISTORY_TURNS);
        history.reverse();
        for item in history {
            if item.status != AgentRunStatus::Succeeded || item.output.trim().is_empty() {
                continue;
            }
            messages.push(json!({ "role": "user", "content": item.prompt }));
            messages.push(json!({ "role": "assistant", "content": item.output }));
        }
    }
    messages.push(json!({ "role": "user", "content": effective_prompt }));
    messages
}

/// 跑一轮本地模型对话，结果和外部 Agent 一样落库并发事件。
///
/// Agent 的 `command` 存的是 Strata 配置名；留空则自动挑一个正在服务的配置。
/// `args` 里带 `--hide-thinking` 时不把思考过程流给前端。
pub fn spawn_local_run(
    app: AppHandle,
    storage: Arc<crate::db::Storage>,
    registry: Arc<Mutex<RunRegistry>>,
    run_id: String,
    agent: Agent,
    mut run_record: AgentRun,
    context: Option<String>,
) {
    let (_child_holder, cancel_rx) = registry.lock().create_handle(&run_id);

    let event_run_id = run_id.clone();
    let event_agent_id = agent.id.clone();
    let event_note_id = run_record.note_id.clone();
    let event_library_id = run_record.library_id.clone();
    let stream_app = app.clone();
    let done_app = app.clone();

    let effective_prompt = match context.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        Some(ctx) => format!("{ctx}\n\n{}", run_record.prompt),
        None => run_record.prompt.clone(),
    };
    let messages = build_messages(&storage, &agent, &run_record, &effective_prompt);
    let show_thinking = !agent.args.iter().any(|arg| arg == "--hide-thinking");
    let profile = agent.command.trim().to_string();

    tauri::async_runtime::spawn(async move {
        let mut output = String::new();
        let mut pump = StreamPump::default();
        let mut emit_delta = |text: String| {
            let _ = stream_app.emit(
                STREAM_EVENT,
                StreamEvent {
                    run_id: event_run_id.clone(),
                    agent_id: event_agent_id.clone(),
                    note_id: event_note_id.clone(),
                    library_id: event_library_id.clone(),
                    text,
                },
            );
        };

        let mut thinking_open = false;
        let mut answered = false;
        let result = {
            let mut on_delta = |delta: ChatDelta| {
                let mut push = |text: &str| {
                    output.push_str(text);
                    pump.push(text.to_string(), &mut emit_delta);
                };
                match delta {
                    ChatDelta::Reasoning(text) => {
                        if !show_thinking {
                            return;
                        }
                        if !thinking_open {
                            thinking_open = true;
                            push("【思考过程】\n");
                        }
                        push(&text);
                    }
                    ChatDelta::Content(text) => {
                        if thinking_open && !answered {
                            answered = true;
                            push("\n\n【回答】\n\n");
                        }
                        push(&text);
                    }
                }
            };

            let target = resolve_target(&profile).await;
            match target {
                Ok((base_url, model)) => {
                    stream_chat(&base_url, model.as_deref(), messages, &mut on_delta, cancel_rx).await
                }
                Err(error) => Err(error),
            }
        };
        pump.flush(&mut emit_delta);

        match result {
            Ok(outcome) if outcome.cancelled => {
                run_record.status = AgentRunStatus::Cancelled;
                run_record.error = Some("cancelled by user".into());
            }
            Ok(_) => {
                run_record.status = AgentRunStatus::Succeeded;
            }
            Err(error) => {
                run_record.status = AgentRunStatus::Failed;
                run_record.error = Some(error);
            }
        }
        run_record.output = if output.trim().is_empty() {
            "(无输出)".to_string()
        } else {
            output
        };
        run_record.finished_at = Some(crate::db::now_iso());
        let _ = storage.update_run(run_record.clone());
        let _ = done_app.emit(DONE_EVENT, run_record.clone());
        registry.lock().unregister(&run_id);
    });
}

/// 决定这一轮跟哪个服务说话：地址 + 模型 id。
async fn resolve_target(profile: &str) -> Result<(String, Option<String>), String> {
    let program = strata_program().ok_or_else(|| {
        "未找到 Strata 命令行（strata）。请先安装 Strata，或用环境变量 STRATA_CLI 指定可执行文件路径。"
            .to_string()
    })?;

    if profile.is_empty() {
        // 没指定配置就挑一个正在服务的；一个都没有就直说。
        let snapshot = overview().await;
        let ready = snapshot
            .profiles
            .into_iter()
            .find(|item| item.state == "ready");
        let Some(info) = ready else {
            return Err("没有正在运行的本地模型。请先在 Agent 页的「本地模型」里点「启动」。".into());
        };
        let base_url = info.api_url.unwrap_or(info.base_url);
        let model = served_model_id(&base_url).await;
        return Ok((base_url, model));
    }

    let status = runtime_status(&program, profile).await;
    if status.state != "ready" {
        return Err(format!(
            "本地模型配置「{profile}」没有在运行（当前状态：{}）。请先在 Agent 页的「本地模型」里点「启动」。",
            status.state
        ));
    }
    let base_url = status
        .api_url
        .ok_or_else(|| format!("本地模型配置「{profile}」没有报告服务地址"))?;
    let model = served_model_id(&base_url).await;
    Ok((base_url, model))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_payload_survives_surrounding_noise() {
        let value = parse_json_payload("提示：正在读取\n{\"ok\": true, \"state\": \"ready\"}\n").unwrap();
        assert_eq!(value["state"], "ready");
        assert!(parse_json_payload("没有任何 JSON").is_none());
    }

    #[test]
    fn line_buffer_keeps_multibyte_characters_intact() {
        let mut buffer = LineBuffer::default();
        // 「思」是 3 个字节，故意从中间切开喂进去
        let bytes = "data: 思考\n".as_bytes();
        let (head, tail) = bytes.split_at(8);
        assert!(buffer.push(head).is_empty());
        let lines = buffer.push(tail);
        assert_eq!(lines, vec!["data: 思考".to_string()]);
        assert!(buffer.take_rest().is_none());
    }

    #[test]
    fn line_buffer_returns_unterminated_tail() {
        let mut buffer = LineBuffer::default();
        assert!(buffer.push(b"data: tail").is_empty());
        assert_eq!(buffer.take_rest().as_deref(), Some("data: tail"));
    }

    #[test]
    fn sse_chunk_separates_reasoning_from_content() {
        let reasoning = parse_sse_data(
            r#"{"choices":[{"delta":{"reasoning_content":"想一下"}}]}"#,
        );
        assert_eq!(reasoning.reasoning.as_deref(), Some("想一下"));
        assert!(reasoning.content.is_none());

        let content = parse_sse_data(r#"{"choices":[{"delta":{"content":"答案"},"finish_reason":"stop"}]}"#);
        assert_eq!(content.content.as_deref(), Some("答案"));
        assert_eq!(content.finish_reason.as_deref(), Some("stop"));

        assert!(parse_sse_data("[DONE]").done);
        // keep-alive 之类的注释行不产生任何东西
        assert_eq!(parse_sse_data(""), SseChunk::default());
    }

    #[test]
    fn sse_chunk_reports_server_error() {
        let chunk = parse_sse_data(r#"{"error":{"message":"模型没加载"}}"#);
        assert_eq!(chunk.error.as_deref(), Some("模型没加载"));
    }

    #[test]
    fn models_are_parsed_with_missing_parts() {
        let value = serde_json::json!({
            "models": [{
                "id": "qwen4-custom",
                "name": "Qwen4 Uncensored",
                "display_name": "Qwen4 Uncensored",
                "base_model": "UD-IQ4_XS",
                "component_status": "present",
                "missing": [],
                "custom_bytes": 19922403072u64
            }]
        });
        let models = parse_models(&value);
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "qwen4-custom");
        assert_eq!(models[0].custom_bytes, Some(19922403072));
        assert!(models[0].missing.is_empty());
    }

    /// 真连一次正在运行的本地模型服务，验证 SSE 解析和增量回调。
    ///
    /// 先启动服务：`strata runtime start --profile <配置名>`；
    /// 配置名可用环境变量 `STRATA_TEST_PROFILE` 覆盖。
    #[tokio::test]
    #[ignore = "需要本地模型服务在运行"]
    async fn live_stream_chat_against_running_server() {
        let program = strata_program().expect("找不到 strata");
        let profile = std::env::var("STRATA_TEST_PROFILE")
            .unwrap_or_else(|_| "launch-qwen4-uncensored-32k".to_string());
        let status = runtime_status(&program, &profile).await;
        assert_eq!(status.state, "ready", "请先启动 {profile}");
        let base_url = status.api_url.expect("服务没有报告地址");

        // 发送端要留着：它一掉，`cancel` 立刻就算被触发。
        let (_keep, cancel) = oneshot::channel();
        let mut kinds: Vec<&'static str> = Vec::new();
        let outcome = {
            let mut on_delta = |delta: ChatDelta| match delta {
                ChatDelta::Reasoning(_) => kinds.push("reasoning"),
                ChatDelta::Content(_) => kinds.push("content"),
            };
            stream_chat(
                &base_url,
                None,
                vec![json!({ "role": "user", "content": "只回答一个数字：1+1=?" })],
                &mut on_delta,
                cancel,
            )
            .await
            .expect("对话失败")
        };

        assert!(!outcome.cancelled, "不该被取消");
        assert!(!kinds.is_empty(), "没有收到任何增量");
        println!("收到增量 {} 段", kinds.len());
        println!("思考：{}", outcome.reasoning);
        println!("回答：{}", outcome.text);
        println!("结束原因：{:?}", outcome.finish_reason);
    }

    /// 真跑一遍「启动 → 对话 → 停止」，验证 App 拥有的实例能起来、能在、也能停。
    ///
    /// 会真的把模型加载进内存/显存，耗时几分钟，所以默认跳过。
    #[tokio::test]
    #[ignore = "会真的加载模型并占用显存/内存"]
    async fn live_start_chat_stop_cycle() {
        let profile = std::env::var("STRATA_TEST_PROFILE")
            .unwrap_or_else(|_| "launch-qwen4-uncensored-32k".to_string());

        // 同端口只能跑一个实例，先把可能还在跑的停掉
        let before = stop_profile(&profile).await;
        println!("启动前停止结果：{:?}", before.map(|info| info.state));

        let info = start_profile(&profile, 900).await.expect("启动失败");
        println!("启动后：state={} api={:?} model={:?}", info.state, info.api_url, info.served_model);
        assert_eq!(info.state, "ready", "启动后应就绪");
        assert!(info.served_model.is_some(), "服务应报告模型 id");

        let base_url = info.api_url.clone().expect("服务地址");
        let (_keep, cancel) = oneshot::channel();
        let outcome = {
            let mut on_delta = |_delta: ChatDelta| {};
            stream_chat(
                &base_url,
                info.served_model.as_deref(),
                vec![json!({ "role": "user", "content": "只回答一个数字：2+2=?" })],
                &mut on_delta,
                cancel,
            )
            .await
            .expect("对话失败")
        };
        println!("回答：{}", outcome.text);
        assert!(!outcome.cancelled);

        let stopped = stop_profile(&profile).await.expect("停止失败");
        println!("停止后：state={}", stopped.state);
        assert_ne!(stopped.state, "ready", "停止后不该还是就绪");
    }
}
