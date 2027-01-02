pub mod delivery;
mod vision;
use tauri::Manager;
mod library;
mod music;
mod quark;
mod recycle;
#[tauri::command]
pub async fn video_studio_quark(
    app: AppHandle,
    login: bool,
    query: Option<String>,
    kind: Option<String>,
    more: Option<bool>,
) -> Result<serde_json::Value, String> {
    if login {
        quark::login(app).await?;
        return Ok(serde_json::Value::Null);
    }
    quark::search(
        &app,
        query.unwrap_or_default(),
        kind.unwrap_or_else(|| "all".into()),
        more.unwrap_or_default(),
    )
    .await
}
#[tauri::command]
pub async fn video_studio_catalog(
    app: AppHandle,
    id: String,
    entry: Option<model::CatalogEntry>,
    recycle_file: bool,
    modified: String,
) -> Result<VideoSnapshot, String> {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "正在制作，请稍后再修改素材")?;
    let guard = RunGuard;
    let mut cfg = store::config(&app);
    let assets = store::cached_assets(&app);
    let asset = assets
        .iter()
        .find(|a| a.id == id && a.modified == modified && a.kind != AssetKind::Audio)
        .ok_or("素材已变化，请刷新")?;
    if recycle_file {
        recycle::manual(&cfg, asset)?;
        store::scan(&app, &cfg).await?;
    } else {
        let mut entry = entry.ok_or("缺少目录信息")?;
        entry.alias = entry.alias.trim().chars().take(150).collect();
        entry.group = entry.group.trim().chars().take(60).collect();
        if let Some(cue) = &mut entry.cue {
            cue.label = cue.label.trim().chars().take(24).collect();
            if !library::valid_cue(asset, cue) {
                return Err("请选择当前视频内的有效时间，或清除动作标记".into());
            }
        }
        cfg.catalog.insert(id, entry);
        store::save_config(&app, cfg)?;
    }
    drop(guard);
    snapshot(&app).await
}
pub(crate) mod media;
mod model;
mod planner;
mod series;
mod inspiration;
mod publisher;
mod render;
mod stock;
mod h3;
pub use h3::*;
mod store;

use chrono::Local;
use model::{AssetKind, GenerateInput};
pub use model::{StockAsset, VideoAsset, VideoConfig, VideoJob, VideoSnapshot};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::AppHandle;

static RUNNING: AtomicBool = AtomicBool::new(false);
const REFERENCE_URL: &str =
    "https://www.douyin.com/user/MS4wLjABAAAAcaILCeLq5nrZqinxS0vf5mNIo_56cvtpuW--SHyi7E4";
const REFERENCE_STATUS: &str =
    "从动作开场，接到画面中更大的变化，再用色彩或运动串起风景。";

