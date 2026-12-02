use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

static ZETTARANC_RUN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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

fn knowledge_root() -> Result<PathBuf, String> {
    if let Some(root) = std::env::var_os("ZETTARANC_KB_PATH") {
        return Ok(PathBuf::from(root));
    }
    Ok(home_dir()?
        .join(".agents")
        .join("knowledge")
        .join("zettaranc-knowledge"))
}

fn zt_executable(root: &Path) -> PathBuf {
    #[cfg(windows)]
    return root.join(".venv").join("Scripts").join("zt.exe");
    #[cfg(not(windows))]
    root.join(".venv").join("bin").join("zt")
}

fn python_executable(root: &Path) -> PathBuf {
    #[cfg(windows)]
    return root.join(".venv").join("Scripts").join("python.exe");
    #[cfg(not(windows))]
    root.join(".venv").join("bin").join("python")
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

fn zt_command(root: &Path, knowledge: &Path) -> Command {
    let installed = zt_executable(root);
    let program = if installed.is_file() {
        installed
    } else {
        PathBuf::from("zt")
    };
    let mut command = Command::new(program);
    command
        .current_dir(root)
        .env("PYTHONIOENCODING", "utf-8")
        .env("ZETTARANC_KB_PATH", knowledge)
        .env("DB_PATH", root.join("data").join("stock_data.db"))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command
}

async fn run_command(
    command: &mut Command,
    seconds: u64,
    timeout: &str,
) -> Result<std::process::Output, String> {
    tokio::time::timeout(Duration::from_secs(seconds), command.output())
        .await
        .map_err(|_| timeout.to_string())?
        .map_err(|error| format!("无法启动 Zettaranc：{error}"))
}

fn ensure_success(output: &std::process::Output, action: &str) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let detail = if output.stderr.is_empty() {
        output_tail(&output.stdout)
    } else {
        output_tail(&output.stderr)
    };
    Err(format!("{action}失败：{detail}"))
}

