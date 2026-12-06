use super::music::{has_audio_header, read_limited};
use crate::AppState;
use once_cell::sync::Lazy;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::State;

const MINIMAX_CHAT_API: &str = "https://api.minimax.cn/v1/chat/completions";
const MAX_RESPONSE: usize = 8 * 1024 * 1024;
const MAX_AUDIO: usize = 80 * 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_secs(2);
const MAX_POLLS: usize = 3600;

static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .user_agent("GoldEarth/1.0 (https://github.com/A1aCr1ty/GoldEarth)")
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(90))
        .build()
        .expect("Music creation client")
});

fn default_duration() -> u32 {
    60
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicGenerationInput {
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub style: String,
    #[serde(default)]
    pub mood: String,
    #[serde(default)]
    pub lyrics: String,
    #[serde(default)]
    pub instrumental: bool,
    #[serde(default = "default_duration")]
    pub duration_seconds: u32,
}

fn description(input: &MusicGenerationInput) -> String {
    [&input.style, &input.mood, &input.prompt]
        .iter()
        .map(|part| part.trim())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("，")
}

fn validate_input(input: &MusicGenerationInput) -> Result<(), String> {
    let prompt = description(input);
    if prompt.chars().count() > 2000 {
        return Err("音乐描述过长，请控制在 2000 字以内".into());
    }
    if input.lyrics.trim().chars().count() > 3500 {
        return Err("歌词过长，请控制在 3500 字以内".into());
    }
    if input.instrumental && prompt.is_empty() {
        return Err("纯音乐需要填写风格、情绪或灵感描述".into());
    }
    if !input.instrumental && prompt.is_empty() && input.lyrics.trim().is_empty() {
        return Err("请填写灵感描述或歌词".into());
    }
    if !(10..=600).contains(&input.duration_seconds) {
        return Err("ACE-Step 1.5 的生成时长需为 10–600 秒".into());
    }
    Ok(())
}

fn lyrics_request(model: &str, input: &MusicGenerationInput) -> Value {
    json!({
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": "你是专业歌词作者。根据用户的风格、情绪、主题和歌曲时长创作可直接演唱的原创歌词。只输出歌词正文，不要解释、标题或 Markdown。使用 [Verse]、[Chorus]、[Bridge]、[Outro] 等结构标签，歌词长度与目标时长匹配，避免重复堆砌。"
            },
            {
                "role": "user",
                "content": format!("音乐要求：{}\n目标时长：{} 秒。请写歌词。", description(input), input.duration_seconds)
            }
        ],
        "temperature": 0.8,
        "max_tokens": 2000
    })
}

fn minimax_error(data: &Value) -> Option<String> {
    let status = data["base_resp"]["status_code"].as_i64().unwrap_or(0);
    if status != 0 {
        let message = data["base_resp"]["status_msg"].as_str().unwrap_or("未知错误");
        return Some(format!("MiniMax 写词失败（{status}）：{message}"));
    }
    data["error"]["message"]
        .as_str()
        .map(|message| format!("MiniMax 写词失败：{message}"))
}

async fn minimax_lyrics(api_key: &str, model: &str, input: &MusicGenerationInput) -> Result<String, String> {
    let response = CLIENT
        .post(MINIMAX_CHAT_API)
        .bearer_auth(api_key)
        .json(&lyrics_request(model, input))
        .send()
        .await
        .map_err(|e| format!("无法连接 MiniMax 写词服务：{e}"))?;
    let status = response.status();
    let bytes = read_limited(response, MAX_RESPONSE).await?;
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| {
        format!("MiniMax 写词服务返回了无效数据（HTTP {status}）")
    })?;
    if let Some(error) = minimax_error(&data) {
        return Err(error);
    }
    if !status.is_success() {
        return Err(format!("MiniMax 写词服务暂不可用（HTTP {status}）"));
    }
    let content = data["choices"][0]["message"]["content"]
        .as_str()
        .map(str::trim)
        .filter(|content| !content.is_empty())
        .ok_or("MiniMax 没有返回歌词，请重试或手动填写歌词")?;
    let lyrics = content
        .strip_prefix("```text")
        .or_else(|| content.strip_prefix("```markdown"))
        .or_else(|| content.strip_prefix("```"))
        .unwrap_or(content)
        .trim_end_matches("```")
        .trim()
        .to_string();
    if lyrics.chars().count() > 3500 {
        return Err("MiniMax 生成的歌词过长，请缩短歌曲时长或重试".into());
    }
    Ok(lyrics)
}

fn ace_url(base: &str, path: &str) -> Result<Url, String> {
    let base = Url::parse(base).map_err(|_| "ACE-Step 服务地址无效")?;
    let url = base.join(path).map_err(|_| "ACE-Step 服务地址无效")?;
    let loopback = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "::1" | "[::1]"));
    if !matches!(url.scheme(), "http" | "https")
        || !loopback
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("ACE-Step 仅允许连接本机 127.0.0.1 或 localhost 服务".into());
    }
    Ok(url)
}