struct RunGuard;
impl Drop for RunGuard {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

pub async fn snapshot(app: &AppHandle) -> Result<VideoSnapshot, String> {
    let config = store::config(app);
    let assets = store::cached_assets(app);
    let version = store::ffmpeg_version(&config).await;
    Ok(VideoSnapshot {
        mail_authorized: delivery::authorized(&config.mail_address),
        sync_status: store::sync_status(),

        config,
        assets,
        jobs: store::jobs(app),
        running: RUNNING.load(Ordering::SeqCst),
        ffmpeg_ready: version.is_some(),
        ffmpeg_version: version,
        reference_name: "@KK.Dai · ZeroShanghai".into(),
        reference_url: REFERENCE_URL.into(),
        reference_status: REFERENCE_STATUS.into(),
    })
}

#[tauri::command]
pub async fn video_studio_preview_topic(app: AppHandle) -> (String, String) {
    let history = store::jobs(&app);
    let idea = inspiration::today(&app, &history).await;
    (format!("{} · {}", idea.hook, idea.note), idea.angle.to_owned())
}

#[tauri::command]
pub async fn video_studio_douyin_report(app: AppHandle) -> Result<serde_json::Value, String> {
    publisher::report(&app).await
}

#[tauri::command]
pub async fn video_studio_song_choices(app: AppHandle, job_id: String) -> Result<serde_json::Value, String> {
    let job = store::jobs(&app).into_iter()
        .find(|job| job.id == job_id && job.status == "ready" && !job.title.trim().is_empty())
        .ok_or("请先完成剪辑并保存标题")?;
    publisher::song_choices(&app, &job).await
}

#[tauri::command]
pub async fn video_studio_status(app: AppHandle) -> Result<VideoSnapshot, String> {
    snapshot(&app).await
}

#[tauri::command]
pub async fn video_studio_configure(
    app: AppHandle,
    config: VideoConfig,
) -> Result<VideoSnapshot, String> {
    let config = store::save_config(&app, config)?;
    store::scan(&app, &config).await?;
    snapshot(&app).await
}

#[tauri::command]
pub async fn video_studio_thumbnail(app: AppHandle, id: String, at: Option<f64>) -> Result<String, String> {
    library::thumbnail(&app, &id, at).await
}

#[tauri::command]
pub async fn video_studio_scan(app: AppHandle) -> Result<VideoSnapshot, String> {
    let config = store::config(&app);
    store::scan(&app, &config).await?;
    snapshot(&app).await
}

fn update_job(app: &AppHandle, job: &mut VideoJob, status: &str) -> Result<(), String> {
    job.status = status.into();
    job.updated_at = Local::now().to_rfc3339();
    store::save_job(app, job)
}

fn ensure_local_bgm(
    dir: &std::path::Path,
    config: &mut VideoConfig,
    all: &mut Vec<VideoAsset>,
) -> Result<(), String> {
    let has_selected_audio = config.bgm_asset_id.as_ref().is_some_and(|id| {
        all.iter().any(|asset| asset.kind == AssetKind::Audio && &asset.id == id)
    });
    if !has_selected_audio {
        config.bgm_asset_id = None;
    }
    store::ensure_music(dir, config, all)
}

async fn generate(app: AppHandle, mut job: VideoJob, input: GenerateInput, _guard: RunGuard) {
    let result = async {
        update_job(&app, &mut job, "planning")?;
        let mut config = store::config(&app);
        if let Some(style) = input.trial_style {
            apply_trial(&mut config, style)?;
        }
        if store::ffmpeg_version(&config).await.is_none() {
            return Err("未检测到 FFmpeg，请先安装并在创作设置中选择 ffmpeg.exe".into());
        }
        let mut all = store::scan(&app, &config).await?;
        ensure_local_bgm(&store::data_dir(&app)?, &mut config, &mut all)?;
        library::filter_sources(&config, &mut all);
        if config.own_footage_only && (!all.iter().any(|a| a.kind != AssetKind::Audio)
            || ((input.parts.is_some() || !config.auto_select_assets) && input.asset_ids.iter()
                .any(|id| !all.iter().any(|a| &a.id == id)))) {
            return Err("仅使用本人实拍已开启，请在素材库编辑画面并确认实拍来源，或取消勾选不符合的素材".into());
        }
        if let Some(count) = input.parts {
            return series::run(&app, &mut job, &config, &all, &input, count).await;
        }
        let selected: std::collections::HashSet<String> = if config.auto_select_assets {
            std::collections::HashSet::new()
        } else {
            input.asset_ids.into_iter().collect()
        };
        if !config.auto_select_assets && job.slot_key.is_none() && selected.is_empty() {
            return Err("手动选材模式下，请先勾选画面，或切换为自动选材".into());
        }
        let use_h3 = config.vision_agent_id.as_deref() == Some(h3::ENGINE);
        let mut visuals: Vec<VideoAsset> = all
            .iter()
            .filter(|asset| {
                asset.kind != AssetKind::Audio
                    && !config.catalog.get(&asset.id).is_some_and(|e| e.removed)
                    && !(use_h3 && selected.is_empty() && asset.name.starts_with("GoldEarth-H3-"))
                    && (selected.is_empty() || selected.contains(&asset.id))
            })
            .cloned()
            .collect();
        if visuals.is_empty() {
            return Err("夸克同步目录中没有可用的视频或图片".into());
        }
        let history = store::jobs(&app);
        let previous_titles: Vec<String> = history
            .iter()
            .filter(|job| job.status == "ready" && !job.title.trim().is_empty())
            .map(|job| job.title.clone())
            .collect();
        if let Some(topic) = input
            .topic
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
        {
            config.topic = topic.to_owned();
        }
        let base = config.topic.clone();
        library::rank(&mut visuals, &history, &config, selected.is_empty());
        if visuals.is_empty() {
            return Err("没有可用画面，请检查素材目录".into());
        }
        let mut candidates = visuals;
        candidates.extend(
            all.iter()
                .filter(|asset| asset.kind == AssetKind::Audio)
                .cloned(),
        );
        let topic = config.topic.as_str();
        let chart = if input.trial_style.is_some() {
            Vec::new()
        } else {
            publisher::music_chart(&app, &config).await
        };
        if !chart.is_empty() {
            let root = store::data_dir(&app)?.join("jobs");
            candidates.extend(music::saved_tracks(&root, &history, &config, &chart, None).await);
        }
        let mut plan =
            planner::create_plan(&config, &candidates, topic, &history, &chart).await?;
        planner::refine_copy(&mut plan, &config, &candidates, &previous_titles);
        if use_h3 {
            h3::animate_plan(&app, &config, &mut job, &mut plan, &mut candidates).await?;
        } else if let Some(id) = &config.vision_agent_id {
            let agent = vision::resolve(id, app.state::<crate::AppState>().storage.list_agents());
            let dir = store::data_dir(&app)?
                .join("jobs")
                .join(&job.id)
                .join("vision");
            let result = match agent {
                Some(a) => {
                    vision::direct(
                        a,
                        &config,
                        &candidates,
                        &mut plan,
                        &dir,
                        topic,
                        &previous_titles,
                    )
                    .await
                }
                None => Err("未找到所选 Agent".to_string()),
            };
            if let Err(e) = result {
                plan.visual_review = Some(format!("已回退本地剪辑：{e}"));
            }
            planner::avoid_repeated_title(&mut plan, &base, &previous_titles);
        }
        inspiration::content_tags(&mut plan.tags, &base);
        export_plan(&app, &mut job, &config, &candidates, plan).await?;
        Ok::<(), String>(())
    }
    .await;
    if let Err(error) = result {
        job.error = Some(error);
        job.publish_status = "not_ready".into();
        let _ = update_job(&app, &mut job, "failed");
    }
}

async fn export_plan(app: &AppHandle, job: &mut VideoJob, config: &VideoConfig, candidates: &[VideoAsset], mut plan: model::VideoPlan) -> Result<(), String> {
    let id = plan.bgm_asset_id.clone().or(config.bgm_asset_id.clone());
    let bgm = planner::apply_bgm(&mut plan, candidates, id.as_deref())?;
    let seconds: f64 = plan
        .clips
        .iter()
        .map(|clip| clip.end_seconds - clip.start_seconds)
        .sum();
    if !config.edit_style.montage() || plan.series_topic.is_some() {
        let energy = planner::music_energy_at(config, &bgm.path, plan.bgm_start_seconds, seconds.max(1.)).await.unwrap_or_default();
        planner::sync_order(config, candidates, &mut plan, &energy);
    }
    // Keep explicit framing when an optional vision review changes clip order.
    if plan.series_topic.is_none() {
        planner::apply_framing(&mut plan, config, candidates);
    }
    job.title = plan.title.clone();
    job.description = plan.description.clone();
    job.tags = plan.tags.clone();
    job.plan = Some(plan.clone());
    update_job(app, job, "rendering")?;
    let directory = store::data_dir(app)?.join("jobs").join(&job.id);
    let (cover, project, produced) =
        render::export_clips(app, job, &plan, candidates, &config.ffmpeg_path).await?;
    let output = render::assemble(config, &directory, &produced, &bgm.path, plan.bgm_start_seconds).await?;
    job.output_path = Some(output);
    job.cover_path = Some(cover);
    job.project_path = Some(project);
    job.produced_clips = produced;
    job.publish_status = "ready".into();
    job.publish_message = Some("本地完整成片已就绪，请预览并手动上传".into());
    if job.slot_key.is_some() && config.mail_enabled && delivery::valid(&config.mail_address) {
        job.mail_to = Some(config.mail_address.clone());
        job.mail_state = Some("pending".into());
    }
    update_job(app, job, "ready")?;
    if delivery::eligible(job, &config) && delivery::authorized(&config.mail_address) {
        if let Err(e) = delivery::dispatch(app, config, job.clone()).await {
            eprintln!("成片已保存，邮件状态更新失败：{e}");
        }
    }
    Ok(())
}

fn apply_trial(config: &mut VideoConfig, style: model::EditStyle) -> Result<(), String> {
    config.duration_seconds = match style {
        model::EditStyle::Moments => 13,
        model::EditStyle::Vista => 17,
        _ => return Err("试剪仅支持日常切片和辽阔风景".into()),
    };
    config.edit_style = style;
    config.edit_mode = model::EditMode::Fine;
    config.vision_agent_id = None;
    Ok(())
}

fn start_generation(
    app: AppHandle,
    input: GenerateInput,
    slot: Option<String>,
) -> Result<VideoJob, String> {
    let config = store::config(&app);
    if input.trial_style.is_some() && (slot.is_some() || input.parts.is_some()) {
        return Err("试剪只用于手动制作的单条作品".into());
    }
    if config.source_dir.is_empty() {
        return Err("请先选择夸克同步文件夹".into());
    }
    if let Some(slot) = &slot {
        if store::jobs(&app)
            .iter()
            .any(|job| job.slot_key.as_ref() == Some(slot))
        {
            return Err("这个每日时段已经尝试过，不会重复生成".into());
        }
    }
    if RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有一条视频在制作中，请等待完成".into());
    }
    let guard = RunGuard;
    let job = VideoJob::new(slot);
    store::save_job(&app, &job)?;
    tauri::async_runtime::spawn(generate(app, job.clone(), input, guard));
    Ok(job)
}