async fn seed_klines(
    root: &Path,
    knowledge: &Path,
    ts_code: &str,
    bars: &[crate::market::types::Candle],
) -> Result<Value, String> {
    if bars.len() < 120 {
        return Err(format!(
            "Zettaranc 至少需要 120 根有效日K，当前只有 {} 根",
            bars.len()
        ));
    }
    let initialized = run_command(
        zt_command(root, knowledge).arg("sync").arg("init"),
        30,
        "Zettaranc 初始化超时",
    )
    .await?;
    ensure_success(&initialized, "Zettaranc 初始化")?;

    let mut command = Command::new(python_executable(root));
    command
        .arg("-c")
        .arg(include_str!("../../resources/zettaranc/seed_klines.py"))
        .arg(ts_code)
        .current_dir(root)
        .env("PYTHONIOENCODING", "utf-8")
        .env("DB_PATH", root.join("data").join("stock_data.db"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 Zettaranc 行情写入：{error}"))?;
    let payload = serde_json::to_vec(bars).map_err(|error| error.to_string())?;
    child
        .stdin
        .take()
        .ok_or("无法打开 Zettaranc 行情输入")?
        .write_all(&payload)
        .await
        .map_err(|error| format!("写入 Zettaranc 行情失败：{error}"))?;
    let output = tokio::time::timeout(Duration::from_secs(30), child.wait_with_output())
        .await
        .map_err(|_| "Zettaranc 行情写入超时".to_string())?
        .map_err(|error| format!("Zettaranc 行情写入失败：{error}"))?;
    ensure_success(&output, "Zettaranc 行情写入")?;
    serde_json::from_slice(&output.stdout)
        .map_err(|error| format!("Zettaranc 行情写入结果无效：{error}"))
}

#[tauri::command]
pub async fn zettaranc_analyze(
    code: String,
    bars: Vec<crate::market::types::Candle>,
) -> Result<Value, String> {
    let _guard = ZETTARANC_RUN.lock().await;
    let ts_code = zettaranc_ts_code(&code)?;
    let root = install_root()?;
    if !root.is_dir() {
        return Err("未找到 Zettaranc 安装目录".into());
    }
    let knowledge = knowledge_root()?;
    let market_data = seed_klines(&root, &knowledge, &ts_code, &bars).await?;
    let output = run_command(
        zt_command(&root, &knowledge)
            .arg("analyze")
            .arg(&ts_code)
            .arg("--days")
            .arg("250")
            .arg("--json")
            .env("DATA_MODE", "websearch"),
        120,
        "Zettaranc 分析超过 2 分钟，已停止",
    )
    .await?;
    ensure_success(&output, "Zettaranc 分析")?;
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
        "marketData": market_data,
        "knowledgeRoot": knowledge,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenStockInput {
    pub code: String,
    pub name: String,
    pub bars: Vec<crate::market::types::Candle>,
}

#[tauri::command]
pub async fn zettaranc_screen(
    stocks: Vec<ScreenStockInput>,
    strategy: String,
) -> Result<Value, String> {
    if !matches!(
        strategy.as_str(),
        "b1" | "b2_breakout" | "b3_consensus" | "perfect"
    ) {
        return Err("不支持的 Zettaranc 选股策略".into());
    }
    if stocks.is_empty() || stocks.len() > 60 {
        return Err("每轮板块选股需要 1 至 60 只成分股".into());
    }
    let _guard = ZETTARANC_RUN.lock().await;
    let root = install_root()?;
    if !root.is_dir() {
        return Err("未找到 Zettaranc 安装目录".into());
    }
    let knowledge = knowledge_root()?;
    let initialized = run_command(
        zt_command(&root, &knowledge).arg("sync").arg("init"),
        30,
        "Zettaranc 初始化超时",
    )
    .await?;
    ensure_success(&initialized, "Zettaranc 初始化")?;
    let mut inputs = Vec::new();
    for stock in stocks {
        let ts_code = zettaranc_ts_code(&stock.code)?;
        if stock.bars.len() < 120 {
            return Err(format!("{ts_code} 的日K不足 120 根"));
        }
        inputs.push(json!({"code": ts_code, "name": stock.name, "bars": stock.bars}));
    }
    let payload = serde_json::to_vec(&json!({"criteria": strategy, "stocks": inputs}))
        .map_err(|error| error.to_string())?;
    let mut command = Command::new(python_executable(&root));
    command
        .arg("-c")
        .arg(include_str!(
            "../../resources/zettaranc/screen_candidates.py"
        ))
        .current_dir(&root)
        .env("PYTHONIOENCODING", "utf-8")
        .env("ZETTARANC_KB_PATH", &knowledge)
        .env("DB_PATH", root.join("data").join("stock_data.db"))
        .env("DATA_MODE", "websearch")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 Zettaranc 板块选股：{error}"))?;
    child
        .stdin
        .take()
        .ok_or("无法打开 Zettaranc 板块选股输入")?
        .write_all(&payload)
        .await
        .map_err(|error| format!("写入 Zettaranc 板块选股数据失败：{error}"))?;
    let output = tokio::time::timeout(Duration::from_secs(300), child.wait_with_output())
        .await
        .map_err(|_| "Zettaranc 板块选股超过 5 分钟，已停止".to_string())?
        .map_err(|error| format!("Zettaranc 板块选股失败：{error}"))?;
    ensure_success(&output, "Zettaranc 板块选股")?;
    serde_json::from_slice(&output.stdout).map_err(|error| {
        format!(
            "Zettaranc 板块选股返回了无效 JSON：{error}；{}",
            output_tail(&output.stdout)
        )
    })
}

fn selection_knowledge_paths() -> Vec<&'static str> {
    vec![
        "wiki/zettaranc/concepts/01-体系总览/交易闭环.md",
        "wiki/zettaranc/concepts/02-底层工具/N型结构.md",
        "wiki/zettaranc/concepts/02-底层工具/有序与无序.md",
        "wiki/zettaranc/concepts/02-底层工具/白线黄线系统.md",
        "wiki/zettaranc/concepts/03-买卖信号/B1建仓波.md",
        "wiki/zettaranc/concepts/03-买卖信号/B1完美图.md",
        "wiki/zettaranc/concepts/03-买卖信号/B2突破.md",
        "wiki/zettaranc/concepts/03-买卖信号/B3买点.md",
        "wiki/zettaranc/concepts/03-买卖信号/S1信号.md",
        "wiki/zettaranc/concepts/04-战法策略/量比战法.md",
        "wiki/zettaranc/concepts/05-资金仓位/开超市策略.md",
        "wiki/zettaranc/concepts/07-心法哲学/择时大于选股.md",
        "wiki/zettaranc/concepts/07-心法哲学/防守哲学.md",
    ]
}

fn knowledge_paths(horizon: &str) -> Vec<&'static str> {
    let mut paths = vec![
        "wiki/zettaranc/concepts/01-体系总览/交易闭环.md",
        "wiki/zettaranc/concepts/05-资金仓位/底仓与动态仓.md",
        "wiki/zettaranc/concepts/05-资金仓位/去弱留强.md",
        "wiki/zettaranc/concepts/07-心法哲学/防守哲学.md",
    ];
    if horizon.contains("中长期") {
        paths.push("wiki/zettaranc/concepts/05-资金仓位/新曼城阵容.md");
        paths.push("wiki/zettaranc/concepts/07-心法哲学/价投真相与实操法则.md");
    } else {
        paths.push("wiki/zettaranc/concepts/01-体系总览/七层应对.md");
        paths.push("wiki/zettaranc/concepts/03-买卖信号/B1建仓波.md");
    }
    paths
}

fn read_knowledge_pages(root: &Path, paths: &[&str]) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("未找到 Zettaranc 知识库：{}", root.display()));
    }
    let mut documents = Vec::new();
    for relative in paths {
        let content = std::fs::read_to_string(root.join(relative))
            .map_err(|error| format!("读取知识库页面 {relative} 失败：{error}"))?;
        if content.len() > 100_000 {
            return Err(format!("知识库页面过大，已停止加载：{relative}"));
        }
        documents.push(json!({"path": relative, "content": content}));
    }
    Ok(json!({"source": "zettaranc-knowledge", "documents": documents}))
}

