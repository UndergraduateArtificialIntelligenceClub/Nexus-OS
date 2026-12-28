# GitHub Issues Plan — Keyboard Bindings, Multi-Desktop & Extra Features

> This is a ready-to-copy plan for creating the GitHub issues that correspond to the work in this session. I cannot write to GitHub directly, so use this file to create the issues manually with the labels shown.
>
> Existing module labels (from `docs/ISSUES.md` §1): `feat:os-layout`, `feat:window-manager`, `feat:voice`, `feat:automations`, `feat:gestures`, `feat:vision`, `feat:agents-manager`, `feat:memory`, `feat:search`, `feat:integration`.
>
> **New label to add:** `feat:extra-features` — for capabilities that are NOT part of the main core modules (window manager, os layout, voice, gestures, vision, agents, memory, search, integration, automations). Use this for "extra things" so they don't clutter the core module backlog.

---

## A. Keyboard bindings (Hyprland-style tiling) — CODE ALREADY WRITTEN

Files added/changed:
- `apps/shell/frontend/src/keybindings.ts` (new) — chord parser, registry, defaults, conflict detection, persistence
- `apps/shell/frontend/src/wm/desktopStore.tsx` — focus/move/swap/grow/shrink/center/reset-size/toggle-floating/show-desktop + `floating` mode
- `apps/shell/frontend/src/shell/Desktop.tsx` — dispatch mod+key chords through keybindings
- `apps/shell/frontend/src/shell/agent/parseCommand.ts` + `runCommand.ts` — NLU parity ("focus left", "float notes", …)
- `apps/shell/frontend/src/internal-apps/settings/frontend/src/App.tsx` + `settings.css` — keybinding editor (capture/rebind/reset)
- `apps/shell/frontend/src/keybindings.test.ts` (new) — 9 tests
- `docs/keyboard-bindings.md` — spec

### Issue A1: Keybinding registry + chord parser + defaults
- **Title:** feat(window-manager): keybinding registry, chord parser and Hyprland-style default bindings
- **Module label:** `feat:window-manager`
- **Priority:** `p1`
- **Milestone:** M2 (or M3)
- **Body:** Implement `apps/shell/frontend/src/keybindings.ts` with `KeyCombo`, `KeybindingAction`, a default registry (focus/move/swap/grow/shrink/fullscreen/minimize/close/workspaces/system), combo parsing from `KeyboardEvent`, `comboLabel`, conflict detection, and localStorage persistence (`nexus-keybindings-v1`). Default chords: `Mod` = ⌘ macOS / Ctrl elsewhere; `Mod+K` spotlight, `Mod+M` minimize, `Mod+Enter` fullscreen, `Mod+arrows` focus, `Mod+Shift+arrows` move, `Mod+Shift+-/=` grow/shrink, `Mod+1..9` workspaces, etc.

### Issue A2: Store tiling commands + floating mode
- **Title:** feat(window-manager): tiling store commands (focus/move/grow/shrink/float/tidy)
- **Module label:** `feat:window-manager`
- **Priority:** `p1`
- **Milestone:** M2
- **Body:** Add to `desktopStore`: `focusByDirection`, `focusNext/Prev`, `findFocused`, `moveDirection`, `toggleFloating`, `grow`, `shrink`, `center`, `resetSize`, `showDesktop`/`hideDesktop`. Add `floating` to `AppMode`. Floating apps leave the grid.

### Issue A3: Wire keybindings into Desktop keydown listener
- **Title:** feat(window-manager): dispatch mod+key chords via keybinding registry
- **Module label:** `feat:window-manager`
- **Priority:** `p1`
- **Milestone:** M2
- **Body:** Replace the hard-coded keydown chain in `Desktop.tsx` with `keybindings.dispatch`. Keep `⌘K` spotlight toggle, `/` spotlight, and Escape-to-exit-fullscreen. Guard against firing while Spotlight is open and while typing in inputs.

