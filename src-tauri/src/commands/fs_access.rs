use tauri::Manager;
use tauri_plugin_fs::FsExt;

// The shared-folder grant. The fs plugin's ACL is static in
// capabilities/default.json ($HOME plus AppData storage); when the user picks
// a shared folder anywhere else through the native dialog, this command adds
// exactly that directory to both the fs scope and asset protocol scope at
// runtime — no wildcard grants, and the pick itself proves user intent.

/// Widen the fs and asset protocol scopes to include the folder the user picked (recursive).
#[tauri::command]
pub fn grant_folder_access(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let target = std::path::Path::new(&path);
    app.fs_scope()
        .allow_directory(target, true)
        .map_err(|e| format!("could not grant access to {path}: {e}"))?;
    app.asset_protocol_scope()
        .allow_directory(target, true)
        .map_err(|e| format!("could not grant media access to {path}: {e}"))
}
