import type { SyncStatus } from './workspacePersistence'

// One tiny external store for the desk's database-sync status. The workspace
// sync reports here (desktopStore wires it up); the Settings app reads it, so
// the "database" row tells the truth instead of a silent maybe.

let status: SyncStatus = 'idle'
const listeners = new Set<() => void>()

/** Current status snapshot (for `useSyncExternalStore`). */
export function syncStatus(): SyncStatus {
  return status
}

/** Called by the workspace sync; no-op when nothing changed. */
export function setSyncStatus(next: SyncStatus): void {
  if (next === status) return
  status = next
  for (const listener of listeners) listener()
}

export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
