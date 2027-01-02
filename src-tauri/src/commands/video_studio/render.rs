use super::model::{AssetKind, ProducedClip, VideoAsset, VideoJob, VideoPlan};
use super::store::{data_dir, display_path, tool_path, write_json};
use chrono::Local;
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::AppHandle;

fn duration(clip: &super::model::VideoClip) -> f64 {
    (clip.end_seconds - clip.start_seconds).max(0.1)
}

async fn run_ffmpeg(configured: &str, directory: &Path, args: Vec<String>) -> Result<(), String> {
    let target = directory.join(args.last().ok_or("未指定导出文件")?);
    let output = tokio::process::Command::new(tool_path(configured, "ffmpeg"))
        .current_dir(directory)
        .args(["-nostdin", "-abort_on", "empty_output"])
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("无法启动 FFmpeg：{e}。请在视频创作设置中选择 ffmpeg.exe"))?;
    if output.status.success() {
        if !fs::metadata(&target).is_ok_and(|m| m.is_file() && m.len() > 0) {
            return Err(format!("FFmpeg 未生成有效文件：{}", target.display()));
        }
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail: String = stderr
        .chars()
        .rev()
        .take(5000)
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    Err(format!("FFmpeg 片段导出失败：{detail}"))
}

pub async fn export_clips(
    app: &AppHandle,
    job: &VideoJob,
    plan: &VideoPlan,
    assets: &[VideoAsset],
    configured_ffmpeg: &str,
) -> Result<(String, String, Vec<ProducedClip>), String> {
    let directory = data_dir(app)?.join("jobs").join(&job.id);
    export_clips_at(directory, job, plan, assets, configured_ffmpeg).await
}

