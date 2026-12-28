use super::model::VideoJob;
use crate::{horoscope::Zodiac, weather, AppState};
use tauri::Manager;
use tokio::time::{timeout, Duration};

const ANGLES: &[(&str, &str)] = &[
    ("追光", "从阴影走向光亮，寻找天空和街角的色差"),
    ("偶遇", "跟随人群的脚步，在一个小动作上停留"),
    ("慢行", "从街道的喧闹退到安静的远景"),
    ("远方", "从窗边的细节出发，让地平线慢慢展开"),
    ("回望", "用相似的风景首尾呼应，像重走了一段路"),
    ("呼吸", "在树叶、水面和云的流动之间交替留白"),
    ("出发", "沿着路的方向，从静止切到奔跑的节奏"),
    ("拾色", "寻找散落在建筑和衣角里的同一种颜色"),
];

pub struct Idea {
    pub hook: &'static str,
    pub angle: &'static str,
    pub note: String,
    pub sign: Zodiac,
}

fn next_sign(done: &[&VideoJob]) -> Zodiac {
    // History is newest first. Prefer unused signs, then the least recent.
    *Zodiac::ALL
        .iter()
        .min_by_key(|sign| {
            done.iter()
                .position(|job| {
                    job.description
                        .lines()
                        .next()
                        .unwrap_or_default()
                        .split(['｜', '·'])
                        .any(|part| part.trim() == sign.name())
                        || job.tags.iter().any(|tag| tag == sign.name())
                })
                .map_or(0, |i| done.len() - i)
        })
        .unwrap()
}

pub fn vary_tags(tags: &mut Vec<String>, sign: Zodiac, hook: &str, history: &[VideoJob]) {
    let mut result = vec![sign.name().to_owned(), hook.to_owned()];
    let recent: Vec<_> = history
        .iter()
        .filter(|j| j.status == "ready")
        .take(7)
        .flat_map(|j| &j.tags)
        .map(|tag| tag.trim().trim_start_matches('#').to_lowercase())
        .collect();
    for raw in tags.iter() {
        let tag = raw.trim().trim_start_matches('#').trim();
        if !tag.is_empty()
            && !recent.contains(&tag.to_lowercase())
            && !result
                .iter()
                .any(|t| t.to_lowercase() == tag.to_lowercase())
            && !Zodiac::ALL.iter().any(|z| z.name() == tag)
        {
            result.push(tag.to_owned());
        }
    }
    *tags = result;
}

pub async fn today(app: &tauri::AppHandle, history: &[VideoJob]) -> Idea {
    let state = app.state::<AppState>();
    let city = state.storage.settings().weather_city;
    let city = if city.trim().is_empty() {
        weather::DEFAULT_CITY
    } else {
        city.trim()
    };
    let done: Vec<_> = history.iter().filter(|j| j.status == "ready").collect();
    let n = done.len();
    let sign = next_sign(&done);
    let limit = Duration::from_secs(4);
    let (w, h) = tokio::join!(
        timeout(limit, weather::report(city)),
        timeout(limit, crate::horoscope::daily(sign))
    );
    let mut notes = vec![];
    let mut offset = 0;
    if let Ok(Ok(r)) = w {
        let sky = match r.now.code {
            0 | 1 => "晴天",
            2 => "多云",
            3 => "阴天",
            45 | 48 => "雾天",
            71..=77 | 85 | 86 => "雪天",
            51..=67 | 80..=82 => "雨天",
            95..=99 => "雷雨",
            _ => "今日",
        };
        notes.push(format!("{sky} {:.0}℃", r.now.temperature));
        offset = r.now.code as usize;
    }
    let mut astro = sign.name().to_string();
    if let Ok(Ok(report)) = h {
        if let Some(color) = report.lucky_color {
            astro.push_str(&format!(" · 幸运色{color}"));
            offset += color.bytes().map(usize::from).sum::<usize>();
        }
        if !report.short_comment.trim().is_empty() {
            astro.push_str(&format!(" · {}", report.short_comment));
        }
    }
    notes.push(astro);
    let &(hook, angle) = (0..ANGLES.len())
        .map(|i| &ANGLES[(n + offset + i) % ANGLES.len()])
        .min_by_key(|(key, _)| {
            done.iter()
                .take(7)
                .filter(|j| j.description.starts_with(&format!("{key}｜")) || j.tags.iter().any(|tag| tag == *key))
                .count()
        })
        .unwrap();
    Idea {
        hook,
        angle,
        note: notes.join(" · "),
        sign,
    }
}

#[test]
fn rotates_signs_and_filters_recent_tags() {
    let mut history = Vec::new();
    for sign in Zodiac::ALL {
        assert_eq!(next_sign(&history.iter().collect::<Vec<_>>()), sign);
        let mut job = VideoJob::new(None);
        job.status = "ready".into();
        job.description = format!("追光｜晴天 · {}", sign.name());
        job.tags = vec!["旅行".into()];
        history.insert(0, job);
    }
    assert_eq!(
        next_sign(&history.iter().collect::<Vec<_>>()),
        Zodiac::Aries
    );
    let mut tags = vec!["#旅行".into(), "海边".into(), "#海边".into()];
    vary_tags(&mut tags, Zodiac::Aries, "拾色", &history);
    assert_eq!(tags, [Zodiac::Aries.name(), "拾色", "海边"]);
}
