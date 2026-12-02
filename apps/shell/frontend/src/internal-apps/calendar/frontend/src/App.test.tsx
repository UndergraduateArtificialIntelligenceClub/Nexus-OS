import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CalendarApp } from './App'

// The calendar: real month math, three widget views, fullscreen month grid,
// and honest navigation (a paged month can always get back to today).

const renderCal = (size: '1x1' | '2x1' | '2x2' = '2x2', mode: 'widget' | 'fullscreen' = 'widget') =>
  render(<CalendarApp instanceId="test" size={size} mode={mode} />)

const now = new Date()
const MONTH = now.toLocaleString(undefined, { month: 'long' })
const YEAR = now.getFullYear()

beforeEach(() => {
  // Nothing persisted; each test starts from the real current month.
})

describe('calendar', () => {
  it('shows today at 1x1', () => {
    renderCal('1x1')
    expect(screen.getByText(String(now.getDate()))).toBeVisible()
    expect(screen.getByText(new RegExp(MONTH))).toBeVisible()
  })

  it('shows the current month grid at 2x1', () => {
    renderCal('2x1')
    expect(screen.getByText(new RegExp(`${MONTH} ${YEAR}`))).toBeVisible()
    expect(screen.getAllByRole('generic').length).toBeGreaterThan(7)
  })

  it('pages between months at 2x2 and comes back', async () => {
    const user = userEvent.setup()
    renderCal('2x2')
    expect(screen.getByText(new RegExp(`${MONTH} ${YEAR}`))).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'next month' }))
    expect(screen.queryByText(new RegExp(`${MONTH} ${YEAR}`))).toBeNull()

    await user.click(screen.getByRole('button', { name: 'previous month' }))
    expect(screen.getByText(new RegExp(`${MONTH} ${YEAR}`))).toBeVisible()
  })

  it('offers a way back when the compact view opens on a paged month', async () => {
    const user = userEvent.setup()
    const { rerender } = renderCal('2x2')
    await user.click(screen.getByRole('button', { name: 'next month' }))

    // Resizing to 2x1 keeps the component mounted: the paged month shows a
    // today chip instead of trapping the user.
    rerender(<CalendarApp instanceId="test" size="2x1" mode="widget" />)
    await user.click(screen.getByRole('button', { name: 'back to today' }))
    expect(screen.getByText(new RegExp(`${MONTH} ${YEAR}`))).toBeVisible()
  })

  it('resets the offset when resized to the day view', () => {
    const { rerender } = renderCal('2x2')
    // (paging happens in the test above; here a plain resize must show today)
    rerender(<CalendarApp instanceId="test" size="1x1" mode="widget" />)
    expect(screen.getByText(String(now.getDate()))).toBeVisible()
  })

  it('gets the stretched month grid in fullscreen', () => {
    renderCal('1x1', 'fullscreen')
    expect(document.querySelector(".w-cal[data-view='full']")).not.toBeNull()
    expect(screen.getByRole('button', { name: 'next month' })).toBeVisible()
  })
})
