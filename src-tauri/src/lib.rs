mod agents;
mod commands;
mod db;
mod horoscope;
mod housing;
mod local_model;
mod market;
mod public_prices;
mod trackers;
mod travel;
mod trending;
mod weather;
mod xianyu_webview;

use parking_lot::Mutex;
use std::sync::Arc;
use tauri::Manager;

pub struct AppState {
    pub storage: Arc<db::Storage>,
    pub runs: Arc<Mutex<agents::RunRegistry>>,
    /// 闲鱼抓价：建隐藏 webview 的命令在等它，页面回调在叫醒它
    pub xianyu: Arc<xianyu_webview::XianyuWait>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("video", commands::video_studio::media::handle)
        .setup(|app| {
            let storage = db::Storage::new(app.handle())?;
            storage.init()?;
            let state = AppState {
                storage: Arc::new(storage),
                runs: Arc::new(Mutex::new(agents::RunRegistry::default())),
                xianyu: Arc::new(xianyu_webview::XianyuWait::default()),
            };
            app.manage(state);
            commands::macro_finance::start_scheduler(app.handle().clone());
            commands::research_reports::start_scheduler(app.handle().clone());
            commands::video_studio::start_scheduler(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::ping,
            commands::bilibili::bilibili_data,
            commands::bilibili::bilibili_cookie,
            commands::macro_finance::macro_finance_status,
            commands::macro_finance::macro_finance_configure,
            commands::macro_finance::macro_finance_sync,
            commands::macro_finance::macro_finance_summarize,
            commands::cocktails::cocktail_social_search,
            commands::music::music_search,
            commands::music::music_download,
            commands::music_catalog::music_catalog_search,
            commands::music_catalog::music_archive_download,
            commands::music_creation::music_generate,
            commands::video_studio::video_studio_preview_topic,
            commands::video_studio::video_studio_status,
            commands::video_studio::video_studio_configure,
            commands::video_studio::video_studio_thumbnail,
            commands::video_studio::video_studio_quark,
            commands::video_studio::video_studio_catalog,
            commands::video_studio::video_studio_scan,
            commands::video_studio::video_studio_generate,
            commands::video_studio::video_studio_revise,
            commands::video_studio::video_studio_regenerate_copy,
            commands::video_studio::video_studio_stock_search,
            commands::video_studio::video_studio_stock_download,
            commands::video_studio::video_studio_h3,
            commands::video_studio::video_studio_delete_records,
            commands::video_studio::delivery::video_studio_authorize_mail,
            commands::video_studio::delivery::video_studio_send_mail,
            commands::video_studio::delivery::video_studio_retry_mail,
            commands::video_studio::video_studio_review_text,
            commands::video_studio::video_studio_mark_published,
            commands::video_studio::video_studio_open_output,
            commands::video_studio::video_studio_upload_douyin,
            commands::video_studio::video_studio_upload_xiaohongshu,
            commands::video_studio::video_studio_xhs_login,
            commands::video_studio::video_studio_xhs_auth_check,
            commands::video_studio::video_studio_douyin_login,
            commands::video_studio::video_studio_douyin_auth_check,
            commands::video_studio::video_studio_publisher_setup,
            commands::robotics::robot_feed,
            commands::robotics::robot_collection,
            commands::robotics::robot_sources,
            commands::research_reports::research_report_feed,
            commands::nba::nba_scoreboard,
            commands::nba::nba_summary,
            commands::nba_feed::nba_feed,
            commands::trackers::tracker_bootstrap,
            commands::trackers::tracker_report,
            commands::trackers::tracker_night_quotes,
            commands::trackers::tracker_mutate,
            commands::housing::housing_bootstrap,
            commands::housing::housing_report,
            commands::housing::housing_communities,
            commands::housing::housing_watch,
            commands::housing::housing_remove,
            commands::housing::housing_observe,
            commands::housing::housing_source_open,
            commands::housing::housing_source_read,
            commands::file_search::file_search_status,
            commands::file_search::file_search_index,
            commands::file_search::file_search_query,
            commands::file_search::file_search_reveal,
            commands::archify::archify_template,
            commands::strategy::strategy_snapshot,
            commands::value_research::value_research_status,
            commands::value_research::value_research_run,
            commands::strategy::strategy_review,
            commands::strategy::stock_swing_review,
            commands::strategy::index_rule_backtest,
            commands::ledger::ledger_status,
            commands::ledger::ledger_connect,
            commands::ledger::ledger_disconnect,
            commands::ledger::ledger_accounts,
            commands::ledger::ledger_stock_positions,
            commands::ledger::ledger_stock_transactions,
            commands::zettaranc::zettaranc_analyze,
            commands::zettaranc::zettaranc_screen,
            commands::zettaranc::zettaranc_knowledge,
            commands::zettaranc::zettaranc_selection_knowledge,
            commands::archify::prepare_archify_generation,
            commands::archify::render_archify,
            commands::archify::export_archify,
            commands::archify::export_archify_to_category,
            commands::archify::open_archify_category_folder,
            commands::get_storage_info,
            commands::open_storage_folder,
            commands::get_settings,
            commands::update_settings,
            commands::change_storage_location,
            commands::categories::list_categories,
            commands::categories::list_category_html_files,
            commands::categories::read_category_html_file,
            commands::categories::create_category,
            commands::categories::update_category,
            commands::categories::delete_category,
            commands::notes::list_notes,
            commands::notes::get_note,
            commands::notes::create_note,
            commands::notes::update_note,
            commands::notes::delete_note,
            commands::agents::list_agents,
            commands::local_model::local_model_overview,
            commands::local_model::local_model_start,
            commands::local_model::local_model_stop,
            commands::agents::create_agent,
            commands::agents::update_agent,
            commands::agents::delete_agent,
            commands::agents::run_agent,
            commands::agents::cancel_agent_run,
            commands::agents::list_agent_runs,
            commands::agents::list_note_runs,
            commands::agents::list_stock_runs,
            commands::agents::list_stock_account_runs,
            commands::agents::list_stock_plan_runs,
            commands::agents::get_note_agent_session,
            commands::agents::get_stock_agent_session,
            commands::agents::get_stock_account_agent_session,
            commands::agents::get_note_file_path,
            commands::notes::open_note_native,
            commands::agents::list_library_runs,
            commands::agents::get_library_agent_session,
            commands::agents::get_library_dir,
            commands::library::list_library_categories,
            commands::library::create_library_category,
            commands::library::update_library_category,
            commands::library::set_library_category_agent,
            commands::library::delete_library_category,
            commands::library::list_library_files,
            commands::library::import_library_files,
            commands::library::import_notes_to_library,
            commands::library::delete_library_file,
            commands::library::detach_library_file,
            commands::library::read_library_text,
            commands::library::library_category_path,
            commands::library::open_library_folder,
            commands::market::available_indices,
            commands::market::market_indices,
            commands::market::stock_quotes,
            commands::market::stock_quote,
            commands::market::search_stocks,
            commands::market::stock_kline,
            commands::market::stock_trends,
            commands::market::market_rankings,
            commands::market::market_overview,
            commands::market::sector_stock_candidates,
            commands::market::stock_fund_flow,
            commands::market::stock_financial_reports,
            commands::market::get_watchlist,
            commands::market::save_watchlist,
            commands::market::seed_watchlist,
            commands::weather::weather_report,
            commands::travel::daily_travel,
            commands::weather::search_cities,
            commands::horoscope::horoscope_today,
            commands::trending::trending_sources,
            commands::trending::trending_kinds,
            commands::trending::show_trending_source,
            commands::trending::trending_boards,
            commands::trending::trending_board,
            commands::reader::open_reader,
            commands::prices::list_price_targets,
            commands::prices::add_price_target,
            commands::prices::remove_price_target,
            commands::prices::list_price_samples,
            commands::prices::price_trend,
            commands::prices::price_overview,
            commands::prices::fetch_xianyu_price,
            public_prices::fetch_public_price,
            commands::prices::show_xianyu_window,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