fn read_knowledge(root: &Path, horizon: &str) -> Result<Value, String> {
    read_knowledge_pages(root, &knowledge_paths(horizon))
}

#[tauri::command]
pub fn zettaranc_knowledge(horizon: Option<String>) -> Result<Value, String> {
    read_knowledge(&knowledge_root()?, horizon.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn zettaranc_selection_knowledge() -> Result<Value, String> {
    read_knowledge_pages(&knowledge_root()?, &selection_knowledge_paths())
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
        let path = zt_executable(Path::new("root"));
        assert!(path.ends_with(if cfg!(windows) {
            ".venv/Scripts/zt.exe"
        } else {
            ".venv/bin/zt"
        }));
    }

    #[test]
    fn knowledge_is_selected_by_holding_horizon() {
        let short = knowledge_paths("波段（数周）");
        let long = knowledge_paths("中长期（数月及以上）");
        assert!(short.iter().any(|path| path.contains("七层应对")));
        assert!(short.iter().any(|path| path.contains("B1建仓波")));
        assert!(long.iter().any(|path| path.contains("新曼城阵容")));
        assert!(long.iter().any(|path| path.contains("价投真相")));
        assert!(short
            .iter()
            .all(|path| path.contains("底仓与动态仓") || !path.contains("新曼城阵容")));
    }

    #[test]
    fn selection_knowledge_covers_signals_execution_and_risk() {
        let paths = selection_knowledge_paths();
        for expected in [
            "B1建仓波",
            "B2突破",
            "B3买点",
            "N型结构",
            "量比战法",
            "开超市策略",
            "择时大于选股",
            "S1信号",
        ] {
            assert!(
                paths.iter().any(|path| path.contains(expected)),
                "缺少 {expected}"
            );
        }
    }

    #[tokio::test]
    #[ignore = "需要联网和本机 Zettaranc 安装"]
    async fn live_sector_selection_pipeline() {
        let pool = crate::market::sector_stock_pool("半导体", 10).await.expect("真实板块成分");
        let mut inputs = Vec::new();
        let mut first = None;
        for stock in pool.stocks.into_iter() {
            if inputs.len() == 2 {
                break;
            }
            let Ok(bars) = crate::market::kline(&stock.code, crate::market::types::Period::Day, 500).await else {
                continue;
            };
            if bars.len() < 120 {
                continue;
            }
            if first.is_none() {
                first = Some((stock.code.clone(), bars.clone()));
            }
            inputs.push(ScreenStockInput { code: stock.code, name: stock.name, bars });
        }
        assert_eq!(inputs.len(), 2, "没有两只日K充足的真实成分股");
        let screened = zettaranc_screen(inputs, "b1".into()).await.expect("真实板块筛选");
        assert_eq!(screened["scanned"], 2);
        assert_eq!(screened["results"].as_array().unwrap().len(), 2);
        let (code, bars) = first.unwrap();
        let analyzed = zettaranc_analyze(code, bars).await.expect("真实候选深度分析");
        assert!(analyzed["analysis"]["price"].as_f64().unwrap() > 0.0);
    }

    #[tokio::test]
    #[ignore = "需要本机 Zettaranc 安装"]
    async fn local_sector_screen_and_deep_analysis_use_the_same_bars() {
        let start = chrono::NaiveDate::from_ymd_opt(2025, 1, 1).unwrap();
        let bars: Vec<crate::market::types::Candle> = (0..160).map(|index| {
            let close = 10.0 + index as f64 * 0.01 + (index % 20) as f64 * 0.03;
            crate::market::types::Candle {
                date: (start + chrono::Duration::days(index)).format("%Y-%m-%d").to_string(),
                open: close - 0.02,
                close,
                high: close + 0.1,
                low: close - 0.1,
                volume: 10_000.0 + (index % 17) as f64 * 500.0,
                amount: close * 10_000.0,
                amplitude: 2.0,
                change_pct: 0.5,
                change: 0.05,
                turnover: 1.0,
            }
        }).collect();
        let inputs = vec![
            ScreenStockInput { code: "sh600000".into(), name: "测试一".into(), bars: bars.clone() },
            ScreenStockInput { code: "sz000001".into(), name: "测试二".into(), bars: bars.clone() },
        ];
        let screened = zettaranc_screen(inputs, "b1".into()).await.expect("本机板块筛选");
        assert_eq!(screened["scanned"], 2);
        assert_eq!(screened["results"].as_array().unwrap().len(), 2);
        assert_eq!(screened["criteria"], "b1");
        let analyzed = zettaranc_analyze("sh600000".into(), bars).await.expect("本机深度分析");
        assert!(analyzed["analysis"]["price"].as_f64().unwrap() > 0.0);
        let knowledge = zettaranc_selection_knowledge().expect("选股知识库");
        assert_eq!(knowledge["documents"].as_array().unwrap().len(), selection_knowledge_paths().len());
    }

    #[test]
    fn knowledge_content_is_loaded_from_local_pages() {
        let root =
            std::env::temp_dir().join(format!("goldearth-zettaranc-kb-{}", uuid::Uuid::new_v4()));
        for relative in knowledge_paths("") {
            let path = root.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, format!("# {relative}\n规则内容")).unwrap();
        }
        let value = read_knowledge(&root, "").unwrap();
        assert_eq!(value["documents"].as_array().unwrap().len(), 6);
        assert!(value["documents"][0]["content"]
            .as_str()
            .unwrap()
            .contains("规则内容"));
        std::fs::remove_dir_all(root).unwrap();
    }
}
