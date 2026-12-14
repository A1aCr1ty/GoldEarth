use super::{model::VideoJob, store::save_job};
use tauri::AppHandle;

pub fn publish_description(job: &VideoJob, assets: &[super::model::VideoAsset]) -> String {
    let tags = if job.tags.is_empty() {
        String::new()
    } else {
        format!(
            "\n\n{}",
            job.tags
                .iter()
                .map(|tag| format!("#{tag}"))
                .collect::<Vec<_>>()
                .join(" ")
        )
    };
    let mut credits = String::new();
    if let Some(plan) = &job.plan {
        let ids: Vec<String> = plan
            .clips
            .iter()
            .map(|clip| clip.asset_id.clone())
            .chain(plan.bgm_asset_id.clone())
            .collect();
        let items: Vec<String> = assets
            .iter()
            .filter(|asset| ids.contains(&asset.id) && asset.source == "Wikimedia Commons")
            .map(|asset| {
                let author: String = asset
                    .attribution
                    .as_deref()
                    .unwrap_or("作者见来源页")
                    .chars()
                    .take(50)
                    .collect();
                let license: String = asset
                    .license
                    .as_deref()
                    .unwrap_or("授权见来源页")
                    .chars()
                    .take(30)
                    .collect();
                format!(
                    "{author}｜{license}｜{}",
                    asset.source_url.as_deref().unwrap_or("")
                )
            })
            .collect();
        if !items.is_empty() {
            credits = format!("\n\n公开素材来源：\n{}", items.join("\n"));
        }
    }
    let reserved = tags.chars().count() + credits.chars().count();
    let description: String = job
        .description
        .chars()
        .take(1000usize.saturating_sub(reserved))
        .collect();
    format!("{description}{tags}{credits}")
}

pub fn mark_published(app: &AppHandle, mut job: VideoJob) -> Result<VideoJob, String> {
    if !matches!(
        job.publish_status.as_str(),
        "ready"
            | "uploading"
            | "publishing"
            | "review"
            | "verification"
            | "unknown"
            | "publish_failed"
            | "published"
    ) {
        return Err("请先把完整成片交给小红书创作者页".into());
    }
    job.publish_status = "published".into();
    job.published_at = Some(chrono::Local::now().to_rfc3339());
    job.publish_message = Some("由用户确认已在小红书发布；此处仅记录本地状态".into());
    job.updated_at = chrono::Local::now().to_rfc3339();
    save_job(app, &job)?;
    Ok(job)
}
