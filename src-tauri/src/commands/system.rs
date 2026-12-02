use serde::Serialize;
use std::sync::{Arc, Mutex};
use sysinfo::{MINIMUM_CPU_UPDATE_INTERVAL, System};

// Real telemetry for the System Monitor widget ("never fake system state").
// CPU usage is a delta between refreshes, so one System instance lives in the
// managed state and every poll measures against the previous one.

/// One snapshot, as percentages. `gpu` stays null: sysinfo has no cross-platform
/// GPU utilisation, and the widget would rather omit the meter than invent one.
#[derive(Debug, Serialize)]
pub struct SystemDiagnostics {
    pub cpu: f64,
    pub mem: f64,
    pub gpu: Option<f64>,
}

/// Long-lived sysinfo handle shared by every poll, managed by Tauri. Clones are
/// cheap handles on the same `System`, which lets the async command move the
/// work onto a blocking thread.
#[derive(Clone, Default)]
pub struct Telemetry(Arc<Mutex<System>>);

/// Read one snapshot out of a refreshable `System`. The CPU reading is a delta:
/// the first refresh has nothing to compare against, so wait one update
/// interval and refresh again before reading.
fn snapshot(system: &mut System) -> SystemDiagnostics {
    system.refresh_cpu_usage();
    std::thread::sleep(MINIMUM_CPU_UPDATE_INTERVAL);
    system.refresh_cpu_usage();
    system.refresh_memory();

    let cpu = (system.global_cpu_usage() as f64).clamp(0.0, 100.0);
    let total = system.total_memory();
    let mem = if total == 0 {
        0.0
    } else {
        (system.used_memory() as f64 / total as f64 * 100.0).clamp(0.0, 100.0)
    };
    SystemDiagnostics { cpu, mem, gpu: None }
}

/// `system_diagnostics` IPC: polled every 2 s by the monitor widget while it is
/// on the desk. The CPU delta needs a short sleep the async runtime must not
/// carry, so the refresh runs on a blocking thread.
#[tauri::command]
pub async fn system_diagnostics(
    state: tauri::State<'_, Telemetry>,
) -> Result<SystemDiagnostics, String> {
    let telemetry = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut system = telemetry
            .0
            .lock()
            .map_err(|_| "telemetry lock poisoned".to_string())?;
        Ok(snapshot(&mut system))
    })
    .await
    .map_err(|e| format!("telemetry task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentages_stay_in_range_and_gpu_stays_honest() {
        let mut system = System::new();
        let first = snapshot(&mut system);
        let second = snapshot(&mut system);
        for reading in [first, second] {
            assert!((0.0..=100.0).contains(&reading.cpu));
            assert!((0.0..=100.0).contains(&reading.mem));
            assert_eq!(reading.gpu, None);
        }
    }
}
