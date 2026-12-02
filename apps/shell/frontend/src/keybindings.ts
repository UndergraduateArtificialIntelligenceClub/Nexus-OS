// Keyboard bindings: Hyprland-style tiling verbs, fully customizable in Settings.
//
// Every action has a stable id, a platform default chord, and a handler that runs
// against the desktop store. User overrides are persisted to localStorage
// (`nexus-keybindings-v1`) and mirrored into the engine's `engine_settings` table
// by the Settings app when the engine is online.
//
// A chord is modifiers + one key. `mod` is ⌘ on macOS and Ctrl elsewhere.

import type { DesktopStore } from './wm/desktopStore'
import { APP_IDS, getApp, type AppId } from './apps/registry'

export const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)
export const MOD_LABEL = IS_MAC ? '⌘' : 'Ctrl'

export type KeyCategory = 'workspace' | 'window' | 'tiling' | 'system'

export interface KeyCombo {
  mod: boolean
  shift: boolean
  alt: boolean
  key: string // lowercased single key, e.g. 'k', 'arrowleft', '1'
}

export interface KeybindingContext {
  desktop: DesktopStore
  /** Speak a short reply through the agent bubble. May be a no-op if unbound. */
  say: (reply: string) => void
  openSpotlight: () => void
  closeSpotlight: () => void
  summonDock: () => void
  spotOpen: boolean
}

export interface KeybindingAction {
  id: string
  category: KeyCategory
  label: string
  description?: string
  default: KeyCombo
  /** Returns a short reply the shell speaks, or null to stay silent. */
  handler: (ctx: KeybindingContext) => string | null
}

export interface Keybindings {
  /** All registered actions, keyed by id. */
  actions: Record<string, KeybindingAction>
  /** User overrides, keyed by action id. Only overridden bindings are stored. */
  overrides: Record<string, KeyCombo>
  /** Resolve the effective chord for an action (override wins over default). */
  comboFor(id: string): KeyCombo
  /** Parse a KeyboardEvent into a chord, or null if it isn't a bindable chord. */
  comboFromEvent(e: KeyboardEvent): KeyCombo | null
  /** Human label for a chord, e.g. `⌘K` / `Ctrl+Shift+H`. */
  labelFor(combo: KeyCombo): string
  /** Dispatch a keyboard event: find the matching action and run its handler. */
  dispatch(e: KeyboardEvent, ctx: KeybindingContext): boolean
  /** Register / override a binding. Returns a conflict warning or null. */
  bind(id: string, combo: KeyCombo): string | null
  /** Reset one action to its default chord. */
  reset(id: string): void
  /** Reset every action to its defaults. */
  resetAll(): void
  /** Persist overrides to localStorage. */
  persist(): void
  /** Load overrides from localStorage. */
  reload(): void
}

// --- chord parsing ---

const KEY_ALIASES: Record<string, string> = {
  ' ': 'space',
  Escape: 'escape',
  Enter: 'enter',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  ArrowLeft: 'arrowleft',
  ArrowRight: 'arrowright',
  ArrowUp: 'arrowup',
  ArrowDown: 'arrowdown',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Insert: 'insert',
  F1: 'f1',
  F2: 'f2',
  F3: 'f3',
  F4: 'f4',
  F5: 'f5',
  F6: 'f6',
  F7: 'f7',
  F8: 'f8',
  F9: 'f9',
  F10: 'f10',
  F11: 'f11',
  F12: 'f12',
}

function normalizeKey(e: KeyboardEvent): string | null {
  // Ignore modifier-only events and dead keys.
  if (e.key === 'Control' || e.key === 'Meta' || e.key === 'Alt' || e.key === 'Shift') return null
  if (e.key.length === 1) return e.key.toLowerCase()
  const mapped = KEY_ALIASES[e.key]
  return mapped ?? null
}

