import type { SearchPayload } from '@/internal-apps/browser/frontend/src/source'
// Desktop state: which apps are open, where they sit on the grid, and how they're shown.
// Every command returns a short reply the agent can say back to the user.
//
// The desk is now a set of named pages (virtual desktops). `state.instances` and
// `state.focusedId` always reflect the *active* page so the rest of the shell
// (WidgetGrid, chrome, the agent) keep seeing one desk. Switching pages swaps
// `instances` out from under them.
//
// Persistence (./workspacePersistence.ts): every change is written to the localStorage
// cache at once and, debounced, to SQLite `workspaces.layout` through the engine's
// `persist_workspace`. On launch the cache paints the desk, then the SQLite copy
// restores it if newer. Without the engine the cache alone keeps the layout.

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { allowsSize, getApp, isAppId, nearestSize, type AppId } from '@/apps/registry'
import type { ResultSet } from '@/internal-apps/search-results/fixtures'
import type { SearchResult } from '@/types/search'
import type { AppMode } from '@/apps/types'
import {
  COLS,
  ROWS,
  SIZE_ORDER,
  clampSize,
  findSlot,
  fits,
  intersecting,
  isSize,
  makeSize,
  pack,
  sizeDims,
  subscribeGridDensity,
  type Placement,
  type PresetSize,
  type Size,
  type Slot,
} from './layout'
import {
  createEngineWorkspaceBackend,
  createWorkspaceSync,
  makeEnvelope,
  readCache,
  writeCache,
  type WorkspaceBackend,
} from './workspacePersistence'
import { setSyncStatus } from './syncStatus'

export interface AppInstance extends Placement {
  appId: AppId
  mode: AppMode
  /** Playing its exit animation; removed from state once that finishes. */
  exiting?: boolean
}

export interface DesktopPage {
  id: string
  name: string
  /** Apps marked sticky are opened on every page when launched. */
  stickyAppIds: AppId[]
}

export interface PageState {
  instances: AppInstance[]
  focusedId: string | null
}

export interface DesktopState {
  pages: Record<string, PageState>
  activePageId: string | null
  /** Active page's instances — kept in sync with pages[activePageId] so the shell sees one desk. */
  instances: AppInstance[]
  focusedId: string | null
  /** App IDs that open on every page. */
  stickyAppIds: AppId[]
  /** Transient source content; only placements are saved to localStorage. */
  searchResults?: ResultSet
  browserSearch?: { query: string; page?: SearchPayload }
  searchReader?: SearchResult
}

/** A size, or one step up/down from the current size. */
export type SizeRequest = Size | 'up' | 'down'

const MODES: AppMode[] = ['widget', 'fullscreen', 'minimized', 'floating']

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

let seq = 0
const newId = (appId: AppId) => `${appId}-${Date.now().toString(36)}${++seq}`

const instance = (appId: AppId, size: Size, slot: Slot): AppInstance => ({
  id: newId(appId),
  appId,
  size,
  ...slot,
  mode: 'widget',
})

/** First launch: a single page called "Main" with a rich, mixed desk. */
export function defaultDesktop(): DesktopState {
  const instances = [
    instance('clock', '2x2', { col: 0, row: 0 }),
    instance('browser', '2x2', { col: 2, row: 0 }),
    instance('notes', '2x1', { col: 4, row: 0 }),
    instance('gallery', '1x2', { col: 4, row: 1 }),
    instance('timer', '1x1', { col: 5, row: 1 }),
    instance('wm', '2x1', { col: 0, row: 2 }),
    instance('files', '2x1', { col: 2, row: 2 }),
    instance('monitor', '1x1', { col: 5, row: 2 }),
    instance('calendar', '2x1', { col: 0, row: 3 }),
    instance('settings', '1x1', { col: 2, row: 3 }),
    instance('terminal', '2x1', { col: 3, row: 3 }),
  ]
  return {
    pages: {
      'desktop-1': { instances, focusedId: null },
    },
    activePageId: 'desktop-1',
    instances,
    focusedId: null,
    stickyAppIds: [],
  }
}

export type DesktopStore = ReturnType<typeof createDesktopStore>

