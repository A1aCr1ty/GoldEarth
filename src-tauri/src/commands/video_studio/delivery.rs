use super::{
    model::{VideoConfig, VideoJob},
    store, RunGuard, RUNNING,
};
use lettre::{
    message::{header::ContentType, Attachment, MultiPart, SinglePart},
    transport::smtp::authentication::Credentials,
    Message, SmtpTransport, Transport,
};
use std::{fs, path::Path, sync::atomic::Ordering, time::Duration};
use tauri::AppHandle;

pub fn valid(address: &str) -> bool {
    address.strip_suffix("@gmail.com").is_some_and(|name| {
        !name.is_empty()
            && name.len() <= 64
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-+".contains(&b))
    }) && address.parse::<lettre::Address>().is_ok()
}

fn normalize_secret(secret: &str) -> String {
    secret
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect()
}

#[cfg(windows)]
mod vault {
    use windows_sys::Win32::Security::Credentials::*;
    fn key(address: &str) -> Vec<u16> {
        format!("GoldEarth/VideoSMTP/{address}\0")
            .encode_utf16()
            .collect()
    }
    pub fn get(address: &str) -> Option<String> {
        if !super::valid(address) {
            return None;
        }
        let mut ptr = std::ptr::null_mut();
        // Windows owns the returned buffer until CredFree. Never serialize this value.
        unsafe {
            if CredReadW(key(address).as_ptr(), CRED_TYPE_GENERIC, 0, &mut ptr) == 0 {
                return None;
            }
            let c = &*ptr;
            let result = if c.CredentialBlob.is_null() {
                None
            } else {
                String::from_utf8(
                    std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
                        .to_vec(),
                )
                .ok()
            };
            CredFree(ptr.cast());
            result
        }
    }
    pub fn put(address: &str, secret: &str) -> Result<(), String> {
        let mut target = key(address);
        let mut user: Vec<u16> = address.encode_utf16().chain([0]).collect();
        let mut c = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            UserName: user.as_mut_ptr(),
            CredentialBlobSize: secret.len() as u32,
            CredentialBlob: secret.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        if unsafe { CredWriteW(&mut c, 0) } == 0 {
            return Err("无法写入 Windows 凭据管理器".into());
        }
        Ok(())
    }
}
#[cfg(not(windows))]
mod vault {
    pub fn get(_: &str) -> Option<String> {
        None
    }
    pub fn put(_: &str, _: &str) -> Result<(), String> {
        Err("目前仅支持 Windows 凭据管理器".into())
    }
}
pub fn authorized(address: &str) -> bool {
    vault::get(address).is_some_and(|secret| !secret.trim().is_empty())
}

fn transport(address: &str, secret: String) -> Result<SmtpTransport, String> {
    if !valid(address) {
        return Err("请填写完整 Gmail 地址".into());
    }
    Ok(SmtpTransport::relay("smtp.gmail.com")
        .map_err(|_| "邮件加密连接初始化失败")?
        .port(465)
        .timeout(Some(Duration::from_secs(60)))
        .credentials(Credentials::new(address.to_owned(), secret))
        .build())
}

#[tauri::command]
pub async fn video_studio_authorize_mail(address: String, code: String) -> Result<(), String> {
    let code = normalize_secret(&code);
    if !valid(&address) || code.is_empty() || code.len() > 128 {
        return Err("请填写 Gmail 地址和应用专用密码".into());
    }
    tokio::task::spawn_blocking(move || {
        let smtp = transport(&address, code.clone())?;
        match smtp.test_connection() {
            Ok(true) => vault::put(&address, &code),
            Ok(false) => Err("Gmail 服务器未通过连接检查，请稍后重试".into()),
            Err(error) => Err(format!(
                "Gmail 验证失败：{error}。请检查两步验证、应用专用密码和网络"
            )),
        }
    })
    .await
    .map_err(|_| "验证任务中断")?
}

fn message(address: &str, job: &VideoJob, body: String, bytes: Vec<u8>) -> Result<Message, String> {
    if !valid(address) {
        return Err("收件地址无效".into());
    }
    let mailbox: lettre::message::Mailbox = address.parse().map_err(|_| "邮箱格式无效")?;
    let filename = format!("GoldEarth-{}.mp4", job.id);
    let attachment =
        Attachment::new(filename).body(bytes, ContentType::parse("video/mp4").unwrap());
    Message::builder()
        .from(mailbox.clone())
        .to(mailbox)
        .subject(format!(
            "GoldEarth · {} · {}",
            job.slot_key.as_deref().unwrap_or("成片"),
            job.title.replace(['\r', '\n'], " ")
        ))
        .multipart(
            MultiPart::mixed()
                .singlepart(SinglePart::plain(body))
                .singlepart(attachment),
        )
        .map_err(|_| "组装邮件失败".into())
}

