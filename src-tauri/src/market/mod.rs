//! 行情数据源。
//!
//! - 实时快照、五档盘口：[腾讯](https://qt.gtimg.cn)
//! - 历史 K 线、当日分时、榜单、资金流：[东方财富](https://push2his.eastmoney.com)
//!
//! 抓取在 Rust 侧完成，绕开 WebView 的跨域限制。带一个短 TTL 的内存缓存，
//! 防止页面频繁刷新把公开接口打爆；接口挂了但缓存里有数据时返回缓存，
//! 保证界面不至于整块空掉。

pub mod eastmoney;
pub mod financials;
pub mod search;
pub mod symbol;
pub mod tencent;
pub mod types;

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use parking_lot::Mutex;

use types::{
    Candle, FundFlow, MarketOverview, Period, Quote, RankItem, RankKind, SectorQuote,
    SectorStockPool, StockIndustry, Trend,
};

/// 缓存条目：存原始 JSON，接口换结构了也不会把缓存打穿
static CACHE: Lazy<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

/// 实时行情缓存得短一点，K 线可以留久一点
const TTL_QUOTE: Duration = Duration::from_secs(15);
const TTL_KLINE: Duration = Duration::from_secs(300);

fn cache_get(key: &str, ttl: Duration) -> Option<serde_json::Value> {
    let guard = CACHE.lock();
    let (at, value) = guard.get(key)?;
    if at.elapsed() > ttl {
        return None;
    }
    Some(value.clone())
}

fn cache_put(key: &str, value: &serde_json::Value) {
    let mut guard = CACHE.lock();
    // 顺手清掉过期的，避免长时间运行后无限增长
    guard.retain(|_, (at, _)| at.elapsed() < TTL_KLINE * 4);
    guard.insert(key.to_string(), (Instant::now(), value.clone()));
}

fn client() -> &'static reqwest::Client {
    static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .connect_timeout(Duration::from_secs(6))
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")
            .build()
            .expect("构建 HTTP 客户端失败")
    });
    &CLIENT
}

/// 腾讯返回 GBK；按原始字节解码，行情数据源断开时也能保留中文名称。
async fn fetch_tencent(codes: &[String]) -> Result<String, String> {
    let q = codes.join(",");
    let bytes = client()
        .get(format!("https://qt.gtimg.cn/q={q}"))
        .header("Referer", "https://gu.qq.com/")
        .send()
        .await
        .map_err(|e| format!("腾讯行情请求失败：{e}"))?
        .bytes()
        .await
        .map_err(|e| format!("腾讯行情读取失败：{e}"))?;
    let (text, _, _) = encoding_rs::GBK.decode(&bytes);
    Ok(text.into_owned())
}

