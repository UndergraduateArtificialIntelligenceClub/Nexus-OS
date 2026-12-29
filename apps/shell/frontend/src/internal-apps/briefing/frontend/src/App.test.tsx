import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { BRIEFING_INBOX_KEY, saveBriefingPayload } from '@/apps/briefingInbox'
import { BriefingApp } from './App'

describe('BriefingApp', () => {
  beforeEach(() => {
    localStorage.removeItem(BRIEFING_INBOX_KEY)
  })

  it('renders empty state when no briefing has been received', () => {
    render(<BriefingApp instanceId="w1" size="2x1" mode="widget" />)
    expect(screen.getByText(/daily briefing/i)).toBeInTheDocument()
    expect(screen.getByText(/morning brief/i)).toBeInTheDocument()
  })

  it('renders weather and daily briefing fixture payload', () => {
    saveBriefingPayload({
      kind: 'briefing',
      generated_at: '2026-12-21T08:00:00Z',
      location: 'Vancouver',
      weather: {
        available: true,
        location: 'Vancouver',
        temperature: '12°C',
        condition: 'Light Rain',
        humidity: '76%',
        wind: '19 km/h',
      },
      calendar: {
        available: true,
        events: [{ title: 'Team Standup' }],
      },
      mail: {
        available: false,
        unread_count: 0,
        messages: [],
        note: 'Mail provider not configured (M3 #71)',
      },
      summary: 'Weather (Vancouver): 12°C, Light Rain',
      spoken_narrative: 'Good morning. In Vancouver, it is 12°C and light rain.',
      sources: ['wttr.in', 'calendar'],
    })

    render(<BriefingApp instanceId="w1" size="2x2" mode="widget" />)
    expect(screen.getByText('12°C')).toBeInTheDocument()
    expect(screen.getByText('Light Rain')).toBeInTheDocument()
    expect(screen.getByText(/Team Standup/)).toBeInTheDocument()
    expect(screen.getByText(/Mail provider not configured/i)).toBeInTheDocument()
    expect(screen.getByText(/Good morning\. In Vancouver/)).toBeInTheDocument()
  })
})