#[tauri::command]
pub fn video_studio_generate(app: AppHandle, input: GenerateInput) -> Result<VideoJob, String> {
    start_generation(app, input, None)
}

#[tauri::command]
pub async fn video_studio_revise(
    app: AppHandle,
    job_id: String,
    mut plan: model::VideoPlan,
) -> Result<VideoJob, String> {
    if RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("已有视频正在制作或修改，请等待完成".into());
    }
    let _guard = RunGuard;
    let mut job = store::jobs(&app)
        .into_iter()
        .find(|job| job.id == job_id && job.status == "ready")
        .ok_or("找不到可修改的完整成片")?;
    if !job.recycled_asset_ids.is_empty() {
        return Err("本次使用的原片已移入回收站，无法重新剪辑；可继续重新生成文案".into());
    }
    let previous = job.clone();
    let mut config = store::config(&app);
    if let Some(original) = &previous.plan {
        config.edit_style = original.edit_style;
    }
    let mut assets = store::scan(&app, &config).await?;
    ensure_local_bgm(&store::data_dir(&app)?, &mut config, &mut assets)?;
    for asset in &mut assets {
        if asset.kind != AssetKind::Audio {
            asset.media_attached = true;
        }
    }
    library::filter_sources(&config, &mut assets);
    planner::validate_plan(&mut plan, &assets, config.duration_seconds)?;
    plan.edit_style = previous.plan.as_ref().map_or(config.edit_style, |p| p.edit_style);
    if config.auto_bgm {
        if let Some(id) = previous.plan.as_ref().and_then(|p| p.bgm_asset_id.as_deref())
            .filter(|s| s.starts_with("job-audio-")) {
            let root = store::data_dir(&app)?.join("jobs");
            let tracks = music::saved_tracks(&root, &store::jobs(&app), &config, &[], Some(id)).await;
            if tracks.is_empty() { return Err("原配乐所在作品已变更，请固定选择本地配乐后再重剪".into()); }
            assets.extend(tracks);
        }
        if let Some(old) = previous.plan.as_ref().filter(|p| assets.iter().any(|a|
            a.kind == AssetKind::Audio && Some(&a.id) == p.bgm_asset_id.as_ref())) {
            plan.bgm_asset_id = old.bgm_asset_id.clone();
            plan.bgm_start_seconds = old.bgm_start_seconds;
            plan.bgm_reason = old.bgm_reason.clone();
            plan.platform_bgm = old.platform_bgm.clone();
        }
    }
    let id = plan.bgm_asset_id.clone().or(config.bgm_asset_id.clone());
    let bgm = planner::apply_bgm(&mut plan, &assets, id.as_deref())?;
    job.title = plan.title.clone();
    job.description = plan.description.clone();
    job.tags = plan.tags.clone();
    job.plan = Some(plan.clone());
    update_job(&app, &mut job, "rendering")?;
    let directory = store::data_dir(&app)?.join("jobs").join(format!(
        "{}-{}",
        job.id,
        chrono::Local::now().timestamp_millis()
    ));
    let rendered = async {
        let (cover, project, produced) =
            render::export_clips_at(directory.clone(), &job, &plan, &assets, &config.ffmpeg_path)
                .await?;
        let output = render::assemble(&config, &directory, &produced, &bgm.path, plan.bgm_start_seconds).await?;
        Ok::<_, String>((cover, project, produced, output))
    }
    .await;
    match rendered {
        Ok((cover, project, produced, output)) => {
            job.output_path = Some(output);
            job.cover_path = Some(cover);
            job.project_path = Some(project);
            job.produced_clips = produced;
            job.error = None;
            job.publish_status = "ready".into();
            job.publish_message =
                Some("修改版完整成片已导出，请重新预览并上传；旧版本保留在作品目录中".into());
            job.published_at = None;
            job.mail_state = None;
            job.mail_to = None;
            job.mail_note = None;
            update_job(&app, &mut job, "ready")?;
            Ok(job)
        }
        Err(error) => {
            let mut restored = previous;
            restored.error = Some(error.clone());
            restored.publish_message =
                Some("修改版完整成片导出失败，当前预览仍为修改前版本".into());
            store::save_job(&app, &restored)?;
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn video_studio_stock_search(query: String) -> Result<Vec<StockAsset>, String> {
    stock::search(query).await
}

#[tauri::command]
pub async fn video_studio_stock_download(
    app: AppHandle,
    page_id: u64,
) -> Result<VideoSnapshot, String> {
    let config = store::config(&app);
    let asset = stock::download(page_id, &config.source_dir).await?;
    stock::remember(&app, &asset)?;
    store::scan(&app, &config).await?;
    snapshot(&app).await
}

#[tauri::command]
pub fn video_studio_delete_records(app: AppHandle, job_id: Option<String>) -> Result<(), String> {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "制作期间无法清理记录")?;
    let _guard = RunGuard;
    store::delete_records(&app, job_id)
}

fn replace_copy(job: &mut VideoJob, generated: &model::VideoPlan) {
    job.title = generated.title.clone();
    job.description = generated.description.clone();
    job.tags = generated.tags.clone();
    if let Some(plan) = job.plan.as_mut() {
        plan.title = generated.title.clone();
        plan.description = generated.description.clone();
        plan.tags = generated.tags.clone();
    }
}

fn copy_analysis_media(job: &VideoJob) -> Result<(model::VideoPlan, Vec<VideoAsset>), String> {
    let plan = job.plan.clone().ok_or("作品缺少剪辑单")?;
    if plan.clips.is_empty() || plan.clips.len() != job.produced_clips.len() {
        return Err("作品缺少可用于文案分析的导出镜头".into());
    }
    let mut analysis = plan.clone();
    let mut assets = Vec::new();
    for (index, produced) in job.produced_clips.iter().enumerate() {
        let id = format!("exported-clip-{index}");
        analysis.clips[index].asset_id = id.clone();
        analysis.clips[index].start_seconds = 0.0;
        analysis.clips[index].end_seconds = produced.duration;
        analysis.clips[index].still_at = None;
        analysis.clips[index].focus_x = None;
        assets.push(VideoAsset {
            id,
            path: produced.path.clone(),
            name: format!("导出镜头 {}", index + 1),
            kind: produced.kind.clone(),
            size: 0,
            modified: String::new(),
            duration: Some(produced.duration),
            width: None,
            height: None,
            has_audio: false,
            media_attached: true,
            digest: None,
            duplicate_of: None,
            source: "已导出镜头".into(),
            source_url: None,
            license: None,
            attribution: None,
        });
    }
    Ok((analysis, assets))
}

#[tauri::command]
pub async fn video_studio_regenerate_copy(
    app: AppHandle,
    job_id: String,
) -> Result<VideoJob, String> {
    RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .map_err(|_| "已有视频正在制作或修改，请等待完成")?;
    let _guard = RunGuard;
    let mut job = store::jobs(&app)
        .into_iter()
        .find(|job| job.id == job_id && job.status == "ready" && job.plan.is_some())
        .ok_or("找不到可重新生成文案的完整成片")?;
    let config = store::config(&app);
    let previous_titles: Vec<String> = store::jobs(&app)
        .into_iter()
        .filter(|item| item.status == "ready" && !item.title.trim().is_empty())
        .map(|item| item.title)
        .collect();
    let (mut generated, analysis_assets) = copy_analysis_media(&job)?;
    let topic = generated.series_topic.clone().unwrap_or_else(|| config.topic.clone());
    if let Some(id) = config.vision_agent_id.as_deref().filter(|id| *id != h3::ENGINE) {
        let agent = vision::resolve(id, app.state::<crate::AppState>().storage.list_agents())
            .ok_or("未找到所选 Kimi Agent")?;
        let dir = store::data_dir(&app)?
            .join("jobs")
            .join(&job.id)
            .join("copy")
            .join(chrono::Local::now().timestamp_millis().to_string());
        vision::direct_copy(
            agent,
            &config,
            &analysis_assets,
            &mut generated,
            &dir,
            &topic,
            &previous_titles,
        )
        .await?;
        if generated.series_topic.is_none() {
            planner::avoid_repeated_title(&mut generated, &config.topic, &previous_titles);
        }
    } else if generated.series_topic.is_some() {
        return Err("请先启用镜头分析，再按本段画面重写文案".into());
    } else {
        // The vision pass uses exported-clip IDs. For a local rewrite keep
        // the original asset IDs so we can read version-matched cues.
        generated = job.plan.clone().ok_or("缺少原始剪辑单")?;
        planner::refine_copy(&mut generated, &config, &store::cached_assets(&app), &previous_titles);
    }
    inspiration::content_tags(&mut generated.tags, &config.topic);
    replace_copy(&mut job, &generated);
    if !matches!(job.publish_status.as_str(), "published" | "unknown") {
        job.publish_message = Some("文案已重新生成，原画质成片保持不变，请核对后发布".into());
    }
    update_job(&app, &mut job, "ready")?;
    Ok(job)
}

#[tauri::command]
pub fn video_studio_review_text(app: AppHandle, job_id: String) -> Result<String, String> {
    let job = store::jobs(&app)
        .into_iter()
        .find(|j| j.id == job_id)
        .ok_or("作品不存在")?;
    Ok(format!(
        "{}\n\n{}",
        job.title,
        publisher::publish_description(&job, &store::remembered_sources(&app))
    ))
}

#[tauri::command]
pub fn video_studio_mark_published(app: AppHandle, job_id: String) -> Result<VideoJob, String> {
    let job = store::jobs(&app)
        .into_iter()
        .find(|job| job.id == job_id)
        .ok_or("作品不存在")?;
    publisher::mark_published(&app, job)
}

#[tauri::command]
pub async fn video_studio_douyin_login(app: AppHandle) -> Result<String, String> {
    publisher::login_douyin(&app).await
}

#[tauri::command]
pub async fn video_studio_douyin_auth_check(app: AppHandle) -> Result<bool, String> {
    publisher::check_douyin_auth(&app).await
}

#[tauri::command]
pub async fn video_studio_publisher_setup(app: AppHandle) -> Result<publisher::PublisherEnvStatus, String> {
    publisher::setup_publisher_env(&app).await
}

#[tauri::command]
pub async fn video_studio_upload_douyin(
    app: AppHandle,
    job_id: String,
    bgm: Option<String>,
) -> Result<VideoJob, String> {
    let job = store::jobs(&app)
        .into_iter()
        .find(|job| job.id == job_id)
        .ok_or("作品不存在")?;
    publisher::upload_douyin(&app, job, bgm).await
}

#[tauri::command]
pub fn video_studio_open_output(path: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    if !path.exists() {
        return Err("片段文件不存在，请重新生成".into());
    }
    #[cfg(target_os = "windows")]
    let mut command = {
        let mut command = std::process::Command::new("explorer.exe");
        if path.is_file() {
            command.arg("/select,").arg(&path);
        } else {
            command.arg(&path);
        }
        command
    };
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut command = std::process::Command::new("open");
        command.arg(if path.is_file() {
            path.parent().unwrap_or(&path)
        } else {
            &path
        });
        command
    };
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let mut command = {
        let mut command = std::process::Command::new("xdg-open");
        command.arg(if path.is_file() {
            path.parent().unwrap_or(&path)
        } else {
            &path
        });
        command
    };
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开片段目录失败：{e}"))
}

