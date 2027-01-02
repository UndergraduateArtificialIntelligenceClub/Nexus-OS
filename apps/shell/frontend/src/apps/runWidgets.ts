import { searchPageFromResponse } from '@/internal-apps/search-results/agentResponse'
import type { RunResponse, WidgetPayload } from '@/types/agentEvents'
import type { DesktopStore } from '@/wm/desktopStore'
import { asBriefing, asWeather, presentBriefing } from './briefingInbox'
import { asArticle, asImage, asVideo, presentInWidget } from './mediaInbox'

// Where the engine's `run.response.widgets` land on the desk. The engine's side
// of the contract is apps/engine/backend/schemas/widgets.py; both sides are
// tested against modules/ipc/fixtures/widgets.json.

export type SearchWidget = Extract<WidgetPayload, { kind: 'search' }>

const isString = (v: unknown): v is string => typeof v === 'string'
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function isHit(h: unknown): boolean {
  return isObject(h) && isString(h.title) && isString(h.url) && isString(h.snippet) && isString(h.source)
}

function asSearch(v: unknown): SearchWidget | null {
  if (!isObject(v) || v.kind !== 'search' || !isString(v.query)) return null
  if (!Array.isArray(v.results) || !v.results.every(isHit)) return null
  if (v.cursor !== undefined && v.cursor !== null && !isString(v.cursor)) return null
  if (v.notice !== undefined && !isString(v.notice)) return null
  return v as SearchWidget
}

/** The typed widget, or null for anything that breaks the contract. */
export function asWidget(v: unknown): WidgetPayload | null {
  return asVideo(v) ?? asArticle(v) ?? asImage(v) ?? asSearch(v) ?? asWeather(v) ?? asBriefing(v)
}

/**
 * Shows a run's widgets: the first video, article or image in its own widget,
 * the first search page in the Browser, and the first weather report or daily
 * briefing in the Briefing widget. Widgets that break the contract are
 * skipped, so one bad payload can't stop the rest of the reply. Answers with the
 * desk's replies.
 */
export function showRunWidgets(response: RunResponse, desktop: DesktopStore): string[] {
  const widgets = response.widgets.map(asWidget).filter((w) => w !== null)
  const replies: string[] = []

  const media = widgets.find((w) => w.kind === 'video' || w.kind === 'article' || w.kind === 'image')
  if (media) replies.push(presentInWidget(media, desktop, 'browser'))

  const search = widgets.find((w) => w.kind === 'search')
  if (search) {
    const page = searchPageFromResponse({ speech: response.speech, widgets: [search] })
    replies.push(desktop.startBrowserSearch(page.query, page))
  }

  const briefing = widgets.find((w) => w.kind === 'weather' || w.kind === 'briefing')
  if (briefing) replies.push(presentBriefing(briefing, desktop))
  return replies
}
