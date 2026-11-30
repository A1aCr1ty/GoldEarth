//! 同花顺投资账本在线同步。
//!
//! 通道与 Kimi 的投资账本插件相同：远程 MCP（https://tzzb.10jqka.com.cn/mcp），
//! OAuth2 授权码 + PKCE + 动态客户端注册。授权在本机浏览器完成，
//! token 仅写入本机存储根目录 `data/ledger-oauth.json`，不经过任何第三方。

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::State;

use crate::AppState;

const BASE: &str = "https://tzzb.10jqka.com.cn";
const MCP: &str = "https://tzzb.10jqka.com.cn/mcp";

#[derive(Serialize, Deserialize, Clone)]
struct LedgerToken {
    client_id: String,
    access_token: String,
    refresh_token: Option<String>,
    /// 访问令牌到期的 Unix 秒；过期后需用 refresh_token 换新。
    expires_at: u64,
}

#[derive(Serialize)]
pub struct LedgerStatus {
    connected: bool,
    expires_at: u64,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn token_path(state: &AppState) -> PathBuf {
    state.storage.root().join("data").join("ledger-oauth.json")
}

fn read_token(state: &AppState) -> Option<LedgerToken> {
    let raw = std::fs::read_to_string(token_path(state)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_token(state: &AppState, token: &LedgerToken) -> Result<(), String> {
    let path = token_path(state);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建账本授权目录失败：{e}"))?;
    }
    let body = serde_json::to_string_pretty(token).map_err(|e| e.to_string())?;
    std::fs::write(&path, body).map_err(|e| format!("保存账本授权失败：{e}"))
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("GoldEarth/1.0 (investment-ledger sync)")
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ledger_status(state: State<'_, AppState>) -> LedgerStatus {
    let token = read_token(&state);
    LedgerStatus {
        connected: token.as_ref().map(|t| t.expires_at > now() || t.refresh_token.is_some()).unwrap_or(false),
        expires_at: token.map(|t| t.expires_at).unwrap_or(0),
    }
}

#[tauri::command]
pub fn ledger_disconnect(state: State<'_, AppState>) -> Result<(), String> {
    let path = token_path(&state);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("删除账本授权失败：{e}"))?;
    }
    Ok(())
}

/// 用 PowerShell 的单引号字符串传递 URL，避免 cmd 将 OAuth 查询参数中的 `&` 当作命令分隔符。
#[cfg(windows)]
fn windows_browser_script(url: &str) -> String {
    format!("Start-Process -FilePath '{}'", url.replace('\'', "''"))
}

fn open_browser(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut command = {
        let mut c = std::process::Command::new("powershell");
        c.args(["-NoProfile", "-Command", &windows_browser_script(url)]);
        c
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut c = std::process::Command::new("open");
        c.arg(url);
        c
    };
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let mut command = {
        let mut c = std::process::Command::new("xdg-open");
        c.arg(url);
        c
    };
    command.spawn().map(|_| ()).map_err(|e| format!("无法打开浏览器，请手动访问授权地址：{e}"))
}

/// 从回调请求行解析 code / state，例如 `GET /callback?code=xx&state=yy HTTP/1.1`。
fn parse_callback(request_line: &str) -> Option<(String, String)> {
    let target = request_line.split_whitespace().nth(1)?;
    let query = target.split('?').nth(1)?;
    let mut code = None;
    let mut state = None;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=')?;
        match k {
            "code" => code = Some(v.to_string()),
            "state" => state = Some(v.to_string()),
            _ => {}
        }
    }
    Some((code?, state?))
}

