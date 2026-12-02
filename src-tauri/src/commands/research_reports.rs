use crate::AppState;
use chrono::{DateTime, NaiveDate, Utc};
use dom_query::Document;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, fs, path::Path, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::task::JoinSet;

const MAX_BODY: usize = 4 * 1024 * 1024;
const FRESH_SECONDS: i64 = 6 * 3600;
const RETRY_SECONDS: i64 = 15 * 60;
static FEED_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .user_agent("GoldEarth/0.1 public research reader")
        .connect_timeout(Duration::from_secs(6))
        .timeout(Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::limited(4))
        .build()
        .expect("research report HTTP client")
});

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchItem {
    pub id: String,
    pub title: String,
    pub url: String,
    #[serde(default)]
    pub summary: String,
    pub institution: String,
    pub region: String,
    pub category: String,
    pub source: String,
    pub access: String,
    #[serde(default)]
    pub authors: String,
    pub published_at: Option<String>,
    pub rating: Option<String>,
    pub previous_rating: Option<String>,
    pub target_price: Option<String>,
    pub stock_name: Option<String>,
    pub stock_code: Option<String>,
    pub industry: Option<String>,
    pub pages: Option<u32>,
    pub pdf_url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceStatus {
    pub id: String,
    pub name: String,
    pub region: String,
    pub url: String,
    pub checked_at: String,
    pub fetched_at: Option<String>,
    pub error: Option<String>,
    pub items: Vec<ResearchItem>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResearchReport {
    pub sources: Vec<SourceStatus>,
    pub warning: Option<String>,
}

#[derive(Clone)]
enum SourceKind {
    Eastmoney(u8),
    Pages(&'static [&'static str]),
    Sitemap {
        includes: &'static [&'static str],
        sort_modified: bool,
    },
}

#[derive(Clone)]
struct Source {
    id: &'static str,
    name: &'static str,
    region: &'static str,
    url: &'static str,
    kind: SourceKind,
}

fn sources() -> Vec<Source> {
    vec![
        Source {
            id: "cn-company",
            name: "国内券商 · 个股研报",
            region: "domestic",
            url: "https://data.eastmoney.com/report/",
            kind: SourceKind::Eastmoney(0),
        },
        Source {
            id: "cn-industry",
            name: "国内券商 · 行业研报",
            region: "domestic",
            url: "https://data.eastmoney.com/report/industry.jshtml",
            kind: SourceKind::Eastmoney(1),
        },
        Source {
            id: "cn-strategy",
            name: "国内券商 · 策略与宏观",
            region: "domestic",
            url: "https://data.eastmoney.com/report/strategy.jshtml",
            kind: SourceKind::Eastmoney(2),
        },
        Source {
            id: "goldman-sachs",
            name: "Goldman Sachs Research",
            region: "overseas",
            url: "https://www.goldmansachs.com/sitemap-1.xml",
            kind: SourceKind::Sitemap {
                includes: &["/insights/goldman-sachs-research/", "/insights/articles/"],
                sort_modified: false,
            },
        },
        Source {
            id: "jpmorgan",
            name: "J.P. Morgan Global Research",
            region: "overseas",
            url: "https://www.jpmorgan.com/US/en/sitemap.xml",
            kind: SourceKind::Sitemap {
                includes: &["/insights/global-research/"],
                sort_modified: true,
            },
        },
        Source {
            id: "morgan-stanley",
            name: "Morgan Stanley Research",
            region: "overseas",
            url: "https://www.morganstanley.com/sitemap.xml",
            kind: SourceKind::Sitemap {
                includes: &["/insights/articles/"],
                sort_modified: false,
            },
        },
        Source {
            id: "blackrock",
            name: "BlackRock Investment Institute",
            region: "overseas",
            url: "https://www.blackrock.com/institutions/sitemap.xml",
            kind: SourceKind::Pages(&[
                "https://www.blackrock.com/us/individual/insights/blackrock-investment-institute/weekly-commentary",
                "https://www.blackrock.com/institutions/en-zz/insights/blackrock-investment-institute/global-investment-outlook",
                "https://www.blackrock.com/institutions/en-zz/insights/blackrock-investment-institute/publications/global-macro-outlook",
            ]),
        },
        Source {
            id: "ubs",
            name: "UBS Chief Investment Office",
            region: "overseas",
            url: "https://www.ubs.com/cioresearch.sitemap.marketnews-sitemap.xml",
            kind: SourceKind::Sitemap {
                includes: &["/global/en/wealthmanagement/insights/marketnews/"],
                sort_modified: true,
            },
        },
    ]
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "请求超时".into()
    } else if let Some(status) = error.status() {
        format!("HTTP {}", status.as_u16())
    } else if error.is_connect() {
        "连接失败，请检查网络或代理".into()
    } else {
        format!("响应传输失败：{error}")
    }
}

