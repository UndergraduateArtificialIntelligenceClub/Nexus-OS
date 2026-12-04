import type { ComponentType } from 'react'
import type { PresetSize, Size } from '@/wm/layout'

/** How an open app is shown. Minimized apps leave the grid but keep running. */
export type AppMode = 'widget' | 'fullscreen' | 'minimized' | 'floating'

/** Props every app component receives from the shell. */
export interface AppProps {
  instanceId: string
  size: Size
  mode: AppMode
}

export interface AppDef {
  label: string
  /** Short ASCII mark for the dock and spotlight, e.g. '[#]'. */
  glyph: string
  /** Named layout presets offered in Spotlight & quick-resize controls. */
  sizes: PresetSize[]
  defaultSize: Size
  /** Minimum cell footprint (defaults to 1x1); users can resize freely up to the grid. */
  minSize?: { w: number; h: number }
  /** Words the agent matches on, e.g. "show my notepad". */
  aliases: string[]
  /** Has a layout for fullscreen mode. */
  fullscreen: boolean
  /** 'mvp' apps come from the todo doc; 'later' ones are extras. */
  phase: 'mvp' | 'later'
  component: ComponentType<AppProps>
  // No `actions` field, by decision (#59): agent actions are engine tools (registry + policy +
  // gateway), app effects are ui.command mappings, scheduled work is a duty.
  // See docs/automations/duties-and-actions.md §5.
}
