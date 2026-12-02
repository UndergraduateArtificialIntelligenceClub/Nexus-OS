# Nexus OS — Keyboard Bindings Plan (Hyprland-style Tiling)

> **Status:** Proposed (not yet implemented)  
> **Owner:** window-manager module (`feat:window-manager`) + settings module (`feat:os-layout`)  
> **Milestone:** M2 integration / M3 (after engine↔shell wiring #41 lands)  
> **Reference:** Hyprland, sway, i3 — dynamic tiling + focus-follows, adapted to NEXUS's fixed-cell widget grid

---

## 1. Current state

The shell already has a small hard-coded shortcut set (read-only display in Settings → keys):

| Shortcut | Action |
|----------|--------|
| `⌘K` (Mac) / `Ctrl+K` | Open spotlight (ask) |
| `/` | Open spotlight |
| `⌘M` / `Ctrl+M` | Minimize focused window |
| `⌘↵` / `Ctrl+Enter` | Fullscreen focused window |
| `Esc` | Leave fullscreen |
| `⌘.` / `Ctrl+. ` | Summon the dock |

These live as a static `KEYS` array in `apps/shell/frontend/src/internal-apps/settings/frontend/src/App.tsx` (lines ~104–110) and are handled in `Desktop.tsx` (`onKey`) and `MenuBar.tsx` (`MOD = IS_MAC ? '⌘' : 'Ctrl'`).

**What's missing vs. a Hyprland-style tiling shell:**

- No focus movement between windows (`hjkl` / arrows with modifier)
- No move/swap of windows across the grid with the keyboard
- No floating ↔ tiled toggle
- No per-window grow/shrink (resize via keyboard)
- No workspace/desktop switching (see `docs/multi-desktop.md`)
- No way for the user to change any shortcut; nothing is stored or validated
- No conflict detection between shortcuts

---

## 2. Design goals

1. **Hyprland-like tiling verbs:** focus, move, swap, resize, float, fullscreen, minimize, workspace switch — all from the keyboard.
2. **Fully customizable in Settings:** every action gets a user-editable binding persisted across sessions.
3. **Cross-platform:** `Mod` = `⌘` on macOS, `Ctrl` on Windows/Linux; `Shift`/`Alt` compose normally.
4. **Safe by default:** bindings are validated, conflicts are detected and surfaced, and typing in inputs overrides global shortcuts (same `isTyping` guard as today).
5. **Agent parity:** anything a keybinding does must also be expressible by the agent (store commands), so the NLU agent and keyboard stay consistent.

---

## 3. Data model

### 3.1 Keybinding definition (new module `modules/keybindings` or `apps/shell/frontend/src/keybindings`)

```typescript
// One action the shell can bind a key to.
export interface KeybindingAction {
  id: string                 // stable action id, e.g. 'focus-left'
  category: Category         // 'workspace' | 'window' | 'tiling' | 'system' | 'agent'
  label: string              // human label shown in settings
  description?: string
  default: KeyCombo          // platform-specific default
  handler: (desktop: DesktopStore, agent: AgentStore) => void
}

// A chord: modifiers + one key.
export interface KeyCombo {
  mod: boolean        // Mod (⌘/Ctrl)
  shift: boolean
  alt: boolean
  key: string         // single key, lowercased, e.g. 'k', 'arrowleft', '1'
}

// Parsed from a KeyboardEvent.
export function comboFromEvent(e: KeyboardEvent): KeyCombo | null
export function comboLabel(combo: KeyCombo): string  // '⌘K', 'Ctrl+Shift+H', …
```

### 3.2 Persisted user overrides

Store overrides in the same place settings already live: the engine's `engine_settings` SQLite table (key `keybindings`, JSON value), falling back to `localStorage` key `nexus-keybindings-v1` when the engine is offline. Shape:

```json
{
  "focus-left": { "mod": true, "shift": false, "alt": false, "key": "arrowleft" },
  "move-left":  { "mod": true, "shift": true,  "alt": false, "key": "arrowleft" }
}
```

Only overridden bindings are stored; everything else falls back to `default`.

### 3.3 Registry (the canonical action list)

A single `actions` map, consulted by:
- the global keydown listener (dispatch),
- the Settings keybinding editor (display + rebind),
- the agent's `runCommand`/`parseCommand` (optional NLU parity).

---

## 4. Proposed default bindings

All `Mod` = `⌘` on macOS, `Ctrl` elsewhere. Conflicts are checked at load; if two actions bind the same combo the later-registered one wins and a warning is logged.

### 4.1 Workspace / virtual desktops
*(wired to `docs/multi-desktop.md`)*

| Action | id | Default (Mac) | Default (Win/Linux) | Notes |
|--------|----|---------------|---------------------|-------|
| Switch to desktop 1–9 | `workspace-1` … `workspace-9` | `⌘1`…`⌘9` | `Ctrl+1`…`Ctrl+9` | Jump to page N |
| Move window to desktop 1–9 | `move-to-workspace-1` … | `⌘⇧1`…`⌘⇧9` | `Ctrl+Shift+1`… | Carry focused window |
| Next desktop | `workspace-next` | `⌘\`` | `Ctrl+\`` | Cycle forward |
| Previous desktop | `workspace-prev` | `⌘⇧\`` | `Ctrl+Shift+\`` | Cycle backward |
| New desktop / page | `workspace-new` | `⌘N` | `Ctrl+N` | Add a page |
| Close current desktop | `workspace-close` | `⌘⇧W` | `Ctrl+Shift+W` | If empty |

### 4.2 Window focus

| Action | id | Default (Mac) | Default (Win/Linux) |
|--------|----|---------------|---------------------|
| Focus left | `focus-left` | `⌘←` / `⌘H` | `Ctrl+←` / `Ctrl+H` |
| Focus right | `focus-right` | `⌘→` / `⌘L` | `Ctrl+→` / `Ctrl+L` |
| Focus up | `focus-up` | `⌘↑` / `⌘K` | `Ctrl+↑` / `Ctrl+K` |
| Focus down | `focus-down` | `⌘↓` / `⌘J` | `Ctrl+↓` / `Ctrl+J` |
| Focus next (history) | `focus-next` | `⌘Tab` | `Ctrl+Tab` |
| Focus previous | `focus-prev` | `⌘⇧Tab` | `Ctrl+Shift+Tab` |

### 4.3 Tiling / layout (grid)

| Action | id | Default (Mac) | Default (Win/Linux) | Notes |
|--------|----|---------------|---------------------|-------|
| Toggle floating | `toggle-floating` | `⌘⇧Space` | `Ctrl+Shift+Space` | Window leaves grid, free-floats |
| Toggle fullscreen | `toggle-fullscreen` | `⌘Enter` | `Ctrl+Enter` | Existing `⌘↵` behavior |
| Toggle minimize | `toggle-minimize` | `⌘M` | `Ctrl+M` | Existing behavior |
| Close focused | `close-focused` | `⌘W` | `Ctrl+W` | Same as `store.close(appId)` |
| Kill focused | `kill-focused` | `⌘⇧Q` | `Ctrl+Shift+Q` | Force remove |
| Move left | `move-left` | `⌘⇧←` / `⌘⇧H` | `Ctrl+Shift+←` / `Ctrl+Shift+H` | Swap/shift left |
| Move right | `move-right` | `⌘⇧→` / `⌘⇧L` | `Ctrl+Shift+→` / `Ctrl+Shift+L` | Swap/shift right |
| Move up | `move-up` | `⌘⇧↑` / `⌘⇧K` | `Ctrl+Shift+↑` / `Ctrl+Shift+K` | Swap/shift up |
| Move down | `move-down` | `⌘⇧↓` / `⌘⇧J` | `Ctrl+Shift+↓` / `Ctrl+Shift+J` | Swap/shift down |
| Grow focused | `grow` | `⌘⇧=` | `Ctrl+Shift==` | One cell bigger (respects min/max) |
| Shrink focused | `shrink` | `⌘⇧-` | `Ctrl+Shift+-` | One cell smaller |
| Center window | `center` | `⌘⇧C` | `Ctrl+Shift+C` | Re-center on grid |
| Reset size | `reset-size` | `⌘⇧R` | `Ctrl+Shift+R` | Back to app defaultSize |
| Tidy / repack all | `tidy` | `⌘⇧T` | `Ctrl+Shift+T` | `store.tidy()` |

### 4.4 System / launcher

| Action | id | Default (Mac) | Default (Win/Linux) | Notes |
|--------|----|---------------|---------------------|-------|
| Spotlight / ask | `spotlight` | `⌘K` | `Ctrl+K` | Existing |
| Summon dock | `dock` | `⌘.` | `Ctrl+.` | Existing |
| Open settings | `settings` | `⌘,` | `Ctrl+,` | Opens settings fullscreen |
| Show desktop (minimize all) | `show-desktop` | `⌘⇧D` | `Ctrl+Shift+D` | `closeAll`-like but restorable |
| Overview / task view | `overview` | `⌘⇧~` | `Ctrl+Shift+~` | Zoom out to see all pages |
| Toggle reduced motion | `reduced-motion` | `⌘⇧M` | `Ctrl+Shift+M` | Accessibility |

> Note: `⌘K` spotlight and `⌘.` dock remain the two "muscle memory" shortcuts and should stay bound by default even after this lands.

---

## 5. Settings UI: keybinding editor

Add a new **Keyboard** section to `SettingsApp` (wide layout only), next to "keys" (which becomes a read-only legend) or replacing it.

**Row design (per action):**

```
[ icon ]  Focus left                  [ Kbd capture box: ⌘← ]  [Reset to default]
                                        ↑ click to capture a new combo
```

Behavior:
1. Click the capture box → it shows "Press a key…" and listens for the next `keydown`.
2. Parse the combo; if it conflicts with another action's binding, show an inline warning ("conflicts with Move left") and refuse/suggest.
3. Press `Esc` while capturing → cancel.
4. Press `Backspace`/`Delete` while capturing → clear binding (action becomes unbound, uses default on reset).
5. Click "Reset to default" → remove user override, restore default.
6. Changes write to `engine_settings` (`keybindings`) via `PUT /api/v1/settings`, debounced; localStorage fallback when offline.
7. Rebind takes effect immediately (listener re-reads the registry).

**Categories** can be collapsible sections: Workspace, Window focus, Tiling, System.

---

## 6. Implementation plan & seams to touch

| Layer | File(s) | Change |
|-------|---------|--------|
| Contract | `modules/keybindings/` (new) or `apps/shell/frontend/src/keybindings.ts` | `KeybindingAction`, `KeyCombo`, parser, registry, defaults |
| Persistence | settings engine client `PUT /api/v1/settings` + `localStorage` | read/write `keybindings` JSON override map |
| Dispatch | `apps/shell/frontend/src/shell/Desktop.tsx` `onKey` | Replace the hard-coded `if/else` chain with `keybindings.dispatch(combo)`; keep `isTyping` guard |
| Store commands | `apps/shell/frontend/src/wm/desktopStore.tsx` | Add helpers: `focusAppId(id)`, `swap/applyMoveDirection`, `toggleFloating`, `grow/shrink`, `center`, `resetSize`, `showDesktop` |
| Agent parity | `runCommand.ts`, `parseCommand.ts` | Add NLU phrases ("focus left", "float terminal", "grow notes") mapping to the same store commands |
| Settings | `settings/frontend/src/App.tsx` | New `KeyboardSection` + capture input component |
| Tests | `desktopStore.test.ts`, new `keybindings.test.ts` | Unit tests for combo parsing, conflict detection, store helpers |

### 6.1 Store helpers to add (desktopStore)

```ts
const focusByDirection = (dir: 'left'|'right'|'up'|'down'): string  // reorder focusedId
const moveDirection = (appId: AppId, dir): string                    // swap/shift on grid
const toggleFloating = (appId: AppId): string                        // new mode 'floating' (see note below)
const grow = (appId: AppId): string
const shrink = (appId: AppId): string
const center = (appId: AppId): string
const resetSize = (appId: AppId): string
const showDesktop = (): string                                       // minimize all, remember to restore
```

**Floating mode note:** the current `AppMode` is `'widget' | 'fullscreen' | 'minimized'`. Add `'floating'` (window leaves the grid, positioned by x/y, on top). This ties into the Phase-5 native WM direction (`WindowState` already has `x/y/width/height` + `gridCol/gridRow`). Start with grid-cell floating (occupies cells but draws above) if free-ratio X/Y is too much for this milestone.

---

## 7. Open questions

- **`⌘K` spotlight vs `⌘K` focus-up:** if we bind focus-up to `⌘K`, spotlight must move. Recommendation: keep `⌘K` = spotlight (muscle memory), use `⌘↑`/`⌘H` style arrows + `HJKL` with `Mod` alone for focus.
- **Should `Mod+Shift+HJKL` move or resize?** Hyprland moves; browsers use `Ctrl+Shift+Tab` etc. Proposal: `Mod+Shift+arrows` = move window; `Mod+Shift+-/=` = grow/shrink. Clear and mnemonic.
- **Floating windows & the grid:** decide whether floating occupies grid cells (simpler, keeps packing invariant) or true free x/y (needs Phase-5 work). Recommend cells-first for M2, free x/y for Phase 5.
