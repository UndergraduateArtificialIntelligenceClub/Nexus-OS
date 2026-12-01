use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

use crate::commands::retrieval::RetrievalToken;

/// Owns the spawned engine child so closing the desktop app stops it cleanly.
#[derive(Default)]
pub struct EngineSidecar(Mutex<Option<Child>>);

impl EngineSidecar {
    pub fn set(&self, child: Child) {
        if let Ok(mut guard) = self.0.lock() {
            *guard = Some(child);
        }
    }

    pub fn kill(&self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

fn read_dotenv_token(repo_root: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(repo_root.join(".env")).ok()?;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        if key.trim() == "NEXUS_API_TOKEN" {
            let unquoted = val.trim().trim_matches('"').trim_matches('\'').trim();
            if !unquoted.is_empty() {
                return Some(unquoted.to_string());
            }
        }
    }
    None
}

fn generate_session_token() -> String {
    let mut parts = [0u64; 4];
    for slot in &mut parts {
        let mut hasher = RandomState::new().build_hasher();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        hasher.write_u128(nanos);
        hasher.write_u32(std::process::id());
        *slot = hasher.finish();
    }
    format!(
        "nexus-{:016x}{:016x}{:016x}{:016x}",
        parts[0], parts[1], parts[2], parts[3]
    )
}

fn resolve_python(repo_root: &Path) -> String {
    if let Ok(py) = std::env::var("NEXUS_PYTHON") {
        if !py.trim().is_empty() {
            return py;
        }
    }
    let venv_candidates = [
        repo_root.join("apps/engine/backend/.venv/Scripts/python.exe"),
        repo_root.join("apps/engine/backend/.venv/bin/python"),
    ];
    for candidate in venv_candidates {
        if candidate.exists() {
            let ok = Command::new(&candidate)
                .args(["-c", "import fastapi, uvicorn, playwright"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
            if ok {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "python".to_string()
}

fn engine_already_listening() -> bool {
    let addr: SocketAddr = ([127, 0, 0, 1], 8000).into();
    TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
}

/// The engine sidecar: spawn the local FastAPI engine next to the shell.
///
/// The repository root is fixed at compile time (`CARGO_MANIFEST_DIR`'s
/// parent), so the spawn works no matter which directory the app was launched
/// from — `cargo run` from `src-tauri/` used to resolve the relative script
/// path against `src-tauri/` and fail. Packaged builds ship the engine
/// separately: a missing script is not a desktop failure, the shell just
/// reports "engine offline".
pub fn spawn_engine(app: &AppHandle) -> Result<(), String> {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .ok_or_else(|| "cannot locate the repository root".to_string())?
        .to_path_buf();

    let token = std::env::var("NEXUS_API_TOKEN")
        .ok()
        .filter(|t| !t.trim().is_empty())
        .or_else(|| read_dotenv_token(&repo_root))
        .unwrap_or_else(generate_session_token);
    app.state::<RetrievalToken>().set(Some(token.clone()));

    if engine_already_listening() {
        return Ok(());
    }

    let engine = repo_root
        .join("apps")
        .join("engine")
        .join("backend")
        .join("main.py");
    if !engine.exists() {
        return Err(format!(
            "engine script not found at {} — start it manually (python apps/engine/backend/main.py)",
            engine.display()
        ));
    }

    let python = resolve_python(&repo_root);
    let child = Command::new(python)
        .arg(&engine)
        .env("NEXUS_API_TOKEN", &token)
        .current_dir(&repo_root)
        .spawn()
        .map_err(|e| format!("could not spawn the engine: {e}"))?;
    app.state::<EngineSidecar>().set(child);
    Ok(())
}
