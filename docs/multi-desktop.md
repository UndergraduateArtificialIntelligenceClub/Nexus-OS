# Nexus OS — Multiple Desktops / Pages Plan (Android-style)

> **Status:** Proposed (not yet implemented)  
> **Owner:** os-layout / window-manager modules  
> **Milestone:** M2 integration / M3 (after engine↔shell wiring #41)  
> **Reference:** Android home-screen pages, macOS Spaces, Windows Task View / Virtual Desktops

---

## 1. Current state

NEXUS has **one** desk: a single fixed-cell widget grid (6×4 roomy / 8×5 cozy / 10×6 dense) owned by `desktopStore`. Every open `AppInstance` lives on that one grid.

The shared `WindowState` / `DesktopSession` contract in `modules/window-state/types.ts` already carries `workspaceId` and `activeWorkspaceId`, and the agent has a `switch_workspace` tool — but the React shell never imports or renders that model, and there is no multi-page UI, pager, or per-page layout.

The grid density (`roomy`/`cozy`/`dense`) is a **global** setting; persistence is one `localStorage` key `nexus-desktop-v1` plus one SQLite row per workspace via `persist_workspace`.

---

## 2. Design goals

1. **Android-style pages:** swipe or key-switch between named desktops; each page has its own grid layout, open apps, and focused window.
2. **Per-page identity:** name, wallpaper/accent, optional "this app is everywhere" (sticky) flag.
3. **Same grid engine:** reuse `layout.ts` (`fits`/`findSlot`/`pack`) per page; density can stay global or become per-page.
4. **Agent parity:** `switch_workspace` tool moves between pages; `open_app`/`close_app` target the active page.
5. **No data loss:** switching pages keeps apps running (minimized/off-grid but alive), like Android keeping background activities.

---

## 3. Data model

### 3.1 New `DesktopPage` concept

```typescript
export interface DesktopPage {
  id: string                // e.g. 'page-1', 'work', 'personal'
  name: string              // user-visible: 'Main', 'Work', 'Media'
  wallpaper?: string        // color or asset id (future)
  stickyAppIds: AppId[]     // apps shown on every page (e.g. monitor, clock)
  // layout lives in DesktopState.pages[pageId].instances
}
```

### 3.2 Updated `DesktopState`

```typescript
export interface DesktopState {
  pages: Record<string, PageState>
  activePageId: string | null
  // kept for backwards compat / single-page fallback
  instances?: AppInstance[]   // deprecated; use pages[activePageId].instances
  focusedId: string | null
  searchResults?: ResultSet
  browserSearch?: { query: string; page?: SearchPayload }
  searchReader?: SearchResult
}

export interface PageState {
  instances: AppInstance[]
  focusedId: string | null
  density?: GridDensity       // optional per-page override of global density
}
```

Default: one page `desktop-1` ("Main") seeded from `defaultDesktop()`.

### 3.3 Sticky ("everywhere") apps

Apps in `stickyAppIds` render on every page at the same cell. Closing/minimizing on one page applies everywhere; opening on one page opens on all. This is how Android shows the dock/search bar on every home screen.

---

## 4. User experience

### 4.1 Switching pages
- **Keyboard:** `Mod+1`…`Mod+9` (see `docs/keyboard-bindings.md` `workspace-N`), `Mod+` / `Mod+Shift+` for next/prev.
- **Mouse/touch:** pager strip at the bottom (Android dots) — tap a dot to jump; swipe left/right to slide between pages (slide transition on the stage).
- **Agent:** `switch_workspace(workspace_id = pageId)`.

### 4.2 Pager UI
A bottom strip shows one dot per page; active dot filled. Tapping dots jumps. Long-press / right-click a dot → rename, reorder (drag), duplicate, delete (only if > 1 page and empty).

### 4.3 Per-page apps
Opening an app on page A does not show it on page B unless sticky. When you switch back to A, the app is exactly where you left it (mode, size, cell preserved). This matches Android's per-page app placement.

### 4.4 Empty-page handling
If you close everything on a page, the page stays (empty grid) so you don't lose your "workspace". `closeAll` minimizes all apps on the **active** page only.

---

## 5. Store API changes (`desktopStore`)

New commands (all return the usual string reply):

| Command | Purpose |
|---------|---------|
| `switchPage(pageId)` | Change active page; restore that page's grid/focus |
| `createPage(name)` | Add a new empty page, make it active |
| `removePage(pageId)` | Remove page if it has no open non-sticky apps |
| `renamePage(pageId, name)` |
| `reorderPages(ids)` | Drag-to-reorder pager dots |
| `setSticky(appId, pageId)` / toggle sticky | Add/remove app from `stickyAppIds` |
| `openOnPage(appId, pageId, size?)` | Open app on a specific page |
| `moveWindowToPage(windowId, pageId)` | Carry focused window to another page |
| `setPageDensity(pageId, density)` | Optional per-page density |

Existing commands (`open`, `close`, `minimize`, `fullscreen`, `resize`, `move`, `tidy`) now operate on the **active page's** instances, with sticky apps mirrored across pages.

Persistence: save each page under `nexus-desktop-v1` as `{ pages: {...}, activePageId }`, or one key per page `nexus-desktop-{pageId}`. SQLite `workspaces.layout` (issue #28, shipped) maps one row per page via `persist_workspace(name=pageId, layout=pageState)`.

---

## 6. IPC / agent changes

- Rust `ipc_dispatch` `switch_workspace` already forwards to shell via `nexus://ipc-request`; shell handler becomes `desktop.switchPage(request.args.workspace_id)`.
- Agent `switch_workspace` tool doc updated: "Switches the active virtual desktop (page)."
- `get_desktop_state` returns the active page's snapshot plus `activePageId` so the agent knows which page it's looking at.

---

## 7. Settings integration

Add to Settings → **Desk & Storage** (or a new **Desktops** section):
- List of pages: name, dot color, app count, sticky badge.
- Rename page, add page (`+`), remove page (disabled when only one page remains).
- Toggle sticky per app (from the apps list).
- Optional: per-page density dropdown.

---

## 8. Implementation phases

| Phase | Work |
|-------|------|
| 1 | `DesktopPage` type + `pages` shape in `desktopStore.tsx`; `switchPage` + `createPage`; keep single-page fallback working |
| 2 | Persistence: multi-page `localStorage` envelope + SQLite `workspaces` rows per page; `sanitizeDesktop` extended |
| 3 | UI: pager strip on `Desktop` stage, page dots, slide transition; `DesktopScreen` key handler for `Mod+1..9`, `Mod+`` / `Mod+Shift+`` |
| 4 | Sticky apps: mirror `stickyAppIds` instances across pages |
| 5 | Settings: pages list, rename, add/remove, sticky toggle |
| 6 | Agent: `switch_workspace` targets pages; `get_desktop_state` reports `activePageId` |

---

## 9. Open questions

- **Per-page density vs global:** density changes re-pack the grid (see `subscribeGridDensity`). Per-page density means switching pages may reshuffle; simpler to keep density global for M2, per-page optional later.
- **Sticky app conflicts:** two sticky apps requesting the same cell on a page → first wins, second re-packed. Document in settings.
- **Wallpaper per page:** defer to M3 visual polish; store `wallpaper` in `DesktopPage` now so it's not a breaking change later.
- **Mobile-style swipe on desktop:** touch-swipe between pages works on touchscreens; mouse drag-between-pages is a nice-to-have (defer).
