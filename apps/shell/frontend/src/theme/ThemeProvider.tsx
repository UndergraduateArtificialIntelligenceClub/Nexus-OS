import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'

export type Theme = 'light' | 'dark'
/** What the user picked. 'system' follows the OS setting. */
export type ThemeChoice = Theme | 'system'
/**
 * Motion preference. 'system' follows the OS reduce setting; 'reduced' and
 * 'full' are manual overrides (the Settings Appearance section's switches).
 */
export type MotionChoice = 'system' | 'reduced' | 'full'

interface ThemeContextValue {
  theme: Theme
  choice: ThemeChoice
  setTheme: (choice: ThemeChoice) => void
  motion: MotionChoice
  setMotion: (choice: MotionChoice) => void
  /** The effective reduce answer: the override, or the OS setting. */
  reduced: boolean
}

const STORAGE_KEY = 'nexus-theme'
const MOTION_KEY = 'nexus-motion'
const DARK_QUERY = '(prefers-color-scheme: dark)'
const REDUCE_QUERY = '(prefers-reduced-motion: reduce)'

const systemTheme = (): Theme => (window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light')
const systemReduced = (): boolean => window.matchMedia(REDUCE_QUERY).matches

function savedChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

function savedMotion(): MotionChoice {
  try {
    const v = localStorage.getItem(MOTION_KEY)
    return v === 'reduced' || v === 'full' ? v : 'system'
  } catch {
    return 'system'
  }
}

const ThemeContext = createContext<ThemeContextValue | null>(null)
/** Exported for `useReducedMotion`, which reads the override when a provider is present. */
export { ThemeContext }

/** Follows the system settings until the user picks, then remembers that choice. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoice] = useState<ThemeChoice>(savedChoice)
  const [system, setSystem] = useState<Theme>(systemTheme)
  const [motion, setMotionState] = useState<MotionChoice>(savedMotion)
  const [systemReducedNow, setSystemReducedNow] = useState(systemReduced)

  useEffect(() => {
    const dark = window.matchMedia(DARK_QUERY)
    const onDark = () => setSystem(dark.matches ? 'dark' : 'light')
    dark.addEventListener('change', onDark)
    const reduce = window.matchMedia(REDUCE_QUERY)
    const onReduce = () => setSystemReducedNow(reduce.matches)
    reduce.addEventListener('change', onReduce)
    return () => {
      dark.removeEventListener('change', onDark)
      reduce.removeEventListener('change', onReduce)
    }
  }, [])

  const theme = choice === 'system' ? system : choice
  const reduced = motion === 'reduced' ? true : motion === 'full' ? false : systemReducedNow

  // Before paint, so a dark-mode user never sees a light flash.
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  const setTheme = (next: ThemeChoice) => {
    setChoice(next)
    try {
      if (next === 'system') localStorage.removeItem(STORAGE_KEY)
      else localStorage.setItem(STORAGE_KEY, next)
    } catch {
      /* storage unavailable; the choice lasts for this visit only */
    }
  }

  const setMotion = (next: MotionChoice) => {
    setMotionState(next)
    try {
      if (next === 'system') localStorage.removeItem(MOTION_KEY)
      else localStorage.setItem(MOTION_KEY, next)
    } catch {
      /* storage unavailable; the choice lasts for this visit only */
    }
  }

  return (
    <ThemeContext.Provider value={{ theme, choice, setTheme, motion, setMotion, reduced }}>
      {children}
    </ThemeContext.Provider>
  )
}

export function useTheme() {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error('useTheme must be used inside <ThemeProvider>')
  return ctx
}
