import type { ReactNode } from 'react'
import { SIZE_DIMS, sizeBucket, sizeDims, type PresetSize, type Size } from '@/wm/layout'
import { EmptyState } from '../overlays/EmptyState'

// WidgetTemplate: maps the size prop to content. Arbitrary WxH sizes resolve
// cleanly to the closest designed breakpoint bucket (or fallback), so widgets
// dynamically adapt as the user resizes them across the grid.

export interface WidgetTemplateProps {
  size: Size
  /** Content per preset or exact size. Custom non-preset sizes fall back to closest bucket, then `fallback`, then empty. */
  content: Partial<Record<PresetSize | Size, ReactNode>>
  /** Used when the current size has no entry. */
  fallback?: ReactNode
  /** Shown when there is nothing to show at all. */
  empty?: ReactNode
  className?: string
}

function pickContent(size: Size, content: WidgetTemplateProps['content'], fallback?: ReactNode): ReactNode | undefined {
  if (content[size] !== undefined) return content[size]
  // Preset breakpoints preserve explicit `fallback` -> `empty` semantics when omitted.
  if (size in SIZE_DIMS) return fallback
  const bucket = sizeBucket(size)
  if (content[bucket] !== undefined) return content[bucket]
  const { w, h } = sizeDims(size)
  const keys = Object.keys(content) as Size[]
  if (keys.length) {
    const best = [...keys].sort((a, b) => {
      const da = sizeDims(a)
      const db = sizeDims(b)
      return (Math.abs(da.w - w) + Math.abs(da.h - h)) - (Math.abs(db.w - w) + Math.abs(db.h - h))
    })[0]
    if (content[best] !== undefined) return content[best]
  }
  return fallback
}

export function WidgetTemplate({ size, content, fallback, empty, className }: WidgetTemplateProps) {
  const view = pickContent(size, content, fallback)
  return (
    <div className={className ?? 'nx-widget'}>
      {view ?? <EmptyState hint={empty ?? 'nothing here yet'} />}
    </div>
  )
}
