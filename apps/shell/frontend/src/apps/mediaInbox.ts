import { useSyncExternalStore } from 'react'
import type { DesktopCommands } from '@/ui'
import { SIZE_ORDER, sizeDims } from '@/wm/layout'
import { getApp } from './registry'
import type { WidgetPayload } from '@/types/agentEvents'

// The media inbox: what the video and reader widgets are showing. Anything that
// produces a typed payload drops it here and opens the widget. Today that's the
// browser's "open as widget" chip; later it's the engine's `run.response.widgets`,
// through the same `showInWidget`. One slot per kind: a new article replaces the
// last one, the way a reader app opens the page you tapped.
//
// It lives outside the desktop store on purpose: the desk's saved shape (signed
// off in #32) doesn't change, and the widgets stay plain apps of the registry.

export type VideoPayload = Extract<WidgetPayload, { kind: 'video' }>
export type ArticlePayload = Extract<WidgetPayload, { kind: 'article' }>
export type ImagePayload = Extract<WidgetPayload, { kind: 'image' }>
export interface DocumentPayload {
  kind: 'document'
  title: string
  src: string
  path: string
  docType: string
  canOpen?: boolean
}
export type AnyMediaPayload = VideoPayload | ArticlePayload | ImagePayload | DocumentPayload
export type ReaderSlot = 'article' | 'image' | 'document'
export type InboxKind = 'video' | 'article' | 'image' | 'document'
type PayloadOf<K extends InboxKind> = K extends 'video'
  ? VideoPayload
  : K extends 'image'
    ? ImagePayload
    : K extends 'document'
      ? DocumentPayload
      : ArticlePayload

interface InboxState {
  video: VideoPayload | null
  article: ArticlePayload | null
  image: ImagePayload | null
}

export const INBOX_KEY = 'nexus-media-v1'
const DOC_KEY = 'nexus-media-doc-v1'

/** The widget that shows each kind. */
export const WIDGET_FOR = { video: 'video', article: 'reader', image: 'reader', document: 'reader' } as const

const isString = (v: unknown): v is string => typeof v === 'string'
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null

function isBlock(b: unknown): boolean {
  if (!isObject(b)) return false
  if (b.kind === 'heading') return (b.level === 1 || b.level === 2 || b.level === 3) && isString(b.text)
  if (b.kind === 'paragraph') return isString(b.text)
  if (b.kind === 'list') return Array.isArray(b.items) && b.items.every(isString)
  return false
}

function asVideo(v: unknown): VideoPayload | null {
  if (!isObject(v) || v.kind !== 'video' || !isString(v.src)) return null
  if (
    (v.poster !== undefined && !isString(v.poster)) ||
    (v.source !== undefined && !isString(v.source)) ||
    (v.embedUrl !== undefined && !isString(v.embedUrl)) ||
    (v.title !== undefined && !isString(v.title))
  ) {
    return null
  }
  return v as VideoPayload
}

function asArticle(v: unknown): ArticlePayload | null {
  if (!isObject(v) || v.kind !== 'article' || !isString(v.title)) return null
  if (!Array.isArray(v.blocks) || !v.blocks.every(isBlock)) return null
  if (!Array.isArray(v.evidenceRefs) || !v.evidenceRefs.every(isString)) return null
  return v as ArticlePayload
}

function asImage(v: unknown): ImagePayload | null {
  if (!isObject(v) || v.kind !== 'image' || !isString(v.src)) return null
  if ((v.alt !== undefined && !isString(v.alt)) || (v.source !== undefined && !isString(v.source))) return null
  return v as ImagePayload
}

function asDocument(v: unknown): DocumentPayload | null {
  if (!isObject(v) || v.kind !== 'document' || !isString(v.title) || !isString(v.src) || !isString(v.path) || !isString(v.docType)) {
    return null
  }
  if (v.canOpen !== undefined && typeof v.canOpen !== 'boolean') return null
  return v as unknown as DocumentPayload
}

/** Reads the saved inbox. Anything malformed reads as empty, never as a crash. */
export function loadInbox(): InboxState {
  try {
    const raw = localStorage.getItem(INBOX_KEY)
    const saved: unknown = raw ? JSON.parse(raw) : null
    if (!isObject(saved)) return { video: null, article: null, image: null }
    return { video: asVideo(saved.video), article: asArticle(saved.article), image: asImage(saved.image) }
  } catch {
    return { video: null, article: null, image: null }
  }
}