async fn fetch_json(url: &str) -> Result<serde_json::Value, String> {
    client()
        .get(url)
        .header("Referer", "https://quote.eastmoney.com/")
        .send()
        .await
        .map_err(|e| format!("东方财富请求失败：{e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("东方财富响应解析失败：{e}"))
}

/// 可供用户勾选展示的指数清单。
/// 代码与名称都对着线上接口逐个核过——`sz899050`（北证50）在腾讯接口取不到，已剔除。
pub const AVAILABLE_INDICES: [(&str, &str); 12] = [
    ("sh000001", "上证指数"),
    ("sz399001", "深证成指"),
    ("sz399006", "创业板指"),
    ("sh000688", "科创50"),
    ("sh000300", "沪深300"),
    ("sh000905", "中证500"),
    ("sh000016", "上证50"),
    ("sh000852", "中证1000"),
    ("sz399005", "中小100"),
    ("sh000922", "中证红利"),
    ("sz399295", "创价值"),
    ("sz399106", "深证综指"),
];

/// 默认展示的指数
pub const INDEX_CODES: [&str; 6] = [
    "sh000001", // 上证指数
    "sz399001", // 深证成指
    "sz399006", // 创业板指
    "sh000688", // 科创50
    "sh000300", // 沪深300
    "sh000905", // 中证500
];

/// 批量拉取实时快照
pub async fn quotes(codes: &[String]) -> Result<Vec<Quote>, String> {
    let normalized: Vec<String> = codes.iter().map(|c| symbol::normalize(c)).collect();
    if normalized.is_empty() {
        return Ok(Vec::new());
    }
    let key = format!("q:{}", normalized.join(","));
    if let Some(v) = cache_get(&key, TTL_QUOTE) {
        let out = parse_cached_quotes(&v);
        if !out.is_empty() {
            return Ok(out);
        }
    }
    // 腾讯一次最多给几十个代码，超了会静默截断，所以分批
    let mut all: Vec<Quote> = Vec::new();
    for chunk in normalized.chunks(30) {
        let raw = fetch_tencent(chunk).await?;
        let parsed = tencent::parse_quotes(&raw);
        all.extend(parsed);
    }
    if all.is_empty() {
        // 实时接口挂了但缓存里有，就用缓存兜底
        if let Some(v) = cache_get(&key, TTL_QUOTE * 20) {
            let cached = parse_cached_quotes(&v);
            if !cached.is_empty() {
                return Ok(cached);
            }
        }
        return Err("腾讯行情返回空数据".into());
    }
    let value = serde_json::to_value(&all).map_err(|e| e.to_string())?;
    cache_put(&key, &value);
    Ok(all)
}

fn parse_cached_quotes(v: &serde_json::Value) -> Vec<Quote> {
    serde_json::from_value(v.clone()).unwrap_or_default()
}

/// 用东方财富的接口补齐中文名称（腾讯那条路的名称是乱码）
pub async fn enrich_names(quotes: &mut [Quote]) {
    if quotes.is_empty() {
        return;
    }
    // 东财批量接口一次最多 50 个
    for chunk in quotes.chunks_mut(50) {
        let secids: Vec<String> = chunk.iter().map(|q| symbol::secid(&q.code)).collect();
        let url = format!(
            "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids={}&fields=f12,f14",
            secids.join(",")
        );
        if let Ok(v) = fetch_json(&url).await {
            if let Some(list) = v
                .get("data")
                .and_then(|d| d.get("diff"))
                .and_then(|d| d.as_array())
            {
                for q in chunk.iter_mut() {
                    let want = symbol::symbol_of(&q.code);
                    if let Some(hit) = list.iter().find(|d| {
                        d.get("f12")
                            .and_then(|x| x.as_str())
                            .map(|s| s == want)
                            .unwrap_or(false)
                    }) {
                        if let Some(name) = hit.get("f14").and_then(|x| x.as_str()) {
                            if !name.is_empty() {
                                q.name = name.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
}

/// 拉取 K 线
pub async fn kline(code: &str, period: Period, limit: usize) -> Result<Vec<Candle>, String> {
    let normalized = symbol::normalize(code);
    let key = format!("k:{normalized}:{}:{}", period.klt(), limit);
    if let Some(v) = cache_get(&key, TTL_KLINE) {
        if let Ok(out) = serde_json::from_value::<Vec<Candle>>(v) {
            if !out.is_empty() {
                return Ok(out);
            }
        }
    }
    let url = format!(
        "https://push2his.eastmoney.com/api/qt/stock/kline/get?secid={}&klt={}&fqt=1&lmt={}&end=20500101\
         &fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
        symbol::secid(&normalized),
        period.klt(),
        limit.clamp(30, 5000)
    );
    let (candles, eastmoney_error) = match fetch_json(&url).await {
        Ok(v) => (eastmoney::parse_klines(&v), None),
        Err(e) => (Vec::new(), Some(e)),
    };
    let candles = if candles.is_empty() {
        match fetch_tencent_klines(&normalized, period, limit).await {
            Ok(fallback) if !fallback.is_empty() => fallback,
            Ok(_) => return Err("东方财富和腾讯都没有返回 K 线数据".into()),
            Err(fallback_error) => {
                return Err(format!(
                    "{}；腾讯备用 K 线也失败：{fallback_error}",
                    eastmoney_error.unwrap_or_else(|| "东方财富没有返回 K 线数据".into())
                ));
            }
        }
    } else {
        candles
    };
    if let Ok(serialized) = serde_json::to_value(&candles) {
        cache_put(&key, &serialized);
    }
    Ok(candles)
}

async fn fetch_tencent_klines(
    code: &str,
    period: Period,
    limit: usize,
) -> Result<Vec<Candle>, String> {
    let Some((period_name, _)) = period.tencent_kline() else {
        return Err("腾讯备用接口不提供分钟 K 线".into());
    };
    let url = format!(
        "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param={code},{period_name},,,{},qfq",
        limit.clamp(30, 500)
    );
    let data = client()
        .get(&url)
        .header("Referer", "https://gu.qq.com/")
        .send()
        .await
        .map_err(|e| format!("腾讯 K 线请求失败：{e}"))?
        .json::<serde_json::Value>()
        .await
        .map_err(|e| format!("腾讯 K 线响应解析失败：{e}"))?;
    Ok(tencent::parse_klines(&data, code, period))
}

/// 当日分时
pub async fn trends(code: &str) -> Result<Trend, String> {
    let normalized = symbol::normalize(code);
    let url = format!(
        "https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid={}&iscr=0&ndays=1\
         &fields1=f1,f2,f3,f4,f5,f6,f7,f8&fields2=f51,f52,f53,f54,f55,f56,f57,f58",
        symbol::secid(&normalized)
    );
    let v = fetch_json(&url).await?;
    let t = eastmoney::parse_trends(&v);
    if t.points.is_empty() {
        return Err("没有取到分时数据".into());
    }
    Ok(t)
}

/// 榜单
pub async fn rankings(kind: RankKind, limit: usize) -> Result<Vec<RankItem>, String> {
    let key = format!("r:{:?}:{limit}", kind);
    if let Some(v) = cache_get(&key, TTL_QUOTE) {
        if let Ok(out) = serde_json::from_value::<Vec<RankItem>>(v) {
            if !out.is_empty() {
                return Ok(out);
            }
        }
    }
    // 沪深 A 股：沪主板/科创 + 深主板/创业板
    let url = format!(
        "https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz={}&po={}&np=1&fltt=2&invt=2&fid={}\
         &fs=m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23\
         &fields=f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f14,f15,f16,f17,f18,f20,f21,f23,f62",
        limit.clamp(10, 100),
        kind.desc(),
        kind.fid()
    );
    let v = fetch_json(&url).await?;
    let items = eastmoney::parse_ranks(&v);
    if items.is_empty() {
        return Err("没有取到榜单数据".into());
    }
    if let Ok(serialized) = serde_json::to_value(&items) {
        cache_put(&key, &serialized);
    }
    Ok(items)
}

async fn fetch_sector_json(url: &str) -> Result<serde_json::Value, String> {
    let mut last_error = String::new();
    for attempt in 0..3 {
        match fetch_json(url).await {
            Ok(value) => return Ok(value),
            Err(error) => last_error = error,
        }
        if attempt < 2 {
            tokio::time::sleep(Duration::from_millis(250 * (attempt + 1) as u64)).await;
        }
    }
    Err(last_error)
}

async fn sector_page(page: usize, kind: &str) -> Result<(usize, Vec<SectorQuote>), String> {
    let board_type = if kind == "concept" { "3" } else { "2" };
    let url = format!(
        "https://push2.eastmoney.com/api/qt/clist/get?pn={page}&pz=100&po=1&np=1&fltt=2&invt=2&fid=f3\
         &fs=m:90+t:{board_type}+f:!50&fields=f2,f3,f12,f14,f62,f104,f105,f106,f128,f136,f140,f184"
    );
    let value = fetch_sector_json(&url).await?;
    let total = value
        .get("data")
        .and_then(|d| d.get("total"))
        .and_then(|v| v.as_u64())
        .unwrap_or(0) as usize;
    Ok((total, eastmoney::parse_sectors(&value)))
}

async fn sector_quotes_by_kind(kind: &str) -> Result<Vec<SectorQuote>, String> {
    let key = format!("sectors:{kind}:v1");
    if let Some(value) = cache_get(&key, TTL_QUOTE) {
        if let Ok(items) = serde_json::from_value::<Vec<SectorQuote>>(value) {
            if !items.is_empty() {
                return Ok(items);
            }
        }
    }
    let (total, first) = sector_page(1, kind).await?;
    let pages = total.div_ceil(100);
    if pages == 0 || pages > 20 {
        return Err(format!("板块分页数量异常：{total}"));
    }
    let mut all = first;
    for page in 2..=pages {
        let (_, mut items) = sector_page(page, kind).await?;
        all.append(&mut items);
    }
    let mut seen = HashSet::new();
    all.retain(|item| seen.insert(item.code.clone()));
    if all.is_empty() {
        return Err("没有取到板块数据".into());
    }
    if let Ok(value) = serde_json::to_value(&all) {
        cache_put(&key, &value);
    }
    Ok(all)
}

pub async fn sector_quotes() -> Result<Vec<SectorQuote>, String> {
    sector_quotes_by_kind("industry").await
}

fn normalized_sector_name(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, 'Ⅰ' | 'Ⅱ' | 'Ⅲ' | 'ⅰ' | 'ⅱ' | 'ⅲ'))
        .collect()
}

fn sector_match_score(sector: &SectorQuote, query: &str) -> Option<(u8, usize)> {
    let query = query.trim();
    let normalized = normalized_sector_name(query);
    if normalized.is_empty() {
        return None;
    }
    if sector.code.eq_ignore_ascii_case(query) {
        return Some((0, 0));
    }
    let name = normalized_sector_name(&sector.name);
    let rank = if name == normalized {
        1
    } else if name.starts_with(&normalized) {
        2
    } else if name.contains(&normalized) {
        3
    } else {
        return None;
    };
    Some((rank, name.chars().count()))
}

fn is_a_share(code: &str) -> bool {
    let Some(symbol) = code.strip_prefix("sh").or_else(|| code.strip_prefix("sz")) else {
        return false;
    };
    if code.starts_with("sh") {
        matches!(symbol.get(..3), Some("600" | "601" | "603" | "605" | "688"))
    } else {
        matches!(
            symbol.get(..3),
            Some("000" | "001" | "002" | "003" | "300" | "301")
        )
    }
}

async fn resolve_sector(query: &str) -> Result<(SectorQuote, String), String> {
    let mut matches = Vec::new();
    let mut errors = Vec::new();
    match sector_quotes_by_kind("industry").await {
        Ok(sectors) => matches.extend(sectors.into_iter().filter_map(|sector| {
            sector_match_score(&sector, query).map(|score| (score, "industry", sector))
        })),
        Err(error) => errors.push(error),
    }
    matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    let exact = matches.first().is_some_and(|item| item.0.0 <= 1)
        && matches.get(1).is_none_or(|item| item.0 != matches[0].0);
    if !exact {
        match sector_quotes_by_kind("concept").await {
            Ok(sectors) => matches.extend(sectors.into_iter().filter_map(|sector| {
                sector_match_score(&sector, query).map(|score| (score, "concept", sector))
            })),
            Err(error) => errors.push(error),
        }
    }
    matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(b.1)));
    matches.dedup_by(|a, b| a.2.code == b.2.code);
    let Some((_, kind, sector)) = matches.first().cloned() else {
        if !errors.is_empty() && matches.is_empty() {
            return Err(format!("板块列表获取失败：{}", errors.join("；")));
        }
        return Err(format!(
            "未找到与“{query}”匹配的行业或概念板块，请输入更完整的板块名称"
        ));
    };
    if matches.len() > 1 && matches[0].0 == matches[1].0 {
        let names = matches
            .iter()
            .take(6)
            .map(|item| format!("{}（{}）", item.2.name, item.2.code))
            .collect::<Vec<_>>()
            .join("、");
        return Err(format!(
            "“{query}”匹配到多个板块，请输入更完整的名称：{names}"
        ));
    }
    Ok((sector, kind.to_string()))
}

pub async fn sector_stock_pool(query: &str, limit: usize) -> Result<SectorStockPool, String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 40 {
        return Err("板块名称应为 1 至 40 个字符".into());
    }
    let (sector, sector_kind) = resolve_sector(query).await?;
    let limit = limit.clamp(10, 60);
    let url = format!(
        "https://push2.eastmoney.com/api/qt/clist/get?pn=1&pz={limit}&po=1&np=1&fltt=2&invt=2&fid=f6\
         &fs=b:{}+f:!50&fields=f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f14,f15,f16,f17,f18,f20,f21,f23,f62",
        sector.code
    );
    let value = fetch_sector_json(&url).await?;
    let total = value
        .get("data")
        .and_then(|data| data.get("total"))
        .and_then(|total| total.as_u64())
        .unwrap_or(0) as usize;
    let mut stocks: Vec<RankItem> = eastmoney::parse_ranks(&value)
        .into_iter()
        .filter(|stock| is_a_share(&stock.code))
        .collect();
    let mut seen = HashSet::new();
    stocks.retain(|stock| seen.insert(stock.code.clone()));
    if stocks.is_empty() {
        return Err(format!(
            "板块“{}”没有取得可分析的沪深 A 股成分",
            sector.name
        ));
    }
    Ok(SectorStockPool {
        query: query.to_string(),
        sector,
        sector_kind,
        fetched_at: chrono::Local::now().to_rfc3339(),
        total,
        stocks,
    })
}

pub async fn stock_industries(codes: &[String]) -> Result<Vec<StockIndustry>, String> {
    let mut seen = HashSet::new();
    let normalized: Vec<String> = codes
        .iter()
        .map(|code| symbol::normalize(code))
        .filter(|code| {
            let valid = code.len() == 8
                && matches!(&code[..2], "sh" | "sz" | "bj")
                && code[2..].chars().all(|c| c.is_ascii_digit());
            valid && seen.insert(code.clone())
        })
        .collect();
    if normalized.is_empty() {
        return Ok(Vec::new());
    }
    let key = format!("industries:{}", normalized.join(","));
    if let Some(value) = cache_get(&key, TTL_KLINE) {
        if let Ok(items) = serde_json::from_value::<Vec<StockIndustry>>(value) {
            return Ok(items);
        }
    }
    let mut all = Vec::new();
    for chunk in normalized.chunks(50) {
        let secids: Vec<String> = chunk.iter().map(|code| symbol::secid(code)).collect();
        let url = format!(
            "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids={}&fields=f12,f14,f100",
            secids.join(",")
        );
        let value = fetch_json(&url).await?;
        all.extend(eastmoney::parse_stock_industries(&value));
    }
    if let Ok(value) = serde_json::to_value(&all) {
        cache_put(&key, &value);
    }
    Ok(all)
}

pub async fn overview(codes: &[String]) -> MarketOverview {
    let index_codes: Vec<String> = INDEX_CODES.iter().map(|code| code.to_string()).collect();
    let indices_future = async {
        let mut items = quotes(&index_codes).await?;
        enrich_names(&mut items).await;
        Ok::<Vec<Quote>, String>(items)
    };
    let (indices, sectors, industries) =
        tokio::join!(indices_future, sector_quotes(), stock_industries(codes));
    let mut warnings = Vec::new();
    let indices = indices.unwrap_or_else(|error| {
        warnings.push(format!("主要指数获取失败：{error}"));
        Vec::new()
    });
    let sectors = sectors.unwrap_or_else(|error| {
        warnings.push(format!("行业板块获取失败：{error}"));
        Vec::new()
    });
    let stock_industries = industries.unwrap_or_else(|error| {
        warnings.push(format!("持仓行业匹配失败：{error}"));
        Vec::new()
    });
    MarketOverview {
        fetched_at: chrono::Local::now().to_rfc3339(),
        indices,
        sectors,
        stock_industries,
        warnings,
    }
}

/// 个股资金流
pub async fn fund_flow(code: &str) -> Result<FundFlow, String> {
    let normalized = symbol::normalize(code);
    let url = format!(
        "https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&secids={}\
         &fields=f12,f14,f62,f184,f66,f69,f72,f75,f78,f81,f84,f87",
        symbol::secid(&normalized)
    );
    let v = fetch_json(&url).await?;
    let list = eastmoney::parse_fund_flow(&v);
    list.into_iter()
        .find(|f| f.code == normalized)
        .ok_or_else(|| "没有取到资金流数据".to_string())
}

/// 用东财批量快照把腾讯缺的中文名称补上
pub async fn quote_with_name(code: &str) -> Result<Quote, String> {
    let mut list = quotes(&[code.to_string()]).await?;
    let one = list
        .pop()
        .ok_or_else(|| format!("没有取到 {code} 的行情"))?;
    let mut one = one;
    enrich_names(std::slice::from_mut(&mut one)).await;
    Ok(one)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_round_trip_respects_ttl() {
        let key = "test:cache";
        assert!(cache_get(key, TTL_QUOTE).is_none());
        let value = serde_json::json!({"hello": "world"});
        cache_put(key, &value);
        assert!(cache_get(key, TTL_QUOTE).is_some());
        assert!(
            cache_get(key, Duration::from_nanos(0)).is_none(),
            "过期应读不到"
        );
    }

    #[test]
    fn decodes_tencent_gbk_names() {
        let (raw, _, _) = encoding_rs::GBK.encode("v_sh600519=\"1~贵州茅台~600519~1278.02\";");
        let decoded = encoding_rs::GBK.decode(&raw).0;
        assert!(decoded.contains("贵州茅台"), "GBK 中文名称必须正确解码");
        assert!(decoded.contains("1278.02"), "数字必须保留");
    }

    #[tokio::test]
    async fn period_and_code_helpers_line_up() {
        assert_eq!(symbol::secid("sh600519"), "1.600519");
        assert_eq!(Period::Day.klt(), "101");
    }

    #[test]
    fn sector_matching_prefers_exact_names_and_accepts_board_codes() {
        let sector = SectorQuote {
            code: "BK1036".into(),
            name: "半导体Ⅱ".into(),
            ..Default::default()
        };
        assert_eq!(sector_match_score(&sector, "BK1036"), Some((0, 0)));
        assert_eq!(sector_match_score(&sector, "半导体"), Some((1, 3)));
        assert_eq!(sector_match_score(&sector, "导体"), Some((3, 3)));
        assert_eq!(sector_match_score(&sector, "白酒"), None);
    }

    #[test]
    fn sector_universe_excludes_funds_b_shares_and_beijing_stocks() {
        assert!(is_a_share("sh600519"));
        assert!(is_a_share("sh688981"));
        assert!(is_a_share("sz300750"));
        assert!(!is_a_share("sh510300"));
        assert!(!is_a_share("sh900901"));
        assert!(!is_a_share("bj920001"));
    }

    #[tokio::test]
    #[ignore = "需要联网"]
    async fn live_fetch_sector_stock_pool() {
        let pool = sector_stock_pool("半导体", 10).await.expect("板块成分股");
        assert!(matches!(pool.sector_kind.as_str(), "industry" | "concept"));
        assert_eq!(pool.stocks.len(), 10);
        assert!(pool.total >= pool.stocks.len());
        assert!(pool.stocks.iter().all(|stock| is_a_share(&stock.code)));
    }

    /// 验证行业分页与持仓行业匹配；公开接口当前单页最多返回 100 条。
    #[tokio::test]
    #[ignore = "需要联网"]
    async fn live_fetch_market_overview() {
        let snapshot = overview(&["sh600519".into(), "sz000001".into()]).await;
        println!(
            "指数 {} 个，行业 {} 个，持仓行业 {:?}",
            snapshot.indices.len(),
            snapshot.sectors.len(),
            snapshot.stock_industries
        );
        assert!(
            snapshot.sectors.len() > 100,
            "必须取回后续分页，而非只有涨幅前 100"
        );
        assert_eq!(snapshot.stock_industries.len(), 2);
        for stock in &snapshot.stock_industries {
            assert!(
                snapshot
                    .sectors
                    .iter()
                    .any(|sector| sector.name == stock.industry),
                "持仓行业 {} 必须能匹配板块",
                stock.industry
            );
        }
        assert!(snapshot
            .indices
            .iter()
            .any(|quote| quote.code == "sh000001"));
        assert!(snapshot.warnings.is_empty(), "{:?}", snapshot.warnings);
    }

    /// 打真实公开接口的端到端验证。
    /// 默认跳过（需要联网），用 `cargo test -- --ignored live_fetch` 手动跑。
    #[tokio::test]
    #[ignore = "需要联网"]
    async fn live_fetch_returns_sane_data() {
        // 实时快照 + 中文名称回填
        let mut list = quotes(&["sh600519".into()]).await.expect("腾讯快照");
        enrich_names(&mut list).await;
        let q = &list[0];
        println!(
            "快照: {} {} 现价={} 昨收={} 涨跌={}% 成交额={}",
            q.name, q.symbol, q.price, q.prev_close, q.change_pct, q.amount
        );
        assert!(
            q.price > 100.0 && q.price < 5000.0,
            "茅台价格区间明显不对: {}",
            q.price
        );
        assert_eq!(q.name, "贵州茅台", "中文名称回填失败");
        assert!(q.bids.len() == 5 && q.asks.len() == 5, "五档应有 5 档");
        assert!(q.amount > 1e8, "茅台日成交额不可能低于 1 亿");

        // K 线
        let k = kline("sh600519", Period::Day, 120).await.expect("日K");
        println!("日K {} 根，最后一根: {:?}", k.len(), k.last());
        assert!(k.len() > 100, "K 线数量异常: {}", k.len());
        let last = k.last().unwrap();
        assert!(last.high >= last.low, "K 线内部不自洽");

        // 分时
        let t = trends("sh600519").await.expect("分时");
        println!("分时 {} 个点，昨收={}", t.points.len(), t.pre_close);
        assert!(t.points.len() > 10, "分时点数异常");

        // 榜单
        let r = rankings(RankKind::Gainers, 20).await.expect("涨幅榜");
        println!("涨幅榜首: {} {}", r[0].name, r[0].change_pct);
        assert_eq!(r.len(), 20);
        assert!(
            r[0].code.starts_with("sh")
                || r[0].code.starts_with("sz")
                || r[0].code.starts_with("bj")
        );

        // 资金流
        let f = fund_flow("sh600519").await.expect("资金流");
        println!(
            "资金流: 主力 {} / 超大 {} / 大 {}",
            f.main.net, f.super_large.net, f.large.net
        );
        assert!(
            (f.super_large.net + f.large.net - f.main.net).abs() < 1.0,
            "资金流分档不自洽"
        );
    }
}
