# Config Module (Cross-Cutting)

## Purpose
Environment variable loading and feature flags shared across the shell, engine, and Tauri core.

## Tech Stack
- dotenv (Python/Node), custom config parsing

## Folder Layout
```
modules/config/
└── README.md
```

## Status
The old `index.ts` loader (`ENGINE_HOST`/`ACTIVE_AI_PROVIDER`/…) was removed:
it was imported nowhere and documented env names the engine never read. The
shell resolves its engine URL in `apps/shell/frontend/src/shell/engineConfig.ts`
and the engine's real configuration lives in `config/engine_settings.py`
(`NEXUS_*` variables) with the user's persisted overrides on
`GET/PUT /api/v1/settings` — see `.env.example` for the variable inventory.

## How to Use
Copy `.env.example` to `.env` at the repo root. Load via each runtime's dotenv
equivalent; engine settings are additionally editable live through the shell's
Settings app.


## IPC / API Contracts
None.
