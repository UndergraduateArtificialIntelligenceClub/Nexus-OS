// Fixed widget grid. Widgets never move freely: the system places them in cells.
// Cells have a 160px design box; fitGrid stretches them to fill the window.
//
// The desk's density — how many cells it has — is a user setting (Settings →
// desk & storage → grid). Roomy keeps the original 6×4 (bigger widgets);
// cozy and dense add cells so each widget takes less room. COLS and ROWS are
// live bindings: every reader below uses the CURRENT density, so the packing
// engine, bounds checks and persistence all follow the setting. sanitizeDesktop
// re-packs a desk whose saved grid no longer fits, and DesktopProvider tidies
// on every density change.

export type GridDensity = 'roomy' | 'cozy' | 'dense'

/** The cells each density offers. Roomy is the milestone 6×4 contract. */
export const GRID_DENSITIES: ReadonlyArray<{ id: GridDensity; label: string; cols: number; rows: number }> = [
  { id: 'roomy', label: 'roomy (6×4)', cols: 6, rows: 4 },
  { id: 'cozy', label: 'cozy (8×5)', cols: 8, rows: 5 },
  { id: 'dense', label: 'dense (10×6)', cols: 10, rows: 6 },
]

const DENSITY_KEY = 'nexus-grid'

function savedDensity(): GridDensity {
  try {
    const v = localStorage.getItem(DENSITY_KEY)
    return v === 'cozy' || v === 'dense' ? v : 'roomy'
  } catch {
    return 'roomy'
  }
}

let density: GridDensity = savedDensity()
const cellsOf = (d: GridDensity) => GRID_DENSITIES.find((g) => g.id === d)!

export let COLS = cellsOf(density).cols
export let ROWS = cellsOf(density).rows

export function gridDensity(): GridDensity {
  return density
}

/** The current grid's dimensions as a readable label, e.g. `6 × 4`. */
export function gridLabel(): string {
  return `${COLS} × ${ROWS}`
}

const densityListeners = new Set<() => void>()

export function subscribeGridDensity(listener: () => void): () => void {
  densityListeners.add(listener)
  return () => densityListeners.delete(listener)
}

export function setGridDensity(next: GridDensity): void {
  if (next === density) return
  density = next
  const cells = cellsOf(next)
  COLS = cells.cols
  ROWS = cells.rows
  try {
    // Roomy is the default: an absent key means "roomy", like the theme.
    if (next === 'roomy') localStorage.removeItem(DENSITY_KEY)
    else localStorage.setItem(DENSITY_KEY, next)
  } catch {
    /* storage unavailable; the choice lasts for this visit only */
  }
  for (const listener of densityListeners) listener()
}

export const CELL = 160
export const GAP = 16

/** Named design buckets apps use as layout breakpoints. */
export type PresetSize = '1x1' | '2x1' | '1x2' | '2x2' | '4x2'
/** Widget footprint in cells, written columns x rows (any WxH within the grid). */
export type Size = `${number}x${number}`
/** Smallest to largest preset sizes. */
export const SIZE_ORDER: PresetSize[] = ['1x1', '2x1', '1x2', '2x2', '4x2']
export const SIZE_DIMS: Record<PresetSize, { w: number; h: number }> = {
  '1x1': { w: 1, h: 1 },
  '2x1': { w: 2, h: 1 },
  '1x2': { w: 1, h: 2 },
  '2x2': { w: 2, h: 2 },
  '4x2': { w: 4, h: 2 },
}

const SIZE_RE = /^([1-9]\d*)x([1-9]\d*)$/
const MAX_SPAN = 12

export function parseSize(v: unknown): { w: number; h: number } | null {
  if (typeof v !== 'string') return null
  if (v in SIZE_DIMS) return SIZE_DIMS[v as PresetSize]
  const match = SIZE_RE.exec(v)
  if (!match) return null
  const w = Number(match[1])
  const h = Number(match[2])
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > MAX_SPAN || h > MAX_SPAN) {
    return null
  }
  return { w, h }
}

export function sizeDims(size: Size): { w: number; h: number } {
  return parseSize(size) ?? { w: 1, h: 1 }
}

export function makeSize(w: number, h: number): Size {
  return `${Math.max(1, Math.round(w))}x${Math.max(1, Math.round(h))}`
}

export function clampSize(size: Size, maxW = COLS, maxH = ROWS): Size {
  const d = sizeDims(size)
  return makeSize(Math.min(maxW, Math.max(1, d.w)), Math.min(maxH, Math.max(1, d.h)))
}

/** Map any arbitrary WxH footprint onto the closest responsive layout preset. */
export function sizeBucket(size: Size): PresetSize {
  if (size in SIZE_DIMS) return size as PresetSize
  const { w, h } = sizeDims(size)
  if (w === 1 && h === 1) return '1x1'
  if (w >= 3 && h >= 2) return '4x2'
  if (w >= 2 && h >= 2) return '2x2'
  if (w > h) return '2x1'
  return '1x2'
}