### Issue A4: Agent NLU parity for tiling verbs
- **Title:** feat(window-manager): agent NLU for focus/float/grow/shrink/center
- **Module label:** `feat:window-manager`
- **Priority:** `p2`
- **Milestone:** M2
- **Body:** Add commands to `parseCommand.ts`/`runCommand.ts` so "focus left", "float notes", "grow clock", "center browser", "reset size timer", "close focused", "show desktop" map to the same store commands as the keybindings.

### Issue A5: Settings keybinding editor
- **Title:** feat(os-layout): user-customizable keybindings in Settings
- **Module label:** `feat:os-layout`
- **Priority:** `p1`
- **Milestone:** M2/M3
- **Body:** Add a "keyboard bindings" section to the Settings app listing every action grouped by category (workspaces, window focus, tiling, system), with a click-to-capture rebind input, conflict warnings, reset-to-default, and automatic persistence. Keep the existing read-only `KEYS` legend so the current settings test stays green.

---

## B. Multiple desktops / virtual pages (Android-style) — CODE ALREADY WRITTEN

Files changed:
- `apps/shell/frontend/src/wm/desktopStore.tsx` — `DesktopPage`, `PageState`, `pages` + `activePageId` shape, `switchPage`/`createPage`/`removePage`/`renamePage`/`setSticky`/`openOnPage`/`moveWindowToPage`, sticky apps follow you, legacy single-page migration in `sanitizeDesktop`
- `apps/shell/frontend/src/wm/workspacePersistence.ts` — `toSaved` now persists pages + stickyAppIds, strips `exiting` from pages
- `apps/shell/frontend/src/wm/testing/gridInvariants.ts` + test fixtures — multi-page `savedForm`/invariants
- `docs/multi-desktop.md` — spec

### Issue B1: Multi-page desktop state model
- **Title:** feat(os-layout): multiple desktops / virtual pages state model
- **Module label:** `feat:os-layout`
- **Priority:** `p1`
- **Milestone:** M2/M3
- **Body:** Restructure `DesktopState` to `{ pages, activePageId, instances (active page), focusedId, stickyAppIds }`. `state.instances`/`focusedId` always reflect the active page. `defaultDesktop()` seeds one page "Main". `sanitizeDesktop` accepts both the new multi-page shape and the legacy single-page shape (migration).

