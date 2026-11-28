// One place decides what the orb is dressed as. The roster aggregate and the
// conversational avatar status are both honest signals: either can ask for
// attention, but the roster's error always wins (#56).

import type { AgentStatus } from './agentStore'
import type { RosterDressing } from '../events/bus'

/** Conversational states that already drive the soul's working ripples. */
export const CONVERSATIONAL_WORKING: AgentStatus[] = ['listening', 'thinking', 'speaking']

/** Combine the two sources without inventing a new state. */
export function effectiveDressing(status: AgentStatus, roster: RosterDressing): RosterDressing {
  if (roster === 'error' || status === 'error') return 'error'
  if (roster === 'working' || CONVERSATIONAL_WORKING.includes(status)) return 'working'
  return 'quiet'
}
