import { describe, expect, it } from 'vitest'
import { createKeybindings, comboLabel, type KeybindingContext } from './keybindings'
import { createDesktopStore, defaultDesktop } from './wm/desktopStore'

const ctx = (): KeybindingContext => {
  const desktop = createDesktopStore(defaultDesktop())
  return {
    desktop,
    say: () => {},
    openSpotlight: () => {},
    closeSpotlight: () => {},
    summonDock: () => {},
    spotOpen: false,
  }
}

describe('combo parsing', () => {
  it('parses a mod+key chord', () => {
    const kb = createKeybindings()
    const e = new KeyboardEvent('keydown', { key: 'K', metaKey: true })
    const combo = kb.comboFromEvent(e)
    expect(combo).not.toBeNull()
    expect(combo!.key).toBe('k')
  })

  it('ignores modifier-only events', () => {
    const kb = createKeybindings()
    expect(kb.comboFromEvent(new KeyboardEvent('keydown', { key: 'Control' }))).toBeNull()
    expect(kb.comboFromEvent(new KeyboardEvent('keydown', { key: 'Meta' }))).toBeNull()
  })

  it('labels a chord', () => {
    expect(comboLabel({ mod: true, shift: false, alt: false, key: 'k' })).toContain('K')
    expect(comboLabel({ mod: true, shift: true, alt: false, key: 'h' })).toContain('H')
  })
})

describe('default registry', () => {
  it('registers workspace, window, tiling and system actions', () => {
    const kb = createKeybindings()
    const ids = Object.keys(kb.actions)
    expect(ids).toContain('focus-left')
    expect(ids).toContain('focus-right')
    expect(ids).toContain('focus-up')
    expect(ids).toContain('focus-down')
    expect(ids).toContain('toggle-floating')
    expect(ids).toContain('grow')
    expect(ids).toContain('shrink')
    expect(ids).toContain('tidy')
    expect(ids).toContain('spotlight')
    expect(ids).toContain('workspace-1')
    expect(kb.actions['focus-left'].category).toBe('window')
    expect(kb.actions['toggle-floating'].category).toBe('tiling')
    expect(kb.actions['workspace-1'].category).toBe('workspace')
  })
})

describe('dispatch', () => {
  it('runs the matching action handler', () => {
    const kb = createKeybindings()
    const desktop = createDesktopStore(defaultDesktop())
    desktop.open('clock')
    let spoke = ''
    const c: KeybindingContext = {
      desktop,
      say: (r) => {
        spoke = r
      },
      openSpotlight: () => {},
      closeSpotlight: () => {},
      summonDock: () => {},
      spotOpen: false,
    }
    // focus-down default is mod+arrowdown; clock sits at the top, so something is below it.
    const e = new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true })
    expect(kb.dispatch(e, c)).toBe(true)
    expect(spoke.length).toBeGreaterThan(0)
  })

  it('returns false for an unbound chord', () => {
    const kb = createKeybindings()
    const e = new KeyboardEvent('keydown', { key: 'F13', ctrlKey: true, shift: true, alt: true } as any)
    expect(kb.dispatch(e, ctx())).toBe(false)
  })
})

describe('bind / conflict / reset', () => {
  it('binds a new combo and reports conflicts', () => {
    const kb = createKeybindings()
    // focus-left default is mod+arrowleft. Bind grow to the same combo → conflict.
    const conflict = kb.bind('grow', { mod: true, shift: false, alt: false, key: 'arrowleft' })
    expect(conflict).toContain('conflicts')
    // grow should be unchanged.
    expect(kb.comboFor('grow')).toEqual(kb.actions['grow'].default)
  })

  it('rebinds without conflict', () => {
    const kb = createKeybindings()
    const combo = { mod: true, shift: true, alt: false, key: 'g' }
    expect(kb.bind('grow', combo)).toBeNull()
    expect(kb.comboFor('grow')).toEqual(combo)
  })

  it('resets to default', () => {
    const kb = createKeybindings()
    kb.bind('grow', { mod: true, shift: true, alt: false, key: 'g' })
    expect(kb.comboFor('grow')).not.toEqual(kb.actions['grow'].default)
    kb.reset('grow')
    expect(kb.comboFor('grow')).toEqual(kb.actions['grow'].default)
  })
})
