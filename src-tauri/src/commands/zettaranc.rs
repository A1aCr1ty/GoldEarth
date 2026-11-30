use serde_json::{json, Value};
use std::{path::PathBuf, process::Stdio, time::Duration};
use tokio::process::Command;

fn home_dir() -> Result<PathBuf, String> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .ok_or_else(|| "无法定位用户目录，Zettaranc 工具不可用".into())
}

fn install_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("GOLDEARTH_ZETTARANC_ROOT") {
        return Ok(PathBuf::from(root));
    }
    Ok(home_dir()?
        .join(".agents")
        .join("skills")
        .join("zettaranc-perspective"))
}

fn zt_executable(root: &std::path::Path) -> PathBuf {
    #[cfg(windows)]
    return root.join(".venv").join("Scripts").join("zt.exe");
    #[cfg(not(windows))]
    root.join(".venv").join("bin").join("zt")
}

fn zettaranc_ts_code(code: &str) -> Result<String, String> {
    let normalized = code.trim().to_ascii_lowercase().replace(['.', ' '], "");
    let (digits, market) = if let Some(digits) = normalized.strip_prefix("sh") {
        (digits, "SH")
    } else if let Some(digits) = normalized.strip_prefix("sz") {
        (digits, "SZ")
    } else if let Some(digits) = normalized.strip_suffix("sh") {
        (digits, "SH")
    } else if let Some(digits) = normalized.strip_suffix("sz") {
        (digits, "SZ")
    } else if normalized.len() == 6 && normalized.starts_with(|c| matches!(c, '5' | '6')) {
        (normalized.as_str(), "SH")
    } else if normalized.len() == 6
        && normalized.starts_with(|c| matches!(c, '0' | '1' | '2' | '3'))
    {
        (normalized.as_str(), "SZ")
    } else {
        return Err(format!("Zettaranc 仅支持沪深 A 股与 ETF 代码：{code}"));
    };
    if digits.len() != 6 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(format!("证券代码无效：{code}"));
    }
    if digits.starts_with("200") || digits.starts_with("900") {
        return Err(format!("Zettaranc 不覆盖 B 股：{code}"));
    }
    Ok(format!("{digits}.{market}"))
}

fn output_tail(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .chars()
        .rev()
        .take(1500)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}

fn validate_analysis(analysis: &Value) -> Result<(), String> {
    if !analysis["price"]
        .as_f64()
        .is_some_and(|price| price.is_finite() && price > 0.0)
    {
        return Err("Zettaranc 未返回有效行情，请先同步该标的数据".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn zettaranc_analyze(code: String) -> Result<Value, String> {
    let ts_code = zettaranc_ts_code(&code)?;
    let root = install_root()?;
    let installed = zt_executable(&root);
    let program = if installed.is_file() {
        installed
    } else {
        PathBuf::from("zt")
    };
    let knowledge = std::env::var_os("ZETTARANC_KB_PATH")
        .map(PathBuf::from)
        .unwrap_or(
            home_dir()?
                .join(".agents")
                .join("knowledge")
                .join("zettaranc-knowledge"),
        );
    let mut command = Command::new(program);
    command
        .arg("analyze")
        .arg(&ts_code)
        .arg("--days")
        .arg("250")
        .arg("--json")
        .env("PYTHONIOENCODING", "utf-8")
        .env("ZETTARANC_KB_PATH", &knowledge)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if root.is_dir() {
        command.current_dir(&root);
    }
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let output = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .map_err(|_| "Zettaranc 分析超过 2 分钟，已停止".to_string())?
        .map_err(|error| format!("无法启动 Zettaranc：{error}"))?;
    if !output.status.success() {
        let detail = if output.stderr.is_empty() {
            output_tail(&output.stdout)
        } else {
            output_tail(&output.stderr)
        };
        return Err(format!("Zettaranc 分析失败：{detail}"));
    }
    let analysis: Value = serde_json::from_slice(&output.stdout).map_err(|error| {
        format!(
            "Zettaranc 返回了无效 JSON：{error}；{}",
            output_tail(&output.stdout)
        )
    })?;
    validate_analysis(&analysis)?;
    Ok(json!({
        "tsCode": ts_code,
        "analysis": analysis,
        "knowledgeRoot": knowledge,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stock_codes_are_normalized_for_zt() {
        assert_eq!(zettaranc_ts_code("sh600519").unwrap(), "600519.SH");
        assert_eq!(zettaranc_ts_code("000001").unwrap(), "000001.SZ");
        assert_eq!(zettaranc_ts_code("510300").unwrap(), "510300.SH");
        assert_eq!(zettaranc_ts_code("300750.SZ").unwrap(), "300750.SZ");
        assert!(zettaranc_ts_code("bj920001").is_err());
        assert!(zettaranc_ts_code("sh900901").is_err());
        assert!(zettaranc_ts_code("600519;whoami").is_err());
    }

    #[test]
    fn empty_market_data_is_not_accepted_as_a_real_analysis() {
        assert!(validate_analysis(&json!({"price": 0, "indicators": {}})).is_err());
        assert!(validate_analysis(&json!({"indicators": {}})).is_err());
        assert!(validate_analysis(&json!({"price": 10.5, "indicators": {}})).is_ok());
    }

    #[test]
    fn executable_lives_inside_the_isolated_environment() {
        let path = zt_executable(std::path::Path::new("root"));
        assert!(path.ends_with(if cfg!(windows) {
            ".venv/Scripts/zt.exe"
        } else {
            ".venv/bin/zt"
        }));
    }
}