#[tauri::command]
pub async fn ledger_connect(state: State<'_, AppState>) -> Result<LedgerStatus, String> {
    let http = client()?;
    // 1. 回环地址回调，端口由系统分配。
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    // 2. 动态客户端注册（公共客户端，无 secret）。
    let registered: Value = http.post(format!("{BASE}/oauth2/register"))
        .json(&json!({
            "client_name": "GoldEarth",
            "redirect_uris": [redirect_uri],
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
        }))
        .send().await.map_err(|e| format!("注册账本客户端失败：{e}"))?
        .error_for_status().map_err(|e| format!("账本服务端拒绝注册：{e}"))?
        .json().await.map_err(|e| format!("注册响应解析失败：{e}"))?;
    let client_id = registered["client_id"].as_str().ok_or("注册响应缺少 client_id")?.to_string();

    // 3. PKCE + state。
    let verifier = URL_SAFE_NO_PAD.encode(format!("{}{}", uuid::Uuid::new_v4(), uuid::Uuid::new_v4()).as_bytes());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let oauth_state = uuid::Uuid::new_v4().to_string();
    let authorize = format!(
        "{BASE}/oauth2/authorize?response_type=code&client_id={client_id}&redirect_uri={}&state={oauth_state}&code_challenge={challenge}&code_challenge_method=S256",
        urlencoded(&redirect_uri)
    );
    open_browser(&authorize)?;

    // 4. 等待浏览器回调，最多 180 秒。
    let accept = tokio::time::timeout(Duration::from_secs(180), listener.accept()).await;
    let (mut stream, _) = match accept {
        Ok(Ok(pair)) => pair,
        Ok(Err(e)) => return Err(format!("等待授权回调失败：{e}")),
        Err(_) => return Err("授权超时（180 秒），请重试并在浏览器中完成登录授权".into()),
    };
    let request_line = {
        let mut buffer = vec![0u8; 8192];
        let size = stream.read(&mut buffer).await.map_err(|e| format!("读取授权回调失败：{e}"))?;
        String::from_utf8_lossy(&buffer[..size]).lines().next().unwrap_or_default().to_string()
    };
    let (code, returned_state) = parse_callback(request_line.trim()).ok_or("授权回调缺少 code，可能已取消授权")?;
    let body = "<html><meta charset=\"utf-8\"><body style=\"font-family:sans-serif;text-align:center;padding-top:80px\"><h2>授权完成</h2><p>可以关闭本页，返回 GoldEarth 继续同步投资账本。</p></body></html>";
    let response = format!("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
    let _ = stream.write_all(response.as_bytes()).await;
    if returned_state != oauth_state {
        return Err("授权 state 校验失败，已中止连接".into());
    }

    // 5. 授权码换 token。
    let token: Value = http.post(format!("{BASE}/oauth2/token"))
        .form(&[
            ("grant_type", "authorization_code"),
            ("client_id", client_id.as_str()),
            ("code", code.as_str()),
            ("redirect_uri", redirect_uri.as_str()),
            ("code_verifier", verifier.as_str()),
        ])
        .send().await.map_err(|e| format!("换取访问令牌失败：{e}"))?
        .error_for_status().map_err(|e| format!("账本服务端拒绝签发令牌：{e}"))?
        .json().await.map_err(|e| format!("令牌响应解析失败：{e}"))?;
    let token = LedgerToken {
        client_id,
        access_token: token["access_token"].as_str().ok_or("令牌响应缺少 access_token")?.to_string(),
        refresh_token: token["refresh_token"].as_str().map(str::to_string),
        expires_at: now() + token["expires_in"].as_u64().unwrap_or(3600),
    };
    save_token(&state, &token)?;
    Ok(LedgerStatus { connected: true, expires_at: token.expires_at })
}

fn urlencoded(value: &str) -> String {
    value.bytes().map(|b| match b {
        b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
        _ => format!("%{b:02X}"),
    }).collect()
}

async fn refresh_if_needed(state: &AppState, http: &reqwest::Client) -> Result<LedgerToken, String> {
    let token = read_token(state).ok_or("尚未连接投资账本，请先完成浏览器授权")?;
    if token.expires_at > now() + 60 {
        return Ok(token);
    }
    let refresh = token.refresh_token.clone().ok_or("账本授权已过期，请重新连接")?;
    let response: Value = http.post(format!("{BASE}/oauth2/token"))
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", token.client_id.as_str()),
            ("refresh_token", refresh.as_str()),
        ])
        .send().await.map_err(|e| format!("刷新账本授权失败：{e}"))?
        .error_for_status().map_err(|e| format!("账本授权已失效，请重新连接：{e}"))?
        .json().await.map_err(|e| e.to_string())?;
    let next = LedgerToken {
        client_id: token.client_id,
        access_token: response["access_token"].as_str().ok_or("刷新响应缺少 access_token")?.to_string(),
        refresh_token: response["refresh_token"].as_str().map(str::to_string).or(Some(refresh)),
        expires_at: now() + response["expires_in"].as_u64().unwrap_or(3600),
    };
    save_token(state, &next)?;
    Ok(next)
}

