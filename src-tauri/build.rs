// 应用自己的 ACL 清单。
//
// 为什么需要这个：`#[tauri::command]` 注册的命令默认放行，但那**只对
// 本地页面成立**。Tauri 源码 `webview/mod.rs` 里写得很明确——
//
//   // Check ACL on plugin commands, when the app defined its ACL manifest,
//   // or when the request comes from a non-local (remote) origin. This
//   // ensures remote content can never reach custom commands unless an
//   // explicit `remote` capability has been configured for them.
//
// 代价是：一旦这里配了 app_manifest，`has_app_acl_manifest()` 就恒为真，
// 于是**每一个**应用命令都得在 `permissions/app.toml` 里显式声明，
// 少一条界面上就是「xxx not allowed. Command not found」（price_overview
// 之前就是这么被拒的）。所以这里必须是全量名单。
//
// 顺带把权限面收窄了：抓价窗改成「Rust 用 eval 主动去取、结果写进
// document.title」，页面不再 invoke 任何命令，所以
// capabilities/xianyu.json 和 allow-xianyu-report 都撤掉了——
// 远程页面现在一条应用命令都碰不到。
//
// 加了新命令记得 build.rs 和 permissions/app.toml 两边都补；
// 构建前会对照 src/lib.rs 的 generate_handler! 检查，漏项直接失败。
//
fn main() {
    // Fail before packaging if a registered command is missing from either ACL list.
    println!("cargo:rerun-if-changed=src/lib.rs");
    println!("cargo:rerun-if-changed=permissions/app.toml");
    let source = std::fs::read_to_string("src/lib.rs").expect("读取命令注册表失败");
    let permissions = std::fs::read_to_string("permissions/app.toml").expect("读取权限清单失败");
    let registered = source
        .split("generate_handler![")
        .nth(1)
        .and_then(|s| s.split("])").next())
        .expect("找不到命令注册表");
    for entry in registered
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let name = entry.rsplit("::").next().unwrap();
        let quoted = format!("\"{name}\"");
        assert!(
            include_str!("build.rs").contains(&quoted),
            "命令 {name} 缺少构建清单声明"
        );
        assert!(
            permissions.contains(&quoted),
            "命令 {name} 缺少主窗口权限声明"
        );
    }
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "ping",
            "cocktail_social_search",
            "bilibili_data",
            "bilibili_cookie",
            "macro_finance_status",
            "macro_finance_configure",
            "macro_finance_sync",
            "macro_finance_summarize",
            "music_search",
            "music_download",
            "music_catalog_search",
            "music_archive_download",
            "music_generate",
            "video_studio_preview_topic",
            "video_studio_status",
            "video_studio_configure",
            "video_studio_thumbnail",
            "video_studio_quark",
            "video_studio_catalog",
            "video_studio_scan",
            "video_studio_generate",
            "video_studio_revise",
            "video_studio_regenerate_copy",
            "video_studio_stock_search",
            "video_studio_stock_download",
            "video_studio_h3",
            "video_studio_delete_records",
            "video_studio_authorize_mail",
            "video_studio_send_mail",
            "video_studio_retry_mail",
            "video_studio_review_text",
            "video_studio_mark_published",
            "video_studio_open_output",
            "video_studio_upload_douyin",
            "video_studio_upload_xiaohongshu",
            "video_studio_xhs_login",
            "video_studio_xhs_auth_check",
            "video_studio_douyin_login",
            "video_studio_douyin_auth_check",
            "video_studio_publisher_setup",
            "robot_feed",
            "robot_collection",
            "robot_sources",
            "research_report_feed",
            "nba_scoreboard",
            "nba_summary",
            "nba_feed",
            "tracker_bootstrap",
            "tracker_report",
            "tracker_night_quotes",
            "tracker_mutate",
            "housing_bootstrap",
            "housing_report",
            "housing_communities",
            "housing_watch",
            "housing_remove",
            "housing_observe",
            "housing_source_open",
            "housing_source_read",
            "file_search_status",
            "file_search_index",
            "file_search_query",
            "file_search_reveal",
            "archify_template",
            "strategy_snapshot",
            "value_research_status",
            "value_research_run",
            "strategy_review",
            "stock_swing_review",
            "index_rule_backtest",
            "ledger_status",
            "ledger_connect",
            "ledger_disconnect",
            "ledger_accounts",
            "ledger_stock_positions",
            "ledger_stock_transactions",
            "zettaranc_analyze",
            "zettaranc_screen",
            "zettaranc_knowledge",
            "zettaranc_selection_knowledge",
            "prepare_archify_generation",
            "render_archify",
            "export_archify",
            "export_archify_to_category",
            "open_archify_category_folder",
            "get_storage_info",
            "open_storage_folder",
            "change_storage_location",
            "import_notes_to_library",
            "show_trending_source",
            "get_settings",
            "update_settings",
            "list_categories",
            "list_category_html_files",
            "read_category_html_file",
            "create_category",
            "update_category",
            "delete_category",
            "list_notes",
            "get_note",
            "create_note",
            "update_note",
            "delete_note",
            "list_agents",
            "local_model_overview",
            "local_model_start",
            "local_model_stop",
            "create_agent",
            "update_agent",
            "delete_agent",
            "run_agent",
            "cancel_agent_run",
            "list_agent_runs",
            "list_note_runs",
            "list_stock_runs",
            "list_stock_account_runs",
            "list_stock_plan_runs",
            "get_note_agent_session",
            "get_stock_agent_session",
            "get_stock_account_agent_session",
            "get_note_file_path",
            "open_note_native",
            "list_library_runs",
            "get_library_agent_session",
            "get_library_dir",
            "list_library_categories",
            "create_library_category",
            "update_library_category",
            "set_library_category_agent",
            "delete_library_category",
            "list_library_files",
            "import_library_files",
            "delete_library_file",
            "detach_library_file",
            "read_library_text",
            "library_category_path",
            "open_library_folder",
            "available_indices",
            "market_indices",
            "stock_quotes",
            "stock_quote",
            "search_stocks",
            "stock_kline",
            "stock_trends",
            "market_rankings",
            "market_overview",
            "sector_stock_candidates",
            "stock_fund_flow",
            "stock_financial_reports",
            "get_watchlist",
            "save_watchlist",
            "seed_watchlist",
            "weather_report",
            "daily_travel",
            "search_cities",
            "horoscope_today",
            "trending_sources",
            "trending_kinds",
            "trending_boards",
            "trending_board",
            "open_reader",
            "list_price_targets",
            "add_price_target",
            "remove_price_target",
            "list_price_samples",
            "price_trend",
            "price_overview",
            "fetch_xianyu_price",
            "fetch_public_price",
            "show_xianyu_window",
        ]),
    ))
    .expect("构建 Tauri 应用 ACL 清单失败");
}
