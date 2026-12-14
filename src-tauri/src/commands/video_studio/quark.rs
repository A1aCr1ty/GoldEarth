use super::{store, AssetKind};
use md5::{Digest, Md5};
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{AppHandle, Manager};
const API: &str = "https://drive-pc.quark.cn/1/clouddrive/";
const LIMIT: u64 = 512 * 1024 * 1024;
const OVERSIZE: &str = "夸克限制文件大小（23018）";
const LOGIN: &str = "需登录夸克";

fn fits_budget(spent: u64, size: u64) -> bool {
    size > 0 && size <= LIMIT.saturating_sub(spent)
}

fn decode(v: Value) -> Result<Value, String> {
    let code = v["code"]
        .as_i64()
        .or_else(|| v["code"].as_str()?.parse().ok())
        .unwrap_or(-1);
    match code {
        23018 => Err(OVERSIZE.into()),
        31001 => Err(LOGIN.into()),
        _ if v["data"].is_null() => Err(format!("夸克未返回数据（{code}）")),
        _ => Ok(v["data"].clone()),
    }
}
#[derive(Default)]
struct Attempts {
    oversized: usize,
    login: usize,
    failed: usize,
    streak: usize,
    last: String,
}
impl Attempts {
    fn reject(&mut self, e: String) {
        match e.as_str() {
            OVERSIZE => self.oversized += 1,
            LOGIN => self.login += 1,
            _ => {
                self.failed += 1;
                self.streak += 1;
                self.last = e;
            }
        }
    }
    fn stop(&self) -> bool {
        self.streak >= 3 || self.oversized >= 12
    }
    fn summary(&self) -> String {
        let mut parts = vec![];
        if self.oversized > 0 {
            parts.push(format!("夸克限制下载 {} 份（23018）", self.oversized))
        }
        if self.login > 0 {
            parts.push("需登录夸克后重试".into())
        }
        if self.failed > 0 {
            parts.push(format!(
                "其他失败 {} 份，最近一次为{}",
                self.failed, self.last
            ))
        }
        parts.join(" · ")
    }
}
static BUSY: AtomicBool = AtomicBool::new(false);
static STATUS: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());
pub fn status() -> String {
    STATUS.lock().clone()
}
fn report(s: String) {
    *STATUS.lock() = format!("{} · {s}", chrono::Local::now().format("%H:%M"));
}
fn key(app: &AppHandle) -> Result<String, String> {
    let k = store::config(app).quark_share;
    let id = k
        .trim()
        .strip_prefix("https://pan.quark.cn/s/")
        .unwrap_or("");
    if !(8..=32).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err("请保存有效的夸克分享链接".into());
    }
    Ok(id.to_owned())
}
pub async fn login(app: AppHandle) -> Result<(), String> {
    let id = key(&app)?;
    let url = format!("https://pan.quark.cn/s/{id}")
        .parse()
        .map_err(|_| "链接无效")?;
    if let Some(w) = app.get_webview_window("quark-sync") {
        w.navigate(url).map_err(|_| "无法打开分享")?;
        w.show().ok();
        w.set_focus().ok();
        return Ok(());
    }
    tauri::WebviewWindowBuilder::new(&app, "quark-sync", tauri::WebviewUrl::External(url))
        .title("夸克网盘 · 登录后保留此窗口，返回素材库检查更新")
        .inner_size(1024., 740.)
        .build()
        .map_err(|_| "无法打开夸克登录窗口")?;
    Ok(())
}
async fn data(req: reqwest::RequestBuilder) -> Result<Value, String> {
    let r = req.send().await.map_err(|_| "夸克请求失败，请检查网络")?;
    if r.status().as_u16() == 401 {
        return Err("需登录夸克".into());
    }
    let v: Value = r.json().await.map_err(|_| "夸克响应异常")?;
    decode(v)
}
fn allowed(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host_str().is_some_and(|h| h.ends_with(".quark.cn"))
            && u.port().is_none()
    })
}
async fn download(
    client: &reqwest::Client,
    url: &str,
    path: &Path,
    size: u64,
    hash: &str,
    config: &super::VideoConfig,
    budget: &mut u64,
) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    if !allowed(url) {
        return Err("下载域名未通过检查".into());
    }
    let mut r = client
        .get(url)
        .header("Referer", "https://pan.quark.cn/")
        .timeout(Duration::from_secs(100))
        .send()
        .await
        .map_err(|_| "传输失败")?;
    if !r.status().is_success() {
        return Err(format!("文件服务返回 {}", r.status()));
    }
    let content_md5 = r
        .headers()
        .get("content-md5")
        .map(|h| h.as_bytes().to_vec());
    let temp = path.with_extension(format!("{}.part", uuid::Uuid::new_v4()));
    let mut out = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .await
        .map_err(|_| "无法创建临时文件")?;
    let result: Result<(), &str> = async {
        let mut sum = Md5::new();
        let mut sha = sha2::Sha256::new();
        let mut bytes = 0;
        while let Some(chunk) = r.chunk().await.map_err(|_| "下载中断")? {
            bytes += chunk.len() as u64;
            if bytes > size {
                return Err("文件超出预期大小");
            }
            sum.update(&chunk);
            sha.update(&chunk);
            out.write_all(&chunk).await.map_err(|_| "写入失败")?;
        }
        out.flush().await.map_err(|_| "写入失败")?;
        drop(out);
        if bytes != size {
            return Err("文件长度不符");
        }
        let digest = sum.finalize();
        if let Some(expected) = content_md5 {
            use base64::Engine;
            let actual = base64::engine::general_purpose::STANDARD.encode(digest);
            if expected != actual.as_bytes() {
                return Err("文件服务内容摘要不符");
            }
        } else if !hash.eq_ignore_ascii_case(&format!("{digest:x}")) {
            // The share metadata can contain an opaque identifier rather than a byte digest.
            if !fits_budget(*budget, size) {
                return Err("剩余流量不足以复核文件");
            }
            *budget += size;
            let mut second = client
                .get(url)
                .header("Referer", "https://pan.quark.cn/")
                .timeout(Duration::from_secs(100))
                .send()
                .await
                .map_err(|_| "二次校验连接失败")?;
            if !second.status().is_success() {
                return Err("二次校验请求未通过");
            }
            let mut check = sha2::Sha256::new();
            let mut n = 0;
            while let Some(chunk) = second.chunk().await.map_err(|_| "二次校验传输中断")? {
                n += chunk.len() as u64;
                if n > size {
                    return Err("二次校验长度不符");
                }
                check.update(&chunk);
            }
            if n != size || check.finalize() != sha.finalize() {
                return Err("两次下载内容不一致");
            }
        }
        if !matches!(tokio::time::timeout(Duration::from_secs(15),store::probe(config,&temp)).await,
            Ok(Some((_,Some(w),Some(h),_))) if w>0 && h>0)
        {
            return Err("下载内容无法解析为画面");
        }
        tokio::fs::hard_link(&temp, path)
            .await
            .map_err(|_| "目标已存在或磁盘不支持硬链接")?;
        Ok(())
    }
    .await;
    let _ = tokio::fs::remove_file(temp).await;
    result.map_err(str::to_owned)
}
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct History {
    queue: VecDeque<(String, usize)>,
    seen: HashSet<String>,
    turn: usize,
}
fn safe_name(name: &str) -> String {
    name.chars()
        .take(64)
        .map(|c| {
            if c.is_control() || "<>:/\\|?*\"".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect()
}
fn transfer_client(jar: std::sync::Arc<reqwest::cookie::Jar>) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .cookie_provider(jar)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Mozilla/5.0")
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| "网络初始化失败".into())
}
fn download_endpoint(desktop: bool) -> String {
    let route = if desktop {
        "file/download"
    } else {
        "file/share/download"
    };
    format!("{API}{route}?pr=ucpro&fr=pc")
}
async fn share_token(client: &reqwest::Client, id: &str) -> Result<String, String> {
    let token = data(
        client
            .post(format!("{API}share/sharepage/token?pr=ucpro&fr=pc"))
            .header("Referer", "https://pan.quark.cn/")
            .json(&json!({"pwd_id":id,"passcode":""})),
    )
    .await?;
    token["stoken"]
        .as_str()
        .map(str::to_owned)
        .ok_or("分享不可访问".into())
}
fn import_cookie(
    jar: &reqwest::cookie::Jar,
    url: &reqwest::Url,
    name: &str,
    value: &str,
    domain: Option<&str>,
    path: Option<&str>,
) {
    let path = path.unwrap_or("/");
    if [name, value, path]
        .iter()
        .any(|v| v.contains(';') || v.chars().any(char::is_control))
    {
        return;
    }
    let mut cookie = format!("{name}={value}; Path={path}; Secure");
    // The cookie parser may normalize the leading dot on a parent domain.
    if matches!(domain, Some(".quark.cn" | "quark.cn")) {
        cookie.push_str("; Domain=quark.cn");
    }
    jar.add_cookie_str(&cookie, url);
}
async fn desktop_session(app: &AppHandle, id: &str) -> Result<(reqwest::Client, String), String> {
    let jar = std::sync::Arc::new(reqwest::cookie::Jar::default());
    let url = reqwest::Url::parse(&download_endpoint(true)).map_err(|_| "下载入口错误")?;
    let cookies = app
        .get_webview_window("quark-sync")
        .and_then(|w| w.cookies_for_url(url.clone()).ok())
        .unwrap_or_default();
    if cookies.is_empty() {
        return Err(LOGIN.into());
    }
    for c in cookies {
        import_cookie(&jar, &url, c.name(), c.value(), c.domain(), c.path());
    }
    let client = transfer_client(jar)?;
    let token = share_token(&client, id).await?;
    Ok((client, token))
}
async fn run(app: &AppHandle) -> Result<String, String> {
    let id = key(app)?;
    let cfg = store::config(app);
    if cfg.source_dir.is_empty() {
        return Err("请先设置本地目录".into());
    }
    let root = Path::new(&cfg.source_dir)
        .canonicalize()
        .map_err(|_| "请先设置本地目录")?;
    let folder = root.join("_Quark");
    let state = store::data_dir(app)?.join(format!(
        "quark-{id}-{:x}.json",
        Md5::digest(root.to_string_lossy().as_bytes())
    ));
    let mut h: History = if state.exists() {
        serde_json::from_slice(&std::fs::read(&state).map_err(|_| "无法读取同步记录")?)
            .map_err(|_| "同步记录损坏")?
    } else {
        History::default()
    };
    // Public images and authenticated video downloads must never share a cookie jar.
    let client = transfer_client(Default::default())?;
    let token = share_token(&client, &id).await?;
    let token = token.as_str();
    let request = |b: reqwest::RequestBuilder| b.header("Referer", "https://pan.quark.cn/");
    let local = store::cached_assets(app);
    let used = super::library::usage(&store::jobs(app));
    let available = local
        .iter()
        .filter(|a| {
            a.kind != AssetKind::Audio && a.duplicate_of.is_none() && !used.contains_key(&a.id)
        })
        .count();
    let target = 150usize.saturating_sub(available).min(12);
    let names: HashSet<_> = local.iter().map(|a| (a.name.as_str(), a.size)).collect();
    if h.queue.is_empty() {
        h.queue.push_back(("0".into(), 1))
    }
    let mut groups = vec![];
    let mut count = 0;
    let mut deferred = 0;
    for n in 0..32 {
        let Some((fid, page)) = h.queue.pop_front() else {
            break;
        };
        report(format!("正在检查分享目录 · 第 {} 页", n + 1));
        let response = data(
            request(client.get(format!("{API}share/sharepage/detail?pr=ucpro&fr=pc"))).query(&[
                ("pwd_id", id.as_str()),
                ("stoken", token),
                ("pdir_fid", &fid),
                ("_page", &page.to_string()),
                ("_size", "100"),
            ]),
        )
        .await?;
        let list = response["list"].as_array().ok_or("无法解析目录")?;
        let mut group = vec![];
        for x in list {
            let Some(f) = x["fid"].as_str() else { continue };
            if x["dir"] == true {
                h.queue.push_back((f.to_owned(), 1));
                continue;
            }
            let name = x["file_name"].as_str().unwrap_or("");
            let size = x["size"].as_u64().unwrap_or(0);
            let Some(kind) = store::kind_of(Path::new(name)) else {
                continue;
            };
            if kind == AssetKind::Audio || size == 0 {
                continue;
            }
            count += 1;
            let code = format!(
                "{:x}",
                Md5::digest(format!("{f}-{size}-{}", x["updated_at"]))
            );
            if names.contains(&(name, size)) {
                h.seen.insert(code);
                continue;
            }
            if !fits_budget(0, size) {
                deferred += 1;
                continue;
            }
            if !h.seen.contains(&code) {
                group.push((x.clone(), code, size, kind, fid.clone(), page))
            }
        }
        if list.len() == 100 {
            h.queue.push_back((fid, page + 1))
        }
        if !group.is_empty() {
            group.sort_by_key(|entry| entry.2);
            groups.push(group)
        }
    }
    if !groups.is_empty() {
        let k = h.turn % groups.len();
        groups.rotate_left(k);
        h.turn += 1;
    }
    let mut files = vec![];
    for i in 0..100 {
        for g in &groups {
            if let Some(item) = g.get(i) {
                files.push(item)
            }
        }
    }
    // Reserve one video slot per three images when both are available.
    let (mut photos, mut videos) = (0, 0);
    let mut ordered: Vec<_> = files
        .into_iter()
        .map(|item| {
            let pos = if item.3 == AssetKind::Image {
                photos += 1;
                photos + (photos - 1) / 3
            } else {
                videos += 1;
                videos * 4
            };
            (pos, item)
        })
        .collect();
    ordered.sort_by_key(|(pos, _)| *pos);
    let mut files: Vec<_> = ordered.into_iter().map(|(_, item)| item).collect();
    if let Some(i) = files.iter().position(|item| item.3 == AssetKind::Video) {
        if i > 1 {
            files.swap(1, i);
        }
    }
    let (mut done, mut bytes) = (0, 0);
    let mut photos_state = Attempts::default();
    let mut videos_state = Attempts::default();
    let mut video_session = None;
    let mut pages = std::collections::HashMap::new();
    let mut photo_count = 0;
    for (x, code, size, kind, parent, page) in &files {
        if done >= target {
            break;
        }
        let video = *kind == AssetKind::Video;
        let attempts = if video {
            &mut videos_state
        } else {
            &mut photos_state
        };
        if !fits_budget(bytes, *size) || attempts.stop() || attempts.login > 0 {
            continue;
        }
        if store::config(app).source_dir != cfg.source_dir || key(app)? != id {
            return Err("来源设置已变更".into());
        }
        report(format!("已下载 {done} 份，正在补充素材"));
        if video && video_session.is_none() {
            match desktop_session(app, &id).await {
                Ok(session) => video_session = Some(session),
                Err(e) => {
                    attempts.reject(e);
                    continue;
                }
            }
        }
        let (transfer, stoken, entry) = if video {
            let Some((desktop, auth)) = video_session.as_ref() else {
                continue;
            };
            let page_key = (parent.clone(), *page);
            if !pages.contains_key(&page_key) {
                let req =
                    request(desktop.get(format!("{API}share/sharepage/detail?pr=ucpro&fr=pc")))
                        .query(&[
                            ("pwd_id", id.as_str()),
                            ("stoken", auth.as_str()),
                            ("pdir_fid", parent.as_str()),
                            ("_page", &page.to_string()),
                            ("_size", "100"),
                        ]);
                match data(req).await {
                    Ok(r) => {
                        pages.insert(page_key.clone(), r);
                    }
                    Err(e) => {
                        attempts.reject(e);
                        continue;
                    }
                }
            }
            let Some(item) = pages[&page_key]["list"].as_array().and_then(|list| {
                list.iter()
                    .find(|item| item["fid"] == x["fid"] && item["size"] == x["size"])
            }) else {
                attempts.reject("登录后目录有变动".into());
                continue;
            };
            (desktop, auth.as_str(), item)
        } else {
            (&client, token, x)
        };
        let req=request(transfer.post(download_endpoint(video))).json(&json!({"pwd_id":id,"stoken":stoken,"fids":[entry["fid"]],"fids_token":[entry["share_fid_token"]]}));
        let d = match data(req).await {
            Ok(v) => v,
            Err(e) => {
                attempts.reject(e);
                continue;
            }
        };
        let name = Path::new(x["file_name"].as_str().unwrap_or(""));
        let filename = format!(
            "{}_{}.{}",
            code,
            safe_name(name.file_stem().and_then(|s| s.to_str()).unwrap_or("")),
            name.extension().and_then(|s| s.to_str()).unwrap_or("")
        );
        std::fs::create_dir_all(&folder).map_err(|_| "无法创建下载目录")?;
        if folder.canonicalize().ok().as_ref() != Some(&folder) {
            return Err("下载目录不能指向其他位置".into());
        }
        let path = folder.join(filename);
        bytes += size;
        match download(
            transfer,
            d[0]["download_url"].as_str().unwrap_or(""),
            &path,
            *size,
            d[0]["md5"].as_str().unwrap_or(""),
            &cfg,
            &mut bytes,
        )
        .await
        {
            Ok(()) => {
                attempts.streak = 0;
                done += 1;
                if !video {
                    photo_count += 1;
                }
                h.seen.insert(code.clone());
                store::write_json(&state, &h)?;
            }
            Err(e) => {
                attempts.reject(e);
            }
        }
    }
    store::write_json(&state, &h)?;
    let note = format!(
        "图片 {photo_count} 份 {} · 视频 {} 份 {}",
        photos_state.summary(),
        done - photo_count,
        videos_state.summary()
    );
    let quota = if target == 0 {
        "库存已足"
    } else if done == 0 && files.is_empty() {
        "本批无可下载文件"
    } else {
        ""
    };
    Ok(format!(
        "本轮检查 {count} 份画面，候选 {} 份，下载 {done} 份 · 超出单轮预算暂缓 {deferred} 份 · 待查 {} 个目录或分页 {quota} {note}",
        files.len(),
        h.queue.len()
    ))
}
pub fn start(app: AppHandle) {
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        report("正在连接夸克".into());
        report(run(&app).await.unwrap_or_else(|e| e));
        BUSY.store(false, Ordering::SeqCst);
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_files_share_the_round_budget() {
        const MIB: u64 = 1024 * 1024;
        assert!(fits_budget(0, 50 * MIB + 1));
        assert!(fits_budget(100 * MIB, 200 * MIB));
        assert!(fits_budget(0, LIMIT));
        assert!(!fits_budget(1, LIMIT));
        assert!(!fits_budget(0, u64::MAX));
        assert!(!fits_budget(0, 0));
    }

    #[test]
    fn oversize_does_not_exhaust_transfer_retries() {
        let mut a = Attempts::default();
        for code in [json!(23018), json!("23018"), json!(23018)] {
            a.reject(decode(json!({"code":code,"data":null})).unwrap_err());
        }
        assert!(!a.stop());
        assert_eq!(a.oversized, 3);
        assert_eq!(decode(json!({"data":[1]})).unwrap(), json!([1]));
        a.reject(decode(json!({"code":31001})).unwrap_err());
        assert_eq!(a.login, 1);
        for _ in 0..3 {
            a.reject("传输失败".into())
        }
        assert!(a.stop());
        assert!(a.summary().contains("23018"));
    }
    #[test]
    fn desktop_and_guest_use_separate_routes() {
        assert!(download_endpoint(true).contains("/file/download?"));
        assert!(download_endpoint(false).contains("/file/share/download?"));
    }
    #[test]
    fn transfer_cookies_follow_domain_scope() {
        use reqwest::cookie::{CookieStore, Jar};
        let api = download_endpoint(true).parse().unwrap();
        let file = "https://dl-guest-sz-u.drive.quark.cn/test".parse().unwrap();
        let jar = Jar::default();
        import_cookie(
            &jar,
            &api,
            "api_session",
            "example",
            Some("drive-pc.quark.cn"),
            Some("/"),
        );
        import_cookie(
            &jar,
            &api,
            "scoped",
            "example",
            Some(".quark.cn"),
            Some("/private"),
        );
        import_cookie(
            &jar,
            &api,
            "shared",
            "example",
            Some(".quark.cn"),
            Some("/"),
        );
        assert_eq!(jar.cookies(&file).unwrap(), "shared=example");
        let jar = Jar::default();
        jar.add_cookie_str("transfer=example; Domain=.quark.cn; Secure; Path=/", &api);
        assert_eq!(jar.cookies(&file).unwrap(), "transfer=example");
        assert!(jar
            .cookies(&"https://example.org/".parse().unwrap())
            .is_none());
    }
    #[test]
    fn video_failure_does_not_stop_images() {
        let photos = Attempts::default();
        let mut videos = Attempts::default();
        for _ in 0..3 {
            videos.reject("文件服务返回 412".into())
        }
        assert!(videos.stop());
        assert!(!photos.stop());
    }
    #[test]
    fn confines_downloads() {
        assert!(allowed("https://dl-guest-sz-u.drive.quark.cn/test"));
        assert!(!allowed("https://quark.cn.example.org/test"));
        assert!(!allowed("http://dl.quark.cn/test"));
        assert!(!safe_name("../abc:b").contains('/'));
    }
}
