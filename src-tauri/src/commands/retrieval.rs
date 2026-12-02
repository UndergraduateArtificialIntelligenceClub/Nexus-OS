use serde_json::Value;
use std::sync::Mutex;
use std::time::Duration;

/// Holds the active loopback bearer token shared with the local engine.
/// Populated from `NEXUS_API_TOKEN`, `.env`, the sidecar's session token, or
/// Settings updates via `set_retrieval_token`.
#[derive(Default)]
pub struct RetrievalToken(Mutex<Option<String>>);

impl RetrievalToken {
    pub fn set(&self, token: Option<String>) {
        if let Ok(mut guard) = self.0.lock() {
            *guard = token.filter(|t| !t.trim().is_empty());
        }
    }

    pub fn get(&self) -> Option<String> {
        if let Ok(guard) = self.0.lock() {
            if let Some(token) = guard.as_ref().filter(|t| !t.trim().is_empty()) {
                return Some(token.clone());
            }
        }
        std::env::var("NEXUS_API_TOKEN")
            .ok()
            .filter(|t| !t.trim().is_empty())
    }
}

#[tauri::command]
pub fn set_retrieval_token(
    token: String,
    state: tauri::State<'_, RetrievalToken>,
) -> Result<(), String> {
    state.set(Some(token));
    Ok(())
}

// Keep the retrieval bearer in the native process. Both destinations are fixed
// loopback routes, and redirects must never forward the credential elsewhere.
#[tauri::command]
pub async fn web_retrieval(
    route: String,
    body: Value,
    state: tauri::State<'_, RetrievalToken>,
) -> Result<Value, String> {
    if !matches!(route.as_str(), "/api/v1/web/search" | "/api/v1/web/browse") {
        return Err("Unknown retrieval route".into());
    }
    let token = state
        .get()
        .ok_or_else(|| "Configure NEXUS_API_TOKEN for the shell and engine".to_string())?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(format!("http://127.0.0.1:8000{route}"))
        .bearer_auth(token)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send()
        .await
        .map_err(|e| e.to_string())?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let payload: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if status.is_success() {
        Ok(payload)
    } else {
        Err(payload
            .pointer("/error/message")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .unwrap_or_else(|| format!("Retrieval failed ({status})")))
    }
}
