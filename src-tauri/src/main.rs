#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod sidecar;
mod state;
mod win32;

use state::DesktopStateCache;
use tauri::Manager;

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(DesktopStateCache::default())
        .manage(commands::system::Telemetry::default())
        .manage(commands::retrieval::RetrievalToken::default())
        .manage(sidecar::EngineSidecar::default())
        .invoke_handler(tauri::generate_handler![
            commands::retrieval::web_retrieval,
            commands::retrieval::set_retrieval_token,
            commands::system::system_diagnostics,
            commands::fs_access::grant_folder_access,
            commands::window::ipc_dispatch,
            commands::window::sync_desktop_state,
            commands::window::ipc_respond,
        ])
        .setup(|app| {
            let _ = sidecar::spawn_engine(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            handle.state::<sidecar::EngineSidecar>().kill();
        }
    });
}