fn attachment(path: &Path) -> Result<Vec<u8>, String> {
    let size = fs::metadata(path).map_err(|_| "成片文件不存在")?.len();
    if size == 0 {
        return Err("成片为空".into());
    }
    fs::read(path).map_err(|_| "读取原画质成片失败".into())
}

fn is_job_output(root: &Path, path: &Path, job_id: &str) -> bool {
    if !path.starts_with(root)
        || path.file_name().and_then(|name| name.to_str()) != Some("final.mp4")
    {
        return false;
    }
    let Some(directory) = path
        .parent()
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
    else {
        return false;
    };
    directory == job_id
        || directory.strip_prefix(job_id).is_some_and(|suffix| {
            suffix.strip_prefix('-').is_some_and(|timestamp| {
                !timestamp.is_empty() && timestamp.bytes().all(|byte| byte.is_ascii_digit())
            })
        })
}

async fn deliver(app: &AppHandle, cfg: &VideoConfig, job: &VideoJob) -> Result<u64, String> {
    let root = store::data_dir(app)?
        .join("jobs")
        .canonicalize()
        .map_err(|_| "作品目录不存在")?;
    let path = Path::new(job.output_path.as_deref().ok_or("没有成片")?)
        .canonicalize()
        .map_err(|_| "成片文件不存在")?;
    if !is_job_output(&root, &path, &job.id) {
        return Err("成片路径不属于该作品的原版本或修改版".into());
    }
    let bytes = attachment(&path)?;
    let attachment_size = bytes.len() as u64;
    let current = store::config(app);
    if !current.mail_enabled || current.mail_address != cfg.mail_address {
        return Err("投递设置已更改，发送已取消".into());
    }
    let address = current.mail_address;
    let secret = vault::get(&address).ok_or("请先验证 Gmail 应用专用密码")?;
    let caption = super::publisher::publish_description(job, &store::remembered_sources(app));
    let body = format!(
        "{}\n\n{}\n\n附件为未经二次压缩的原始成片 final.mp4（{:.1} MB），供平台二次剪辑。请在发布前核对画面、音乐授权与内容标识。",
        job.title,
        caption,
        attachment_size as f64 / 1024.0 / 1024.0
    );
    let mail = message(&address, job, body, bytes)?;
    tokio::task::spawn_blocking(move || {
        let smtp = transport(&address, secret)?;
        smtp.send(&mail).map(|_| attachment_size).map_err(|e| {
            let detail = e.to_string();
            if e.is_permanent() {
                format!("邮件服务器拒绝投递：{detail}。请检查授权码和 Gmail 附件大小限制")
            } else if e.is_transient() {
                format!("邮件服务器暂时未能接收：{detail}。请稍后重试")
            } else {
                format!("邮件结果不明：{detail}。请先核对收件箱，再决定是否重发")
            }
        })
    })
    .await
    .map_err(|_| "发送任务中断，请先核对收件箱")?
}

pub fn eligible(job: &VideoJob, cfg: &VideoConfig) -> bool {
    cfg.mail_enabled
        && job.status == "ready"
        && job.slot_key.is_some()
        && job.mail_state.as_deref() == Some("pending")
        && job.mail_to.as_deref() == Some(cfg.mail_address.as_str())
}
async fn deliver_and_record(
    app: &AppHandle,
    cfg: &VideoConfig,
    mut job: VideoJob,
) -> Result<VideoJob, String> {
    job.mail_state = Some("sending".into());
    job.mail_note = None;
    store::save_job(app, &job)?;
    match deliver(app, cfg, &job).await {
        Ok(size) => {
            job.mail_state = Some("sent".into());
            job.mail_note = Some(format!(
                "邮件服务器已接收 · 原画质附件 {:.1} MB · {}",
                size as f64 / 1024.0 / 1024.0,
                chrono::Local::now().format("%m-%d %H:%M")
            ));
        }
        Err(e) => {
            job.mail_state = Some("failed".into());
            job.mail_note = Some(e);
        }
    }
    store::save_job(app, &job)?;
    Ok(job)
}

pub async fn dispatch(app: &AppHandle, cfg: &VideoConfig, job: VideoJob) -> Result<(), String> {
    if !eligible(&job, cfg) {
        return Err("该任务未等待投递".into());
    }
    deliver_and_record(app, cfg, job).await.map(|_| ())
}

