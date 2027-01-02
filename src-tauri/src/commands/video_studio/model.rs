use chrono::{Local, NaiveDate, NaiveTime};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoConfig {
    pub auto_bgm: bool,
    pub edit_style: EditStyle,
    pub edit_mode: EditMode,
    pub natural_audio: bool,
    pub color_match: bool,
    pub catalog: std::collections::HashMap<String,CatalogEntry>,
    pub quark_share: String,
    pub source_dir: String,
    pub ffmpeg_path: String,
    pub vision_agent_id: Option<String>,
    pub mail_enabled: bool,
    pub mail_address: String,
    pub auto_daily: bool,
    pub auto_select_assets: bool,
    pub own_footage_only: bool,
    pub auto_manage_assets: bool,
    pub asset_pool_target: u32,
    pub publish_times: Vec<String>,
    pub topic: String,
    pub duration_seconds: u32,
    pub music_file: Option<String>,
    pub bgm_asset_id: Option<String>,
    pub douyin_cli_path: String,
    pub douyin_cli_args: String,
    pub douyin_bgm: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditMode {
    Quick,
    #[default]
    Fine,
    Director,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EditStyle {
    #[default]
    Balanced,
    Sunset,
    Moments,
    Vista,
}

impl EditStyle {
    pub fn montage(self) -> bool {
        matches!(self, Self::Vista | Self::Moments)
    }

    pub fn direction(self) -> &'static str {
        match self {
            Self::Balanced => "动静交替，结尾留白",
            Self::Sunset => "日落散步：优先保留一次完整运镜，前景揭示远景后停留，不虚构画面",
            Self::Moments => "日常切片：首镜看清动作起势与落点，随后短镜交替细节和环境。用相近色块承接动静变化，关注飞鸟、列车等主体的出入画方向，末镜优先回应开场动作。仅依据可见素材",
            Self::Vista => "辽阔风景：相邻镜头保留一个视觉元素并换主体，例如云海接天空中的飞行物，再由倒影转到街景。优先匹配地平线高度和运动方向，中段短镜成组，尾段留给稳定远景。仅依据可见素材",
        }
    }
}

impl Default for VideoConfig {
    fn default() -> Self {
        Self {
            auto_bgm: true,
            edit_style: EditStyle::Balanced,
            edit_mode: EditMode::Fine,
            natural_audio: false,
            color_match: true,
            catalog: Default::default(),
            quark_share: String::new(),
            source_dir: String::new(),
            ffmpeg_path: String::new(),
            vision_agent_id: None,
            mail_enabled: false,
            mail_address: String::new(),
            auto_daily: false,
            auto_select_assets: true,
            own_footage_only: false,
            auto_manage_assets: false,
            asset_pool_target: 500,
            publish_times: vec!["10:00".into(), "18:00".into()],
            topic: "治愈系旅行、天空与沿途人文".into(),
            duration_seconds: 28,
            music_file: None,
            bgm_asset_id: None,
            douyin_cli_path: String::new(),
            douyin_cli_args: String::new(),
            douyin_bgm: String::new(),
        }
    }
}

impl VideoConfig {
    pub fn normalized(mut self) -> Self {
        self.mail_address = self.mail_address.trim().to_lowercase();
        self.source_dir = self.source_dir.trim().into();
        self.ffmpeg_path = self.ffmpeg_path.trim().into();
        self.douyin_cli_path = self.douyin_cli_path.trim().into();
        self.douyin_cli_args = self.douyin_cli_args.trim().into();
        self.douyin_bgm = self.douyin_bgm.trim().chars().take(60).collect();
        self.bgm_asset_id = self.bgm_asset_id.take().and_then(|id| {
            let id = id.trim().to_string();
            (!id.is_empty()).then_some(id)
        });

        self.topic = self.topic.trim().chars().take(120).collect();
        if self.topic.is_empty() {
            self.topic = Self::default().topic;
        }

        self.duration_seconds = self.duration_seconds.clamp(7, 60);
        self.asset_pool_target = self.asset_pool_target.clamp(50, 500);
        let mut times: Vec<String> = self
            .publish_times
            .into_iter()
            .filter_map(|value| parse_time(&value).map(|_| value))
            .collect();
        times.sort();
        times.dedup();
        if times.len() != 2 {
            times = Self::default().publish_times;
        }
        self.publish_times = times;
        self
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
    Video,
    Image,
    Audio,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoAsset {
    pub id: String,
    pub path: String,
    pub name: String,
    pub kind: AssetKind,
    pub size: u64,
    pub modified: String,
    pub duration: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub has_audio: bool,
    pub media_attached: bool,
    pub digest: Option<String>,
    pub duplicate_of: Option<String>,
    pub source: String,
    pub source_url: Option<String>,
    pub license: Option<String>,
    pub attribution: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoClip {
    pub still_at: Option<f64>,
    pub focus_x: Option<f64>,
    pub asset_id: String,
    pub start_seconds: f64,
    pub end_seconds: f64,
    pub caption: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VideoPlan {
    pub edit_style: EditStyle,
    pub series_topic: Option<String>,
    pub visual_review: Option<String>,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub clips: Vec<VideoClip>,
    pub bgm_asset_id: Option<String>,
    pub bgm_start_seconds: f64,
    pub platform_bgm: Option<String>,
    pub bgm_reason: String,
    pub search_queries: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProducedClip {
    #[serde(skip)]
    pub original_audio: Option<(String, f64)>,
    pub asset_id: String,
    pub path: String,
    pub kind: AssetKind,
    pub duration: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoJob {
    pub id: String,
    pub slot_key: Option<String>,
    pub mail_to: Option<String>,
    pub mail_state: Option<String>,
    pub mail_note: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub status: String,
    pub title: String,
    pub description: String,
    pub tags: Vec<String>,
    pub output_path: Option<String>,
    pub cover_path: Option<String>,
    pub project_path: Option<String>,
    #[serde(default)]
    pub produced_clips: Vec<ProducedClip>,
    #[serde(default)]
    pub recycled_asset_ids: Vec<String>,
    #[serde(default)]
    pub h3_sources: std::collections::HashMap<String, String>,
    pub error: Option<String>,
    pub plan: Option<VideoPlan>,
    pub publish_status: String,
    pub publish_message: Option<String>,
    pub published_at: Option<String>,
}

impl VideoJob {
    pub fn new(slot_key: Option<String>) -> Self {
        let now = Local::now().to_rfc3339();
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            slot_key,
            mail_to: None,
            mail_state: None,
            mail_note: None,
            created_at: now.clone(),
            updated_at: now,
            status: "queued".into(),
            title: "等待本地分析".into(),
            description: String::new(),
            tags: Vec::new(),
            output_path: None,
            cover_path: None,
            project_path: None,
            produced_clips: Vec::new(),
            recycled_asset_ids: Vec::new(),
            h3_sources: Default::default(),
            error: None,
            plan: None,
            publish_status: "not_ready".into(),
            publish_message: None,
            published_at: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoSnapshot {
    pub config: VideoConfig,
    pub assets: Vec<VideoAsset>,
    pub jobs: Vec<VideoJob>,
    pub running: bool,
    pub mail_authorized: bool,

    pub sync_status: String,
    pub ffmpeg_ready: bool,
    pub ffmpeg_version: Option<String>,
    pub reference_name: String,
    pub reference_url: String,
    pub reference_status: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GenerateInput {
    /// A one-off local study. Never persisted to the daily schedule.
    pub trial_style: Option<EditStyle>,
    pub parts: Option<usize>,
    pub place: Option<String>,
    pub topic: Option<String>,
    pub asset_ids: Vec<String>,
}

impl Default for GenerateInput {
    fn default() -> Self {
        Self {
            trial_style: None,
            parts: None,
            place: None,
            topic: None,
            asset_ids: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockAsset {
    pub page_id: u64,
    pub title: String,
    pub kind: AssetKind,
    pub mime: String,
    pub size: u64,
    pub url: String,
    pub thumbnail: String,
    pub page_url: String,
    pub license: String,
    pub attribution: String,
}

pub fn parse_time(value: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(value, "%H:%M").ok()
}

pub fn slot_key(date: NaiveDate, time: &str) -> String {
    format!("{} {time}", date.format("%Y-%m-%d"))
}

pub fn due_slots(
    config: &VideoConfig,
    jobs: &[VideoJob],
    date: NaiveDate,
    now: NaiveTime,
) -> Vec<String> {
    if !config.auto_daily {
        return Vec::new();
    }
    config
        .publish_times
        .iter()
        .filter(|time| parse_time(time).is_some_and(|value| value <= now))
        .map(|time| slot_key(date, time))
        .filter(|key| !jobs.iter().any(|job| job.slot_key.as_ref() == Some(key)))
        .collect()
}


#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VisualCue {
    pub modified: String,
    pub at: f64,
    pub label: String,
    #[serde(default)]
    pub action: bool,
    /// Horizontal centre of the portrait crop in source coordinates.
    #[serde(default, rename = "focusX", skip_serializing_if = "Option::is_none")]
    pub focus_x: Option<f64>,
}

#[derive(Clone,Debug,Default,serde::Serialize,serde::Deserialize)]
#[serde(default)]
pub struct CatalogEntry{
    pub alias:String,
    pub group:String,
    pub removed:bool,
    pub filmed: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cue: Option<VisualCue>,
}
