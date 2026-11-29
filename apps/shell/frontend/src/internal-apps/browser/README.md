# Browser Internal App

## Purpose

Browser searches and reads webpages through the live engine by default. Direct
searches use the retrieval HTTP API. Spotlight search runs use the supervisor
and execution gateway and deliver their first page to the same results window.
The Vite proxy or native Tauri command attaches the retrieval bearer.

## Tech Stack
- React 19 + TypeScript + Vite
- UI library: `ArticleReader`, `VideoPlayer`, `MediaSurface`, `SearchField`, `useDesktopCommands` (from `@/ui`)

## Folder Layout
```
internal-apps/browser/
├── frontend/
│   ├── package.json
│   └── src/
│       ├── App.tsx
│       ├── source.ts
│       └── browser.css
└── backend/
    └── README.md
```

## Registry Entry
`browser` — sizes `2x1`, `2x2`, `4x2`, default `2x2`; fullscreen view.
Aliases: browser, web, search, browse.

### Local retrieval preview

From the repository root, with the backend dependencies and Playwright Chromium
installed, run the following in bash or zsh. The development server forwards the
two web retrieval POST routes to the loopback engine. Only the server receives
the temporary bearer token.

```sh
(
  export NEXUS_API_TOKEN="$(apps/engine/backend/.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')"
  NEXUS_RETRIEVAL_MODE=fixtures apps/engine/backend/.venv/bin/python apps/engine/backend/launcher.py --port 8000 &
  engine_pid=$!
  trap 'kill "$engine_pid" 2>/dev/null || true' EXIT
  npm --prefix apps/shell/frontend run dev -- --host 127.0.0.1 --port 5174 --strictPort
)
```

Open `http://127.0.0.1:5174`, search for `desktop retrieval` in Browser, and
select **Desktop Retrieval Research**. The reader displays the backend's
JavaScript-rendered fixture article and its source URL. In this mode every
query returns the same three labeled example sources. Use VITE_BROWSER_RETRIEVAL=0 for the in-memory UI samples.

In the retrieval-enabled preview, **Ask Nexus → search the web for desktop retrieval**
runs Discovery's `search_web` tool through the execution gateway. If network tools
require approval, confirm the displayed query. The first page comes from the run
response. Both entry points use the same results window, next-page cursor, and
independent readers. Set `NEXUS_RETRIEVAL_MODE=live` in the launcher command
to try public web results. The native shell and engine must inherit the same NEXUS_API_TOKEN. Direct
search failures are displayed in the results window.
