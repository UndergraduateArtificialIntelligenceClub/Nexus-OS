# Tests

| Suite | Location | Purpose |
|-------|----------|---------|
| bench | `tests/bench/` | LLM tool-calling benchmark suites |
| systems | `tests/systems/` | AI-Core contracts/policy/gateway/graphs suite (includes voice TTS + loop) |
| e2e/voice | `tests/e2e/voice/` | Full-stack Chromium voice loop (`pytest tests/e2e/voice --run-e2e`) |
| vision | `tests/vision/` | Gesture classification evaluations |

## Search & Discover

Search & Discover backend tests live under `tests/search/backend/`. Provider and article fixtures live under `tests/search/fixtures/`.

Run the complete offline Search & Discover workflow from the repository root:

```bash
npm test
```

## How to Run
Search & Discover now uses pytest, FastAPI's in-process test client, Vitest, React Testing Library, and JSDOM. AI-Core systems tests run separately with `python -m pytest tests/systems -q` from the repository root using the backend environment.

Voice browser E2E (needs Node + Chromium + a built shell):

```bash
apps/engine/backend/.venv/bin/python -m playwright install chromium
apps/engine/backend/.venv/bin/python -m pytest tests/e2e/voice --run-e2e
```

See the [retrieval testing guide](../docs/retrieval/testing.md) for dependency setup, opt-in Chromium tests, API checks, and native packaging. Manual voice loop: [docs/voice/loop-checklist.md](../docs/voice/loop-checklist.md).