export function createDesktopStore(initial: Partial<DesktopState>) {
  // Normalize legacy / partial states (tests, callers) into the multi-page shape.
  const pages: Record<string, PageState> = {}
  let activePageId: string | null = initial.activePageId ?? null
  if (isObject(initial.pages)) {
    for (const [id, p] of Object.entries(initial.pages)) {
      if (isObject(p) && Array.isArray(p.instances)) {
        pages[id] = {
          instances: [...p.instances],
          focusedId: p.focusedId ?? null,
        }
      }
    }
    if (!activePageId || !pages[activePageId]) activePageId = Object.keys(pages)[0] ?? null
  } else if (initial.instances) {
    pages['desktop-1'] = { instances: [...initial.instances], focusedId: initial.focusedId ?? null }
    activePageId = 'desktop-1'
  } else {
    pages['desktop-1'] = { instances: [], focusedId: null }
    activePageId = 'desktop-1'
  }
  if (!activePageId || !pages[activePageId]) {
    activePageId = Object.keys(pages)[0] ?? null
  }
  const active = pages[activePageId ?? 'desktop-1'] ?? pages[Object.keys(pages)[0] ?? 'desktop-1']
  const state: DesktopState = {
    pages,
    activePageId: activePageId ?? null,
    instances: active ? active.instances : [],
    focusedId: active ? active.focusedId : null,
    stickyAppIds: initial.stickyAppIds ?? [],
    searchResults: initial.searchResults,
    browserSearch: initial.browserSearch,
    searchReader: initial.searchReader,
  }

  let current = state
  const listeners = new Set<() => void>()

  const activePage = (): PageState | null => {
    if (!current.activePageId) return null
    return current.pages[current.activePageId] ?? null
  }

  /** Mirror the active page onto current.instances / current.focusedId. */
  const syncActive = (): void => {
    const page = activePage()
    current.instances = page ? page.instances : []
    current.focusedId = page ? page.focusedId : null
  }

  const set = (next: DesktopState) => {
    // Copy on write so every change produces a new state object that React's
    // external-store subscription can pick up.
    current = { ...next }
    syncActive()
    save(current)
    listeners.forEach((l) => l())
  }

  // --- queries ---

  const live = () => current.instances.filter((i) => !i.exiting)
  const onGrid = () => live().filter((i) => i.mode !== 'minimized' && i.mode !== 'floating')
  const find = (appId: AppId) => live().find((i) => i.appId === appId)
  const findAnywhere = (appId: AppId) => {
    for (const page of Object.values(current.pages)) {
      const it = page.instances.find((i) => i.appId === appId && !i.exiting)
      if (it) return it
    }
    return null
  }

  // --- updates ---

  /** Merges changed instances (matched by id) into the active page. */
  const update = (changed: AppInstance[], focusedId = current.focusedId) => {
    const page = activePage()
    if (!page) return
    const byId = new Map(changed.map((c) => [c.id, c]))
    const known = new Set(page.instances.map((i) => i.id))
    page.instances = [
      ...page.instances.map((i) => byId.get(i.id) ?? i),
      ...changed.filter((c) => !known.has(c.id)),
    ]
    page.focusedId = focusedId
    set(current)
  }

  /** Puts `it` on the active page's grid at `size`: its own spot if free, else any free spot, else repack everything. */
  const place = (it: AppInstance, size: Size): 'placed' | 'packed' | null => {
    const page = activePage()
    if (!page) return null
    const others = onGrid().filter((i) => i.id !== it.id)
    const slot = findSlot(others, size, undefined, { col: it.col, row: it.row })
    if (slot) {
      update([{ ...it, size, ...slot, mode: it.mode === 'minimized' ? 'widget' : it.mode }], it.id)
      return 'placed'
    }
    const packed = pack([...others, { ...it, size, mode: it.mode === 'minimized' ? 'widget' : it.mode }])
    if (!packed) return null
    update(packed, it.id)
    return 'packed'
  }

  const resolveSize = (appId: AppId, currentSize: Size, req: SizeRequest): Size => {
    if (req !== 'up' && req !== 'down') return nearestSize(appId, req)
    const sizes = [...getApp(appId).sizes].sort((a, b) => SIZE_ORDER.indexOf(a) - SIZE_ORDER.indexOf(b))
    const idx = sizes.indexOf(currentSize as PresetSize)
    if (idx !== -1) {
      return sizes[Math.min(sizes.length - 1, Math.max(0, idx + (req === 'up' ? 1 : -1)))]
    }
    const d = sizeDims(currentSize)
    const nextW = req === 'up' ? Math.min(COLS, d.w + 1) : Math.max(1, d.w - 1)
    return nearestSize(appId, `${nextW}x${d.h}` as Size)
  }

  // --- commands ---

  const open = (appId: AppId, req?: SizeRequest): string => {
    const { label, defaultSize } = getApp(appId)
    const page = activePage()
    if (!page) return 'no active desktop.'
    const existing = find(appId)
    if (existing?.mode === 'minimized') return restore(appId)
    if (existing) {
      if (req) return resize(appId, req)
      update([], existing.id)
      return `${label} is already here.`
    }
    const size = req && req !== 'up' && req !== 'down' ? nearestSize(appId, req) : defaultSize
    const slot = findSlot(onGrid(), size)
    const fresh = instance(appId, size, slot ?? { col: 0, row: 0 })
    let madeRoom = false
    if (slot) {
      update([fresh], fresh.id)
    } else {
      const packed = pack([...onGrid(), fresh])
      if (!packed && appId === 'search-results' && !req) return open(appId, '1x1')
      if (!packed) return `no room for ${label}. hide something first.`
      update(packed, fresh.id)
      madeRoom = true
    }
    // Sticky apps open on every page.
    if (current.stickyAppIds.includes(appId)) {
      for (const [pid, p] of Object.entries(current.pages)) {
        if (pid === current.activePageId) continue
        const already = p.instances.find((i) => i.appId === appId && i.mode !== 'minimized')
        if (!already) {
          const s2 = findSlot(p.instances.filter((i) => i.mode !== 'minimized' && !i.exiting), size)
          const f2 = instance(appId, size, s2 ?? { col: 0, row: 0 })
          const p2 = pack([...p.instances.filter((i) => i.mode !== 'minimized' && !i.exiting), f2])
          if (p2) {
            p.instances = p2
            if (!p.focusedId) p.focusedId = f2.id
          }
        }
      }
      set(current)
    }
    return madeRoom ? `made room and placed ${label}.` : `placed ${label}.`
  }

  const close = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.mode === 'minimized') remove(it.id)
    else update([{ ...it, exiting: true }], current.focusedId === it.id ? null : current.focusedId)
    // Sticky apps: close on every page.
    if (current.stickyAppIds.includes(appId)) {
      for (const p of Object.values(current.pages)) {
        p.instances = p.instances.filter((i) => i.id !== it.id)
      }
      set(current)
    }
    return `closed ${label}.`
  }

  const closeAll = (): string => {
    if (live().length === 0) return 'nothing to close.'
    const page = activePage()
    if (!page) return 'nothing to close.'
    page.instances = page.instances
      .filter((i) => i.mode !== 'minimized' || i.exiting)
      .map((i) => ({ ...i, exiting: true }))
    page.focusedId = null
    set(current)
    return 'cleared the desk.'
  }

  /** Drops an instance from the active page. The grid calls this when an exit animation finishes. */
  const remove = (id: string) => {
    const removed = current.instances.find((it) => it.id === id)
    const page = activePage()
    if (page) {
      page.instances = page.instances.filter((i) => i.id !== id)
      if (page.focusedId === id) page.focusedId = null
    }
    set({
      ...current,
      ...(removed?.appId === 'browser' && !find('browser') ? { searchReader: undefined } : {}),
      ...(removed?.appId === 'search-results' && !find('search-results') ? { searchResults: undefined } : {}),
    })
  }

  const resize = (appId: AppId, req: SizeRequest): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return open(appId, req)
    const size = resolveSize(appId, it.size, req)
    if (size === it.size) return `${label} is already ${size}.`
    if (it.mode === 'minimized') {
      update([{ ...it, size }])
      return `${label} will be ${size} when restored.`
    }
    const result = place(it, size)
    if (result === 'placed') return `${label} is now ${size}.`
    if (result === 'packed') return `rearranged to make ${label} ${size}.`
    return `not enough room to make ${label} ${size}.`
  }

  /** Drag-resize: set an exact size, in place. Never rearranges the desk. */
  const setSize = (appId: AppId, size: Size): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (!allowsSize(appId, size)) return `${label} can't be ${size}.`
    if (size === it.size) return `${label} is already ${size}.`
    if (it.mode === 'minimized') {
      update([{ ...it, size }])
      return `${label} will be ${size} when restored.`
    }
    const others = onGrid().filter((o) => o.id !== it.id)
    if (!fits(others, size, it)) return `not enough room to make ${label} ${size}.`
    update([{ ...it, size }], it.id)
    return `${label} is now ${size}.`
  }

  const minimize = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.mode === 'minimized') return `${label} is already minimized.`
    update([{ ...it, mode: 'minimized' }], current.focusedId === it.id ? null : current.focusedId)
    return `minimized ${label}.`
  }

  const restore = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.mode !== 'minimized') {
      update([], it.id)
      return `${label} is already on screen.`
    }
    const result = place(it, it.size)
    if (result) return `restored ${label}.`
    return `no room to restore ${label}. hide something first.`
  }

  const fullscreen = (appId: AppId): string => {
    const { label, fullscreen: supported } = getApp(appId)
    if (!supported) return `${label} doesn't have a fullscreen view.`
    let it = find(appId)
    if (!it || it.mode === 'minimized') {
      const reply = it ? restore(appId) : open(appId)
      it = find(appId)
      if (!it || it.mode === 'minimized') return reply
    }
    if (it.mode === 'fullscreen') return `${label} is already fullscreen.`
    const others = live()
      .filter((i) => i.mode === 'fullscreen')
      .map((i) => ({ ...i, mode: 'widget' as const }))
    update([...others, { ...it, mode: 'fullscreen' }], it.id)
    return `${label} is fullscreen.`
  }

  const exitFullscreen = (): string => {
    const full = live().filter((i) => i.mode === 'fullscreen')
    if (full.length === 0) return 'nothing is fullscreen.'
    update(full.map((i) => ({ ...i, mode: 'widget' as const })))
    return 'back to the grid.'
  }

  const focus = (id: string) => {
    const page = activePage()
    if (page) page.focusedId = id
    set(current)
  }

  // --- tiling / focus verbs ---

  const findFocused = (): AppInstance | null => {
    const id = current.focusedId
    return id ? current.instances.find((i) => i.id === id) ?? null : null
  }

  const centerOf = (it: AppInstance) => {
    const d = sizeDims(it.size)
    return { x: it.col + d.w / 2, y: it.row + d.h / 2 }
  }

  const gridCandidates = () =>
    current.instances.filter((i) => i.mode === 'widget' && !i.exiting)

  const focusByDirection = (dir: 'left' | 'right' | 'up' | 'down'): string => {
    const focused = findFocused()
    if (!focused || focused.mode !== 'widget') return 'nothing focusable is on the grid.'
    const f = centerOf(focused)
    const others = gridCandidates().filter((i) => i.id !== focused.id)
    const inDir = others.filter((it) => {
      const c = centerOf(it)
      if (dir === 'left') return c.x < f.x
      if (dir === 'right') return c.x > f.x
      if (dir === 'up') return c.y < f.y
      return c.y > f.y
    })
    if (inDir.length === 0) return `nothing to focus to the ${dir}.`
    const nearest = inDir.reduce((best, it) => {
      const cd = Math.hypot(centerOf(it).x - f.x, centerOf(it).y - f.y)
      const bd = Math.hypot(centerOf(best).x - f.x, centerOf(best).y - f.y)
      return cd < bd ? it : best
    })
    update([], nearest.id)
    return `focused ${getApp(nearest.appId).label}.`
  }

  const focusNext = (): string => {
    const grid = gridCandidates()
    if (grid.length === 0) return 'nothing on the grid.'
    const focused = findFocused()
    let idx = focused ? grid.findIndex((i) => i.id === focused.id) : -1
    idx = (idx + 1) % grid.length
    update([], grid[idx].id)
    return `focused ${getApp(grid[idx].appId).label}.`
  }

  const focusPrev = (): string => {
    const grid = gridCandidates()
    if (grid.length === 0) return 'nothing on the grid.'
    const focused = findFocused()
    let idx = focused ? grid.findIndex((i) => i.id === focused.id) : -1
    idx = (idx - 1 + grid.length) % grid.length
    update([], grid[idx].id)
    return `focused ${getApp(grid[idx].appId).label}.`
  }

  const toggleFloating = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    const next: AppMode = it.mode === 'floating' ? 'widget' : 'floating'
    update([{ ...it, mode: next }], current.focusedId === it.id ? it.id : current.focusedId)
    return next === 'floating' ? `floated ${label}.` : `returned ${label} to the grid.`
  }

  const grow = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    const d = sizeDims(it.size)
    return setSize(appId, makeSize(d.w + 1, d.h))
  }

  const shrink = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    const d = sizeDims(it.size)
    return setSize(appId, makeSize(Math.max(1, d.w - 1), Math.max(1, d.h - 1)))
  }

  const center = (appId: AppId): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    const d = sizeDims(it.size)
    const slot = { col: Math.floor((COLS - d.w) / 2), row: Math.floor((ROWS - d.h) / 2) }
    const others = onGrid().filter((i) => i.id !== it.id)
    if (!fits(others, it.size, slot)) return `not enough room to center ${label}.`
    update([{ ...it, ...slot }], it.id)
    return `centered ${label}.`
  }

  const resetSize = (appId: AppId): string => {
    const { label, defaultSize } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.size === defaultSize) return `${label} is already ${defaultSize}.`
    return setSize(appId, defaultSize)
  }

  const moveDirection = (appId: AppId, dir: 'left' | 'right' | 'up' | 'down'): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.mode !== 'widget') return `${label} isn't on the grid.`
    const f = centerOf(it)
    const others = gridCandidates().filter((i) => i.id !== it.id)
    const inDir = others.filter((t) => {
      const c = centerOf(t)
      if (dir === 'left') return c.x < f.x
      if (dir === 'right') return c.x > f.x
      if (dir === 'up') return c.y < f.y
      return c.y > f.y
    })
    if (inDir.length === 0) return `nothing to swap with to the ${dir}.`
    const nearest = inDir.reduce((best, t) => {
      const cd = Math.hypot(centerOf(t).x - f.x, centerOf(t).y - f.y)
      const bd = Math.hypot(centerOf(best).x - f.x, centerOf(best).y - f.y)
      return cd < bd ? t : best
    })
    update(
      [
        { ...it, col: nearest.col, row: nearest.row },
        { ...nearest, col: it.col, row: it.row },
      ],
      it.id
    )
    return `moved ${label} ${dir}.`
  }

  /** Drag-and-drop repositioning: a free cell takes the widget, an equal-size
   *  widget swaps with it, and a lone different-size widget steps aside. */
  const move = (appId: AppId, col: number, row: number): string => {
    const { label } = getApp(appId)
    const it = find(appId)
    if (!it) return `${label} isn't open.`
    if (it.mode === 'minimized') return `${label} is minimized — restore it first.`
    if (it.mode === 'fullscreen') return `${label} is fullscreen right now.`
    const d = sizeDims(it.size)
    const target = {
      col: Math.max(0, Math.min(COLS - d.w, col)),
      row: Math.max(0, Math.min(ROWS - d.h, row)),
    }
    if (target.col === it.col && target.row === it.row) return `${label} is already there.`
    const others = onGrid().filter((o) => o.id !== it.id)
    if (fits(others, it.size, target)) {
      update([{ ...it, ...target }], it.id)
      return `moved ${label}.`
    }
    const blockers = intersecting(others, it.size, target)
    if (blockers.length === 1) {
      const o = blockers[0]
      const rest = others.filter((x) => x.id !== o.id)
      const occupied = [...rest, { ...it, ...target }]
      const home = { col: it.col, row: it.row }
      if (o.size === it.size && fits(occupied, o.size, home)) {
        update([{ ...it, ...target }, { ...o, ...home }], it.id)
        return `swapped ${label} and ${getApp(o.appId).label}.`
      }
      const spot = fits(occupied, o.size, home) ? home : findSlot(occupied, o.size, undefined, home)
      if (spot) {
        update([{ ...it, ...target }, { ...o, ...spot }], it.id)
        return `moved ${label}; ${getApp(o.appId).label} stepped aside.`
      }
    }
    return `no room to put ${label} there.`
  }

  // --- multi-desktop (pages) ---

  let hiddenByDesktop: AppId[] = []
  const showDesktop = (): string => {
    const grid = onGrid()
    if (grid.length === 0) return 'desktop is already clear.'
    hiddenByDesktop = grid.map((i) => i.appId)
    for (const appId of hiddenByDesktop) minimize(appId)
    return 'cleared the desk.'
  }

  const hideDesktop = (): string => {
    if (hiddenByDesktop.length === 0) return 'nothing was hidden.'
    const toRestore = [...hiddenByDesktop]
    hiddenByDesktop = []
    let restored = 0
    for (const appId of toRestore) {
      const it = find(appId)
      if (it && it.mode === 'minimized') {
        const result = restore(appId)
        if (result.startsWith('restored')) restored++
      }
    }
    return restored === 0 ? 'nothing to restore.' : `restored ${restored} window${restored === 1 ? '' : 's'}.`
  }

  // Page metadata (names + sticky preference) kept beside the layouts.
  const pageMeta = new Map<string, { name: string; stickyAppIds: AppId[] }>()

  const initPageMeta = (pageId: string, name: string) => {
    if (!pageMeta.has(pageId)) pageMeta.set(pageId, { name, stickyAppIds: [] })
  }

  const getPagesMeta = (): DesktopPage[] =>
    Object.keys(current.pages).map((id) => {
      const m = pageMeta.get(id) ?? { name: id, stickyAppIds: [] }
      return { id, name: m.name, stickyAppIds: m.stickyAppIds }
    })

  const switchPage = (pageId: string): string => {
    const page = current.pages[pageId]
    if (!page) return `desktop "${pageId}" doesn't exist.`
    if (current.activePageId === pageId) return `already on ${pageMeta.get(pageId)?.name ?? pageId}.`
    current.activePageId = pageId
    // Sticky apps follow you: ensure every sticky app has a live instance on the target page.
    const sticky = pageMeta.get(pageId)?.stickyAppIds ?? []
    for (const appId of sticky) {
      const already = page.instances.find((i) => i.appId === appId && i.mode !== 'minimized')
      if (!already) {
        const size = getApp(appId).defaultSize
        const slot = findSlot(page.instances, size)
        const f = instance(appId, size, slot ?? { col: 0, row: 0 })
        page.instances = [...page.instances, f]
      }
    }
    syncActive()
    save(current)
    return `switched to ${pageMeta.get(pageId)?.name ?? pageId}.`
  }

  const createPage = (name: string): string => {
    const id = `desktop-${Date.now().toString(36)}`
    current.pages[id] = { instances: [], focusedId: null }
    initPageMeta(id, name)
    current.stickyAppIds = []
    return switchPage(id)
  }

  const removePage = (pageId: string): string => {
    const page = current.pages[pageId]
    if (!page) return `desktop "${pageId}" doesn't exist.`
    if (Object.keys(current.pages).length <= 1) return "can't remove the only desktop."
    const liveCount = page.instances.filter((i) => !i.exiting).length
    if (liveCount > 0) return `desktop "${pageMeta.get(pageId)?.name ?? pageId}" isn't empty. close its apps first.`
    delete current.pages[pageId]
    pageMeta.delete(pageId)
    if (current.activePageId === pageId) {
      current.activePageId = Object.keys(current.pages)[0] ?? null
    }
    syncActive()
    save(current)
    return `removed desktop "${pageMeta.get(pageId)?.name ?? pageId}".`
  }

  const renamePage = (pageId: string, name: string): string => {
    const page = current.pages[pageId]
    if (!page) return `desktop "${pageId}" doesn't exist.`
    initPageMeta(pageId, name)
    pageMeta.get(pageId)!.name = name
    save(current)
    return `renamed to ${name}.`
  }

  const setSticky = (appId: AppId, sticky: boolean): string => {
    const { label } = getApp(appId)
    for (const meta of pageMeta.values()) {
      if (sticky) {
        if (!meta.stickyAppIds.includes(appId)) meta.stickyAppIds.push(appId)
      } else {
        meta.stickyAppIds = meta.stickyAppIds.filter((a) => a !== appId)
      }
    }
    if (sticky && !current.stickyAppIds.includes(appId)) current.stickyAppIds.push(appId)
    else if (!sticky) current.stickyAppIds = current.stickyAppIds.filter((a) => a !== appId)
    save(current)
    return sticky ? `${label} will open on every desktop.` : `${label} stays on its own desktop.`
  }

  const openOnPage = (appId: AppId, pageId: string, req?: SizeRequest): string => {
    const page = current.pages[pageId]
    if (!page) return `desktop "${pageId}" doesn't exist.`
    const { label, defaultSize } = getApp(appId)
    const existing = page.instances.find((i) => i.appId === appId && !i.exiting)
    if (existing) return `${label} is already on ${pageMeta.get(pageId)?.name ?? pageId}.`
    const size = req && req !== 'up' && req !== 'down' ? nearestSize(appId, req) : defaultSize
    const others = page.instances.filter((i) => i.mode !== 'minimized' && !i.exiting)
    const slot = findSlot(others, size)
    const fresh = instance(appId, size, slot ?? { col: 0, row: 0 })
    const packed = slot ? null : pack([...others, fresh])
    if (slot) {
      page.instances = [...page.instances, fresh]
    } else if (packed) {
      page.instances = packed
    } else {
      return `no room for ${label} on ${pageMeta.get(pageId)?.name ?? pageId}.`
    }
    if (pageId === current.activePageId) {
      syncActive()
    }
    save(current)
    return `placed ${label} on ${pageMeta.get(pageId)?.name ?? pageId}.`
  }

  const moveWindowToPage = (windowId: string, pageId: string): string => {
    const page = current.pages[pageId]
    if (!page) return `desktop "${pageId}" doesn't exist.`
    const it = current.instances.find((i) => i.id === windowId && !i.exiting)
    if (!it) return 'window not found.'
    if (current.activePageId === pageId) return "that window's already here."
    const others = page.instances.filter((i) => !i.exiting)
    const d = sizeDims(it.size)
    const slot = findSlot(others, it.size)
    if (!slot) return `no room on ${pageMeta.get(pageId)?.name ?? pageId} for ${getApp(it.appId).label}.`
    const pageIdFrom = current.activePageId
    const fromPage = pageIdFrom ? current.pages[pageIdFrom] : null
    if (fromPage) fromPage.instances = fromPage.instances.filter((i) => i.id !== windowId)
    page.instances = [...others, { ...it, ...slot }]
    if (pageIdFrom === current.activePageId) syncActive()
    save(current)
    return `moved ${getApp(it.appId).label} to ${pageMeta.get(pageId)?.name ?? pageId}.`
  }

  const tidy = (): string => {
    const grid = onGrid()
    const packed = pack(grid)
    if (!packed || packed.every((p, i) => p.col === grid[i].col && p.row === grid[i].row)) return 'already tidy.'
    update(packed)
    return 'tidied up.'
  }

  /** Replace the whole desk with a saved one (restore on launch). */
  const hydrate = (next: DesktopState) => {
    set({
      pages: next.pages,
      activePageId: next.activePageId,
      instances: next.pages?.[next.activePageId ?? '']?.instances ?? [],
      focusedId: next.pages?.[next.activePageId ?? '']?.focusedId ?? null,
      stickyAppIds: next.stickyAppIds ?? [],
      searchResults: next.searchResults,
      browserSearch: next.browserSearch,
      searchReader: next.searchReader,
    })
    // Rebuild page meta names from saved pages (they carry no meta; keep ids as names).
    for (const id of Object.keys(next.pages)) initPageMeta(id, id)
  }

  return {
    startBrowserSearch(query: string, page?: SearchPayload) {
      const reply = open('browser')
      const browser = find('browser')
      if (!browser || browser.mode === 'minimized') return reply
      if (browser.mode !== 'fullscreen') exitFullscreen()
      set({ ...current, searchReader: undefined, browserSearch: { query, page } })
      return 'Searching the web.'
    },
    consumeBrowserSearch() {
      const request = current.browserSearch
      if (request) set({ ...current, browserSearch: undefined })
      return request
    },
    presentSearch(data: ResultSet) {
      const message = open('search-results')
      const it = find('search-results')
      if (!it || it.mode === 'minimized') return message
      if (it.mode !== 'fullscreen') exitFullscreen()
      set({ ...current, searchResults: data, searchReader: undefined })
    },
    openSearchReader(hit: SearchResult) {
      const message = fullscreen('browser')
      if (find('browser')?.mode !== 'fullscreen') return message
      set({ ...current, searchReader: hit })
    },
    leaveSearchReader() {
      set({ ...current, searchReader: undefined })
      exitFullscreen()
      open('search-results')
    },
    getState: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    find,
    findAnywhere,
    open,
    close,
    closeAll,
    remove,
    resize,
    setSize,
    minimize,
    restore,
    fullscreen,
    exitFullscreen,
    focus,
    move,
    tidy,
    hydrate,
    focusByDirection,
    focusNext,
    focusPrev,
    findFocused,
    toggleFloating,
    grow,
    shrink,
    center,
    resetSize,
    moveDirection,
    getPages: getPagesMeta,
    switchPage,
    createPage,
    removePage,
    renamePage,
    setSticky,
    openOnPage,
    moveWindowToPage,
    showDesktop,
    hideDesktop,
  }
}

