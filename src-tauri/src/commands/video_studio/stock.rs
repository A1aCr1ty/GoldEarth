use super::model::{AssetKind, StockAsset, VideoAsset};
use super::store::{display_path, remember_source};
use once_cell::sync::Lazy;
use reqwest::{redirect::Policy, Url};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::AppHandle;

const API: &str = "https://commons.wikimedia.org/w/api.php";
const MAX_IMAGE: u64 = 9 * 1024 * 1024;
const MAX_VIDEO: u64 = 96 * 1024 * 1024;

static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .user_agent("GoldEarth/1.0 (licensed travel media search)")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(30))
        .redirect(Policy::custom(|attempt| {
            if attempt.previous().len() >= 4 || !allowed_url(attempt.url()) {
                attempt.error("素材服务重定向地址不受支持")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .expect("Commons video stock client")
});

fn allowed_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && matches!(
            url.host_str(),
            Some("commons.wikimedia.org" | "upload.wikimedia.org")
        )
}

fn text(value: &Value) -> String {
    let raw = value.as_str().unwrap_or("");
    let mut stripped = String::new();
    let mut tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => tag = true,
            '>' => tag = false,
            _ if !tag => stripped.push(ch),
            _ => {}
        }
    }
    stripped
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(300)
        .collect()
}

fn open_license(info: &Value) -> bool {
    let metadata = &info["extmetadata"];
    let license = text(&metadata["LicenseShortName"]["value"]).to_ascii_lowercase();
    let url = text(&metadata["LicenseUrl"]["value"]);
    let absolute = if url.starts_with("//") {
        format!("https:{url}")
    } else {
        url
    };
    let creative_commons = Url::parse(&absolute).ok().is_some_and(|url| {
        matches!(
            url.host_str(),
            Some("creativecommons.org" | "www.creativecommons.org")
        ) && (url.path().starts_with("/licenses/") || url.path().starts_with("/publicdomain/"))
    });
    creative_commons || license.contains("public domain") || license.contains("cc0")
}

fn media_kind(info: &Value, title: &str) -> Option<(AssetKind, u64)> {
    let mime = info["mime"].as_str().unwrap_or("");
    let extension = title.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    let size = info["size"].as_u64().unwrap_or(0);
    if mime.starts_with("image/")
        && matches!(extension.as_str(), "jpg" | "jpeg" | "png" | "webp" | "gif")
        && size > 0
        && size <= MAX_IMAGE
    {
        Some((AssetKind::Image, size))
    } else if mime == "video/mp4" && extension == "mp4" && size > 0 && size <= MAX_VIDEO {
        Some((AssetKind::Video, size))
    } else {
        None
    }
}

fn parse_stock(data: &Value) -> Result<Vec<StockAsset>, String> {
    if data.get("error").is_some() {
        return Err("Wikimedia Commons 无法处理此搜索".into());
    }
    let pages = data["query"]["pages"]
        .as_object()
        .cloned()
        .unwrap_or_default();
    let mut pages: Vec<Value> = pages.into_values().collect();
    pages.sort_by_key(|page| page["index"].as_u64().unwrap_or(u64::MAX));
    let mut results = Vec::new();
    for page in pages {
        let Some(page_id) = page["pageid"].as_u64().filter(|id| *id > 0) else {
            continue;
        };
        let title = page["title"]
            .as_str()
            .unwrap_or("")
            .trim_start_matches("File:")
            .to_string();
        let info = &page["imageinfo"][0];
        let Some((kind, size)) = media_kind(info, &title) else {
            continue;
        };
        if !open_license(info) {
            continue;
        }
        let url = info["url"].as_str().unwrap_or("");
        let Ok(parsed) = Url::parse(url) else {
            continue;
        };
        if !allowed_url(&parsed)
            || parsed.host_str() != Some("upload.wikimedia.org")
            || !parsed.path().starts_with("/wikipedia/commons/")
        {
            continue;
        }
        results.push(StockAsset {
            page_id,
            title: title
                .rsplit_once('.')
                .map(|(name, _)| name.to_string())
                .unwrap_or(title),
            kind,
            mime: info["mime"].as_str().unwrap_or("").into(),
            size,
            url: url.into(),
            thumbnail: info["thumburl"].as_str().unwrap_or(url).into(),
            page_url: format!("https://commons.wikimedia.org/w/index.php?curid={page_id}"),
            license: text(&info["extmetadata"]["LicenseShortName"]["value"]),
            attribution: text(&info["extmetadata"]["Artist"]["value"]),
        });
    }
    Ok(results)
}

