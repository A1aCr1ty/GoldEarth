use super::{plans, save_cache, Destination, CATALOG};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

// 2026 国庆，按三份报告列出的顺序累计积分。
// https://www.traveldaily.cn/article/190800/
// https://www.ctdsb.net/c1722_202610/2873471.html
// https://hot.dzwww.com/w_15MNa
const LISTS: [[&str; 10]; 3] = [
    [
        "河头老街",
        "沙坡头",
        "葛仙村",
        "琅琊古城",
        "万岁山武侠城",
        "拙政园",
        "婺源篁岭",
        "九寨沟",
        "黄山",
        "泰山",
    ],
    [
        "南京", "成都", "西安", "北京", "重庆", "洛阳", "武汉", "广州", "长沙", "上海",
    ],
    [
        "上海", "北京", "杭州", "成都", "广州", "深圳", "南京", "重庆", "武汉", "西安",
    ],
];

#[derive(Default, Serialize, Deserialize)]
struct History {
    date: String,
    recent: Vec<String>,
}

impl History {
    fn choose(&self, date: &str, next: bool) -> Destination {
        if !next && self.date == date {
            if let Some(place) = CATALOG.iter().find(|d| self.recent.last() == Some(&d.id)) {
                return place.clone();
            }
        }
        let last = CATALOG.iter().find(|d| self.recent.last() == Some(&d.id));
        CATALOG
            .iter()
            .min_by_key(|d| {
                let score: usize = LISTS
                    .iter()
                    .filter_map(|list| list.iter().position(|&name| name == d.name).map(|i| 10 - i))
                    .sum();
                let same_region = last.is_some_and(|prev| prev.region == d.region);
                let scenic = |place: &Destination| {
                    LISTS[2].contains(&place.name.as_str())
                        || matches!(place.name.as_str(), "乌镇" | "平潭")
                };
                let same_kind = last.is_some_and(|prev| scenic(prev) == scenic(d));
                (
                    self.recent.contains(&d.id),
                    same_region,
                    same_kind,
                    std::cmp::Reverse(score),
                )
            })
            .unwrap()
            .clone()
    }

    fn record(&mut self, date: &str, place: &Destination) {
        self.date = date.into();
        self.recent.retain(|id| id != &place.id);
        self.recent.push(place.id.clone());
        if self.recent.len() >= CATALOG.len() {
            self.recent.remove(0);
        }
    }
}

pub(super) fn select(
    cache: &Path,
    date: &str,
    days: usize,
    next: bool,
) -> Result<Destination, String> {
    let path = cache.with_file_name("travel-history.json");
    let mut history: History = fs::read(&path)
        .ok()
        .and_then(|data| serde_json::from_slice(&data).ok())
        .unwrap_or_default();
    let place = plans::for_days(history.choose(date, next), days)?;
    if history.date != date || history.recent.last() != Some(&place.id) {
        history.record(date, &place);
        save_cache(&path, &history).map_err(|e| format!("无法保存旅行记录：{e}"))?;
    }
    Ok(place)
}

#[test]
fn ranked_rotation_survives_refresh_and_day_changes() {
    let mut history = History::default();
    assert_eq!(history.choose("a", false).name, "成都");
    for i in 0..CATALOG.len() * 3 {
        let date = (i / 2).to_string();
        let place = history.choose(&date, i % 2 == 1);
        assert!(!history.recent.contains(&place.id));
        history.record(&date, &place);
        assert_eq!(history.choose(&date, false).id, place.id);
    }
}
