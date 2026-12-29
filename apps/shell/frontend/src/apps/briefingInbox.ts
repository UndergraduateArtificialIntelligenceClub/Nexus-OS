import { useSyncExternalStore } from 'react'
import type { DesktopCommands } from '@/ui'
import type { BriefingWidgetPayload, WeatherWidgetPayload } from '@/types/agentEvents'

export type BriefingInboxPayload = WeatherWidgetPayload | BriefingWidgetPayload

interface BriefingInboxState {
  weather: WeatherWidgetPayload | null
  briefing: BriefingWidgetPayload | null
}

export const BRIEFING_INBOX_KEY = 'nexus-briefing-v1'

const listeners = new Set<() => void>()
let cachedRaw: string | null | undefined
let cachedState: BriefingInboxState = { weather: null, briefing: null }

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

export function loadBriefingInbox(): BriefingInboxState {
  try {
    const raw = localStorage.getItem(BRIEFING_INBOX_KEY)
    if (raw === cachedRaw) return cachedState
    cachedRaw = raw
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (!isObject(parsed)) {
      cachedState = { weather: null, briefing: null }
      return cachedState
    }
    const weather = isObject(parsed.weather) && parsed.weather.kind === 'weather'
      ? (parsed.weather as WeatherWidgetPayload)
      : null
    const briefing = isObject(parsed.briefing) && parsed.briefing.kind === 'briefing'
      ? (parsed.briefing as BriefingWidgetPayload)
      : null
    cachedState = { weather, briefing }
    return cachedState
  } catch {
    return { weather: null, briefing: null }
  }
}

export function saveBriefingPayload(payload: BriefingInboxPayload): BriefingInboxState {
  const prev = loadBriefingInbox()
  const next: BriefingInboxState =
    payload.kind === 'briefing'
      ? {
          briefing: payload,
          weather: payload.weather.available
            ? {
                kind: 'weather',
                location: payload.weather.location ?? payload.location,
                temperature: payload.weather.temperature ?? '--',
                feels_like: payload.weather.feels_like,
                condition: payload.weather.condition ?? 'Unknown',
                humidity: payload.weather.humidity ?? '--',
                wind: payload.weather.wind,
                source: 'wttr.in',
              }
            : prev.weather,
        }
      : { ...prev, weather: payload }

  try {
    const serialized = JSON.stringify(next)
    localStorage.setItem(BRIEFING_INBOX_KEY, serialized)
    cachedRaw = serialized
  } catch {
    /* ignore storage quota errors */
  }
  cachedState = next
  for (const listener of listeners) listener()
  return next
}

export function presentBriefing(payload: BriefingInboxPayload, desktop: Pick<DesktopCommands, 'open'>): string {
  saveBriefingPayload(payload)
  return desktop.open('briefing')
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBriefingInbox(): BriefingInboxState {
  return useSyncExternalStore(subscribe, loadBriefingInbox, loadBriefingInbox)
}