export function comboFromEvent(e: KeyboardEvent): KeyCombo | null {
  const key = normalizeKey(e)
  if (!key) return null
  return {
    mod: IS_MAC ? e.metaKey : e.ctrlKey,
    shift: e.shiftKey,
    alt: e.altKey,
    key,
  }
}

export function comboEqual(a: KeyCombo, b: KeyCombo): boolean {
  return a.mod === b.mod && a.shift === b.shift && a.alt === b.alt && a.key === b.key
}

export function comboLabel(combo: KeyCombo): string {
  const parts: string[] = []
  if (combo.mod) parts.push(MOD_LABEL)
  if (combo.shift) parts.push('⇧')
  if (combo.alt) parts.push('⌥')
  parts.push(combo.key.charAt(0).toUpperCase() + combo.key.slice(1))
  return parts.join('+')
}

// --- persistence ---

const OVERRIDE_KEY = 'nexus-keybindings-v1'

function loadOverrides(): Record<string, KeyCombo> {
  try {
    const raw = localStorage.getItem(OVERRIDE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return {}
    const out: Record<string, KeyCombo> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (isKeyCombo(value)) out[id] = value as KeyCombo
    }
    return out
  } catch {
    return {}
  }
}

function saveOverrides(overrides: Record<string, KeyCombo>): void {
  try {
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify(overrides))
  } catch {
    /* storage unavailable; overrides last for this visit only */
  }
}

function isKeyCombo(v: unknown): v is KeyCombo {
  if (!v || typeof v !== 'object') return false
  const c = v as Record<string, unknown>
  return (
    typeof c.mod === 'boolean' &&
    typeof c.shift === 'boolean' &&
    typeof c.alt === 'boolean' &&
    typeof c.key === 'string'
  )
}

// --- action registry ---

function defaultCombo(mod: boolean, shift: boolean, alt: boolean, key: string): KeyCombo {
  return { mod, shift, alt, key }
}

// Platform-specific default: mod is Meta on Mac, Ctrl elsewhere.
function M(shift: boolean, alt: boolean, key: string): KeyCombo {
  return defaultCombo(true, shift, alt, key)
}
function NM(shift: boolean, alt: boolean, key: string): KeyCombo {
  return defaultCombo(false, shift, alt, key)
}