### Issue B2: Page lifecycle commands
- **Title:** feat(os-layout): switch/create/remove/rename desktop pages
- **Module label:** `feat:os-layout`
- **Priority:** `p1`
- **Milestone:** M2/M3
- **Body:** Implement `switchPage`, `createPage`, `removePage` (protected: can't remove the only page or a non-empty page), `renamePage`. Sticky apps are ensured on the target page when switching.

### Issue B3: Sticky apps + cross-page moves
- **Title:** feat(os-layout): sticky apps and moving windows between pages
- **Module label:** `feat:os-layout`
- **Priority:** `p2`
- **Milestone:** M3
- **Body:** `setSticky(appId, bool)` marks apps to open on every page. `openOnPage`/`moveWindowToPage` place or carry a window to a specific page.

### Issue B4: Pager UI + workspace keyboard switching
- **Title:** feat(os-layout): pager UI and Mod+1..9 workspace switching
- **Module label:** `feat:os-layout`
- **Priority:** `p1`
- **Milestone:** M3
- **Body:** Add a pager strip (Android dots) to the Desktop stage, swipe/tap to switch pages, and wire `Mod+1..9` / `Mod+`` / `Mod+Shift+`` to `switchPage`. Settings: page list with rename/add/remove and sticky toggle.

### Issue B5: Persist pages to localStorage + SQLite
- **Title:** feat(window-manager): persist multi-page layouts
- **Module label:** `feat:window-manager`
- **Priority:** `p1`
- **Milestone:** M2
- **Body:** `toSaved`/`makeEnvelope` now include `pages`, `activePageId`, `stickyAppIds`. `sanitizeDesktop` validates pages. LocalStorage cache (`nexus-desktop-v1`) and SQLite `workspaces.layout` (via `persist_workspace`) round-trip multi-page desktops.

---

## C. Extra features (NOT core modules) — label `feat:extra-features`

The following are capabilities NOT in the core module backlog (`docs/ISSUES.md`) and NOT in the M1–M3 milestones. Label these `feat:extra-features` (new label) so they're tracked separately from core modules.

| # | Issue title | Why it's "extra" | Suggested milestone |
|---|-------------|------------------|---------------------|
| C1 | feat(extra-features): real terminal with safe command allow-list | Shell execution is blocked by the "No Arbitrary Shell Execution" safety boundary | Phase 5 |
| C2 | feat(extra-features): file create/rename/edit/delete | Files is read-only today | M3 |
| C3 | feat(extra-features): music/media control app (Spotify) | No music app in registry | M3 |
| C4 | feat(extra-features): weather widget + daily briefing | No weather tool/app | M2 |
| C5 | feat(extra-features): reminders/tasks with due notifications | No reminder app | M2 |
| C6 | feat(extra-features): notification / attention center | No notification system at all | M3 |
| C7 | feat(extra-features): clipboard manager + sentry | No clipboard manager | M3 |
| C8 | feat(extra-features): email client (Gmail read/send) | No email app | M3 |
| C9 | feat(extra-features): document builder/editor (pptx/xlsx/docx/pdf) | No document editor | M3 |
| C10 | feat(extra-features): camera/vision app (MediaPipe health counter) | No camera app in registry | M2 |
| C11 | feat(extra-features): geospatial globe widget | No globe widget | M3 |
| C12 | feat(extra-features): smart-home dashboard provider registry | No IoT integration | M3 |
| C13 | feat(extra-features): screen lock / login | No secure unlock | Phase 6 |
| C14 | feat(extra-features): quick settings (volume/brightness/wifi/bluetooth) | No quick-settings panel | M3 |
| C15 | feat(extra-features): wallpaper picker (per-desktop backgrounds) | No wallpaper support | M2/M3 |
| C16 | feat(extra-features): task manager / process viewer | No process control | Phase 5 |
| C17 | feat(extra-features): accessibility (screen reader, high contrast, focus rings) | Not mentioned anywhere | Phase 6 |
| C18 | feat(extra-features): settings import/export | Not mentioned | M3 |
| C19 | feat(extra-features): power management (sleep/idle/lid) | Not mentioned | Phase 6 |
| C20 | feat(extra-features): picture-in-picture | Not mentioned | M3 |

### How to create each extra-features issue
- **Module label:** `feat:extra-features`
- **Priority:** `p2` (nice-to-have; pick after p0/p1 core work)
- **Milestone:** as shown above (M2/M3/Phase 5/Phase 6)
- **Body:** reference the capability, link to `docs/roadmap-missed-features.md` §2.3 (apps entirely missing) and §3 (cross-cutting), note the app isn't in `registry.ts` or has no tracking issue.

---

## D. Suggested creation order

1. **Core (already coded — create to track/complete):** A1–A5 (keyboard), B1–B5 (multi-desktop). Label p1 first.
2. **Extra features:** C4 (weather), C5 (reminders), C10 (camera), C1 (terminal allow-list), C6 (notifications), C7 (clipboard) — these have the clearest user value.
3. Add the `feat:extra-features` label to your repo's label scheme before creating C-issues.

### Label quick-reference
```
Core modules:       feat:window-manager, feat:os-layout, feat:voice, feat:automations,
                    feat:gestures, feat:vision, feat:agents-manager, feat:memory,
                    feat:search, feat:integration
Extra (non-core):   feat:extra-features   ← add this label
Priorities:         p0 (demo blocker), p1 (milestone scope), p2 (nice to have)
```

---

## Note

The code for keyboard bindings (A) and multi-desktop (B) is already implemented and all 546 shell tests pass with a clean typecheck. The GitHub issues above are the tracking issues to create so the work is visible, label-correct, and completable (tick acceptance criteria, flip ⬜→✅ in `docs/ISSUES.md`).