pub fn start_scheduler(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        for mut job in store::jobs(&app) {
            if job.publish_status == "uploading" {
                job.publish_status = "publish_failed".into();
                job.publish_message =
                    Some("上次抖音上传在应用退出时中断；重试前请先到抖音确认是否已发布，避免重复".into());
                let _ = store::save_job(&app, &job);
            }
            if job.mail_state.as_deref() == Some("sending") {
                job.mail_state = Some("failed".into());
                job.mail_note = Some("上次投递中断，重试前请核对收件箱".into());
                let _ = store::save_job(&app, &job);
            }
            if matches!(job.status.as_str(), "queued" | "planning" | "h3" | "rendering") {
                job.error = Some("应用在上次制作完成前退出，任务已中断；可手动重新生成".into());
                let _ = update_job(&app, &mut job, "failed");
            }
        }
        tokio::time::sleep(Duration::from_secs(5)).await;
        loop {
            if !RUNNING.load(Ordering::SeqCst) {
                let config = store::config(&app);
                if config.mail_enabled && delivery::authorized(&config.mail_address) {
                    if let Some(job) = store::jobs(&app)
                        .into_iter()
                        .rev()
                        .find(|j| delivery::eligible(j, &config))
                    {
                        if RUNNING
                            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                            .is_ok()
                        {
                            let _guard = RunGuard;
                            if let Some(current) = store::jobs(&app)
                                .into_iter()
                                .find(|j| j.id == job.id && delivery::eligible(j, &config))
                            {
                                if let Err(e) = delivery::dispatch(&app, &config, current).await {
                                    eprintln!("邮件状态更新失败：{e}");
                                }
                            }
                        }
                    }
                }
                let now = chrono::Utc::now()
                    .with_timezone(&chrono::FixedOffset::east_opt(8 * 3600).unwrap());
                let due =
                    model::due_slots(&config, &store::jobs(&app), now.date_naive(), now.time());
                let removed = store::removed_slots(&app);
                for slot in due {
                    if removed.contains(&slot) {
                        continue;
                    }
                    if start_generation(app.clone(), GenerateInput::default(), Some(slot)).is_ok() {
                        break;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(20)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trial_preserves_local_preferences_and_is_not_a_scheduled_delivery() {
        let saved = VideoConfig {
            mail_enabled: true,
            auto_daily: true,
            own_footage_only: true,
            auto_select_assets: false,
            vision_agent_id: Some("saved-agent".into()),
            ..Default::default()
        };
        for (name, seconds) in [("moments", 13), ("vista", 17)] {
            let input: GenerateInput = serde_json::from_value(serde_json::json!({"trialStyle":name})).unwrap();
            let mut cfg = saved.clone();
            apply_trial(&mut cfg, input.trial_style.unwrap()).unwrap();
            assert_eq!(cfg.duration_seconds, seconds);
            assert_eq!(cfg.edit_mode, model::EditMode::Fine);
            assert!(cfg.vision_agent_id.is_none());
            assert!(cfg.own_footage_only && !cfg.auto_select_assets);
            assert_eq!(cfg.publish_times, saved.publish_times);
            assert!(!delivery::eligible(&VideoJob::new(None), &cfg));
        }
        assert_eq!(saved.edit_style, model::EditStyle::Balanced);
        assert_eq!(saved.vision_agent_id.as_deref(), Some("saved-agent"));
        assert!(apply_trial(&mut saved.clone(), model::EditStyle::Sunset).is_err());
        let existing: GenerateInput = serde_json::from_str(r#"{"assetIds":[]}"#).unwrap();
        assert!(existing.trial_style.is_none());
    }

    #[test]
    fn offline_bgm_falls_back_to_embedded_track_without_network() {
        let dir = std::env::temp_dir().join(format!("goldearth-bgm-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut config = VideoConfig {
            bgm_asset_id: Some("openverse:12345".into()),
            ..Default::default()
        };
        let mut assets = Vec::new();
        ensure_local_bgm(&dir, &mut config, &mut assets).unwrap();
        assert_eq!(config.bgm_asset_id.as_deref(), Some("builtin-valley-v1"));
        let bgm = planner::apply_bgm(
            &mut model::VideoPlan::default(),
            &assets,
            config.bgm_asset_id.as_deref(),
        )
        .unwrap();
        assert!(std::path::Path::new(&bgm.path).is_file());
        let bytes = std::fs::metadata(&bgm.path).unwrap().len();
        assert!(bytes > 10_000);
        std::fs::remove_dir_all(&dir).unwrap();
    }
    use chrono::{NaiveDate, NaiveTime};

    #[test]
    fn daily_slots_are_unique_and_catch_up_after_app_opens() {
        let config = VideoConfig {
            auto_daily: true,
            ..Default::default()
        }
        .normalized();
        let date = NaiveDate::from_ymd_opt(2026, 12, 10).unwrap();
        let noon = NaiveTime::from_hms_opt(12, 0, 0).unwrap();
        assert_eq!(
            model::due_slots(&config, &[], date, noon),
            vec!["2026-12-10 10:00"]
        );
        assert_eq!(
            model::due_slots(
                &config,
                &[],
                date,
                NaiveTime::from_hms_opt(19, 0, 0).unwrap()
            )
            .len(),
            2
        );
        let attempted = VideoJob {
            slot_key: Some("2026-12-10 10:00".into()),
            ..VideoJob::new(None)
        };
        assert_eq!(
            model::due_slots(
                &config,
                &[attempted],
                date,
                NaiveTime::from_hms_opt(19, 0, 0).unwrap()
            ),
            vec!["2026-12-10 18:00"]
        );
    }

    #[test]
    fn invalid_or_duplicate_times_fall_back_to_two_safe_defaults() {
        let config = VideoConfig {
            publish_times: vec!["10:00".into(), "10:00".into()],
            ..Default::default()
        }
        .normalized();
        assert_eq!(config.publish_times, vec!["10:00", "18:00"]);
    }

    #[test]
    fn asset_pool_target_is_bounded_for_automatic_management() {
        let config = VideoConfig {
            asset_pool_target: 1000,
            ..Default::default()
        }
        .normalized();
        assert_eq!(config.asset_pool_target, 500);
        let config = VideoConfig {
            asset_pool_target: 1,
            ..Default::default()
        }
        .normalized();
        assert_eq!(config.asset_pool_target, 50);
    }

    #[test]
    fn copy_regeneration_preserves_the_rendered_edit() {
        let mut job = VideoJob {
            status: "ready".into(),
            output_path: Some("final.mp4".into()),
            plan: Some(model::VideoPlan {
                title: "旧标题".into(),
                description: "旧正文".into(),
                tags: vec!["旧标签".into()],
                clips: vec![model::VideoClip {
                    asset_id: "shot-1".into(),
                    start_seconds: 1.0,
                    end_seconds: 3.0,
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..VideoJob::new(None)
        };
        let generated = model::VideoPlan {
            title: "新标题".into(),
            description: "新正文".into(),
            tags: vec!["新标签".into()],
            clips: Vec::new(),
            ..Default::default()
        };
        replace_copy(&mut job, &generated);
        assert_eq!(job.title, "新标题");
        assert_eq!(job.description, "新正文");
        assert_eq!(job.output_path.as_deref(), Some("final.mp4"));
        let plan = job.plan.unwrap();
        assert_eq!(plan.clips.len(), 1);
        assert_eq!(plan.clips[0].asset_id, "shot-1");
        assert_eq!(plan.clips[0].start_seconds, 1.0);
        assert_eq!(plan.clips[0].end_seconds, 3.0);
    }

    #[test]
    fn copy_analysis_uses_exported_clips_after_sources_are_recycled() {
        let job = VideoJob {
            recycled_asset_ids: vec!["original".into()],
            produced_clips: vec![model::ProducedClip {
                original_audio: None,
                asset_id: "original".into(),
                path: "jobs/job-1/clips/01.mp4".into(),
                kind: AssetKind::Video,
                duration: 2.0,
            }],
            plan: Some(model::VideoPlan {
                clips: vec![model::VideoClip {
                    asset_id: "original".into(),
                    start_seconds: 10.0,
                    end_seconds: 12.0,
                    still_at: Some(10.5),
                    focus_x: Some(0.3),
                    ..Default::default()
                }],
                ..Default::default()
            }),
            ..VideoJob::new(None)
        };
        let (analysis, assets) = copy_analysis_media(&job).unwrap();
        assert_eq!(assets.len(), 1);
        assert_eq!(assets[0].path, "jobs/job-1/clips/01.mp4");
        assert_eq!(analysis.clips[0].asset_id, "exported-clip-0");
        assert_eq!(analysis.clips[0].start_seconds, 0.0);
        assert_eq!(analysis.clips[0].end_seconds, 2.0);
        assert_eq!(analysis.clips[0].still_at, None);
        let original = job.plan.unwrap();
        assert_eq!(original.clips[0].asset_id, "original");
        assert_eq!(original.clips[0].start_seconds, 10.0);
    }
}
