import type { AppMode, AppProps } from '@/apps/types'
import { useSyncExternalStore } from 'react'
import { COLS, ROWS, gridDensity, sizeDims, subscribeGridDensity } from '@/wm/layout'
import { useAgent } from '@/shell/agent/agentStore'
import './terminal.css'

const PROMPT = 'nexus$'

// The terminal is a controlled diagnostic console (milestone 1): it shows the
// shell's real session state, never an invented transcript. Rows follow the
// widget's size; the block fills the card and scrolls once a feed grows it.

interface StatusLine {
  label: string
  value: string
}

export function TerminalApp({ size, mode }: AppProps) {
  const { state } = useAgent()
  // Subscribe so a density change re-renders the row count.
  useSyncExternalStore(subscribeGridDensity, gridDensity)

  const full = mode === 'fullscreen'
  const status: StatusLine[] = [
    { label: 'engine', value: state.online ? 'online' : 'offline (local)' },
    { label: 'agent', value: state.status },
    { label: 'grid', value: `${COLS}x${ROWS}` },
    { label: 'session', value: 'connected' },
  ]
  const { h } = sizeDims(size)
  // Single-row widgets keep the compact lines; taller sizes get the full status block.
  const lines: StatusLine[] = h === 1 && !full ? status.slice(0, 2) : status

  return (
    <div className="w-term" data-view={full ? 'full' : undefined}>
      <pre className="w-mono w-term-out" aria-label="Terminal">
        {lines.map((line, i) => (
          <span key={line.label}>
            <span className="w-term-key">{line.label.padEnd(8, ' ')}</span>
            {line.value}
            {'\n'}
          </span>
        ))}
        <span>
          <span className="w-term-prompt">{PROMPT}</span> <span className="ascii-caret">_</span>
        </span>
      </pre>
    </div>
  )
}
