import { isAppId } from '@/apps/registry'
import type { UiCommandEvent, WmState } from '@/types/agentEvents'
import type { DesktopStore } from '@/wm/desktopStore'
import type { UiCommandResult } from './engineClient'

export function desktopSnapshot(store: DesktopStore): WmState {
  const state = store.getState()
  const apps = state.instances.filter(it => !it.exiting)
  return {
    apps: apps.map(({ appId, mode, col, row, size }) => ({ app_id: appId, mode, col, row, size })),
    focused_app_id: apps.find(it => it.id === state.focusedId)?.appId ?? null,
  }
}

export function applyDesktopCommand(store: DesktopStore, command: UiCommandEvent['data']): UiCommandResult {
  const { action } = command
  const id = command.app_id === 'calculator' ? 'calc' : command.app_id
  if (action === 'tidy') {
    store.tidy()
    return { ok: true, wmState: desktopSnapshot(store) }
  }
  if (!isAppId(id)) return { ok: false, error: 'Unknown application', wmState: desktopSnapshot(store) }
  let message: string
  let ok: boolean
  switch (action) {
    case 'open_app':
      message = store.open(id)
      ok = !!store.find(id) && store.find(id)?.mode !== 'minimized'
      break
    case 'close_app':
      message = store.close(id)
      ok = !store.find(id)
      break
    case 'maximize':
    case 'fullscreen':
      message = store.fullscreen(id)
      ok = store.find(id)?.mode === 'fullscreen'
      break
    default:
      return { ok: false, error: `Unsupported desktop action: ${action}`, wmState: desktopSnapshot(store) }
  }
  return { ok, error: ok ? undefined : message, wmState: desktopSnapshot(store) }
}
