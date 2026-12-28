//! 本地模型（Strata）面板的命令：看装了什么、启动、停止。

use tauri::State;

use crate::local_model::{self, LocalModelOverview, LocalProfileInfo};
use crate::AppState;

/// 装了哪些模型、保存了哪些配置、哪个正在服务。
#[tauri::command]
pub async fn local_model_overview(
    _state: State<'_, AppState>,
) -> Result<LocalModelOverview, String> {
    Ok(local_model::overview().await)
}

/// 拉起一个配置并等它就绪；`wait_seconds` 是给 Strata 的就绪等待上限。
#[tauri::command]
pub async fn local_model_start(
    _state: State<'_, AppState>,
    profile: String,
    wait_seconds: Option<u64>,
) -> Result<LocalProfileInfo, String> {
    local_model::start_profile(&profile, wait_seconds.unwrap_or(600)).await
}

/// 停掉一个配置（会先把在跑的推理排空）。
#[tauri::command]
pub async fn local_model_stop(
    _state: State<'_, AppState>,
    profile: String,
) -> Result<LocalProfileInfo, String> {
    local_model::stop_profile(&profile).await
}
