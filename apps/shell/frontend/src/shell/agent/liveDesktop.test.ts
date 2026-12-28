import { expect, it } from 'vitest'
import { createDesktopStore } from '@/wm/desktopStore'
import type { UiAction } from '@/types/agentEvents'
import { applyDesktopCommand } from './liveDesktop'

it('acknowledges the actual desktop after each native action', () => {
  const store = createDesktopStore({ instances: [], focusedId: null })
  const apply = (action: UiAction, app_id: string | null) =>
    applyDesktopCommand(store, { command_id: 'c', data: {}, action, app_id })

  expect(apply('open_app', 'browser')).toMatchObject({ ok: true, wmState: { focused_app_id: 'browser' } })
  expect(apply('fullscreen', 'browser').wmState?.apps[0].mode).toBe('fullscreen')
  expect(apply('tidy', null).ok).toBe(true)
  expect(apply('close_app', 'browser').wmState?.apps).toEqual([])
  expect(apply('open_app', 'unknown').ok).toBe(false)
  // Every registered app has a fullscreen view now; unknown apps still refuse.
  expect(apply('fullscreen', 'clock').ok).toBe(true)
  expect(apply('fullscreen', 'unknown').ok).toBe(false)
})
