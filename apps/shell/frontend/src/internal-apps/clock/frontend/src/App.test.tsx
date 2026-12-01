import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ClockApp } from './App'

// The clock maps grid sizes to presets; fullscreen gets the ambient layout
// with the analog face. Time text itself is locale-dependent, so assertions
// target structure, not digits.

const renderClock = (size: '1x1' | '2x1' | '2x2' = '2x1', mode: 'widget' | 'fullscreen' = 'widget') =>
  render(<ClockApp instanceId="test" size={size} mode={mode} />)

describe('clock', () => {
  it('renders a live time element with an accessible label', () => {
    renderClock()
    const time = screen.getByRole('time')
    expect(time).toHaveAttribute('dateTime')
    expect(time.getAttribute('aria-label') ?? '').not.toBe('')
  })

  it('maps grid sizes to presets', () => {
    const { container } = renderClock('1x1')
    expect(container.querySelector('.nexus-clock--small')).not.toBeNull()
    expect(container.querySelector('.nexus-clock-analog')).toBeNull()
  })

  it('shows the analog face at 2x2', () => {
    const { container } = renderClock('2x2')
    expect(container.querySelector('.nexus-clock--large')).not.toBeNull()
    expect(container.querySelector('.nexus-clock-analog')).not.toBeNull()
  })

  it('gets the ambient fullscreen layout with the analog face', () => {
    const { container } = renderClock('1x1', 'fullscreen')
    expect(container.querySelector('.nexus-clock--full')).not.toBeNull()
    expect(container.querySelector('.nexus-clock-analog')).not.toBeNull()
    expect(container.querySelector('.nexus-clock-date')).not.toBeNull()
  })
})