pub async fn export_clips_at(
    directory: PathBuf,
    job: &VideoJob,
    plan: &VideoPlan,
    assets: &[VideoAsset],
    configured_ffmpeg: &str,
) -> Result<(String, String, Vec<ProducedClip>), String> {
    let clips_dir = directory.join("clips");
    fs::create_dir_all(&clips_dir).map_err(|e| format!("创建片段目录失败：{e}"))?;
    let mut produced = Vec::new();
    for (index, clip) in plan.clips.iter().enumerate() {
        let asset = assets
            .iter()
            .find(|asset| asset.id == clip.asset_id && asset.kind != AssetKind::Audio)
            .ok_or("剪辑方案引用了不存在的画面素材")?;
        let length = duration(clip);
        let focus = clip.focus_x.unwrap_or(0.5).clamp(0., 1.);
        let mut crop=format!("scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920:x=clip(iw*{focus}-ow/2\\,0\\,iw-ow)");
        if plan.edit_style.montage() && asset.kind == AssetKind::Video
            && asset.width > asset.height && clip.still_at.is_none() {
            let raw = super::planner::sample_video_edges(configured_ffmpeg, &asset.path, clip.start_seconds, length).await;
            let bars = letterbox(&raw);
            if bars > 0 {
                crop = format!("crop=iw:trunc(ih*{}/160/2)*2,{crop}",160 - bars*2);
            }
        }
        if asset.kind == AssetKind::Image || clip.still_at.is_some() {
            let output = clips_dir.join(format!("{:02}.jpg", index + 1));
            // Seeking even to zero can discard the only packet in a JPEG.
            let mut args = vec!["-y".into(), "-hide_banner".into()];
            if asset.kind == AssetKind::Video {
                if let Some(at) = clip.still_at.filter(|at| *at > 0.) {
                    args.extend(["-ss".into(), at.to_string()]);
                }
            }
            args.extend([
                "-i".into(),
                asset.path.clone(),
                "-vf".into(),
                format!("{crop},setsar=1"),
                "-frames:v".into(),
                "1".into(),
                "-q:v".into(),
                "2".into(),
                "-update".into(),
                "1".into(),
                output.to_string_lossy().into_owned(),
            ]);
            run_ffmpeg(configured_ffmpeg, &directory, args)
                .await
                .map_err(|e| format!("第 {} 段（{}）导出失败：{e}", index + 1, asset.name))?;
            produced.push(ProducedClip {
                asset_id: asset.id.clone(),
                path: display_path(&output),
                kind: AssetKind::Image,
                original_audio: None,
                duration: length,
            });
        } else {
            let output = clips_dir.join(format!("{:02}.mp4", index + 1));
            run_ffmpeg(
                configured_ffmpeg,
                &directory,
                vec![
                    "-y".into(),
                    "-hide_banner".into(),
                    "-ss".into(),
                    format!("{:.3}", clip.start_seconds),
                    "-i".into(),
                    asset.path.clone(),
                    "-t".into(),
                    format!("{length:.3}"),
                    "-vf".into(),
                    format!("{crop},fps=30,setsar=1,format=yuv420p"),
                    "-an".into(),
                    "-c:v".into(),
                    "libx264".into(),
                    "-preset".into(),
                    "medium".into(),
                    "-crf".into(),
                    "20".into(),
                    "-movflags".into(),
                    "+faststart".into(),
                    output.to_string_lossy().into_owned(),
                ],
            )
            .await
            .map_err(|e| format!("第 {} 段（{}）导出失败：{e}", index + 1, asset.name))?;
            produced.push(ProducedClip {
                asset_id: asset.id.clone(),
                path: display_path(&output),
                kind: AssetKind::Video,
                original_audio: asset
                    .has_audio
                    .then(|| (asset.path.clone(), clip.start_seconds)),
                duration: length,
            });
        }
    }
    if produced.is_empty() {
        return Err("没有可导出的素材片段".into());
    }
    let cover = directory.join("cover.jpg");
    let first = &produced[0];
    let mut cover_args = vec!["-y".into(), "-hide_banner".into()];
    if first.kind == AssetKind::Video && first.duration > 0.6 {
        cover_args.extend(["-ss".into(), "0.5".into()]);
    }
    cover_args.extend([
        "-i".into(),
        first.path.clone(),
        "-frames:v".into(),
        "1".into(),
        "-q:v".into(),
        "2".into(),
        "-update".into(),
        "1".into(),
        cover.to_string_lossy().into_owned(),
    ]);
    run_ffmpeg(configured_ffmpeg, &directory, cover_args).await?;
    let used: Vec<Value> = plan
        .clips
        .iter()
        .filter_map(|clip| assets.iter().find(|asset| asset.id == clip.asset_id))
        .chain(assets.iter().filter(|a| Some(&a.id) == plan.bgm_asset_id.as_ref()))
        .map(|asset| json!({
            "id": asset.id, "name": asset.name, "source": asset.source,
            "sourceUrl": asset.source_url, "license": asset.license, "attribution": asset.attribution,
        }))
        .collect();
    let project = directory.join("project.json");
    write_json(
        &project,
        &json!({
            "id": job.id, "generatedAt": Local::now().to_rfc3339(), "mode": "local",
            "planner": "local-frame-analysis", "exporter": "FFmpeg",
            "width": 1080, "height": 1920, "fps": 30, "audio": "授权 BGM 连续播放，混音参数见 mix.json",
            "plan": plan, "clips": produced, "assets": used,
            "publishing": "仅导出本地 MP4，人工审核上传"
        }),
    )?;
    let attributions = used
        .iter()
        .filter_map(|asset| {
            let name = asset["name"].as_str().unwrap_or("素材");
            let source = asset["source"].as_str().unwrap_or("本地素材");
            let license = asset["license"].as_str().unwrap_or("按原授权使用");
            let url = asset["sourceUrl"].as_str().unwrap_or("");
            Some(format!("{name}｜{source}｜{license}｜{url}"))
        })
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(directory.join("sources.txt"), attributions)
        .map_err(|e| format!("保存素材授权信息失败：{e}"))?;
    Ok((display_path(&cover), display_path(&project), produced))
}

// Only crop persistent, symmetric black strips. A night sky or a dark
// foreground on one side should not trigger a zoom.
fn letterbox(raw: &[u8]) -> usize {
    const FRAME: usize = 90 * 160;
    if raw.len() < 2 * FRAME { return 0; }
    let black = |row: &usize| raw.chunks_exact(FRAME)
        .all(|f| f[row*90..(row+1)*90].iter().all(|&v| v <= 12));
    let top = (0..32).take_while(black).count();
    let bottom = (128..160).rev().take_while(black).count();
    if (3..30).contains(&top) && top.abs_diff(bottom) <= 1 {
        top.max(bottom) + 1
    } else { 0 }
}