export const isSize = (v: unknown): v is Size => parseSize(v) !== null

export interface Slot {
  col: number
  row: number
}

export interface Placement extends Slot {
  id: string
  size: Size
}

/** Logical pixel length of a span of cells (`cell` is that axis's cell size). */
export const span = (cells: number, cell = CELL) => cells * cell + (cells - 1) * GAP
/** Logical pixel offset of a cell index. */
export const offset = (index: number, cell = CELL) => index * (cell + GAP)

/** The design board: every cell at its 160px design box (at module load). */
export const GRID_W = span(COLS)
export const GRID_H = span(ROWS)

/** Zoom bounds for the whole board. */
export const MIN_SCALE = 0.3
export const MAX_SCALE = 1.8
/** How far a cell may grow past its design box along one axis. Big enough that
 *  the board fills the stage on large and ultrawide windows instead of leaving
 *  bands of margin on every side. */
export const MAX_CELL_STRETCH = 2.6

/** How the board sits in a stage: a zoom, plus each axis's logical cell size. */
export interface GridGeometry {
  scale: number
  cellW: number
  cellH: number
}

/**
 * Fits the board to a stage of `width`×`height` screen pixels. The zoom comes
 * from the design board, so a cell is never smaller than the 160px box apps are
 * designed for; then whichever axis still has room stretches its cells (up to
 * MAX_CELL_STRETCH) so wide and tall windows fill out instead of leaving bands.
 */
export function fitGrid(width: number, height: number): GridGeometry {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
  // Live spans: the design board follows the current density.
  const scale = clamp(Math.min(width / span(COLS), height / span(ROWS)), MIN_SCALE, MAX_SCALE)
  const stretch = (room: number, cells: number) =>
    clamp((room / scale - (cells - 1) * GAP) / cells, CELL, CELL * MAX_CELL_STRETCH)
  return { scale, cellW: stretch(width, COLS), cellH: stretch(height, ROWS) }
}

function occupancy(items: Placement[], excludeId?: string) {
  const grid = Array.from({ length: ROWS }, () => Array<boolean>(COLS).fill(false))
  for (const it of items) {
    if (it.id === excludeId) continue
    const d = sizeDims(it.size)
    for (let r = it.row; r < Math.min(ROWS, it.row + d.h); r++)
      for (let c = it.col; c < Math.min(COLS, it.col + d.w); c++) grid[r][c] = true
  }
  return grid
}

export function fits(items: Placement[], size: Size, slot: Slot, excludeId?: string) {
  const d = sizeDims(size)
  if (slot.col < 0 || slot.row < 0 || slot.col + d.w > COLS || slot.row + d.h > ROWS) return false
  const grid = occupancy(items, excludeId)
  for (let r = slot.row; r < slot.row + d.h; r++)
    for (let c = slot.col; c < slot.col + d.w; c++) if (grid[r][c]) return false
  return true
}

/** First free slot in reading order, trying `prefer` first. */
export function findSlot(items: Placement[], size: Size, excludeId?: string, prefer?: Slot): Slot | null {
  if (prefer && fits(items, size, prefer, excludeId)) return { col: prefer.col, row: prefer.row }
  for (let row = 0; row < ROWS; row++)
    for (let col = 0; col < COLS; col++) if (fits(items, size, { col, row }, excludeId)) return { col, row }
  return null
}

/** Re-places every item, biggest first. Returns null if they can't all fit. */
export function pack<T extends Placement>(items: T[]): T[] | null {
  const area = (p: Placement) => {
    const d = sizeDims(p.size)
    return d.w * d.h
  }
  const placed: T[] = []
  for (const it of [...items].sort((a, b) => area(b) - area(a))) {
    const slot = findSlot(placed, it.size)
    if (!slot) return null
    placed.push({ ...it, ...slot })
  }
  return items.map((it) => placed.find((p) => p.id === it.id)!)
}

/** Items whose cells intersect a w×h widget dropped at `slot` (the drag blockers). */
export function intersecting<T extends Placement>(items: T[], size: Size, slot: Slot, excludeId?: string): T[] {
  const d = sizeDims(size)
  return items.filter((it) => {
    if (it.id === excludeId) return false
    const o = sizeDims(it.size)
    return it.col < slot.col + d.w && slot.col < it.col + o.w && it.row < slot.row + d.h && slot.row < it.row + o.h
  })
}

/** Nearest cell anchor for a logical pixel point, clamped so a w×h widget stays on the board. */
export function snapToCell(px: number, py: number, w: number, h: number, cellW = CELL, cellH = CELL): Slot {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v))
  return {
    col: clamp(Math.round(px / (cellW + GAP)), COLS - w),
    row: clamp(Math.round(py / (cellH + GAP)), ROWS - h),
  }
}
