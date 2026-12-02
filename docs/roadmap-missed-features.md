# Nexus OS — Missed Features & Apps (not in core issues / milestones)

> **Status:** Proposed gap analysis  
> **Purpose:** Enumerate capabilities the M1–M3 issue backlog (`docs/ISSUES.md`) and roadmap (`README.md` roadmap) do **not** cover, so they can be scheduled into future milestones or picked up as p2/p3 work.  
> **Source:** cross-check of `docs/ISSUES.md` (M1 #24–#41, M2 #42–#64/#93–#101, M3 #65–#82), the `README.md` roadmap phases, and the live source tree.

---

## 1. Window management & tiling (NOT covered)

The backlog treats "window manager" only as layout persistence (#28) and removing legacy code (#33). None of the following exist or are scheduled:

| # | Feature | Why it matters | Suggested milestone | Related new doc |
|---|---------|----------------|---------------------|-----------------|
| W1 | **Hyprland-style keyboard tiling** — focus/move/swap/resize/float/fullscreen by key | Core desktop ergonomics; currently only ⌘M minimize + ⌘↵ fullscreen exist | M2 or M3 | `docs/keyboard-bindings.md` |
| W2 | **Customizable keybindings in Settings** | Every binding is hard-coded today; nothing is user-overridable | M2/M3 | `docs/keyboard-bindings.md` |
| W3 | **Multiple desktops / virtual pages** (Android-style) | `workspaceId` exists in the shared `WindowState` type but the shell renders a single desk | M2/M3 | `docs/multi-desktop.md` |
| W4 | **Floating window mode** (`AppMode` lacks `floating`) | Needed for true tiling + free-positioned windows | Phase 5 (native WM) | — |
| W5 | **Window rules** (match by appId → auto-size, auto-page, auto-float, auto-sticky) | Users can't say "terminal always opens 4x2 on page Work" | M3 | — |
| W6 | **Named layout templates** (save/load desk arrangements beyond `persist_workspace`) | `persist_workspace` exists (issue #28 done) but there's no UI to apply/switch named layouts | M2 | — |
| W7 | **Always-on-top / pin window** | No way to keep a widget above others | M3 | — |
| W8 | **Scratchpad** (dropdown terminal/notes, toggles with one key) | Hyprland/Quake-style quick console | M3 | — |
| W9 | **Window grouping / tabbing** | Stack multiple apps in one cell slot | M3 / later | — |
| W10 | **Multi-monitor support** | `monitor` field exists in `WindowState` but the shell is a single webview window | Phase 6 (multi-platform) | — |
| W11 | **Activity overview / task view** (see all windows + pages at once) | No Mission Control / Task View equivalent | M3 | — |

---

## 2. Internal apps NOT in any milestone

Apps that exist in `registry.ts` but have no tracking issue, plus apps that are entirely missing.

### 2.1 Registered apps with no issue / incomplete backend

| App | State | Gap |
|-----|-------|-----|
| `terminal` | UI template only, mock backend | No real PTY/shell execution; blocked by "No Arbitrary Shell Execution" safety boundary — needs a safe command allow-list |
| `files` | Complete UI, read-only host FS | Cannot create/rename/edit/delete; isolated from engine artifacts (#31 partially covers) |
| `settings` | Theme only | Missing tiling keybindings, multi-desktop, voice, wallpaper, notifications (see below) |
| `wm` (windows) | Complete UI, backed by DesktopStore | No tiling commands, no multi-page, no floating |

### 2.2 Apps referenced in issues but never scheduled

| Issue | App / feature | Pri | Milestone | Status |
|-------|---------------|-----|-----------|--------|
| #26 | VideoPlayer + ArticleReader media widgets | p1 | M1 | Listed as M1 but no issue body work tracked beyond video/reader existing |
| #30 | Tools manager app widget | p1 | M1 | Exists in registry; backend + engine gateway wiring not tracked |
| #31 | Upgrade Notes and Files into real file viewers | p1 | M1 | Files write/edit/delete still missing |
| #53 | Camera vision app (health counter MVP) | p2 | M2 | Camera app itself missing from `registry.ts` |
| #62 | Music / media control app (Spotify) | p2 | M2 | No music app in registry |
| #63 | Weather tool + daily briefing widget | p1 | M2 | No weather app/tool |
| #64 | Reminders, calendar automations, background monitors | p1 | M2 | No reminder app; calendar is read-only date |
| #71 | Email and workspace tools (Gmail) | p2 | M3 | No email app |
| #72 | Document builders (pptx/xlsx/docx/pdf) | p2 | M3 | No document editor |
| #73 | Notification / attention center | p2 | M3 | No notification system at all |
| #74 | Clipboard sentry + clipboard processor | p2 | M3 | No clipboard manager |
| #75 | Proactive engine and sensorium | p2 | M3 | No proactive/background agent |
| #76 | Geospatial globe widget | p2 | M3 | No globe/map widget |

### 2.3 Apps entirely missing from the backlog

| App | Purpose | Suggested milestone |
|-----|---------|---------------------|
| Music / audio player | Local files + streaming control | M3 |
| Weather | Widget + agent briefing | M2 |
| Reminders / tasks | Due notifications, agent-settable | M2 |
| Notifications center | System + app notification inbox | M3 |
| Clipboard manager | History + sentry (privacy) | M3 |
| Email client | Read/send via provider | M3 |
| Document editor | docx/xlsx/pptx/pdf viewer/editor | M3 |
| Camera / vision app | MediaPipe camera feed, health counter | M2 |
| Globe / geospatial widget | 3D globe | M3 |
| Smart home dashboard | Provider registry for IoT (#70) | M3 |
| Phone-as-remote / Nexus Connect UI | #69 companion dashboard | M3 |
| Screen lock / login | Secure desktop unlock | Phase 6 / later |
| Wallpaper picker | Per-desktop backgrounds | M2/M3 |
| Quick settings | Volume, brightness, wifi, bluetooth toggles | M3 |
| Task manager / process viewer | Kill, prioritize external processes | Phase 5 |
| Terminal (real) | Safe allow-listed shell | Phase 5 (safety boundary) |

---

## 3. Cross-cutting capabilities NOT covered

| Capability | Gap | Suggested milestone |
|------------|-----|---------------------|
| **Voice** (STT/TTS, push-to-talk, wake word) | #34–#37 M1, #46 M2 are open; no audio stack selected | M1/M2 |
| **Gestures** (hand tracking → desktop action) | #47–#50 M2 open; no gesture-to-action UI | M2 |
| **Vision / screen understanding** | #51–#53 M2 open; no screen-capture tool exposed to shell | M2 |
| **Agents Manager duties/permissions** | #54–#61 M2 partially open; no duty scheduler UI, no per-agent permissions enforced | M2/M3 |
| **Memory** (canonical store, Liaison, widget) | #93–#101 M2 open — well documented in `docs/memory/` | M2 |
| **Automations / task runtime** | #38–#40 M1, #64 M2 open; no scheduler UI | M1/M2/M3 |
| **Web retrieval wiring** | #24, #25, #29 M1 open; browser ↔ engine disconnected | M1 |
| **Engine ↔ shell wiring** | #41 M1 p0 — the critical path | M1 |
| **Undo + confirmation layers** | #78 M3 p1 | M3 |
| **Learned rules → policy feedback** | #80 M3 p2 | M3 |
| **Updater & packaging pipeline** | #81 M3 p2 | M3 |
| **Skill Forge (self-evolving tools)** | #77 M3 p2 spike | M3 |
| **Android device ecosystem** | #65–#70 M3 | M3 |
| **Accessibility** (screen reader, high-contrast, keyboard-only nav, focus rings) | Not mentioned anywhere | Phase 6 / later |
| **Import/export settings & layouts** | Not mentioned | M3 |
| **Search within Settings** | Not mentioned | M3 |
| **Power management** (sleep, idle, lid) | Not mentioned | Phase 6 |
| **File associations / open-with** | Not mentioned | M3 |
| **Picture-in-picture** | Not mentioned | M3 |
| **System tray / background indicator** | Not mentioned | Phase 5 |
| **Automatic updates** | #81 covers packaging; no auto-update client | M3 |

---

## 4. Settings gaps (the settings app is theme-only today)

The `KEYS` shortcut list in `settings/frontend/src/App.tsx` is **read-only decoration** — nothing is user-configurable. Missing settings panes:

- Keyboard bindings (new → `docs/keyboard-bindings.md`)
- Desktops / pages (new → `docs/multi-desktop.md`)
- Window rules & tiling behavior
- Notifications (on/off, per-app, do-not-disturb)
- Clipboard (history length, privacy filters)
- Wallpaper & per-page appearance
- Voice devices (mic input, TTS voice, speed) — once voice lands
- Accessibility (reduced motion is read-only; high contrast, focus rings, screen reader)

---

## 5. Suggested ordering (pick-list)

If a team has capacity after the M1 critical path (#34 → #41 → #29 → #42 → #25/#26 → #35 → #37 → #32):

1. **W1/W2/W3** — tiling keybindings + customizable settings + multiple desktops (the three things you asked for). These compose: keybindings drive workspace switching.
2. **W6** — named layout templates (builds on shipped `persist_workspace` #28).
3. **Apps:** #63 weather, #62 music, #64 reminders/calendar, #53 camera vision (M2 app track).
4. **Systems:** #73 notifications, #74 clipboard, #78 undo/confirm (M3 app/integration track).
5. **Safety/platform:** real terminal with allow-list, multi-monitor, screen lock (Phase 5/6).

---

## 6. How to add one of these

Follow the existing module convention (from `README.md` "Per-Module Documentation"):

1. Create or find the issue in GitHub; label with module (`feat:window-manager`, `feat:os-layout`, …) + priority + milestone.
2. Add a design doc under `docs/<module>/plan.md` (like `docs/window-manager/plan.md`, `docs/memory/plan.md`).
3. Register the app in `apps/shell/frontend/src/apps/registry.ts` (AppDef: label, glyph, sizes, aliases, fullscreen, phase, component).
4. Wire the store command in `apps/shell/frontend/src/wm/desktopStore.tsx` and expose it to the agent via `runCommand.ts` / `parseCommand.ts`.
5. Add Settings rows (if user-configurable) and tests (the shell has 45 suites / 399 tests; keep that bar).
6. Update `docs/ISSUES.md` status (⬜ → ✅) when the issue closes.
