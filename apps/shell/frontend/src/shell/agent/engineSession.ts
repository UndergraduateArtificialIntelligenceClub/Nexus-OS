// The engine session this tab works in. Every engine consumer uses the same
// id, so the agents roster (#55) sees the agents of the runs the shell starts
// (#41): the engine scopes `GET /api/v1/agents` and the event socket by it.
//
// Kept in sessionStorage so a reload keeps the same roster instead of looking
// like the engine lost every row; a new tab still gets its own session.

const STORAGE_KEY = 'nexus.engine-session'

let sessionId: string | null = null

export function engineSessionId(): string {
  if (sessionId) return sessionId
  try {
    const saved = sessionStorage.getItem(STORAGE_KEY)
    if (saved) {
      sessionId = saved
      return saved
    }
  } catch {
    /* storage unavailable: generate a session for this page load */
  }
  const fresh = crypto.randomUUID()
  sessionId = fresh
  try {
    sessionStorage.setItem(STORAGE_KEY, fresh)
  } catch {
    /* keep in memory */
  }
  return fresh
}
