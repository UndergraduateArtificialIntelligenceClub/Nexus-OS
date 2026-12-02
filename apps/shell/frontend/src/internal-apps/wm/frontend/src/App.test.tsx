import { beforeEach, describe, expect, it } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithProviders } from '@/ui/testing/fixtures'
import type { AppInstance, DesktopState } from '@/wm/desktopStore'
import { WmApp } from './App'

// The window-manager widget: one row per open app, controls wired to the same
// store commands the agent uses, roomy vs compact density, and fullscreen.

const desk = (): DesktopState => {
  const instances: AppInstance[] = [
    { id: 'clock-1', appId: 'clock', size: '2x2', col: 0, row: 0, mode: 'widget' },
    { id: 'notes-1', appId: 'notes', size: '2x1', col: 2, row: 0, mode: 'minimized' },
  ]
  return {
    pages: { 'desktop-1': { instances, focusedId: null } },
    activePageId: 'desktop-1',
    instances,
    focusedId: null,
    stickyAppIds: [],
  }
}

const renderWm = (state: DesktopState, size: '2x1' | '2x2' = '2x2', mode: 'widget' | 'fullscreen' = 'widget') =>
  renderWithProviders(<WmApp instanceId="test" size={size} mode={mode} />, { desktop: state, theme: false })

beforeEach(() => {
  localStorage.clear()
})

describe('wm', () => {
  it('lists one row per open app with its mode', () => {
    renderWm(desk())
    expect(screen.getByText('clock')).toBeVisible()
    expect(screen.getByText('notes')).toBeVisible()
    expect(screen.getByText('minimized')).toBeVisible()
  })

  it('shows the empty desk honestly', () => {
    renderWm({
      pages: { 'desktop-1': { instances: [], focusedId: null } },
      activePageId: 'desktop-1',
      instances: [],
      focusedId: null,
      stickyAppIds: [],
    })
    expect(screen.getByText('the desk is clear.')).toBeVisible()
  })

  it('keeps the compact layout at 2x1: no size column, no footer', () => {
    renderWm(desk(), '2x1')
    expect(screen.queryByText('2x2')).toBeNull()
    expect(screen.queryByRole('button', { name: 'tidy' })).toBeNull()
  })

  it('gets the roomy layout, size column and footer in fullscreen', () => {
    renderWm(desk(), '2x1', 'fullscreen')
    expect(screen.getByText('2x2')).toBeVisible()
    expect(screen.getByRole('button', { name: 'tidy' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'clear desk' })).toBeVisible()
    expect(document.querySelector('.w-wm')).toHaveAttribute('data-view', 'full')
  })

  it('wires the row controls to the store commands', async () => {
    const user = userEvent.setup()
    renderWm(desk())
    await user.click(screen.getByRole('button', { name: 'close clock' }))
    // The clock left the desk; notes stays.
    expect(screen.queryByText('clock')).toBeNull()
    expect(screen.getByText('notes')).toBeVisible()
  })

  it('offers restore for a minimized app and minimize for a visible one', () => {
    renderWm(desk())
    expect(screen.getByRole('button', { name: 'restore notes' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'minimize clock' })).toBeVisible()
  })

  it('exposes every control with a spoken name', () => {
    renderWm(desk())
    const clockRow = screen.getByText('clock').closest('li')!
    for (const name of ['make clock smaller', 'make clock bigger', 'clock fullscreen', 'minimize clock', 'close clock']) {
      expect(within(clockRow).getByRole('button', { name })).toBeVisible()
    }
  })
})