async fn ace_json(response: reqwest::Response) -> Result<Value, String> {
    let status = response.status();
    let bytes = read_limited(response, MAX_RESPONSE).await?;
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| {
        format!("ACE-Step 服务返回了无效数据（HTTP {status}），请确认启动的是官方 acestep-api")
    })?;
    let code = data["code"].as_i64().unwrap_or(0);
    if code != 200 {
        let error = data["error"].as_str().unwrap_or("未知错误");
        return Err(format!("ACE-Step 生成失败（{code}）：{error}"));
    }
    if !status.is_success() {
        return Err(format!("ACE-Step 服务暂不可用（HTTP {status}）"));
    }
    Ok(data)
}

fn vocal_language(text: &str) -> &'static str {
    if text.chars().any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch)) {
        "zh"
    } else {
        "en"
    }
}

fn ace_payload(input: &MusicGenerationInput, lyrics: &str) -> Value {
    let prompt = description(input);
    json!({
        "prompt": prompt,
        "lyrics": lyrics,
        "thinking": true,
        "vocal_language": vocal_language(lyrics),
        "audio_format": "mp3",
        "audio_duration": input.duration_seconds,
        "batch_size": 1,
        "lm_model_path": "acestep-5Hz-lm-0.6B",
        "lm_backend": "pt",
        "use_cot_caption": true
    })
}

fn ace_task_id(data: &Value) -> Result<String, String> {
    data["data"]["task_id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "ACE-Step 没有返回生成任务编号".into())
}

async fn create_ace_task(base: &str, input: &MusicGenerationInput, lyrics: &str) -> Result<String, String> {
    let response = CLIENT
        .post(ace_url(base, "/release_task")?)
        .json(&ace_payload(input, lyrics))
        .send()
        .await
        .map_err(|_| "无法连接 ACE-Step 本地服务，请先运行 services/acestep/start.ps1".to_string())?;
    ace_task_id(&ace_json(response).await?)
}

fn result_files(task: &Value) -> Result<Vec<String>, String> {
    let result = &task["result"];
    let parsed = if let Some(text) = result.as_str() {
        serde_json::from_str::<Value>(text).map_err(|_| "ACE-Step 返回了无效的任务结果")?
    } else {
        result.clone()
    };
    let files = parsed
        .as_array()
        .ok_or("ACE-Step 任务结果缺少音频列表")?
        .iter()
        .filter_map(|item| item["file"].as_str().map(str::to_string))
        .collect::<Vec<_>>();
    if files.is_empty() {
        return Err("ACE-Step 没有返回音频文件".into());
    }
    Ok(files)
}

async fn wait_for_ace_audio(base: &str, id: &str) -> Result<String, String> {
    for _ in 0..MAX_POLLS {
        let response = CLIENT
            .post(ace_url(base, "/query_result")?)
            .json(&json!({ "task_id_list": [id] }))
            .send()
            .await
            .map_err(|_| "查询 ACE-Step 任务时连接中断，请确认本地服务仍在运行".to_string())?;
        let data = ace_json(response).await?;
        let task = data["data"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["task_id"].as_str() == Some(id)))
            .ok_or("ACE-Step 任务已不存在，请重新生成")?;
        match task["status"].as_i64().unwrap_or(0) {
            1 => return result_files(task)?.into_iter().next().ok_or("ACE-Step 没有返回音频文件".into()),
            2 => {
                let error = task["error"].as_str().unwrap_or("请调整描述后重试");
                return Err(format!("ACE-Step 生成失败：{error}"));
            }
            0 => {}
            _ => return Err("ACE-Step 返回了未知的任务状态".into()),
        }
        tokio::time::sleep(POLL_INTERVAL).await;
    }
    Err("ACE-Step 生成等待超时，请检查本地服务状态后重试".into())
}

