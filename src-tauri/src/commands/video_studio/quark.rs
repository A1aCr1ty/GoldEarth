use super::{store, AssetKind};
use serde_json::{json, Value};
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
    time::Duration,
};
use tauri::{AppHandle, Manager};
const API: &str = "https://drive-pc.quark.cn/1/clouddrive/";
const LOGIN: &str = "需登录夸克";

fn decode(v: Value) -> Result<Value, String> {
    let code = v["code"]
        .as_i64()
        .or_else(|| v["code"].as_str()?.parse().ok())
        .unwrap_or(-1);
    match code {
        31001 => Err(LOGIN.into()),
        _ if v["data"].is_null() => Err(format!("夸克未返回数据（{code}）")),
        _ => Ok(v["data"].clone()),
    }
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
        .title("夸克网盘 · 查看分享目录")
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
fn transfer_client(jar: std::sync::Arc<reqwest::cookie::Jar>) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .cookie_provider(jar)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Mozilla/5.0")
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| "网络初始化失败".into())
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

#[derive(Default, Clone)]
struct Index {
    key: String,
    pages: VecDeque<(String, String, usize)>,
    visited: HashSet<String>,
    files: Vec<(String, String, AssetKind, u64)>,
}
static INDEX: tokio::sync::Mutex<Option<Index>> = tokio::sync::Mutex::const_new(None);
fn matches_scene(path: &str, query: &str) -> bool {
    let path = path.to_lowercase();
    if query.trim().is_empty() || query.trim() == "风景" {
        return !["游戏", "动漫", "lol", "教程", "剪辑玩法", "原神"]
            .iter()
            .any(|k| path.contains(k))
            && [
                "风景",
                "景色",
                "风光",
                "旅行",
                "旅游",
                "航拍",
                "自然",
                "山川",
                "日落",
                "天空",
                "海边",
                "大海",
                "雪山",
                "森林",
                "云海",
                "山水",
                "湖泊",
                "landscape",
                "nature",
            ]
            .iter()
            .any(|k| path.contains(k));
    }
    query
        .to_lowercase()
        .split_whitespace()
        .all(|word| path.contains(word))
}
pub async fn search(
    app: &AppHandle,
    query: String,
    kind: String,
    more: bool,
) -> Result<Value, String> {
    search_share(key(app)?, query, kind, more).await
}
async fn search_share(
    id: String,
    query: String,
    kind: String,
    more: bool,
) -> Result<Value, String> {
    let mut lock = INDEX.try_lock().map_err(|_| "正在查询夸克，请稍候")?;
    let idx = lock.get_or_insert_with(Index::default);
    if idx.key != id || !more {
        *idx = Index {
            key: id.clone(),
            ..Default::default()
        };
        idx.pages.push_back(("0".into(), String::new(), 1));
    }
    if !idx.pages.is_empty() {
        let client = transfer_client(Default::default())?;
        let token = share_token(&client, &id).await?;
        for _ in 0..12 {
            let Some((fid, path, page)) = idx.pages.front().cloned() else {
                break;
            };
            let response = data(
                client
                    .get(format!("{API}share/sharepage/detail?pr=ucpro&fr=pc"))
                    .header("Referer", "https://pan.quark.cn/")
                    .query(&[
                        ("pwd_id", id.as_str()),
                        ("stoken", token.as_str()),
                        ("pdir_fid", &fid),
                        ("_page", &page.to_string()),
                        ("_size", "100"),
                    ]),
            )
            .await?;
            let list = response["list"].as_array().ok_or("无法解析夸克目录")?;
            idx.pages.pop_front();
            for x in list {
                let (Some(f), Some(name)) = (x["fid"].as_str(), x["file_name"].as_str()) else {
                    continue;
                };
                if !idx.visited.insert(f.to_string()) {
                    continue;
                }
                if x["dir"] == true {
                    let sub = format!("{path}/{name}");
                    let task = (f.to_string(), sub.clone(), 1);
                    if matches_scene(&sub, &query) {
                        idx.pages.push_front(task)
                    } else {
                        idx.pages.push_back(task)
                    }
                } else if let Some(media @ (AssetKind::Image | AssetKind::Video)) =
                    store::kind_of(Path::new(name))
                {
                    idx.files.push((
                        path.clone(),
                        name.into(),
                        media,
                        x["size"].as_u64().unwrap_or_default(),
                    ));
                }
            }
            if list.len() == 100 {
                idx.pages.push_back((fid, path, page + 1))
            }
        }
    }
    let items: Vec<_> = idx
        .files
        .iter()
        .filter(|(path, name, k, _)| {
            (kind == "all"
                || (kind == "image" && *k == AssetKind::Image)
                || (kind == "video" && *k == AssetKind::Video))
                && matches_scene(&format!("{path}/{name}"), &query)
        })
        .map(|(path, name, k, size)| json!({"folder":path,"name":name,"kind":k,"size":size}))
        .collect();
    Ok(json!({"items":items,"remaining":idx.pages.len(),"scanned":idx.files.len()}))
}
#[test]
fn landscape_filter() {
    assert!(matches_scene("旅行/航拍/001.mp4", "风景"));
    assert!(!matches_scene("动漫/风景/001.jpg", "风景"));
    assert!(matches_scene("海边/日落.JPG", "海边 日落"));
    assert!(!matches_scene("海边/001.jpg", "海边 日落"));
}

#[tokio::test]
#[ignore = "requires public Quark share and network"]
async fn live_read_only_search() {
    let result = search_share(
        std::env::var("GOLDEARTH_SHARE_ID").unwrap(),
        "风景".into(),
        "all".into(),
        false,
    )
    .await
    .unwrap();
    let rows = result["items"].as_array().unwrap();
    println!("searched {} matched {}", result["scanned"], rows.len());
    assert!(!rows.is_empty());
    assert!(rows
        .iter()
        .all(|v| v["kind"] == "video" || v["kind"] == "image"));
}
