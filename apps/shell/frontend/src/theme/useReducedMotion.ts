import { useContext, useEffect, useState } from 'react'
import { ThemeContext } from './ThemeProvider'

const QUERY = '(prefers-reduced-motion: reduce)'

/**
 * The effective reduce answer: the user's manual override (Settings →
 * Appearance) when there is one, else the OS setting. Outside a ThemeProvider
 * — bare component tests — it is the OS setting alone.
 */
export function useReducedMotion() {
  const ctx = useContext(ThemeContext)
  const [reduced, setReduced] = useState(() => window.matchMedia(QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(QUERY)
    const onChange = () => setReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return ctx ? ctx.reduced : reduced
}
