# Notes Internal App

## Purpose
Many named plain-text notes, mountable on the NEXUS desktop canvas. Notes are
written through the shared storage seam in `apps/shell/frontend/src/storage`,
so they survive a relaunch: files under AppData inside Tauri, localStorage in
the browser fallback. The compact title header switches documents.

## Tech Stack
- React 19 + TypeScript + Vite
- `@/storage` (`KeyValueStorage`; Tauri fs, localStorage, memory backends)

## Persistence
- Storage keys `notes/<name>` (`notes/scratchpad`, `notes/meeting`, ...); Tauri
  keeps each at `$APPDATA/storage/notes/<name>.txt`.
- Edits save on a 500 ms debounce; a pending save is flushed when the widget
  closes **and** when switching documents, so it always lands on the document
  it belongs to. A failed write is reported honestly (`couldn't save`).
- On first run the old single-note formats are adopted: the `notes` storage key
  and the pre-storage `nexus-notes` localStorage key seed `notes/scratchpad`,
  then are removed.
- The footer shows the save state plus word and character counts; the header
  popover lists documents, creates new ones, and deletes the current one.

## Folder Layout
```
internal-apps/notes/
├── frontend/
│   ├── package.json
│   └── src/
│       ├── App.tsx          # Notes widget UI + persistence
│       ├── App.test.tsx
│       └── notes.css
└── backend/
    └── README.md
```

## How to Run
This widget is consumed by `apps/shell/frontend`. No standalone dev server required.

## How to Add a Feature
1. Add UI state in `frontend/src/App.tsx`.
2. Persist through `@/storage`; don't reach for `localStorage` directly.
3. Register the widget in the shell's app registry.

## IPC / API Contracts
None. Persistence goes through the frontend storage seam rather than a widget
backend.

## Testing
Vitest + React Testing Library, no globals. `App.test.tsx` covers load, debounced
saves, flush on close, migration from `nexus-notes`, save errors, and the footer
counts, using the in-memory backend.
