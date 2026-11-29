use serde_json::Value;
use std::time::Duration;

// Keep the retrieval bearer in the native process. Both destinations are fixed
// loopback routes, and redirects must never forward the credential elsewhere.
#[tauri::command]
pub async fn web_retrieval(route: String, body: Value) -> Result<Value, String> {
    if !matches!(route.as_str(), "/api/v1/web/search" | "/api/v1/web/browse") {
        return Err("Unknown retrieval route".into());
    }
    let token = std::env::var("NEXUS_API_TOKEN")
        .map_err(|_| "Configure NEXUS_API_TOKEN for the shell and engine".to_string())?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client.post(format!("http://127.0.0.1:8000{route}"))
        .bearer_auth(token)
        .header("content-type", "application/json")
        .body(body.to_string())
        .send().await.map_err(|e| e.to_string())?;
    let status = response.status();
    let bytes = response.bytes().await.map_err(|e| e.to_string())?;
    let payload: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    if status.is_success() {
        Ok(payload)
    } else {
        Err(payload.pointer("/error/message").and_then(Value::as_str)
            .map(str::to_owned).unwrap_or_else(|| format!("Retrieval failed ({status})")))
    }
}