// --- persistence ---

/** Write-through to the localStorage cache. The SQLite copy is synced by the provider. */
function save(state: DesktopState) {
  writeCache(makeEnvelope(state))
}

/** Last cached desktop, cleaned up. Falls back to the default layout if it's missing or broken. */
export function loadDesktop(): DesktopState {
  const cached = readCache()
  return (cached && sanitizeDesktop(cached.session)) ?? defaultDesktop()
}

/**
 * Validate an untrusted saved desk (cache or SQLite). Accepts the new multi-page
 * shape `{ pages, activePageId, ... }` and the legacy single-page shape
 * `{ instances, focusedId }` (migrated to one page). Drops unknown apps, sizes
 * and duplicates, and re-packs if the layout no longer fits. Null if unusable.
 */
export function sanitizeDesktop(raw: unknown): DesktopState | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>

  const pagesRaw = r.pages
  let pages: Record<string, PageState> = {}
  let activePageId: string | null = null

  if (isObject(pagesRaw)) {
    // New multi-page shape.
    activePageId = typeof r.activePageId === 'string' ? r.activePageId : null
    for (const [id, pageRaw] of Object.entries(pagesRaw)) {
      if (!isObject(pageRaw)) continue
      const { instances, focusedId } = pageRaw as Record<string, unknown>
      if (!Array.isArray(instances)) continue
      const valid: AppInstance[] = []
      const seen = new Set<AppId>()
      for (const inst of instances) {
        if (!inst || typeof inst !== 'object') continue
        const { id, appId, size, col, row, mode } = inst as Record<string, unknown>
        if (typeof id !== 'string' || !isAppId(appId) || seen.has(appId)) continue
        if (!isSize(size)) continue
        const clampedSize = nearestSize(appId, clampSize(size))
        if (!Number.isInteger(col) || !Number.isInteger(row)) continue
        seen.add(appId)
        valid.push({
          id,
          appId,
          size: clampedSize,
          col: col as number,
          row: row as number,
          mode: MODES.includes(mode as AppMode) ? (mode as AppMode) : 'widget',
        })
      }
      const grid = valid.filter((i) => i.mode !== 'minimized' && i.mode !== 'floating')
      const validLayout = grid.every((it, idx) => fits(grid.slice(0, idx), it.size, it))
      const finalInstances = validLayout ? valid : (pack(grid) ?? [])
      pages[id] = {
        instances: finalInstances,
        focusedId:
          typeof focusedId === 'string' && finalInstances.some((i) => i.id === focusedId) ? focusedId : null,
      }
    }
    if (!activePageId || !pages[activePageId]) {
      activePageId = Object.keys(pages)[0] ?? null
    }
  } else if (Array.isArray(r.instances)) {
    // Legacy single-page shape: migrate to one page.
    const instances = r.instances as unknown[]
    const valid: AppInstance[] = []
    const seen = new Set<AppId>()
    for (const inst of instances) {
      if (!inst || typeof inst !== 'object') continue
      const { id, appId, size, col, row, mode } = inst as Record<string, unknown>
      if (typeof id !== 'string' || !isAppId(appId) || seen.has(appId)) continue
      if (!isSize(size)) continue
      const clampedSize = nearestSize(appId, clampSize(size))
      if (!Number.isInteger(col) || !Number.isInteger(row)) continue
      seen.add(appId)
      valid.push({
        id,
        appId,
        size: clampedSize,
        col: col as number,
        row: row as number,
        mode: MODES.includes(mode as AppMode) ? (mode as AppMode) : 'widget',
      })
    }
    const grid = valid.filter((i) => i.mode !== 'minimized' && i.mode !== 'floating')
    const finalInstances = grid.every((it, idx) => fits(grid.slice(0, idx), it.size, it))
      ? valid
      : (pack(grid) ?? [])
    pages['desktop-1'] = {
      instances: finalInstances,
      focusedId:
        typeof r.focusedId === 'string' && finalInstances.some((i) => i.id === r.focusedId)
          ? (r.focusedId as string)
          : null,
    }
    activePageId = 'desktop-1'
  } else {
    return null
  }

  if (!pages || Object.keys(pages).length === 0) return null
  if (!activePageId || !pages[activePageId]) activePageId = Object.keys(pages)[0] ?? null
  const page = pages[activePageId!]
  const stickyAppIds = Array.isArray(r.stickyAppIds) ? (r.stickyAppIds as string[]).filter(isAppId) : []

  return {
    pages,
    activePageId,
    instances: page ? page.instances : [],
    focusedId: page ? page.focusedId : null,
    stickyAppIds,
  }
}

