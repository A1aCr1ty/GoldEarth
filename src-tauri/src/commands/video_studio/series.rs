use super::{
    model::{VideoClip, VideoPlan},
    *,
};

fn parts(
    id: &str,
    duration: f64,
    count: usize,
    target: f64,
    place: &str,
) -> Result<Vec<VideoPlan>, String> {
    if !(2..=12).contains(&count) || !duration.is_finite() || duration < 12. * count as f64 {
        return Err("请选择 2 至 12 条，每条至少需要 12 秒原片".into());
    }
    let span = duration / count as f64;
    let len = span.min(target);
    let shots = (len / 4.).ceil() as usize;
    let location = if place.is_empty() {
        "未提供地点，不写具体地名".to_owned()
    } else {
        format!("已确认拍摄地点为「{place}」，正文自然提到这个地点，不补充未经证实的地标")
    };
    Ok((0..count).map(|i|{
        let n=i+1;
        let clips=(0..shots).map(|k|{
            // Spread excerpts throughout this chapter, in chronological order.
            let start=i as f64*span + k as f64*span/shots as f64 + (span-len)/(2.*shots as f64);
            VideoClip{asset_id:id.into(),start_seconds:start,end_seconds:start+len/shots as f64,..Default::default()}
        }).collect();
        let name=if place.is_empty() {"沿途记录"} else {place};
        VideoPlan{
            series_topic:Some(format!("同一原片第{n}/{count}篇。{location}。只写当前这组镜头中最鲜明的景物和动作，不写其他篇、运势或画外天气。")),
            title:format!("{} · 第{n}篇",name.chars().take(12).collect::<String>()),
            description:format!("{name} · 第 {n} / {count} 篇\n原片 {:.0}–{:.0} 秒选段",i as f64*span,n as f64*span),
            tags:vec![name.into()],clips,..Default::default()
        }
    }).collect())
}

pub(super) async fn run(
    app: &AppHandle,
    job: &mut VideoJob,
    cfg: &VideoConfig,
    assets: &[VideoAsset],
    input: &GenerateInput,
    count: usize,
) -> Result<(), String> {
    let [id] = input.asset_ids.as_slice() else {
        return Err("拆片只支持单个视频".into());
    };
    let source = assets
        .iter()
        .find(|a| {
            &a.id == id
                && a.kind == AssetKind::Video
                && !cfg.catalog.get(id).is_some_and(|e| e.removed)
        })
        .ok_or("原视频不可用，请重新扫描")?;
    let place = input.place.as_deref().unwrap_or("").trim();
    if place.chars().count() > 40 || place.chars().any(char::is_control) {
        return Err("拍摄地点请填写 40 字以内的单行文字".into());
    }
    let plans = parts(
        id,
        source.duration.unwrap_or_default(),
        count,
        cfg.duration_seconds as f64,
        place,
    )?;
    let mut titles: Vec<_> = store::jobs(app)
        .into_iter()
        .filter(|j| j.status == "ready")
        .map(|j| j.title)
        .collect();
    for (i, mut plan) in plans.into_iter().enumerate() {
        if i > 0 {
            *job = VideoJob::new(None);
        }
        job.title = format!("拆片 {}/{} · {}", i + 1, count, source.name);
        update_job(app, job, "planning")?;
        planner::validate_plan(&mut plan, assets, cfg.duration_seconds)?;
        if let Some(agent_id) = cfg.vision_agent_id.as_deref().filter(|id| *id != super::h3::ENGINE) {
            let dir = store::data_dir(app)?
                .join("jobs")
                .join(&job.id)
                .join("vision");
            let topic = plan.series_topic.clone().unwrap_or_default();
            let mut reviewed = plan.clone();
            let result = match vision::resolve(
                agent_id,
                app.state::<crate::AppState>().storage.list_agents(),
            ) {
                Some(agent) => {
                    vision::direct_copy(agent, cfg, assets, &mut reviewed, &dir, &topic, &titles)
                        .await
                }
                None => Err("镜头分析服务不可用".into()),
            };
            match result {
                Ok(()) => {
                    reviewed
                        .clips
                        .sort_by(|a, b| a.start_seconds.total_cmp(&b.start_seconds));
                    if titles.contains(&reviewed.title) {
                        reviewed.title = plan.title;
                    }
                    if !place.is_empty() && !reviewed.description.contains(place) {
                        reviewed.description = format!("{place}\n{}", reviewed.description);
                    }
                    plan = reviewed;
                }
                Err(e) => {
                    plan.visual_review = Some(format!("画面分析失败，仅保留地点和选段信息：{e}"))
                }
            }
        }
        titles.insert(0, plan.title.clone());
        export_plan(app, job, cfg, assets, plan).await?;
    }
    Ok(())
}

#[test]
fn independent_chapters() {
    for duration in [36., 83., 600.] {
        let plans = parts("only", duration, 3, 28., "杭州").unwrap();
        assert_eq!(plans.len(), 3);
        let mut end = 0.;
        for p in plans {
            assert!(p.series_topic.unwrap().contains("杭州"));
            let mut len = 0.;
            for c in p.clips {
                assert_eq!(c.asset_id, "only");
                assert!(c.start_seconds + 0.0001 >= end && c.end_seconds <= duration + 0.0001);
                end = c.end_seconds;
                len += end - c.start_seconds;
            }
            assert!((len - (duration / 3.).min(28.)).abs() < 0.001);
        }
    }
    assert!(parts("only", 35., 3, 28., "").is_err());
}