#[test]
fn trim_only_stable_bars_on_both_edges() {
    let mut frame = vec![64; 90 * 160];
    frame[..90*9].fill(0);
    assert_eq!(letterbox(&frame.repeat(2)), 0);
    frame[90*151..].fill(0);
    assert_eq!(letterbox(&frame.repeat(2)), 10);
    let mut sequence = frame.repeat(2);
    sequence[0] = 230;
    assert_eq!(letterbox(&sequence), 0);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::video_studio::model::VideoClip;

    #[tokio::test]
    #[ignore = "requires explicit failed job and local media"]
    async fn replay_failed_export() {
        let root = PathBuf::from(std::env::var("GOLDEARTH_REPLAY_ROOT").unwrap());
        let id = std::env::var("GOLDEARTH_REPLAY_ID").unwrap();
        uuid::Uuid::parse_str(&id).unwrap();
        let mut cfg: VideoConfig =
            serde_json::from_slice(&fs::read(root.join("config.json")).unwrap()).unwrap();
        let jobs: Vec<VideoJob> =
            serde_json::from_slice(&fs::read(root.join("jobs.json")).unwrap()).unwrap();
        let job = jobs
            .iter()
            .find(|j| j.id == id && j.status == "failed")
            .unwrap();
        let plan = job.plan.as_ref().unwrap();
        let mut assets: Vec<VideoAsset> =
            serde_json::from_slice(&fs::read(root.join("assets.json")).unwrap()).unwrap();
        super::super::store::ensure_music(&root, &mut cfg, &mut assets).unwrap();
        let bgm = assets
            .iter()
            .find(|a| a.kind == AssetKind::Audio && Some(&a.id) == plan.bgm_asset_id.as_ref())
            .unwrap();
        let dir = root
            .join("jobs")
            .join(format!("{}-{}", id, Local::now().timestamp_millis()));
        fs::create_dir(&dir).unwrap();
        println!("replay: {}", dir.display());
        let (_, _, clips) = export_clips_at(dir.clone(), job, plan, &assets, &cfg.ffmpeg_path)
            .await
            .unwrap();
        assert_eq!(clips.len(), plan.clips.len());
        assemble(&cfg, &dir, &clips, &bgm.path, plan.bgm_start_seconds).await.unwrap();
    }

    fn asset(
        id: &str,
        path: &Path,
        kind: AssetKind,
        duration: Option<f64>,
        has_audio: bool,
    ) -> VideoAsset {
        VideoAsset {
            id: id.into(),
            path: path.to_string_lossy().into_owned(),
            name: path.file_name().unwrap().to_string_lossy().into_owned(),
            kind,
            size: fs::metadata(path).map(|m| m.len()).unwrap_or(1),
            modified: String::new(),
            duration,
            width: Some(640),
            height: Some(360),
            has_audio,
            media_attached: true,
            digest: None,
            duplicate_of: None,
            source: "测试素材".into(),
            source_url: None,
            license: None,
            attribution: None,
        }
    }

    #[tokio::test]
    #[ignore = "requires a local demo directory and FFmpeg, optional vision agent"]
    async fn live_landscape_demo() {
        let Ok(root) = std::env::var("GOLDEARTH_LIVE_DEMO") else {
            return;
        };
        let root = PathBuf::from(root);
        let dir = root.join(format!("demo-{}", uuid::Uuid::new_v4()));
        let cfg = VideoConfig {
            ffmpeg_path: std::env::var("GOLDEARTH_TEST_FFMPEG").unwrap(),
            bgm_asset_id: Some("music".into()),
            ..Default::default()
        };
        let mut assets: Vec<_> = [
            "mountain-lake.jpg",
            "mountain-sunset.jpg",
            "mountain-valley.jpg",
        ]
        .iter()
        .map(|name| {
            asset(
                name,
                &root.join("sources").join(name),
                AssetKind::Image,
                None,
                false,
            )
        })
        .collect();
        fs::create_dir_all(&dir).unwrap();
        let mut cfg = cfg;
        if let Ok(path) = std::env::var("GOLDEARTH_DEMO_INPUTS") {
            assets = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
            assert!(assets.iter().any(|a| a.kind == AssetKind::Video));
            cfg.duration_seconds = std::env::var("GOLDEARTH_DEMO_SECONDS")
                .map(|s| s.parse().unwrap()).unwrap_or(12);
            cfg.topic = "水的不同形态".into();
        }
        cfg.edit_mode = match std::env::var("GOLDEARTH_EDIT").as_deref() {
            Ok("director") => super::super::model::EditMode::Director,
            Ok("quick") => super::super::model::EditMode::Quick,
            _ => super::super::model::EditMode::Fine,
        };
        use super::super::model::EditStyle;
        match std::env::var("GOLDEARTH_DEMO_STYLE").as_deref() {
            Ok("sunset") => (cfg.edit_style, cfg.duration_seconds) = (EditStyle::Sunset, 8),
            Ok("moments") => (cfg.edit_style, cfg.duration_seconds) = (EditStyle::Moments, 13),
            Ok("vista") => (cfg.edit_style, cfg.duration_seconds) = (EditStyle::Vista, 17),
            _ => {}
        }
        cfg.color_match = cfg.edit_mode != super::super::model::EditMode::Quick;
        cfg.natural_audio = std::env::var_os("GOLDEARTH_AUDIO").is_some();
        if let Ok(topic) = std::env::var("GOLDEARTH_DEMO_TOPIC") { cfg.topic = topic; }
        cfg.bgm_asset_id = None;
        super::super::store::ensure_music(&dir, &mut cfg, &mut assets).unwrap();
        let chart = std::env::var("GOLDEARTH_DEMO_CHART")
            .map(|file| serde_json::from_slice::<Vec<String>>(&fs::read(file).unwrap()).unwrap())
            .unwrap_or_default();
        if let Ok(path) = std::env::var("GOLDEARTH_DEMO_CATALOG") {
            cfg.catalog = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        }
        let mut history = Vec::new();
        if let Ok(path) = std::env::var("GOLDEARTH_DEMO_LIBRARY") {
            let root = PathBuf::from(path);
            history = serde_json::from_slice(&fs::read(root.join("jobs.json")).unwrap()).unwrap();
            let mut visuals: Vec<_> = assets.iter().filter(|a| a.kind != AssetKind::Audio
                && !cfg.catalog.get(&a.id).is_some_and(|e| e.removed)).cloned().collect();
            super::super::library::rank(&mut visuals, &history, &cfg, true);
            visuals.extend(assets.into_iter().filter(|a| a.kind == AssetKind::Audio));
            assets = visuals;
            if !chart.is_empty() {
                assets.extend(super::super::music::saved_tracks(&root.join("jobs"), &history, &cfg, &chart, None).await);
            }
        }
        let mut plan =
            super::super::planner::create_plan(&cfg, &assets, &cfg.topic, &history, &chart)
                .await
                .unwrap();
        let previous: Vec<_> = history.iter().filter(|j| j.status == "ready").map(|j| j.title.clone()).collect();
        super::super::planner::refine_copy(&mut plan, &cfg, &assets, &previous);
        super::super::inspiration::content_tags(&mut plan.tags, &cfg.topic);
        let agent = crate::db::models::Agent {
            id: "demo".into(),
            name: "Kimi".into(),
            kind: crate::db::models::AgentKind::Kimi,
            command: std::env::var("GOLDEARTH_TEST_KIMI").unwrap_or_else(|_| "kimi".into()),
            args: vec![],
            description: None,
            enabled: true,
            created_at: String::new(),
        };
        if std::env::var_os("GOLDEARTH_TEST_LOCAL").is_some() {
            println!("TIMING={:?}", plan.clips.iter().map(|c| (30. * (c.end_seconds - c.start_seconds)).round() as u32).collect::<Vec<_>>());
            assert!(plan.clips.iter().all(|c| c.still_at.is_some()
                || assets
                    .iter()
                    .any(|a| a.id == c.asset_id && a.kind == AssetKind::Image)
                || c.end_seconds - c.start_seconds
                    <= if cfg.edit_style == EditStyle::Sunset {
                        10.001
                    } else if cfg.edit_style == EditStyle::Balanced && cfg.edit_mode == super::super::model::EditMode::Quick {
                        1.801
                    } else {
                        4.001
                    }));
            assert!(plan.clips.len() >= 2 || cfg.edit_style == EditStyle::Sunset);
        } else if let Ok(file) = std::env::var("GOLDEARTH_REPLAY") {
            let raw = fs::read_to_string(file).unwrap();
            super::super::vision::apply(&mut plan, &raw, true).unwrap();
        } else {
            super::super::vision::direct(
                if std::env::var_os("GOLDEARTH_M4").is_some() {
                    super::super::vision::Director::M4
                } else {
                    super::super::vision::Director::Kimi(agent)
                },
                &cfg,
                &assets,
                &mut plan,
                &dir.join("vision"),
                &cfg.topic,
                &[],
            )
            .await
            .unwrap();
        }
        println!("{} {:?}", plan.title, plan.visual_review);
        let id = plan.bgm_asset_id.clone().or(cfg.bgm_asset_id.clone());
        let music = super::super::planner::apply_bgm(&mut plan, &assets, id.as_deref()).unwrap();
        println!("MUSIC={}", plan.bgm_reason);
        write_json(&dir.join("plan.json"), &plan).unwrap();
        if std::env::var_os("GOLDEARTH_PLAN_ONLY").is_some() { return; }
        let (_, _, clips) = export_clips_at(
            dir.clone(),
            &VideoJob::new(None),
            &plan,
            &assets,
            &cfg.ffmpeg_path,
        )
        .await
        .unwrap();
        println!(
            "DEMO={}",
            assemble(&cfg, &dir, &clips, &music.path, plan.bgm_start_seconds).await.unwrap()
        );
    }

    #[tokio::test]
    #[ignore = "requires GOLDEARTH_TEST_FFMPEG and real clip exports"]
    async fn exports_local_movie() {
        let ffmpeg = std::env::var("GOLDEARTH_TEST_FFMPEG").expect("FFmpeg path");
        let directory =
            std::env::temp_dir().join(format!("goldearth-clip-export-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let video = directory.join("input.mp4");
        let image = directory.join("sky.png");
        run_ffmpeg(
            &ffmpeg,
            &directory,
            vec![
                "-y".into(),
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                "testsrc2=size=640x360:rate=30".into(),
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                "sine=frequency=440:sample_rate=48000".into(),
                "-t".into(),
                "4".into(),
                "-c:v".into(),
                "libx264".into(),
                "-pix_fmt".into(),
                "yuv420p".into(),
                "-c:a".into(),
                "aac".into(),
                video.to_string_lossy().into_owned(),
            ],
        )
        .await
        .unwrap();
        run_ffmpeg(
            &ffmpeg,
            &directory,
            vec![
                "-y".into(),
                "-f".into(),
                "lavfi".into(),
                "-i".into(),
                "color=c=skyblue:size=640x360:duration=1".into(),
                "-frames:v".into(),
                "1".into(),
                image.to_string_lossy().into_owned(),
            ],
        )
        .await
        .unwrap();
        let assets = vec![
            asset("video", &video, AssetKind::Video, Some(4.0), true),
            asset("image", &image, AssetKind::Image, None, false),
        ];
        let plan = VideoPlan {
            title: "片段测试".into(),
            description: "只导出片段".into(),
            tags: vec!["旅行".into()],
            clips: vec![
                VideoClip {
                    asset_id: "video".into(),
                    start_seconds: 0.0,
                    end_seconds: 2.0,
                    caption: String::new(),
                    still_at: None,
                    focus_x: None,
                },
                VideoClip {
                    asset_id: "image".into(),
                    start_seconds: 0.0,
                    end_seconds: 2.0,
                    caption: String::new(),
                    still_at: None,
                    focus_x: None,
                },
            ],
            ..Default::default()
        };
        let output = directory.join("output");
        let (_, project, clips) = export_clips_at(
            output.clone(),
            &VideoJob::new(None),
            &plan,
            &assets,
            &ffmpeg,
        )
        .await
        .unwrap();
        let config = VideoConfig {
            ffmpeg_path: ffmpeg.clone(),
            ..Default::default()
        };
        let mut inputs = assets.clone();
        let audio = asset("audio", &video, AssetKind::Audio, Some(4.0), true);
        inputs.push(audio.clone());
        let mut cfg = config.clone();
        cfg.bgm_asset_id = Some(audio.id.clone());
        let auto = super::super::planner::create_plan(&cfg, &inputs, "测试", &[], &[])
            .await
            .unwrap();
        assert!(!auto.clips.is_empty());
        let auto_dir = directory.join("automatic");
        let (_, _, generated) = export_clips_at(
            auto_dir.clone(),
            &VideoJob::new(None),
            &auto,
            &inputs,
            &ffmpeg,
        )
        .await
        .unwrap();
        assemble(&cfg, &auto_dir, &generated, &audio.path, 0.)
            .await
            .unwrap();
        let mut fast = clips.clone();
        fast[0].duration = 0.8;
        fast[1].duration = 0.6;
        fast.push(fast[1].clone());
        cfg.edit_style = super::super::model::EditStyle::Moments;
        let fast_dir = directory.join("fast");
        fs::create_dir_all(&fast_dir).unwrap();
        assemble(&cfg, &fast_dir, &fast, &audio.path, 0.).await.unwrap();
        // Verify consecutive photo dissolves as well as a hard video cut.
        let clips = vec![
            clips[1].clone(),
            clips[1].clone(),
            clips[1].clone(),
            clips[0].clone(),
        ];
        let movie = assemble(&config, &output, &clips, &audio.path, 0.)
            .await
            .unwrap();
        assert!(Path::new(&movie).is_file());
        assert_eq!(clips.len(), 4);
        assert!(Path::new(&project).is_file());
        assert!(Path::new(&clips[0].path).is_file());
        assert!(Path::new(&clips[1].path).is_file());
        let probe = tokio::process::Command::new(super::tool_path(&ffmpeg, "ffprobe"))
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,width,height:format=duration",
                "-of",
                "json",
            ])
            .arg(&movie)
            .output()
            .await
            .unwrap();
        let data: Value = serde_json::from_slice(&probe.stdout).unwrap();
        assert_eq!(data["streams"].as_array().unwrap().len(), 2);
        assert_eq!(data["streams"][0]["codec_type"], "video");
        assert_eq!(data["streams"][0]["width"], 1080);
        assert_eq!(data["streams"][0]["height"], 1920);
        let duration: f64 = data["format"]["duration"]
            .as_str()
            .unwrap()
            .parse()
            .unwrap();
        assert!((duration - clips.iter().map(|c| c.duration).sum::<f64>()).abs() < 0.15);
    }
}