// --- React binding ---

export const DesktopContext = createContext<DesktopStore | null>(null)

const defaultBackend = (): WorkspaceBackend | null =>
  // Tests never reach a real engine (a dev engine on :8000 would get their layouts).
  import.meta.env.MODE === 'test' ? null : createEngineWorkspaceBackend()

export function DesktopProvider({
  children,
  initial,
  backend,
}: {
  children: ReactNode
  initial?: DesktopState
  /** Where the SQLite copy lives. Defaults to the engine; null keeps it localStorage-only. */
  backend?: WorkspaceBackend | null
}) {
  const [store] = useState(() => createDesktopStore(initial ?? loadDesktop()))
  const [remote] = useState(() => (backend === undefined ? defaultBackend() : backend))

  useEffect(() => {
    if (!remote) return
    const sync = createWorkspaceSync(store, {
      backend: remote,
      sanitize: sanitizeDesktop,
      onStatus: setSyncStatus,
    })
    void sync.start()
    const onPageHide = () => void sync.flush({ keepalive: true })
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') onPageHide()
    }
    window.addEventListener('pagehide', onPageHide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      document.removeEventListener('visibilitychange', onVisibility)
      sync.dispose()
    }
  }, [store, remote])

  // A density change re-shapes the grid; tidy re-packs onto it right away so
  // nothing is left off-board until the next command.
  useEffect(() => subscribeGridDensity(() => void store.tidy()), [store])

  return <DesktopContext.Provider value={store}>{children}</DesktopContext.Provider>
}

/** The desktop store plus its current state (re-renders on every change). */
export function useDesktop() {
  const store = useContext(DesktopContext)
  if (!store) throw new Error('useDesktop must be used inside <DesktopProvider>')
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return { state, store }
}
