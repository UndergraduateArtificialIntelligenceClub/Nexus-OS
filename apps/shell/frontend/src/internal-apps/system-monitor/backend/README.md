# System Monitor Backend

## Purpose

Real OS telemetry for the monitor widget, delivered over Tauri IPC.

## Surface

- **Command:** `system_diagnostics` (`src-tauri/src/commands/system.rs`)
- **Returns:** `{ cpu: f64, mem: f64, gpu: Option<f64> }` — percentages; `gpu` is
  always `null` today (sysinfo exposes no cross-platform GPU utilisation).
- **Implementation:** the `sysinfo` crate. One `System` lives in Tauri managed
  state; CPU is a delta between refreshes, so the command sleeps one
  `MINIMUM_CPU_UPDATE_INTERVAL` on a blocking thread before reading.

## Contract with the widget

`useReadings()` (`frontend/src/App.tsx`) polls the command every 2 seconds while
the widget is on the desk (`mode !== 'minimized'`), and shows the honest empty
state when no source exists (browser dev) or a read fails.
