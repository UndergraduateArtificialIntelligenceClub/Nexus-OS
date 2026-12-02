import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'
import type { AppMode, AppProps } from '@/apps/types'
import { sizeDims, type Size } from '@/wm/layout'
import { AsciiMeter, MediaStates } from '@/ui'
import './sysmon.css'

// System monitor. "Never fake system state": readings come from the native
// `system_diagnostics` IPC command (see backend/README.md), polled every two
// seconds while the widget sits on the desk. Without a telemetry source —
// browser dev, or a refused read — the widget says so instead of drawing
// invented meters.

/** One snapshot from the backend, as percentages. `gpu` is null on machines without one. */
export interface Readings {
  cpu: number
  mem: number
  gpu: number | null
}

/** Two seconds: fresh enough to feel live, calm enough to stay cheap. */
export const POLL_MS = 2_000

/** Where readings come from. The desktop app answers through native IPC. */
export type ReadingsFetcher = () => Promise<Readings>

/** The platform fetcher, or null where no telemetry source exists (browser dev). */
export function defaultFetcher(): ReadingsFetcher | null {
  return isTauri() ? () => invoke<Readings>('system_diagnostics') : null
}

/**
 * Live readings, or null while no telemetry source exists. Polls on a fixed
 * cadence while the widget is on the desk; minimized widgets stop polling and
 * repaint fresh numbers when restored.
 */
export function useReadings(mode: AppMode, fetcher: ReadingsFetcher | null): Readings | null {
  const [readings, setReadings] = useState<Readings | null>(null)

  useEffect(() => {
    if (!fetcher || mode === 'minimized') return
    let alive = true
    let timer: number | null = null

    const poll = async () => {
      try {
        const next = await fetcher()
        if (alive) setReadings(next)
      } catch {
        // The backend is gone or refused: show the honest empty state.
        if (alive) setReadings(null)
      }
      if (alive) timer = window.setTimeout(poll, POLL_MS)
    }
    void poll()

    return () => {
      alive = false
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [fetcher, mode])

  return readings
}

export function SystemMonitorApp({ size, mode }: AppProps) {
  // Created once: a fresh closure every render would restart the poll.
  const [fetcher] = useState(defaultFetcher)
  return <SystemMonitorView size={size} mode={mode} readings={useReadings(mode, fetcher)} />
}

/** Pure view: meters for real readings, an honest empty state otherwise. */
export function SystemMonitorView({
  size,
  mode = 'widget',
  readings,
}: {
  size: Size
  mode?: AppMode
  readings: Readings | null
}) {
  const { w, h } = sizeDims(size)
  const isTiny = w === 1 && h === 1 && mode !== 'fullscreen'
  if (!readings) {
    return (
      <MediaStates
        state="empty"
        className="nx-sysmon-empty"
        emptyHint={isTiny ? 'no telemetry yet' : 'no telemetry yet — the system backend is not connected'}
      />
    )
  }

  // Fullscreen gives the meters the whole stage; arbitrary sizes scale the meter width proportionally.
  const width = mode === 'fullscreen' ? 60 : isTiny ? 6 : Math.min(48, w * 11)
  const parts = [`CPU ${readings.cpu}%`, `memory ${readings.mem}%`]
  if (readings.gpu != null) parts.push(`GPU ${readings.gpu}%`)
  return (
    <div className="nx-sysmon" role="group" aria-label={parts.join(', ')} data-mode={mode === 'fullscreen' ? 'full' : undefined}>
      <AsciiMeter label="cpu" value={readings.cpu} width={width} />
      <AsciiMeter label="mem" value={readings.mem} width={width} />
      {readings.gpu != null && <AsciiMeter label="gpu" value={readings.gpu} width={width} />}
    </div>
  )
}