async fn download_ace_audio(base: &str, file: &str) -> Result<Vec<u8>, String> {
    if !file.starts_with("/v1/audio?") && !file.starts_with("http://") && !file.starts_with("https://") {
        return Err("ACE-Step 返回了无效的音频地址".into());
    }
    let url = ace_url(base, file)?;
    let response = CLIENT
        .get(url)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|e| format!("ACE-Step 音频下载失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("ACE-Step 音频无法下载：{e}"))?;
    let bytes = read_limited(response, MAX_AUDIO).await?;
    if !has_audio_header(&bytes) {
        return Err("ACE-Step 返回的内容不是有效音频，未加入曲库".into());
    }
    Ok(bytes)
}

async fn generate(
    minimax_key: &str,
    lyrics_model: &str,
    ace_base: &str,
    input: &MusicGenerationInput,
) -> Result<Vec<u8>, String> {
    validate_input(input)?;
    let auto_lyrics = !input.instrumental && input.lyrics.trim().is_empty();
    if auto_lyrics && minimax_key.is_empty() {
        return Err("自动写词需要先在设置中配置 MiniMax API Key 或 Token Plan 订阅 Key；也可以手动填写歌词".into());
    }
    let lyrics = if auto_lyrics {
        minimax_lyrics(minimax_key, lyrics_model, input).await?
    } else if input.instrumental {
        String::new()
    } else {
        input.lyrics.trim().to_string()
    };
    let id = create_ace_task(ace_base, input, &lyrics).await?;
    let file = wait_for_ace_audio(ace_base, &id).await?;
    download_ace_audio(ace_base, &file).await
}

#[tauri::command]
pub async fn music_generate(
    state: State<'_, AppState>,
    input: MusicGenerationInput,
) -> Result<tauri::ipc::Response, String> {
    let settings = state.storage.settings();
    let bytes = generate(
        &settings.minimax_api_key,
        &settings.minimax_music_model,
        &settings.ace_step_api_url,
        &input,
    )
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(prompt: &str, lyrics: &str, instrumental: bool) -> MusicGenerationInput {
        MusicGenerationInput {
            prompt: prompt.into(),
            style: String::new(),
            mood: String::new(),
            lyrics: lyrics.into(),
            instrumental,
            duration_seconds: 60,
        }
    }

    #[test]
    fn minimax_is_only_the_lyrics_writer() {
        let mut value = input("雨夜咖啡馆", "", false);
        value.style = "独立民谣".into();
        value.mood = "忧郁".into();
        let body = lyrics_request("MiniMax-M3", &value);
        assert_eq!(body["model"], "MiniMax-M3");
        assert!(body["messages"][1]["content"].as_str().unwrap().contains("独立民谣，忧郁，雨夜咖啡馆"));
        assert!(body["messages"][1]["content"].as_str().unwrap().contains("60 秒"));
    }

    #[test]
    fn ace_payload_builds_a_local_full_song_task() {
        let body = ace_payload(&input("雨夜咖啡馆", "", false), "[Verse]\n街灯微亮");
        assert_eq!(body["prompt"], "雨夜咖啡馆");
        assert_eq!(body["lyrics"], "[Verse]\n街灯微亮");
        assert_eq!(body["audio_duration"], 60);
        assert_eq!(body["audio_format"], "mp3");
        assert_eq!(body["lm_model_path"], "acestep-5Hz-lm-0.6B");
        assert_eq!(body["lm_backend"], "pt");
        assert_eq!(body["vocal_language"], "zh");
        assert_eq!(ace_payload(&input("ambient", "", true), "")["vocal_language"], "en");
    }

    #[test]
    fn validates_creation_input() {
        assert!(validate_input(&input("", "", false)).is_err());
        assert!(validate_input(&input("", "", true)).is_err());
        assert!(validate_input(&input(&"a".repeat(2001), "", true)).is_err());
        assert!(validate_input(&input("pop", &"a".repeat(3501), false)).is_err());
        let mut long = input("pop", "", false);
        long.duration_seconds = 601;
        assert!(validate_input(&long).is_err());
    }

    #[test]
    fn ace_service_is_restricted_to_loopback() {
        assert_eq!(ace_url("http://127.0.0.1:8001", "/release_task").unwrap().as_str(), "http://127.0.0.1:8001/release_task");
        assert!(ace_url("http://localhost:8001/", "/v1/audio?path=%2Ftmp%2Fa.mp3").is_ok());
        assert!(ace_url("http://192.168.1.20:8001", "/release_task").is_err());
        assert!(ace_url("http://user@localhost:8001", "/release_task").is_err());
    }

    #[test]
    fn parses_ace_task_and_nested_result() {
        assert_eq!(ace_task_id(&json!({"data":{"task_id":"abc"}})).unwrap(), "abc");
        let task = json!({"result":"[{\"file\":\"/v1/audio?path=%2Ftmp%2Fsong.mp3\"}]"});
        assert_eq!(result_files(&task).unwrap(), vec!["/v1/audio?path=%2Ftmp%2Fsong.mp3"]);
        let task = json!({"result":[{"file":"/v1/audio?path=%2Ftmp%2Fsong.mp3"}]});
        assert_eq!(result_files(&task).unwrap().len(), 1);
        assert!(result_files(&json!({"result":"[]"})).is_err());
    }

    #[test]
    fn reads_minimax_error_status() {
        assert!(minimax_error(&json!({"base_resp":{"status_code":0}})).is_none());
        assert_eq!(
            minimax_error(&json!({"base_resp":{"status_code":1004,"status_msg":"invalid api key"}})).unwrap(),
            "MiniMax 写词失败（1004）：invalid api key"
        );
        assert!(minimax_error(&json!({"error":{"message":"bad key"}})).is_some());
    }
}