#[tauri::command]
pub async fn video_studio_send_mail(app: AppHandle, job_id: String) -> Result<VideoJob, String> {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "正在制作或投递，请稍后再试")?;
    let _guard = RunGuard;
    let cfg = store::config(&app);
    if !cfg.mail_enabled || !valid(&cfg.mail_address) {
        return Err("请先在创作设置中启用并验证 Gmail".into());
    }
    if !authorized(&cfg.mail_address) {
        return Err("请先验证 Gmail 应用专用密码".into());
    }
    let mut job = store::jobs(&app)
        .into_iter()
        .find(|job| job.id == job_id && job.status == "ready" && job.mail_state.is_none())
        .ok_or("仅可为尚未投递的完整成片手动发送邮件")?;
    job.mail_to = Some(cfg.mail_address.clone());
    job.mail_state = Some("pending".into());
    deliver_and_record(&app, &cfg, job).await
}

#[tauri::command]
pub async fn video_studio_retry_mail(app: AppHandle, job_id: String) -> Result<VideoJob, String> {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "正在制作或投递，请稍后再试")?;
    let _guard = RunGuard;
    let cfg = store::config(&app);
    let mut job = store::jobs(&app)
        .into_iter()
        .find(|job| {
            job.id == job_id && job.status == "ready" && job.mail_state.as_deref() == Some("failed")
        })
        .ok_or("仅允许重试失败的投递")?;
    if job.mail_to.as_deref() != Some(cfg.mail_address.as_str()) {
        return Err("收件地址已更改，请核对后再投递".into());
    }
    job.mail_state = Some("pending".into());
    deliver_and_record(&app, &cfg, job).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_preserves_every_original_byte_without_reencoding() {
        let file = std::env::temp_dir().join(format!(
            "goldearth-original-attachment-{}.mp4",
            uuid::Uuid::new_v4()
        ));
        let original: Vec<u8> = (0..17 * 1024 * 1024)
            .map(|index| (index % 251) as u8)
            .collect();
        fs::write(&file, &original).unwrap();
        let bytes = attachment(&file).unwrap();
        assert_eq!(bytes, original);
        assert_eq!(fs::read(&file).unwrap(), original);
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn delivery_accepts_original_and_revised_outputs_only_from_the_same_job() {
        let root = Path::new("jobs");
        let id = "7f0d06f5-8e4f-4eb3-9f7d-1d62799a10a2";
        assert!(is_job_output(root, &root.join(id).join("final.mp4"), id));
        assert!(is_job_output(
            root,
            &root.join(format!("{id}-1765718400123")).join("final.mp4"),
            id
        ));
        assert!(!is_job_output(
            root,
            &root.join(format!("{id}-old")).join("final.mp4"),
            id
        ));
        assert!(!is_job_output(
            root,
            &root.join(id).join("nested").join("final.mp4"),
            id
        ));
        assert!(!is_job_output(root, &root.join(id).join("other.mp4"), id));
        assert!(!is_job_output(
            root,
            &Path::new("elsewhere").join(id).join("final.mp4"),
            id
        ));
    }

    #[test]
    fn gmail_addresses_and_spaced_app_passwords_are_normalized() {
        assert!(valid("creator@gmail.com"));
        assert!(valid("creator+video@gmail.com"));
        assert!(!valid("creator@qq.com"));
        assert!(!valid("creator@gmail.com,other@gmail.com"));
        assert_eq!(
            normalize_secret(" abcd efgh ijkl mnop \n"),
            "abcdefghijklmnop"
        );
    }

    #[test]
    fn scheduled_only_and_single_recipient() {
        let mut cfg = VideoConfig::default();
        cfg.mail_address = "test@gmail.com".into();
        cfg.mail_enabled = true;
        let mut job = VideoJob::new(None);
        job.status = "ready".into();
        job.mail_state = Some("pending".into());
        job.mail_to = Some(cfg.mail_address.clone());
        assert!(!eligible(&job, &cfg));
        job.slot_key = Some("2026-12-15 10:00".into());
        assert!(eligible(&job, &cfg));
        let mail = message(&cfg.mail_address, &job, "标题".into(), vec![1, 2, 3]).unwrap();
        assert_eq!(mail.envelope().to().len(), 1);
        assert!(String::from_utf8_lossy(&mail.formatted()).contains("video/mp4"));
        assert!(!valid("foo@gmail.com,b@gmail.com"));
        cfg.mail_address = "someone@gmail.com".into();
        assert!(!eligible(&job, &cfg));
        job.mail_state = Some("sent".into());
        cfg.mail_address = "test@gmail.com".into();
        assert!(!eligible(&job, &cfg));
    }
}
