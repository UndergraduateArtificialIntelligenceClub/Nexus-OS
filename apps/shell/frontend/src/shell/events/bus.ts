// A minimal typed shell event bus. #56 uses it to carry the roster aggregate to
// the orb without coupling the avatar to a widget. #45 can later widen it to a
// full engine-event bus; the contract here stays deliberately small.

import type { AgentStatus } from '@/types/agentEvents'

export type RosterDressing = 'quiet' | 'working' | 'error'

export interface RosterAggregate {
  dressing: RosterDressing
  counts: Record<AgentStatus, number>
}

let last: RosterAggregate | null = null
const listeners = new Set<(aggregate: RosterAggregate) => void>()

/** Publish the current roster aggregate. Only roster sources call this. */
export function publishRosterAggregate(next: RosterAggregate): void {
  last = next
  for (const listener of [...listeners]) listener(next)
}

/** Subscribe to aggregates; a late subscriber gets the last known one immediately. */
export function subscribeRosterAggregate(listener: (aggregate: RosterAggregate) => void): () => void {
  listeners.add(listener)
  if (last) listener(last)
  return () => {
    listeners.delete(listener)
  }
}

export function getRosterAggregate(): RosterAggregate | null {
  return last
}

/** Test-only seam: a fresh test must not inherit another test's last aggregate. */
export function resetRosterAggregate(): void {
  last = null
}