/// 从 MCP 响应体取 JSON：支持 application/json 与 text/event-stream（SSE）。
fn parse_mcp_body(body: &str) -> Result<Value, String> {
    if let Ok(value) = serde_json::from_str::<Value>(body) {
        return Ok(value);
    }
    for line in body.lines() {
        if let Some(data) = line.strip_prefix("data:") {
            if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                return Ok(value);
            }
        }
    }
    Err("账本接口返回了无法解析的内容".into())
}

async fn mcp_post(http: &reqwest::Client, token: &str, session: Option<&str>, payload: Value) -> Result<(Option<String>, Value), String> {
    let mut request = http.post(MCP)
        .header("Authorization", format!("Bearer {token}"))
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream")
        .json(&payload);
    if let Some(session) = session {
        request = request.header("Mcp-Session-Id", session);
    }
    let response = request.send().await.map_err(|e| format!("账本接口请求失败：{e}"))?;
    if response.status() == reqwest::StatusCode::UNAUTHORIZED {
        return Err("账本授权已失效，请重新连接".into());
    }
    let status = response.status();
    let session = response.headers().get("mcp-session-id")
        .and_then(|v| v.to_str().ok()).map(str::to_string);
    let text = response.text().await.map_err(|e| e.to_string())?;
    if status == reqwest::StatusCode::ACCEPTED || text.trim().is_empty() {
        return Ok((session, Value::Null));
    }
    if !status.is_success() {
        return Err(format!("账本接口返回错误（{status}）"));
    }
    Ok((session, parse_mcp_body(&text)?))
}

/// 调用一个账本工具，返回 content[0].text 解析后的 JSON（或原文）。
async fn mcp_tool(state: &AppState, http: &reqwest::Client, name: &str, arguments: Value) -> Result<Value, String> {
    let token = refresh_if_needed(state, http).await?;
    let access = token.access_token.as_str();
    let (session, _) = mcp_post(http, access, None, json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": {"name": "GoldEarth", "version": "1.0"}}
    })).await?;
    mcp_post(http, access, session.as_deref(), json!({"jsonrpc": "2.0", "method": "notifications/initialized"})).await?;
    let (_, reply) = mcp_post(http, access, session.as_deref(), json!({
        "jsonrpc": "2.0", "id": 2, "method": "tools/call",
        "params": {"name": name, "arguments": arguments}
    })).await?;
    if reply["isError"].as_bool() == Some(true) {
        return Err(format!("账本工具 {name} 执行失败：{reply}"));
    }
    let text = reply["result"]["content"][0]["text"].as_str()
        .ok_or_else(|| format!("账本工具 {name} 返回格式异常：{reply}"))?;
    Ok(serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_string())))
}

/// 账本账户分组（fund_key / rzrq_fund_key / manual_id / fund_id / cust_id）原样返回。
#[tauri::command]
pub async fn ledger_accounts(state: State<'_, AppState>) -> Result<Value, String> {
    mcp_tool(&state, &client()?, "promptAccountSelection", json!({"scope": "all"})).await
}

fn stock_account_args(fund_key: Option<String>, rzrq_fund_key: Option<String>, manual_id: Option<String>) -> Result<Value, String> {
    if fund_key.is_none() && rzrq_fund_key.is_none() && manual_id.is_none() {
        return Err("请至少选择一个要同步的账本账户".into());
    }
    Ok(json!({
        "fundKey": fund_key.unwrap_or_default(),
        "rzrqFundKey": rzrq_fund_key.unwrap_or_default(),
        "manualId": manual_id.unwrap_or_default(),
    }))
}

/// 查询股票账户持仓汇总（queryStockPosition），内层 JSON 原样返回给前端映射。
#[tauri::command]
pub async fn ledger_stock_positions(state: State<'_, AppState>,
    fund_key: Option<String>, rzrq_fund_key: Option<String>, manual_id: Option<String>) -> Result<Value, String> {
    let accounts = stock_account_args(fund_key, rzrq_fund_key, manual_id)?;
    mcp_tool(&state, &client()?, "queryStockPosition", accounts).await
}

