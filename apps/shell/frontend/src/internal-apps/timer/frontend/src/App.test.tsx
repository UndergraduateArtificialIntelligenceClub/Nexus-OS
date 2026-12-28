import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DesktopProvider } from '@/wm/desktopStore'
import { TimerApp } from './App'

function renderTimer(size: '1x1' | '2x1' = '1x1') {
  return render(
    <DesktopProvider>
      <TimerApp instanceId="test" size={size} mode="widget" />
    </DesktopProvider>,
  )
}

it('renders the default duration', () => {
  renderTimer()
  expect(screen.getByLabelText(/5 minutes 00 seconds remaining/)).toBeVisible()
})

it('starts counting, then pauses', async () => {
  const user = userEvent.setup()
  renderTimer()

  await user.click(screen.getByRole('button', { name: 'start' }))
  expect(screen.getByRole('button', { name: 'pause' })).toBeVisible()

  await user.click(screen.getByRole('button', { name: 'pause' }))
  expect(screen.getByRole('button', { name: 'start' })).toBeVisible()
})

it('offers reset once finished, which restores the default duration', async () => {
  const user = userEvent.setup()
  window.localStorage.setItem('nexus-timer', JSON.stringify({ remainingMs: 0, running: false, endsAt: null }))
  renderTimer()

  // Two reset chips exist at zero: the primary action and the quiet extra.
  const resets = screen.getAllByRole('button', { name: 'reset' })
  expect(screen.queryByRole('button', { name: 'start' })).toBeNull()
  await user.click(resets[0])
  expect(screen.getByLabelText(/5 minutes 00 seconds remaining/)).toBeVisible()
  window.localStorage.removeItem('nexus-timer')
})

it('is denser at 1x1 than at 2x1', () => {
  const { container: small } = renderTimer('1x1')
  expect(small.querySelector('.nx-timer--small')).toBeTruthy()
  const { container: large } = renderTimer('2x1')
  expect(large.querySelector('.nx-timer--large')).toBeTruthy()
})

it('adds duration with the presets when idle', async () => {
  const user = userEvent.setup()
  renderTimer()
  await user.click(screen.getByRole('button', { name: 'add 5m' }))
  expect(screen.getByLabelText(/10 minutes 00 seconds remaining/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'add 15m' }))
  expect(screen.getByLabelText(/25 minutes 00 seconds remaining/)).toBeVisible()
})

it('hides the presets while running', async () => {
  const user = userEvent.setup()
  renderTimer()
  await user.click(screen.getByRole('button', { name: 'start' }))
  expect(screen.queryByRole('group', { name: 'add time' })).toBeNull()
})

it('gets the ambient fullscreen layout', () => {
  render(
    <DesktopProvider>
      <TimerApp instanceId="test" size="1x1" mode="fullscreen" />
    </DesktopProvider>,
  )
  expect(document.querySelector('.nx-timer--full')).toBeTruthy()
})

it('self-corrects a stale running load from the wall-clock deadline', () => {
  window.localStorage.setItem(
    'nexus-timer',
    JSON.stringify({ remainingMs: 4 * 60_000, running: true, endsAt: Date.now() - 1000 }),
  )
  renderTimer()
  expect(screen.getByLabelText('Timer finished')).toBeVisible()
  window.localStorage.removeItem('nexus-timer')
})