async fn metadata(params: &[(&str, String)]) -> Result<Value, String> {
    let response = CLIENT
        .get(API)
        .query(&[
            ("action", "query"),
            ("format", "json"),
            ("prop", "imageinfo"),
            ("iiprop", "url|size|mime|extmetadata"),
            ("iiurlwidth", "480"),
            ("iiextmetadatalanguage", "zh"),
        ])
        .query(params)
        .send()
        .await
        .map_err(|e| format!("公开素材搜索连接失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("公开素材服务暂不可用：{e}"))?;
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("读取素材结果失败：{e}"))?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("公开素材响应过大".into());
    }
    serde_json::from_slice(&bytes).map_err(|_| "公开素材服务返回了无效数据".into())
}

pub async fn search(query: String) -> Result<Vec<StockAsset>, String> {
    let query = query.trim();
    if query.is_empty() || query.chars().count() > 120 {
        return Err("请输入 1–120 字的素材搜索词".into());
    }
    let data = metadata(&[
        ("generator", "search".into()),
        (
            "gsrsearch",
            format!("{query} (filetype:bitmap OR filetype:video)"),
        ),
        ("gsrnamespace", "6".into()),
        ("gsrlimit", "24".into()),
    ])
    .await?;
    parse_stock(&data)
}

fn safe_name(title: &str, extension: &str) -> String {
    let base: String = title
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | ' '))
        .take(70)
        .collect();
    let base = base.trim();
    if base.is_empty() {
        format!("commons.{extension}")
    } else {
        format!("{base}.{extension}")
    }
}

pub async fn download(page_id: u64, source_dir: &str) -> Result<VideoAsset, String> {
    if page_id == 0 || source_dir.trim().is_empty() {
        return Err("请先选择夸克同步目录和公开素材".into());
    }
    let data = metadata(&[("pageids", page_id.to_string())]).await?;
    let item = parse_stock(&data)?
        .into_iter()
        .find(|item| item.page_id == page_id)
        .ok_or("素材已下架、授权不可核验或格式/大小不适用")?;
    let response = CLIENT
        .get(&item.url)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("下载公开素材失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("公开素材无法下载：{e}"))?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_VIDEO)
    {
        return Err("公开素材超过大小限制".into());
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("读取公开素材失败：{e}"))?;
    if bytes.is_empty()
        || bytes.len() as u64 > MAX_VIDEO
        || bytes.starts_with(b"<!DOCTYPE")
        || bytes.starts_with(b"<html")
    {
        return Err("下载内容不是有效媒体文件".into());
    }
    let root = PathBuf::from(source_dir)
        .canonicalize()
        .map_err(|e| format!("无法访问夸克同步目录：{e}"))?;
    let directory = root.join("_online");
    fs::create_dir_all(&directory).map_err(|e| format!("创建公开素材目录失败：{e}"))?;
    let full_title = format!(
        "{}.{}",
        item.title,
        item.url.rsplit('.').next().unwrap_or("mp4")
    );
    let extension = Path::new(&full_title)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("mp4");
    let filename = format!("{}-{}", page_id, safe_name(&item.title, extension));
    let path = directory.join(filename);
    fs::write(&path, &bytes).map_err(|e| format!("保存公开素材失败：{e}"))?;
    let path_string = display_path(&path);
    Ok(VideoAsset {
        id: format!("commons:{page_id}"),
        path: path_string,
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("公开素材")
            .into(),
        kind: item.kind,
        size: bytes.len() as u64,
        modified: chrono::Local::now().to_rfc3339(),
        duration: None,
        width: None,
        height: None,
        has_audio: false,
        media_attached: false,
        digest: None,
        duplicate_of: None,
        source: "Wikimedia Commons".into(),
        source_url: Some(item.page_url),
        license: Some(item.license),
        attribution: Some(if item.attribution.is_empty() {
            "作者见来源页".into()
        } else {
            item.attribution
        }),
    })
}

pub fn remember(app: &AppHandle, asset: &VideoAsset) -> Result<(), String> {
    remember_source(app, asset)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_only_open_licensed_supported_media() {
        let data = json!({"query":{"pages":{"1":{"pageid":1,"index":1,"title":"File:Sky.jpg","imageinfo":[{
            "url":"https://upload.wikimedia.org/wikipedia/commons/a/ab/Sky.jpg","mime":"image/jpeg","size":1000,
            "extmetadata":{"LicenseShortName":{"value":"CC BY 4.0"},"LicenseUrl":{"value":"https://creativecommons.org/licenses/by/4.0/"},"Artist":{"value":"A. Photographer"}}
        }]}}}});
        let items = parse_stock(&data).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].license, "CC BY 4.0");
        let mut invalid = data.clone();
        invalid["query"]["pages"]["1"]["imageinfo"][0]["url"] = json!("https://evil.test/a.jpg");
        assert!(parse_stock(&invalid).unwrap().is_empty());
        invalid = data.clone();
        invalid["query"]["pages"]["1"]["imageinfo"][0]["extmetadata"]["LicenseUrl"] = json!("");
        invalid["query"]["pages"]["1"]["imageinfo"][0]["extmetadata"]["LicenseShortName"] =
            json!("All rights reserved");
        assert!(parse_stock(&invalid).unwrap().is_empty());
    }
}
