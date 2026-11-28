// The shell owns one roster source so the orb can read the same rows the widget
// shows. Widgets rendered in isolation (tests) still create their own source;
// the provider simply overrides that fallback. Full engine-socket consolidation
// stays under #45.

import { createContext, useContext, type ReactNode } from 'react'
import type { RosterSource } from '@/internal-apps/agents-manager/frontend/src/roster'

export const RosterSourceContext = createContext<RosterSource | null>(null)

export function RosterSourceProvider({ source, children }: { source: RosterSource; children: ReactNode }) {
  return <RosterSourceContext.Provider value={source}>{children}</RosterSourceContext.Provider>
}

export function useSharedRosterSource(): RosterSource | null {
  return useContext(RosterSourceContext)
}
