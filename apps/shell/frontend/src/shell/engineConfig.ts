// Where the engine lives — the one place that decides. Everything that talks
// REST or WebSocket to the AI-Core (engineClient, workspace persistence, the
// Settings app) resolves through here, so a changed endpoint is changed
// everywhere or nowhere.
//
// Precedence: the VITE_NEXUS_ENGINE_URL build setting wins (it also configures
// the dev proxy), then the URL saved from the Settings app, then the local
// default. A URL edited in Settings applies on the next reload: clients capture
// their base once, and the row says so.

export const DEFAULT_ENGINE_URL = 'http://127.0.0.1:8000'

const STORAGE_KEY = 'nexus.engine-url'

const trim = (url: string) => url.trim().replace(/\/+$/, '')

function saved(): string | null {
  try {
    const url = localStorage.getItem(STORAGE_KEY)
    return url ? trim(url) : null
  } catch {
    return null // storage unavailable: env or default carries on
  }
}

/** The engine base URL (no trailing slash) this shell should talk to. */
export function engineBaseUrl(): string {
  const env = import.meta.env.VITE_NEXUS_ENGINE_URL
  if (env) return trim(env)
  return saved() ?? DEFAULT_ENGINE_URL
}

/** The URL to show in a Settings field: the build setting, or what was saved. */
export function displayedEngineUrl(): string {
  return import.meta.env.VITE_NEXUS_ENGINE_URL ?? saved() ?? DEFAULT_ENGINE_URL
}

/** Save a new endpoint ('' or whitespace restores the default). */
export function setEngineUrl(url: string): void {
  try {
    const next = trim(url)
    if (!next || next === DEFAULT_ENGINE_URL) localStorage.removeItem(STORAGE_KEY)
    else localStorage.setItem(STORAGE_KEY, next)
  } catch {
    /* storage unavailable; the choice lasts for this visit only */
  }
}
