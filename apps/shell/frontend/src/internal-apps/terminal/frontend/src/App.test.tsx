import { afterEach, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import { renderWithProviders } from '@/ui/testing/fixtures'
import { TerminalApp } from './App'

// The terminal is a controlled console: it reports the shell's real session
// state, scales its rows with the widget, and centers itself in fullscreen.

const renderTerm = (size: '2x1' | '2x2' | '4x2' = '2x1', mode: 'widget' | 'fullscreen' = 'widget') =>
  renderWithProviders(<TerminalApp instanceId="test" size={size} mode={mode} />)

afterEach(() => {
  window.localStorage.removeItem('nexus-grid')
})

describe('terminal', () => {
  it('shows the live engine status honestly', () => {
    renderTerm()
    const term = screen.getByLabelText('Terminal')
    expect(term).toHaveTextContent(/engine\s+offline \(local\)/)
    expect(term).toHaveTextContent(/agent\s+idle/)
    expect(term).toHaveTextContent('nexus$')
  })

  it('keeps the compact two-line status in 2x1', () => {
    renderTerm('2x1')
    const term = screen.getByLabelText('Terminal')
    expect(term).toHaveTextContent(/engine/)
    expect(term).toHaveTextContent(/agent/)
    expect(term).not.toHaveTextContent(/grid/)
  })

  it('shows the full status block in taller widgets', () => {
    renderTerm('2x2')
    const term = screen.getByLabelText('Terminal')
    expect(term).toHaveTextContent(/grid\s+6x4/)
    expect(term).toHaveTextContent(/session\s+connected/)
  })

  it('gets the full block and a centered layout in fullscreen', () => {
    renderTerm('2x1', 'fullscreen')
    const term = screen.getByLabelText('Terminal')
    expect(term).toHaveTextContent(/grid\s+6x4/)
    expect(term.closest('.w-term')).toHaveAttribute('data-view', 'full')
  })
})
