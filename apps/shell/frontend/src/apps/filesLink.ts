// A small transient link seam from other apps (the agents roster) into the
// Files viewer. No routing/session state: the Files widget picks up a request
// for one path, navigates to its folder and selects it.

type Listener = (path: string) => void

let lastPath: string | null = null
const listeners = new Set<Listener>()

/** Ask the Files viewer to show this path (called on a roster artifact click).
 *  The last path is replayed to a late subscriber, so the roster can request
 *  the file just before opening the Files app. */
export function requestOpenInFiles(path: string): void {
  if (!path) return
  lastPath = path
  for (const listener of [...listeners]) listener(path)
}

/** Subscribe to file-open requests; a late subscriber sees the last one. */
export function subscribeOpenInFiles(listener: Listener): () => void {
  listeners.add(listener)
  if (lastPath !== null) listener(lastPath)
  return () => {
    listeners.delete(listener)
  }
}
