# Browser Internal App

## Purpose
The headless-browser widget: a search field and a reader that render the typed
payloads the web-search team's tools produce — `search` result lists, `article`
blocks, `image` and `video` payloads (`src/types/agentEvents.ts`), drawn with the
media kit (`MediaSurface`, `SourceBadge`). Built for the engine, running without
one: data flows through a `BrowserSource` seam, currently the offline fixture
source, so nothing fakes a network.

## Coordination with the web-search team
- The engine implements `BrowserSource` (`search` / `open`) behind the shell's
  IPC commands `search_web` / `fetch_article` (`src/types/ipc.ts`).
- Payloads must keep the `WidgetPayload` shapes — change them together with
  `apps/engine/backend/schemas/contracts.py`.
- The source seam lives in `frontend/src/source.ts`; swap `fixtureSource` for the
  IPC-backed one and the widget needs no changes.
- Article and video pages have an "open as widget" chip, which calls
  `showInWidget` (`src/apps/mediaInbox.ts`) to send the payload on to the
  `reader` or `video` widget. The engine's own widget payloads should use the same call.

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
  NEXUS_RETRIEVAL_MODE=fixtures apps/engine/backend/.venv/bin/python apps/engine/backend/launcher.py --port 8019 &
  engine_pid=$!
  trap 'kill "$engine_pid" 2>/dev/null || true' EXIT
  VITE_BROWSER_RETRIEVAL=1 npm --prefix apps/shell/frontend run dev -- --host 127.0.0.1 --port 5174 --strictPort
)
```

Open `http://127.0.0.1:5174`, search for `desktop retrieval` in Browser, and
select **Desktop Retrieval Research**. The reader displays the backend's
JavaScript-rendered fixture article and its source URL. In this mode every
query returns the same three labeled example sources. The ordinary shell
preview continues to use the in-memory browser samples.

In the retrieval-enabled preview, **Ask Nexus → search the web for desktop retrieval**
runs Discovery's `search_web` tool through the execution gateway. If network tools
require approval, confirm the displayed query. The first page comes from the run
response. Both entry points use the same results window, next-page cursor, and
independent readers. Set `NEXUS_RETRIEVAL_MODE=live` in the launcher command
to try public web results. Without the local retrieval connection both entry
points use the same in-memory Browser fixtures.
