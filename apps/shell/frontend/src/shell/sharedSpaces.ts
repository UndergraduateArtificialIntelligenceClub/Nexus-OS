import { invoke, isTauri } from '@tauri-apps/api/core'

// User-configured shared folder and additional dedicated spaces. Persists in
// localStorage so Settings and Files stay in sync even when the engine is
// offline, and mirrors the engine's artifact_root / approved_roots when online.

export interface SharedSpacesState {
  sharedFolder: string | null
  spaces: string[]
}

export const SHARED_SPACES_KEY = 'nexus-shared-spaces-v1'

const EMPTY: SharedSpacesState = { sharedFolder: null, spaces: [] }

function normalizePath(raw: string): string {
  return raw.trim().replace(/[\\/]+$/, (m, offset, str) => (offset === 0 || (str.length === 3 && str[1] === ':') ? m : ''))
}

function dedupePaths(items: string[], exclude?: string | null): string[] {
  const seen = new Set<string>()
  if (exclude) seen.add(exclude.toLowerCase())
  const out: string[] = []
  for (const item of items) {
    const clean = normalizePath(item)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

export function loadSharedSpaces(): SharedSpacesState {
  try {
    const raw = localStorage.getItem(SHARED_SPACES_KEY)
    if (!raw) return EMPTY
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return EMPTY
    const record = parsed as Record<string, unknown>
    const sharedFolder =
      typeof record.sharedFolder === 'string' && record.sharedFolder.trim()
        ? normalizePath(record.sharedFolder)
        : null
    const rawSpaces = Array.isArray(record.spaces)
      ? record.spaces.filter((v): v is string => typeof v === 'string')
      : []
    return {
      sharedFolder,
      spaces: dedupePaths(rawSpaces, sharedFolder),
    }
  } catch {
    return EMPTY
  }
}

let state: SharedSpacesState = loadSharedSpaces()
const listeners = new Set<() => void>()
const granted = new Set<string>()

function save(next: SharedSpacesState) {
  state = next
  try {
    localStorage.setItem(SHARED_SPACES_KEY, JSON.stringify(next))
  } catch {
    // Storage full or unavailable; keep in-memory state for this session.
  }
  listeners.forEach((l) => l())
}

/** Ensure Tauri's fs and asset protocol scopes cover a user-chosen path. */
export async function grantSpaceAccess(path: string): Promise<void> {
  const clean = normalizePath(path)
  if (!clean || clean === '~' || clean.startsWith('~/') || clean.startsWith('~\\')) return
  if (!isTauri() || granted.has(clean)) return
  granted.add(clean)
  try {
    await invoke('grant_folder_access', { path: clean })
  } catch {
    granted.delete(clean)
  }
}

export function getSharedSpaces(): SharedSpacesState {
  return state
}

export function subscribeSharedSpaces(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setSharedFolder(path: string | null): SharedSpacesState {
  const clean = path ? normalizePath(path) : null
  const next: SharedSpacesState = {
    sharedFolder: clean || null,
    spaces: dedupePaths(state.spaces, clean),
  }
  save(next)
  if (next.sharedFolder) void grantSpaceAccess(next.sharedFolder)
  return next
}

export function addSharedSpace(path: string): SharedSpacesState {
  const clean = normalizePath(path)
  if (!clean) return state
  const next: SharedSpacesState = {
    sharedFolder: state.sharedFolder,
    spaces: dedupePaths([...state.spaces, clean], state.sharedFolder),
  }
  save(next)
  void grantSpaceAccess(clean)
  return next
}

export function removeSharedSpace(path: string): SharedSpacesState {
  const target = normalizePath(path).toLowerCase()
  const next: SharedSpacesState = {
    sharedFolder: state.sharedFolder,
    spaces: state.spaces.filter((s) => s.toLowerCase() !== target),
  }
  save(next)
  return next
}

export function syncSpacesFromEngine(artifactRoot: string, approvedRoots: string[]): SharedSpacesState {
  const cleanRoot = normalizePath(artifactRoot)
  const extra = dedupePaths(approvedRoots, cleanRoot)
  const same =
    state.sharedFolder === cleanRoot &&
    state.spaces.length === extra.length &&
    state.spaces.every((s, idx) => s === extra[idx])
  if (same) return state
  const next: SharedSpacesState = {
    sharedFolder: cleanRoot || state.sharedFolder,
    spaces: extra,
  }
  save(next)
  if (next.sharedFolder) void grantSpaceAccess(next.sharedFolder)
  for (const s of next.spaces) void grantSpaceAccess(s)
  return next
}

export function resetSharedSpacesForTests(): void {
  granted.clear()
  state = loadSharedSpaces()
  listeners.forEach((l) => l())
}
