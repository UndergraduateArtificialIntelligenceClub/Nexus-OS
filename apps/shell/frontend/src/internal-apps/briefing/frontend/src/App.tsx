import type { AppProps } from '@/apps/types'
import { useBriefingInbox } from '@/apps/briefingInbox'
import { sizeDims } from '@/wm/layout'
import './briefing.css'

/**
 * Weather & Daily Briefing widget (Issue #63).
 * Renders the latest `weather_report` or `daily_briefing` payload pushed by
 * the engine's `run.response.widgets` stream, or a clean ready state.
 */
export function BriefingApp({ size, mode }: AppProps) {
  const { weather, briefing } = useBriefingInbox()
  const { w, h } = sizeDims(size)
  const full = mode === 'fullscreen'
  const isTiny = w === 1 && h === 1 && !full
  const isCompact = h === 1 && !full

  const activeWeather =
    weather ??
    (briefing?.weather.available
      ? {
          kind: 'weather' as const,
          location: briefing.weather.location ?? briefing.location,
          temperature: briefing.weather.temperature ?? '--',
          feels_like: briefing.weather.feels_like,
          condition: briefing.weather.condition ?? 'Unknown',
          humidity: briefing.weather.humidity ?? '--',
          wind: briefing.weather.wind,
        }
      : null)

  if (!activeWeather && !briefing) {
    return (
      <div className="w-briefing" data-view="empty">
        <div className="w-briefing-head">
          <span className="w-briefing-title">daily briefing</span>
        </div>
        <p className="w-briefing-empty">
          Ask the assistant &ldquo;what&apos;s the weather&rdquo; or &ldquo;give me my morning brief&rdquo; to load weather, calendar, and mail status.
        </p>
      </div>
    )
  }

  if (isTiny) {
    return (
      <div className="w-briefing" data-view="tiny">
        <span className="w-briefing-title">{activeWeather?.location ?? 'briefing'}</span>
        <span className="w-briefing-temp">{activeWeather?.temperature ?? '--'}</span>
        <span className="w-briefing-cond">{activeWeather?.condition ?? 'Ready'}</span>
      </div>
    )
  }

  return (
    <div className="w-briefing" data-view={isCompact ? 'compact' : 'full'}>
      <div className="w-briefing-head">
        <span className="w-briefing-title">
          {briefing ? 'daily briefing' : 'weather'} · {activeWeather?.location ?? briefing?.location ?? 'local'}
        </span>
        {briefing?.generated_at && (
          <span className="w-briefing-title">{briefing.generated_at.slice(11, 16)} UTC</span>
        )}
      </div>

      {activeWeather && (
        <div className="w-briefing-section">
          <span className="w-briefing-section-title">weather (wttr.in)</span>
          <span className="w-briefing-temp">{activeWeather.temperature}</span>
          <span className="w-briefing-cond">{activeWeather.condition}</span>
          <div className="w-briefing-meta">
            <span>humidity {activeWeather.humidity}</span>
            {activeWeather.wind && <span>wind {activeWeather.wind}</span>}
            {activeWeather.feels_like && <span>feels {activeWeather.feels_like}</span>}
          </div>
        </div>
      )}

      {!isCompact && briefing && (
        <>
          <div className="w-briefing-section">
            <span className="w-briefing-section-title">calendar</span>
            {briefing.calendar.available && briefing.calendar.events.length > 0 ? (
              briefing.calendar.events.map((ev, idx) => (
                <span key={idx} className="w-briefing-item">
                  • {ev.title}
                </span>
              ))
            ) : (
              <span className="w-briefing-empty">{briefing.calendar.note ?? 'No upcoming events'}</span>
            )}
          </div>

          <div className="w-briefing-section">
            <span className="w-briefing-section-title">mail</span>
            {briefing.mail.available ? (
              <span className="w-briefing-item">{briefing.mail.unread_count} unread message(s)</span>
            ) : (
              <span className="w-briefing-empty">{briefing.mail.note ?? 'Mail not connected'}</span>
            )}
          </div>

          {briefing.spoken_narrative && (
            <div className="w-briefing-section">
              <span className="w-briefing-section-title">narrative</span>
              <span className="w-briefing-item">{briefing.spoken_narrative}</span>
            </div>
          )}
        </>
      )}
    </div>
  )
}