async fn fetch_text(url: &str) -> Result<String, String> {
    fetch_text_with_referer(url, None).await
}

async fn fetch_text_with_referer(url: &str, referer: Option<&str>) -> Result<String, String> {
    let mut request = CLIENT
        .get(url)
        .header(reqwest::header::ACCEPT_LANGUAGE, "zh-CN,zh;q=0.9,en;q=0.8");
    if let Some(referer) = referer {
        request = request.header(reqwest::header::REFERER, referer);
    }
    let mut response = request
        .send()
        .await
        .map_err(network_error)?
        .error_for_status()
        .map_err(network_error)?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BODY as u64)
    {
        return Err("来源内容超出大小限制".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + chunk.len() > MAX_BODY {
            return Err("来源内容超出大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

fn plain(raw: &str, limit: usize) -> String {
    Document::from(raw)
        .text()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(limit)
        .collect()
}

fn text(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.trim().to_string(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

fn optional(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}

fn date_only(raw: &str) -> Option<String> {
    let value = raw.trim();
    if value.len() >= 10 && value.as_bytes().get(4) == Some(&b'-') {
        if let Ok(date) = NaiveDate::parse_from_str(&value[..10], "%Y-%m-%d") {
            return Some(date.to_string());
        }
    }
    for format in ["%B %d, %Y", "%b %d, %Y"] {
        if let Ok(date) = NaiveDate::parse_from_str(value, format) {
            return Some(date.to_string());
        }
    }
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|date| date.date_naive().to_string())
}

fn detail_url(qtype: u8, info_code: &str) -> String {
    let page = match qtype {
        0 => "zw_stock",
        1 => "zw_industry",
        _ => "zw_strategy",
    };
    format!("https://data.eastmoney.com/report/{page}.jshtml?infocode={info_code}")
}

fn parse_eastmoney(raw: &str, qtype: u8) -> Result<Vec<ResearchItem>, String> {
    let value: Value =
        serde_json::from_str(raw).map_err(|error| format!("研报接口格式异常：{error}"))?;
    let rows = value
        .get("data")
        .and_then(Value::as_array)
        .ok_or("研报接口未返回数据列表")?;
    let category = match qtype {
        0 => "company",
        1 => "industry",
        _ => "strategy",
    };
    let mut seen = HashSet::new();
    let items = rows
        .iter()
        .filter_map(|row| {
            let info_code = text(row, "infoCode");
            let title = plain(&text(row, "title"), 300);
            let institution = text(row, "orgSName");
            if info_code.is_empty()
                || title.is_empty()
                || institution.is_empty()
                || !seen.insert(info_code.clone())
            {
                return None;
            }
            let rating = optional(text(row, "emRatingName"));
            let previous_rating = optional(text(row, "lastEmRatingName"));
            let low = text(row, "indvAimPriceL");
            let high = text(row, "indvAimPriceT");
            let target_price = match (low.is_empty(), high.is_empty()) {
                (false, false) => Some(format!("{low}–{high} 元")),
                (false, true) => Some(format!("{low} 元")),
                (true, false) => Some(format!("{high} 元")),
                _ => None,
            };
            let stock_code = optional(text(row, "stockCode"));
            let stock_name = optional(text(row, "stockName"));
            let industry =
                optional(text(row, "indvInduName")).or_else(|| optional(text(row, "industryName")));
            Some(ResearchItem {
                id: format!("eastmoney:{info_code}"),
                title,
                url: detail_url(qtype, &info_code),
                summary: String::new(),
                institution,
                region: "domestic".into(),
                category: category.into(),
                source: "东方财富研报中心".into(),
                access: "公开目录与 PDF".into(),
                authors: text(row, "researcher"),
                published_at: date_only(&text(row, "publishDate")),
                rating,
                previous_rating,
                target_price,
                stock_name,
                stock_code,
                industry,
                pages: row
                    .get("attachPages")
                    .and_then(Value::as_u64)
                    .and_then(|pages| u32::try_from(pages).ok()),
                pdf_url: Some(format!("https://pdf.dfcfw.com/pdf/H3_{info_code}_1.pdf")),
            })
        })
        .collect::<Vec<_>>();
    if items.is_empty() {
        return Err("该时间范围暂未返回有效研报".into());
    }
    Ok(items)
}

async fn fetch_eastmoney(qtype: u8) -> Result<Vec<ResearchItem>, String> {
    let end = Utc::now().date_naive();
    let begin = end - chrono::Duration::days(14);
    let mut url = reqwest::Url::parse("https://reportapi.eastmoney.com/report/list")
        .map_err(|_| "研报接口地址无效")?;
    let pairs = [
        ("industryCode", "*".into()),
        ("pageSize", "50".into()),
        ("industry", "*".into()),
        ("rating", "*".into()),
        ("ratingChange", "*".into()),
        ("beginTime", begin.to_string()),
        ("endTime", (end + chrono::Duration::days(1)).to_string()),
        ("pageNo", "1".into()),
        ("fields", String::new()),
        ("qType", qtype.to_string()),
        ("orgCode", String::new()),
        ("code", "*".into()),
        ("rcode", String::new()),
        ("p", "1".into()),
        ("pageNum", "1".into()),
        ("pageNumber", "1".into()),
    ];
    url.query_pairs_mut().extend_pairs(pairs);
    let raw = fetch_text_with_referer(url.as_str(), Some("https://data.eastmoney.com/")).await?;
    parse_eastmoney(&raw, qtype)
}

#[derive(Debug, Deserialize)]
struct UrlSet {
    #[serde(default, rename = "url")]
    entries: Vec<SitemapEntry>,
}

#[derive(Debug, Deserialize)]
struct SitemapEntry {
    loc: String,
    #[serde(default)]
    lastmod: Option<String>,
    #[serde(default)]
    news: Option<NewsMetadata>,
}

#[derive(Debug, Deserialize)]
struct NewsMetadata {
    #[serde(default)]
    publication_date: Option<String>,
}

fn parse_sitemap(raw: &str) -> Result<Vec<SitemapEntry>, String> {
    quick_xml::de::from_str::<UrlSet>(raw)
        .map(|set| set.entries)
        .map_err(|error| format!("官网站点地图格式异常：{error}"))
}

fn metadata(document: &Document, names: &[&str]) -> String {
    for meta in document.select("meta").iter() {
        let key = meta
            .attr("name")
            .or_else(|| meta.attr("property"))
            .unwrap_or_default()
            .to_lowercase();
        if names.iter().any(|name| key == name.to_lowercase()) {
            if let Some(content) = meta.attr("content") {
                let content = plain(&content, 1200);
                if !content.is_empty() {
                    return content;
                }
            }
        }
    }
    String::new()
}

fn json_date(raw: &str) -> Option<String> {
    let key = "\"datePublished\"";
    let start = raw.find(key)? + key.len();
    let tail = &raw[start..];
    let colon = tail.find(':')?;
    if !tail[..colon].trim().is_empty() {
        return None;
    }
    let tail = tail[colon + 1..].trim_start();
    let value = tail.strip_prefix('"')?;
    let end = value.find('"')?;
    date_only(&value[..end])
}

fn parse_official_page(
    raw: &str,
    url: &str,
    source: &Source,
    fallback_date: Option<String>,
) -> Result<ResearchItem, String> {
    let document = Document::from(raw);
    let title = metadata(
        &document,
        &["articleTitle", "content_title", "og:title", "title"],
    );
    let title = if title.is_empty() {
        plain(&document.select_single("title").text(), 300)
    } else {
        plain(&title, 300)
    };
    if title.is_empty()
        || ["home", "page not found", "access denied", "403 forbidden"]
            .contains(&title.to_ascii_lowercase().as_str())
    {
        return Err("公开页面未提供有效研究内容".into());
    }
    let summary = metadata(
        &document,
        &["description", "og:description", "content_description"],
    );
    let meta_date = metadata(
        &document,
        &[
            "content_publishedAt",
            "publishDate",
            "publicationDate",
            "article:published_time",
            "datePublished",
            "date",
        ],
    );
    let published_at = date_only(&meta_date)
        .or_else(|| json_date(raw))
        .or(fallback_date);
    Ok(ResearchItem {
        id: format!("official:{url}"),
        title,
        url: url.into(),
        summary: plain(&summary, 900),
        institution: source.name.into(),
        region: "overseas".into(),
        category: "global".into(),
        source: "机构官方网站".into(),
        access: "官网公开文章 / 摘要".into(),
        authors: metadata(&document, &["author", "article:author", "content_author"]),
        published_at,
        pdf_url: None,
        ..ResearchItem::default()
    })
}

async fn fetch_official(
    source: &Source,
    includes: &[&str],
    sort_modified: bool,
) -> Result<Vec<ResearchItem>, String> {
    let raw = fetch_text(source.url).await?;
    let sitemap = parse_sitemap(&raw)?;
    let sitemap_url = reqwest::Url::parse(source.url).map_err(|_| "官网站点地图地址无效")?;
    let host = sitemap_url.host_str().unwrap_or_default();
    let mut entries = sitemap
        .into_iter()
        .filter_map(|entry| {
            let url = reqwest::Url::parse(entry.loc.trim()).ok()?;
            if url.scheme() != "https"
                || url.host_str()? != host
                || url.path().to_ascii_lowercase().ends_with(".pdf")
                || !includes.iter().any(|path| url.path().contains(path))
            {
                return None;
            }
            let publication_date = entry
                .news
                .as_ref()
                .and_then(|news| news.publication_date.as_deref().and_then(date_only));
            let modified_date = entry
                .lastmod
                .as_deref()
                .and_then(date_only)
                .or_else(|| publication_date.clone());
            Some((entry.loc, modified_date, publication_date))
        })
        .collect::<Vec<_>>();
    if sort_modified {
        entries.sort_by(|a, b| b.1.cmp(&a.1));
    } else {
        entries.reverse();
    }
    entries.dedup_by(|a, b| a.0 == b.0);
    entries.truncate(10);
    let entries = entries
        .into_iter()
        .map(|(url, _, publication_date)| (url, publication_date))
        .collect();
    fetch_official_pages(source, entries).await
}

async fn fetch_official_pages(
    source: &Source,
    entries: Vec<(String, Option<String>)>,
) -> Result<Vec<ResearchItem>, String> {
    let mut jobs = JoinSet::new();
    for (url, publication_date) in entries {
        let source = source.clone();
        jobs.spawn(async move {
            let result = async {
                let raw = fetch_text(&url).await?;
                parse_official_page(&raw, &url, &source, publication_date)
            }
            .await;
            result
        });
    }
    let mut items = Vec::new();
    while let Some(result) = jobs.join_next().await {
        if let Ok(Ok(item)) = result {
            items.push(item);
        }
    }
    items.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    if items.is_empty() {
        return Err("官网公开页面暂时无法读取，可能是访问限制或页面结构变化".into());
    }
    Ok(items)
}

async fn fetch_source(source: &Source) -> Result<Vec<ResearchItem>, String> {
    match source.kind {
        SourceKind::Eastmoney(qtype) => fetch_eastmoney(qtype).await,
        SourceKind::Pages(urls) => {
            fetch_official_pages(
                source,
                urls.iter().map(|url| ((*url).into(), None)).collect(),
            )
            .await
        }
        SourceKind::Sitemap {
            includes,
            sort_modified,
        } => fetch_official(source, includes, sort_modified).await,
    }
}

fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    fs::create_dir_all(path.parent().ok_or("无效存储路径")?).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("tmp");
    fs::write(
        &temporary,
        serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    fs::rename(temporary, path).map_err(|error| format!("保存研报缓存失败：{error}"))
}

async fn report(path: &Path, force: bool) -> Result<ResearchReport, String> {
    let _guard = FEED_LOCK.lock().await;
    let previous: ResearchReport = fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    let now = Utc::now();
    let mut jobs = JoinSet::new();
    for source in sources() {
        let old = previous
            .sources
            .iter()
            .find(|status| status.id == source.id)
            .cloned();
        let fresh = old.as_ref().is_some_and(|status| {
            DateTime::parse_from_rfc3339(&status.checked_at).is_ok_and(|checked| {
                let age = (now - checked.with_timezone(&Utc)).num_seconds();
                let limit = if status.error.is_some() {
                    RETRY_SECONDS
                } else {
                    FRESH_SECONDS
                };
                age >= 0 && age < limit
            })
        });
        jobs.spawn(async move {
            if fresh && !force {
                return old.unwrap();
            }
            let checked_at = Utc::now().to_rfc3339();
            match fetch_source(&source).await {
                Ok(items) => SourceStatus {
                    id: source.id.into(),
                    name: source.name.into(),
                    region: source.region.into(),
                    url: source.url.into(),
                    checked_at: checked_at.clone(),
                    fetched_at: Some(checked_at),
                    error: None,
                    items,
                },
                Err(error) => SourceStatus {
                    id: source.id.into(),
                    name: source.name.into(),
                    region: source.region.into(),
                    url: source.url.into(),
                    checked_at,
                    fetched_at: old.as_ref().and_then(|status| status.fetched_at.clone()),
                    items: old.map(|status| status.items).unwrap_or_default(),
                    error: Some(error),
                },
            }
        });
    }
    let mut statuses = Vec::new();
    while let Some(result) = jobs.join_next().await {
        statuses.push(result.map_err(|error| format!("研报来源任务失败：{error}"))?);
    }
    statuses.sort_by(|a, b| a.id.cmp(&b.id));
    let mut result = ResearchReport {
        sources: statuses,
        warning: None,
    };
    if let Err(error) = write_json(path, &result) {
        result.warning = Some(error);
    }
    Ok(result)
}

fn feed_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app
        .try_state::<AppState>()
        .ok_or("应用存储尚未就绪")?
        .storage
        .root()
        .join("data/research-reports/feed.json"))
}

#[tauri::command]
pub async fn research_report_feed(
    app: AppHandle,
    force: Option<bool>,
) -> Result<ResearchReport, String> {
    report(&feed_path(&app)?, force.unwrap_or(false)).await
}

pub fn start_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(15)).await;
        loop {
            if let Ok(path) = feed_path(&app) {
                let _ = report(&path, false).await;
            }
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn eastmoney_records_keep_institution_rating_and_public_pdf_identity() {
        let raw = r#"{"data":[{"title":"连续推出回购计划","stockName":"聚光科技","stockCode":"300203","orgSName":"国信证券","publishDate":"2026-12-02 00:00:00.000","infoCode":"AP123","researcher":"黄秀杰,刘汉轩","emRatingName":"增持","lastEmRatingName":"买入","indvInduName":"通用设备","indvAimPriceL":"20.5","indvAimPriceT":"25","attachPages":7}]}"#;
        let items = parse_eastmoney(raw, 0).unwrap();
        assert_eq!(items.len(), 1);
        let item = &items[0];
        assert_eq!(item.id, "eastmoney:AP123");
        assert_eq!(item.institution, "国信证券");
        assert_eq!(item.rating.as_deref(), Some("增持"));
        assert_eq!(item.previous_rating.as_deref(), Some("买入"));
        assert_eq!(item.target_price.as_deref(), Some("20.5–25 元"));
        assert_eq!(item.published_at.as_deref(), Some("2026-12-02"));
        assert_eq!(
            item.pdf_url.as_deref(),
            Some("https://pdf.dfcfw.com/pdf/H3_AP123_1.pdf")
        );
        assert_eq!(item.pages, Some(7));
    }

    #[test]
    fn sitemap_reads_modification_and_news_dates() {
        let raw = r#"<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"><url><loc>https://example.com/insights/articles/one</loc><lastmod>2026-12-01</lastmod></url><url><loc>https://example.com/global/en/wealthmanagement/insights/marketnews/article.2.html</loc><news:news><news:publication_date>2026-11-30</news:publication_date></news:news></url></urlset>"#;
        let entries = parse_sitemap(raw).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].lastmod.as_deref(), Some("2026-12-01"));
        assert_eq!(
            entries[1]
                .news
                .as_ref()
                .unwrap()
                .publication_date
                .as_deref(),
            Some("2026-11-30")
        );
    }

    #[test]
    fn official_metadata_uses_public_title_summary_and_real_publication_date() {
        let source = sources().remove(3);
        let raw = r#"<html><head><meta property="og:title" content="China GDP outlook"/><meta name="description" content="Public research summary"/><script type="application/ld+json">{"datePublished":"2026-11-30T00:00:00"}</script></head></html>"#;
        let item = parse_official_page(
            raw,
            "https://www.goldmansachs.com/insights/articles/china",
            &source,
            None,
        )
        .unwrap();
        assert_eq!(item.title, "China GDP outlook");
        assert_eq!(item.summary, "Public research summary");
        assert_eq!(item.published_at.as_deref(), Some("2026-11-30"));
        assert_eq!(item.access, "官网公开文章 / 摘要");
    }

    #[test]
    fn common_publication_formats_do_not_become_fetch_timestamps() {
        assert_eq!(
            date_only("November 24, 2026").as_deref(),
            Some("2026-11-24")
        );
        assert_eq!(date_only("Nov 30, 2026").as_deref(), Some("2026-11-30"));
        assert_eq!(
            date_only("2026-08-18T04:00:00Z").as_deref(),
            Some("2026-08-18")
        );
        assert_eq!(date_only("not supplied"), None);
    }

    #[tokio::test]
    async fn fresh_cache_is_reused_without_network_requests() {
        let directory = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("research-cache-{}", uuid::Uuid::new_v4()));
        let path = directory.join("feed.json");
        let checked_at = Utc::now().to_rfc3339();
        let cached = ResearchReport {
            sources: sources()
                .into_iter()
                .map(|source| SourceStatus {
                    id: source.id.into(),
                    name: source.name.into(),
                    region: source.region.into(),
                    url: source.url.into(),
                    checked_at: checked_at.clone(),
                    fetched_at: Some(checked_at.clone()),
                    error: None,
                    items: vec![ResearchItem {
                        id: format!("cached:{}", source.id),
                        title: "缓存研报".into(),
                        url: "https://example.com/report".into(),
                        institution: source.name.into(),
                        ..ResearchItem::default()
                    }],
                })
                .collect(),
            warning: None,
        };
        write_json(&path, &cached).unwrap();
        let loaded = report(&path, false).await.unwrap();
        assert_eq!(loaded.sources.len(), sources().len());
        assert!(loaded.sources.iter().all(|source| {
            source.checked_at == checked_at && source.items[0].id.starts_with("cached:")
        }));
        fs::remove_file(path).unwrap();
        fs::remove_dir(directory).unwrap();
    }

    #[tokio::test]
    #[ignore = "requires public research network access"]
    async fn live_research_sources() {
        let mut jobs = JoinSet::new();
        for source in sources() {
            jobs.spawn(async move {
                let result = fetch_source(&source).await;
                (source.name, result)
            });
        }
        let mut failures = Vec::new();
        while let Some(result) = jobs.join_next().await {
            let (name, result) = result.unwrap();
            match result {
                Ok(items) => println!(
                    "{name}: {} items; {:?}",
                    items.len(),
                    items.first().map(|item| (&item.title, &item.published_at))
                ),
                Err(error) => failures.push(format!("{name}: {error}")),
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }
}
