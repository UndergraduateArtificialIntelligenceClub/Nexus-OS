import { useEffect, useState } from 'react'
import type { AppMode, AppProps } from '@/apps/types'
import { sizeDims } from '@/wm/layout'
import './calendar.css'

// The calendar: the real month, read from the clock. Small sizes show today and
// the month at a glance; the card size can page between months. No fake events —
// scheduling arrives with the agent's memory, not before.

const WDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

export function CalendarApp({ size, mode }: AppProps) {
  const [offset, setOffset] = useState(0)
  const full = mode === 'fullscreen'
  const { w, h } = sizeDims(size)
  const isTiny = w === 1 && h === 1
  // The widget stays mounted across resizes: a paged month must not leak into
  // the compact views, which cannot navigate back to today.
  useEffect(() => {
    if (isTiny) setOffset(0)
  }, [isTiny])
  // Ticks once a minute so "today" stays true across midnight.
  const [, setNowTick] = useState(0)
  useEffect(() => {
    const id = window.setInterval(() => setNowTick((n) => n + 1), 60_000)
    return () => window.clearInterval(id)
  }, [])
  const now = new Date()
  const today = now.getDate()
  const view = new Date(now.getFullYear(), now.getMonth() + offset, 1)
  const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate()
  const first = view.getDay()
  const month = view.toLocaleString(undefined, { month: 'long' })
  const year = view.getFullYear()
  const isNow = offset === 0

  if (isTiny && !full) {
    return (
      <div className="w-cal" data-view="day">
        <span className="w-cal-wday">{now.toLocaleString(undefined, { weekday: 'long' })}</span>
        <span className="w-cal-big">{today}</span>
        <span className="w-cal-sub">
          {month} {year}
        </span>
      </div>
    )
  }

  const cells: Array<number | null> = [...Array<null>(first), ...Array.from({ length: days }, (_, i) => i + 1)]

  if (h === 1 && w >= 2 && !full) {
    return (
      <div className="w-cal" data-view="mini">
        <span className="w-cal-head">
          {month} {year}
          {!isNow && (
            <button type="button" className="w-cal-today" aria-label="back to today" onClick={() => setOffset(0)}>
              today
            </button>
          )}
        </span>
        <div className="w-cal-grid" data-mini>
          {WDAYS.map((d, i) => (
            <span key={`w${i}`} className="w-cal-w">
              {d}
            </span>
          ))}
          {cells.map((d, i) => (
            <span key={i} className="w-cal-d" data-today={d === today && isNow || undefined}>
              {d ?? ''}
            </span>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="w-cal" data-view={full ? 'full' : 'month'}>
      <div className="w-cal-nav">
        <button type="button" className="w-cal-step" aria-label="previous month" onClick={() => setOffset((o) => o - 1)}>
          ‹
        </button>
        <span className="w-cal-head">
          {month} {year}
        </span>
        <button type="button" className="w-cal-step" aria-label="next month" onClick={() => setOffset((o) => o + 1)}>
          ›
        </button>
      </div>
      <div className="w-cal-grid">
        {WDAYS.map((d, i) => (
          <span key={`w${i}`} className="w-cal-w">
            {d}
          </span>
        ))}
        {cells.map((d, i) => (
          <span key={i} className="w-cal-d" data-today={d === today && isNow || undefined}>
            {d ?? ''}
          </span>
        ))}
      </div>
    </div>
  )
}