/// 分页读取完整历史资金流水，前端只映射其中的买入和卖出记录。
#[tauri::command]
pub async fn ledger_stock_transactions(state: State<'_, AppState>,
    fund_key: Option<String>, rzrq_fund_key: Option<String>, manual_id: Option<String>) -> Result<Value, String> {
    let accounts = stock_account_args(fund_key, rzrq_fund_key, manual_id)?;
    let http = client()?;
    let end_date = chrono::Local::now().format("%Y%m%d").to_string();
    let mut records = Vec::new();
    let mut page = 1;
    loop {
        if page > 200 {
            return Err("账本流水超过 40000 条，请通过账本文件分批导入更早的记录".into());
        }
        let mut arguments = accounts.clone();
        arguments["page"] = json!(page.to_string());
        arguments["count"] = json!("200");
        arguments["startDate"] = json!("19900101");
        arguments["endDate"] = json!(end_date);
        let data = mcp_tool(&state, &http, "queryMoneyHistory", arguments).await?;
        if data.get("error_code").is_some() || data.get("error_msg").is_some() {
            let message = data["error_msg"].as_str().or_else(|| data["error_code"].as_str()).unwrap_or("账本流水查询失败");
            return Err(message.into());
        }
        let list = data["list"].as_array().ok_or("账本流水返回格式异常：缺少 list")?;
        let count = list.len();
        records.extend(list.iter().cloned());
        let max_page = data.get("maxPage").or_else(|| data.get("max_page"))
            .and_then(|value| value.as_u64().or_else(|| value.as_str()?.parse::<u64>().ok()))
            .unwrap_or(0);
        if count == 0 || (max_page > 0 && page >= max_page) {
            break;
        }
        page += 1;
    }
    Ok(json!({"list": records, "startDate": "19900101", "endDate": end_date}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stock_account_arguments_keep_each_ledger_id_separate() {
        let args = stock_account_args(Some("fund-1".into()), Some("margin-1".into()), Some("manual-1".into())).unwrap();
        assert_eq!(args["fundKey"], "fund-1");
        assert_eq!(args["rzrqFundKey"], "margin-1");
        assert_eq!(args["manualId"], "manual-1");
        assert!(stock_account_args(None, None, None).is_err());
    }

    #[test]
    fn callback_query_extracts_code_and_state() {
        let (code, state) = parse_callback("GET /callback?code=abc123&state=xyz HTTP/1.1").unwrap();
        assert_eq!(code, "abc123");
        assert_eq!(state, "xyz");
        assert!(parse_callback("GET /callback?error=access_denied HTTP/1.1").is_none());
    }

    #[test]
    fn mcp_body_supports_plain_json_and_sse() {
        assert_eq!(parse_mcp_body("{\"jsonrpc\":\"2.0\",\"id\":2}").unwrap()["id"], 2);
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}\n\n";
        assert_eq!(parse_mcp_body(sse).unwrap()["id"], 2);
        assert!(parse_mcp_body("<html>bad gateway</html>").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn windows_browser_script_preserves_complete_oauth_url() {
        let url = "https://tzzb.10jqka.com.cn/oauth2/authorize?response_type=code&client_id=client-123&redirect_uri=http%3A%2F%2F127.0.0.1%3A12345%2Fcallback&state=state-456&code_challenge=challenge-789&code_challenge_method=S256";
        let script = windows_browser_script(url);
        assert!(script.contains(url), "授权 URL 必须完整保留在 PowerShell 命令中");
        for parameter in ["&client_id=", "&redirect_uri=", "&state=", "&code_challenge="] {
            assert!(script.contains(parameter), "授权参数被截断：{parameter}");
        }
        assert_eq!(windows_browser_script("https://example.test/?q='value'"), "Start-Process -FilePath 'https://example.test/?q=''value'''");
    }

    #[test]
    fn redirect_uri_is_percent_encoded() {
        assert_eq!(urlencoded("http://127.0.0.1:12345/callback"), "http%3A%2F%2F127.0.0.1%3A12345%2Fcallback");
    }
}