export function createKeybindings(overrides: Record<string, KeyCombo> = {}): Keybindings {
  const actions: Record<string, KeybindingAction> = {}

  const register = (action: KeybindingAction) => {
    actions[action.id] = action
  }

  // ---- Workspace (multi-desktop) ----
  for (let n = 1; n <= 9; n++) {
    register({
      id: `workspace-${n}`,
      category: 'workspace',
      label: `Switch to desktop ${n}`,
      description: 'Jump to virtual desktop / page N.',
      default: M(false, false, String(n)),
      handler: ({ say }) => {
        say('multi-desktop is not enabled yet — see docs/multi-desktop.md')
        return null
      },
    })
    register({
      id: `move-to-workspace-${n}`,
      category: 'workspace',
      label: `Move window to desktop ${n}`,
      description: 'Carry the focused window to page N.',
      default: M(true, false, String(n)),
      handler: ({ say }) => {
        say('multi-desktop is not enabled yet — see docs/multi-desktop.md')
        return null
      },
    })
  }
  register({
    id: 'workspace-next',
    category: 'workspace',
    label: 'Next desktop',
    default: M(false, false, '`'),
    handler: ({ say }) => {
      say('multi-desktop is not enabled yet')
      return null
    },
  })
  register({
    id: 'workspace-prev',
    category: 'workspace',
    label: 'Previous desktop',
    default: M(true, false, '`'),
    handler: ({ say }) => {
      say('multi-desktop is not enabled yet')
      return null
    },
  })
  register({
    id: 'workspace-new',
    category: 'workspace',
    label: 'New desktop',
    default: M(false, false, 'n'),
    handler: ({ say }) => {
      say('multi-desktop is not enabled yet')
      return null
    },
  })
  register({
    id: 'workspace-close',
    category: 'workspace',
    label: 'Close desktop',
    default: M(true, false, 'w'),
    handler: ({ say }) => {
      say('multi-desktop is not enabled yet')
      return null
    },
  })

  // ---- Window focus ----
  register({
    id: 'focus-left',
    category: 'window',
    label: 'Focus left',
    default: M(false, false, 'arrowleft'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusByDirection('left')
      say(reply)
      return null
    },
  })
  register({
    id: 'focus-right',
    category: 'window',
    label: 'Focus right',
    default: M(false, false, 'arrowright'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusByDirection('right')
      say(reply)
      return null
    },
  })
  register({
    id: 'focus-up',
    category: 'window',
    label: 'Focus up',
    default: M(false, false, 'arrowup'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusByDirection('up')
      say(reply)
      return null
    },
  })
  register({
    id: 'focus-down',
    category: 'window',
    label: 'Focus down',
    default: M(false, false, 'arrowdown'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusByDirection('down')
      say(reply)
      return null
    },
  })
  register({
    id: 'focus-next',
    category: 'window',
    label: 'Focus next',
    default: M(false, false, 'tab'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusNext()
      say(reply)
      return null
    },
  })
  register({
    id: 'focus-prev',
    category: 'window',
    label: 'Focus previous',
    default: M(true, false, 'tab'),
    handler: ({ desktop, say }) => {
      const reply = desktop.focusPrev()
      say(reply)
      return null
    },
  })

  // ---- Tiling / layout ----
  register({
    id: 'toggle-floating',
    category: 'tiling',
    label: 'Toggle floating',
    default: M(true, false, 'space'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.toggleFloating(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'toggle-fullscreen',
    category: 'tiling',
    label: 'Toggle fullscreen',
    default: M(false, false, 'enter'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      if (it.mode === 'fullscreen') {
        const reply = desktop.exitFullscreen()
        say(reply)
        return null
      }
      const reply = desktop.fullscreen(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'toggle-minimize',
    category: 'tiling',
    label: 'Toggle minimize',
    default: M(false, false, 'm'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      if (it.mode === 'minimized') {
        const reply = desktop.restore(it.appId)
        say(reply)
        return null
      }
      const reply = desktop.minimize(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'close-focused',
    category: 'tiling',
    label: 'Close focused',
    default: M(false, false, 'w'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.close(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'kill-focused',
    category: 'tiling',
    label: 'Kill focused',
    default: M(true, false, 'q'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.close(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'move-left',
    category: 'tiling',
    label: 'Move left',
    default: M(true, false, 'arrowleft'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.moveDirection(it.appId, 'left')
      say(reply)
      return null
    },
  })
  register({
    id: 'move-right',
    category: 'tiling',
    label: 'Move right',
    default: M(true, false, 'arrowright'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.moveDirection(it.appId, 'right')
      say(reply)
      return null
    },
  })
  register({
    id: 'move-up',
    category: 'tiling',
    label: 'Move up',
    default: M(true, false, 'arrowup'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.moveDirection(it.appId, 'up')
      say(reply)
      return null
    },
  })
  register({
    id: 'move-down',
    category: 'tiling',
    label: 'Move down',
    default: M(true, false, 'arrowdown'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.moveDirection(it.appId, 'down')
      say(reply)
      return null
    },
  })
  register({
    id: 'grow',
    category: 'tiling',
    label: 'Grow focused',
    default: M(true, false, '='),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.grow(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'shrink',
    category: 'tiling',
    label: 'Shrink focused',
    default: M(true, false, '-'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.shrink(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'center',
    category: 'tiling',
    label: 'Center window',
    default: M(true, false, 'c'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.center(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'reset-size',
    category: 'tiling',
    label: 'Reset size',
    default: M(true, false, 'r'),
    handler: ({ desktop, say }) => {
      const it = desktop.findFocused()
      if (!it) return 'nothing is focused.'
      const reply = desktop.resetSize(it.appId)
      say(reply)
      return null
    },
  })
  register({
    id: 'tidy',
    category: 'tiling',
    label: 'Tidy desk',
    default: M(true, false, 't'),
    handler: ({ desktop, say }) => {
      const reply = desktop.tidy()
      say(reply)
      return null
    },
  })

  // ---- System ----
  register({
    id: 'spotlight',
    category: 'system',
    label: 'Spotlight / ask',
    default: M(false, false, 'k'),
    handler: ({ say }) => {
      say('press ⌘K again or click the ask button to open spotlight.')
      return null
    },
  })
  register({
    id: 'dock',
    category: 'system',
    label: 'Summon dock',
    default: M(false, false, '.'),
    handler: ({ summonDock }) => {
      summonDock()
      return null
    },
  })
  register({
    id: 'settings',
    category: 'system',
    label: 'Open settings',
    default: M(false, false, ','),
    handler: ({ desktop, say }) => {
      const reply = desktop.fullscreen('settings')
      say(reply)
      return null
    },
  })
  register({
    id: 'show-desktop',
    category: 'system',
    label: 'Show desktop',
    default: M(true, false, 'd'),
    handler: ({ desktop, say }) => {
      const reply = desktop.showDesktop()
      say(reply)
      return null
    },
  })
  register({
    id: 'overview',
    category: 'system',
    label: 'Overview / task view',
    default: M(true, false, '`'),
    handler: ({ say }) => {
      say('overview / task view is not enabled yet.')
      return null
    },
  })
  register({
    id: 'reduced-motion',
    category: 'system',
    label: 'Toggle reduced motion',
    default: M(true, false, 'm'),
    handler: ({ say }) => {
      say('reduced motion lives in Settings → appearance.')
      return null
    },
  })

  // ---- computed overrides merge ----
  let currentOverrides = { ...overrides }

  const comboFor = (id: string): KeyCombo => {
    const action = actions[id]
    if (!action) return { mod: false, shift: false, alt: false, key: '' }
    return currentOverrides[id] ?? action.default
  }

  const bind = (id: string, combo: KeyCombo): string | null => {
    const action = actions[id]
    if (!action) return `unknown action: ${id}`
    // Conflict detection: is this combo already used by another action?
    for (const other of Object.values(actions)) {
      if (other.id === id) continue
      const otherCombo = comboFor(other.id)
      if (comboEqual(combo, otherCombo)) {
        return `conflicts with ${other.label} (${comboLabel(otherCombo)})`
      }
    }
    currentOverrides[id] = combo
    persist()
    return null
  }

  const reset = (id: string): void => {
    delete currentOverrides[id]
    persist()
  }

  const resetAll = (): void => {
    currentOverrides = {}
    persist()
  }

  const persist = (): void => {
    saveOverrides(currentOverrides)
  }

  const reload = (): void => {
    currentOverrides = loadOverrides()
  }

  const dispatch = (e: KeyboardEvent, ctx: KeybindingContext): boolean => {
    const combo = comboFromEvent(e)
    if (!combo) return false
    for (const action of Object.values(actions)) {
      if (comboEqual(combo, comboFor(action.id))) {
        e.preventDefault()
        const reply = action.handler(ctx)
        if (reply) ctx.say(reply)
        return true
      }
    }
    return false
  }

  return {
    get actions() {
      return actions
    },
    get overrides() {
      return currentOverrides
    },
    comboFor,
    comboFromEvent,
    labelFor: comboLabel,
    dispatch,
    bind,
    reset,
    resetAll,
    persist,
    reload,
  }
}

// Default keybindings, built once. Desktop.tsx creates a live instance from this.
const defaults = createKeybindings()

export function defaultKeybindings(): Record<string, KeybindingAction> {
  return defaults.actions
}

export function defaultComboFor(id: string): KeyCombo | null {
  const action = defaults.actions[id]
  return action ? action.default : null
}