use super::model::VideoConfig;
fn detected_volume(stderr: &str, kind: &str) -> Option<f32> {
    stderr.lines().find_map(|line| {
        line.split(&format!("{kind}_volume:"))
            .nth(1)?
            .split_whitespace()
            .next()?
            .parse()
            .ok()
    })
}

async fn validate_output(config: &VideoConfig, path: &Path, expected: f64) -> Result<(), String> {
    let probe =
        tokio::process::Command::new(super::store::tool_path(&config.ffmpeg_path, "ffprobe"))
            .args([
                "-v",
                "error",
                "-show_entries",
                "stream=codec_type,width,height,duration,nb_frames",
                "-of",
                "json",
            ])
            .arg(path)
            .output()
            .await
            .map_err(|e| format!("无法检查本地成片：{e}"))?;
    let data: Value =
        serde_json::from_slice(&probe.stdout).map_err(|e| format!("本地成片媒体信息无效：{e}"))?;
    let streams = data["streams"].as_array().ok_or("本地成片没有媒体轨")?;
    if !streams.iter().any(|stream| stream["codec_type"] == "video")
        || !streams.iter().any(|stream| stream["codec_type"] == "audio")
    {
        return Err("本地成片必须同时包含画面和 BGM 音轨".into());
    }
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .ok_or("缺少视频轨")?;
    let duration = video["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or_default();
    if video["width"] != 1080 || video["height"] != 1920 || (duration - expected).abs() > 0.15 {
        return Err(format!(
            "成片尺寸或时长异常，计划 {expected:.2} 秒，实际 {duration:.2} 秒"
        ));
    }
    let audio_seconds = streams.iter().find(|s| s["codec_type"] == "audio")
        .and_then(|s| s["duration"].as_str()?.parse::<f64>().ok());
    if audio_seconds.is_some_and(|seconds| (seconds - duration).abs() > 0.15) {
        return Err("成片画面和音乐时长不一致，请检查配乐入点和文件完整性".into());
    }
    if config.edit_style.montage() && video["nb_frames"].as_str()
        .and_then(|s| s.parse::<u64>().ok()).is_some_and(|n| n != (expected * 30.).round() as u64)
    {
        return Err("导出帧数与分镜不一致，请检查片尾或过短的原片".into());
    }
    let detection =
        tokio::process::Command::new(super::store::tool_path(&config.ffmpeg_path, "ffmpeg"))
            .args(["-hide_banner", "-i"])
            .arg(path)
            .args(["-map", "0:a:0", "-af", "volumedetect", "-f", "null", "-"])
            .output()
            .await
            .map_err(|e| format!("无法检查本地成片音量：{e}"))?;
    let stderr = String::from_utf8_lossy(&detection.stderr);
    let maximum = detected_volume(&stderr, "max").ok_or("无法读取本地成片音量")?;
    if maximum <= -70.0 {
        return Err(format!(
            "本地成片接近静音（最大音量 {maximum} dB），已停止交付"
        ));
    }
    Ok(())
}

// Use one gain for the whole excerpt. Leave room for AAC peaks and avoid
// amplifying silence. A build without ebur128 keeps the existing levels.
fn montage_gain(log: &str) -> Option<f64> {
    let value = |key: &str| {
        log.lines().rev().find_map(|line| {
            line.trim().strip_prefix(key)?.split_whitespace().next()?.parse::<f64>().ok()
        }).filter(|v| v.is_finite())
    };
    let integrated = value("I:")?;
    let peak = value("Peak:")?;
    if integrated < -50. || peak < -45. { return None; }
    Some((-16. - integrated).min(-2. - peak).min(6.))
}

async fn measured_gain(cfg: &VideoConfig, music: &str, start: f64, seconds: f64) -> Option<f64> {
    let mut cmd = tokio::process::Command::new(tool_path(&cfg.ffmpeg_path, "ffmpeg"));
    cmd.kill_on_drop(true)
        .args(["-nostdin", "-hide_banner", "-nostats", "-stream_loop", "-1", "-ss"])
        .arg(format!("{start:.3}")).arg("-i").arg(music)
        .args(["-t", &seconds.to_string(), "-map", "0:a:0", "-vn", "-af",
            "ebur128=peak=true:framelog=verbose", "-f", "null", "-"]);
    let result = tokio::time::timeout(std::time::Duration::from_secs(10), cmd.output()).await.ok()?.ok()?;
    if !result.status.success() { return None; }
    montage_gain(&String::from_utf8_lossy(&result.stderr))
}

#[test]
fn one_gain_respects_peak_headroom_and_silent_segments() {
    assert_eq!(montage_gain("  I: -20 LUFS\n  Peak: -6.8 dBFS"), Some(4.));
    assert_eq!(montage_gain("I: -20 LUFS\nPeak: -3 dBFS"), Some(1.));
    assert_eq!(montage_gain("I: -12 LUFS\nPeak: -0.2 dBFS"), Some(-4.));
    assert_eq!(montage_gain("I: -40 LUFS\nPeak: -31 dBFS"), Some(6.));
    assert_eq!(montage_gain("I: -6 LUFS\nPeak: 1.1 dBFS"), Some(-10.));
    assert_eq!(montage_gain("I: -70 LUFS\nPeak: -inf dBFS"), None);
    assert_eq!(montage_gain("unknown filter"), None);
}

// Measure the rendered crop, keeping the correction constant across the shot.
async fn luminance(cfg: &VideoConfig, clip: &ProducedClip) -> Option<f64> {
    let mut cmd = tokio::process::Command::new(tool_path(&cfg.ffmpeg_path, "ffmpeg"));
    cmd.kill_on_drop(true).args(["-nostdin", "-v", "error"]);
    if clip.kind == AssetKind::Video {
        cmd.args(["-ss", &(clip.duration * 0.45).to_string()]);
    }
    let out = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        cmd.arg("-i")
            .arg(&clip.path)
            .args([
                "-vf",
                "scale=32:48",
                "-frames:v",
                "1",
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "-",
            ])
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    (out.stdout.len() == 1536).then(|| out.stdout.iter().map(|v| *v as f64).sum::<f64>() / 1536.)
}

pub async fn assemble(
    cfg: &VideoConfig,
    dir: &Path,
    clips: &[ProducedClip],
    music: &str,
    music_start: f64,
) -> Result<String, String> {
    let mut args = vec!["-y".to_string(), "-nostdin".into(), "-hide_banner".into()];
    let mut graph = String::new();
    // Each photo borrows 12 extra frames for the dissolve, keeping beat positions fixed.
    args.extend(["-filter_complex_threads".into(), "2".into()]);
    let mut levels = Vec::new();
    if cfg.color_match {
        for clip in clips {
            levels.push(luminance(cfg, clip).await);
        }
    }
    let mut sorted: Vec<_> = levels.iter().flatten().copied().collect();
    sorted.sort_by(f64::total_cmp);
    let reference = sorted
        .get(sorted.len() / 2)
        .copied()
        .unwrap_or(128.)
        .clamp(95., 165.);
    let mut groups: Vec<String> = Vec::new();
    let mut group_frames = 0u64;
    let mut frames = 0u64;
    for (i, c) in clips.iter().enumerate() {
        let photo = c.kind == AssetKind::Image;
        let dissolve = photo && cfg.edit_style != super::model::EditStyle::Moments;
        let incoming = dissolve && i > 0 && clips[i - 1].kind == AssetKind::Image;
        let extra = if dissolve && clips.get(i + 1).is_some_and(|n| n.kind == AssetKind::Image) {
            12
        } else {
            0
        };
        let count = (c.duration * 30.).round().max(1.) as u64;
        if photo {
            args.extend(["-loop".into(), "1".into(), "-framerate".into(), "30".into()]);
        }
        args.extend([
            "-t".into(),
            ((count + extra) as f64 / 30.).to_string(),
            "-i".into(),
            c.path.clone(),
        ]);
        let grade = if let Some(Some(level)) = levels.get(i) {
            let adjust = ((reference - level) * 0.22 / 255.).clamp(-0.035, 0.035);
            format!("eq=brightness={adjust:.5}:contrast=1.018:saturation=1.035,")
        } else {
            String::new()
        };
        graph +=
            &format!("[{i}:v]fps=30,tpad=stop_mode=clone:stop=2,trim=end_frame={},format=yuv420p,{grade}setsar=1,settb=1/30,setpts=N[v{i}];",count+extra);
        if incoming {
            let prev = groups.pop().unwrap();
            graph += &format!(
                "{prev}[v{i}]xfade=transition=fade:duration=0.4:offset={}[mix{i}];",
                group_frames as f64 / 30.
            );
            groups.push(format!("[mix{i}]"));
        } else {
            group_frames = 0;
            groups.push(format!("[v{i}]"));
        }
        frames += count;
        group_frames += count;
    }
    let total = frames as f64 / 30.;
    let gain = if !cfg.natural_audio {
        measured_gain(cfg, music, music_start, total).await
    } else { None };
    let level = gain.map(|db| format!("volume={db:.2}dB,")).unwrap_or_default();
    graph+=&format!("{}concat=n={}:v=1:a=0,format=yuv420p[v];[{}:a:0]atrim=duration={total},{level}asetpts=PTS-STARTPTS[bg];",groups.join(""),groups.len(),clips.len());
    args.extend(["-stream_loop", "-1", "-ss", &format!("{music_start:.3}"), "-i", music].map(String::from));
    let mut tracks = String::from("[bg]");
    let mut count = 0;
    let mut offset = 0.;
    for clip in clips {
        let len = (clip.duration * 30.).round() / 30.;
        if let Some((source, start)) = clip.original_audio.as_ref().filter(|_| cfg.natural_audio) {
            let lead = if offset > 0. { start.min(0.18) } else { 0. };
            let tail = (total - offset - len).clamp(0., 0.22);
            let span = len + lead + tail;
            let delay = ((offset - lead) * 1000.).round() as u64;
            args.extend([
                "-ss".into(),
                (start - lead).to_string(),
                "-t".into(),
                span.to_string(),
                "-i".into(),
                source.clone(),
            ]);
            count += 1;
            graph+=&format!("[{}:a:0]asetpts=PTS-STARTPTS,aresample=48000,highpass=f=65,volume=0.16,afade=t=in:d=0.18,afade=t=out:st={}:d=0.22,adelay={delay}:all=1[env{count}];",clips.len()+count,span-0.22);
            tracks += &format!("[env{count}]");
        }
        offset += len;
    }
    let mix = if count > 0 {
        format!(
            "amix=inputs={}:duration=first:normalize=0,alimiter=limit=0.94:latency=1,",
            count + 1
        )
    } else {
        String::new()
    };
    graph += &format!(
        "{tracks}{mix}afade=t=in:d=0.06,afade=t=out:st={}:d=0.6[a]",
        (total - 0.6).max(0.)
    );
    write_json(
        &dir.join("mix.json"),
        &json!({"editMode":cfg.edit_mode,"editStyle":cfg.edit_style,"bgmStartSeconds":music_start,
            "bgmGainDb":gain,"colorMatch":cfg.color_match,"luminance":levels,"sourceAudioTracks":count,"seconds":total}),
    )?;
    let path = dir.join("final.mp4");
    args.extend(
        [
            "-filter_complex",
            &graph,
            "-map",
            "[v]",
            "-map",
            "[a]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "final.mp4",
        ]
        .map(String::from),
    );
    run_ffmpeg(&cfg.ffmpeg_path, dir, args).await?;
    validate_output(cfg, &path, total).await?;
    Ok(display_path(&path))
}