function loadDocument(): DocumentPayload | null {
  try {
    const raw = localStorage.getItem(DOC_KEY)
    return raw ? asDocument(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

let state: InboxState = loadInbox()
let docState: DocumentPayload | null = loadDocument()
let activeReader: ReaderSlot = state.article ? 'article' : state.image ? 'image' : docState ? 'document' : 'article'
const listeners = new Set<() => void>()

function save() {
  try {
    localStorage.setItem(INBOX_KEY, JSON.stringify(state))
    if (docState) localStorage.setItem(DOC_KEY, JSON.stringify(docState))
    else localStorage.removeItem(DOC_KEY)
  } catch {
    // Storage full or unavailable: the widget still shows it for this session.
  }
}

function emit() {
  for (const l of listeners) l()
}

/** Puts a payload in its slot, replacing what was there. */
export function putMedia(payload: AnyMediaPayload) {
  if (payload.kind === 'video') {
    state = { ...state, video: payload }
  } else if (payload.kind === 'image') {
    state = { ...state, image: payload }
    activeReader = 'image'
  } else if (payload.kind === 'document') {
    docState = payload
    activeReader = 'document'
  } else {
    state = { ...state, article: payload }
    activeReader = 'article'
  }
  save()
  emit()
}

export function getMedia<K extends InboxKind>(kind: K): PayloadOf<K> | null {
  if (kind === 'document') return docState as PayloadOf<K> | null
  return state[kind as keyof InboxState] as PayloadOf<K> | null
}

export function getActiveReader(): ReaderSlot {
  return activeReader
}

export function subscribeMedia(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The payload a widget shows, re-rendering when a new one arrives. */
export function useMedia<K extends InboxKind>(kind: K): PayloadOf<K> | null {
  return useSyncExternalStore(subscribeMedia, () => getMedia(kind))
}

export function useActiveReader(): ReaderSlot {
  return useSyncExternalStore(subscribeMedia, getActiveReader)
}

/**
 * The one entry point: show this payload in its widget. Opens the widget (or
 * brings it back from the dock) and answers with the desk's reply string. A
 * full desk gets the widget at a smaller size it declares before it gets a no;
 * either way the payload is kept, so it's there once room is made.
 */
export function showInWidget(payload: AnyMediaPayload, commands: Pick<DesktopCommands, 'open'>): string {
  putMedia(payload)
  const id = WIDGET_FOR[payload.kind]
  const first = commands.open(id)
  if (!first.startsWith('no room')) return first
  const { sizes, defaultSize } = getApp(id)
  const targetArea = sizeDims(defaultSize).w * sizeDims(defaultSize).h
  const smaller = sizes
    .filter((s) => sizeDims(s).w * sizeDims(s).h < targetArea)
    .sort((a, b) => SIZE_ORDER.indexOf(b) - SIZE_ORDER.indexOf(a))
  for (const size of smaller) {
    const reply = commands.open(id, size)
    if (!reply.startsWith('no room')) return reply
  }
  return first
}

/**
 * Shows `payload` in its target widget and makes room by minimizing idle
 * non-focused widgets if the grid is full. Keeps `preserveApp` visible.
 */
export function presentInWidget(
  payload: AnyMediaPayload,
  store: {
    open: DesktopCommands['open']
    minimize: (appId: keyof typeof import('./registry').APPS) => string
    fullscreen: (appId: keyof typeof import('./registry').APPS) => string
    find: (appId: keyof typeof import('./registry').APPS) => { mode: string } | undefined
    getState: () => { instances: Array<{ id: string; appId: keyof typeof import('./registry').APPS; mode: string; exiting?: boolean }>; focusedId: string | null }
  },
  preserveApp?: keyof typeof import('./registry').APPS,
): string {
  const target = WIDGET_FOR[payload.kind]
  const wasPreserveFull = preserveApp ? store.find(preserveApp)?.mode === 'fullscreen' : false
  let reply = showInWidget(payload, store)
  if (reply.startsWith('no room')) {
    const desk = store.getState()
    const candidates = [...desk.instances]
      .reverse()
      .filter((it) => !it.exiting && it.mode !== 'minimized' && it.appId !== target && it.appId !== preserveApp)
      .sort((a, b) => (a.id === desk.focusedId ? 1 : b.id === desk.focusedId ? -1 : 0))
    for (const candidate of candidates) {
      store.minimize(candidate.appId)
      reply = showInWidget(payload, store)
      if (!reply.startsWith('no room')) break
    }
  }
  if (wasPreserveFull && !reply.startsWith('no room')) {
    store.fullscreen(target)
  }
  return reply
}

/** Tests only: start over from whatever storage holds now. */
export function resetInboxForTests() {
  state = loadInbox()
  docState = loadDocument()
  activeReader = state.article ? 'article' : state.image ? 'image' : docState ? 'document' : 'article'
  emit()
}
