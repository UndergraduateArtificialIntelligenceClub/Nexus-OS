# Voice TTS (#36) and full voice loop (#37): implementation plan

Follows [`decision.md`](decision.md), [`plan.md`](plan.md) §3 (interfaces #36 and #37 build on), and [`07-api-flow.md` § Voice](../AI-Core/07-api-flow.md). Branch: `voice-tts`.

**Owner:** Yash (#36 TTS, #37 E2E). #34/#35 are Divy's and already shipped (STT via Web Speech).

## Status

| Part | What | Status |
|---|---|---|
| 1 | Engine `POST /api/v1/voice/tts` (Piper default, edge-tts optional) | ✅ |
| 2 | Shell `SpeechSink`: playback, mute in Settings, degraded mode | ✅ |
| 3 | Opt-in engine run path (`VITE_NEXUS_ENGINE=1`) | Superseded: main's live `EngineConnection` now carries every run; the flag and `engineAgentRun.ts` were removed in the main merge |
| 4 | Voice loop tests, latency script, manual checklist | ✅ |
| 5 | Browser E2E tests (Playwright, real engine + real shell) | ✅ scaffold (`--run-e2e`) |
| 6 | Docs updates | ✅ |

## Where things stand today

- **STT (#35):** done. `speechInput.ts`, `voiceStore.tsx`, `MicButton`, and the fake `fakeSpeechRecognition.ts`.
- **Engine runs:** `POST /api/v1/agent/runs` (202) with events on `WS /api/v1/ws`. `run.response` carries `{speech, widgets}`, and `agent.state` carries the avatar states.
- **TTS:** none. There's no `/voice/tts` route and no TTS packages in `requirements.txt`. `scripts/voice-bench/bench.py` has a `PiperCli` wrapper to follow.
- **Shell playback:** none. There's no `speechSink.ts`. `agentStore.say()` fakes `speaking` with a timer based on reply length. The barge-in hook `beforeListen` exists but isn't wired.
- **Settings:** has only the theme switch.
- **INT-1 (#41) hasn't landed.** The shell answers with the local keyword agent (`runCommand`), so a spoken phrase never reaches the engine's agent run. Part 3 adds an opt-in path without taking over #41.
- **CORS** already allows local shell origins (`install_local_cors` in `api/routes.py`).

## Target flow

```mermaid
sequenceDiagram
  participant Mic as voiceStore_WebSpeech
  participant Agent as agentStore
  participant Run as engineAgentRun
  participant Engine as Engine_api_v1
  participant Sink as SpeechSink
  Mic->>Agent: "listen() status listening"
  Mic->>Agent: "ask(text, source voice) status thinking"
  Agent->>Run: AgentRun
  Run->>Engine: "POST /agent/runs + WS events"
  Engine-->>Run: "run.response speech"
  Run-->>Agent: Reply
  Agent->>Sink: "speak(text) status speaking"
  Sink->>Engine: "POST /voice/tts"
  Engine-->>Sink: "audio/wav"
  Sink-->>Agent: "playback ends, status idle"
  Mic->>Sink: "stop() on barge-in"
```

The avatar states come from three places:
- `listening` from `voiceStore`.
- `thinking` while `ask()` is waiting on the run.
- `speaking` while the sink is playing, ending when playback ends.

---

## Part 1: Engine TTS endpoint (#36)

**New `apps/engine/backend/voice/tts.py`:**
- A `TtsProvider` protocol: `synth(text, voice) -> TtsAudio(bytes, media_type)`.
- `PiperTts` runs Piper as a separate CLI process (`python -m piper -m <model> -f <tmp.wav> [--data-dir] -- text`), like `PiperCli` in `scripts/voice-bench/bench.py`. It is **never imported**, because Piper is GPL-3.0 and Nexus is Apache-2.0 (see `decision.md` § Risks).
- `EdgeTts` lazily imports `edge-tts` and returns `audio/mpeg`. It is written from the edge-tts library's own docs. **Do not port Brahma's `_speak_edge_native`.**
- `NullTts` always raises "unavailable".
- `build_tts(settings)` picks the provider.

**Settings** (`config/engine_settings.py`):

| Env var | Default | Meaning |
|---|---|---|
| `NEXUS_TTS_PROVIDER` | `piper` | `piper`, `edge` or `none` |
| `NEXUS_PIPER_MODEL` | `en_US-lessac-medium` | Piper voice name or `.onnx` path |
| `NEXUS_PIPER_DATA_DIR` | `apps/engine/backend/voices/` | Where the bundled voice lives |
| `NEXUS_PIPER_BINARY` | `python -m piper` | Override the Piper CLI |
| `NEXUS_EDGE_VOICE` | `en-US-AriaNeural` | edge-tts voice |
| `NEXUS_TTS_TIMEOUT_MS` | `8000` | Synth timeout |

**Route:** `POST /api/v1/voice/tts` in a new `api/voice.py`, registered from `create_v1_router` in `api/routes.py`.
- Body: `{text: 1..1000 chars, voice?}`.
- Response: the raw audio bytes with the provider's media type (`audio/wav` from Piper, `audio/mpeg` from edge).
- Errors use the shared `api_error` shape:

| Status | Code | When |
|---|---|---|
| 400 | `INVALID_INPUT` | Empty or too-long text |
| 503 | `TTS_UNAVAILABLE` | Provider is `none`, or the model or CLI is missing |
| 504 | `TTS_TIMEOUT` | Synth took longer than the timeout |

- Synthesis runs in a worker thread so the event loop isn't blocked.
- `ApiRuntime` gets a `tts` field so tests can inject a fake provider.

**Packaging:**
- New `apps/engine/backend/requirements-voice.txt` with `piper-tts` and `edge-tts`. It's optional, and both stay out of the PyInstaller binary.
- Ignore `voices/` in git.
- Bundled-model download: `python -m piper.download_voices en_US-lessac-medium --data-dir apps/engine/backend/voices`.

A fourth provider, `FixtureTts`, enabled with `NEXUS_TTS_PROVIDER=fixture` and `NEXUS_TTS_FIXTURE=<path.wav>`, returns a fixed WAV file. It's for the browser E2E tests in Part 5, so no Piper install is needed there.

**Unit tests:** `tests/systems/test_voice_tts_unit.py`, provider logic only, with no HTTP.
- `build_tts` returns the right provider for `piper`, `edge`, `none` and `fixture`. An unknown value falls back to `none` and logs a warning.
- Settings env parsing covers the defaults, each override, and an invalid timeout falling back to the default.
- `PiperTts`, with the subprocess runner monkeypatched:
  - It builds the exact command for: the default binary, a custom `NEXUS_PIPER_BINARY`, with and without `--data-dir`, and text that starts with `-` (it must come after `--`).
  - It returns the bytes of the output file and deletes the temp file, including when the run fails.
  - A missing model, a missing binary (`FileNotFoundError`), a non-zero exit, and a timeout each map to the right error.
- `EdgeTts`, against a stubbed communicator: it gathers the audio chunks into bytes, reports `audio/mpeg`, passes through a `voice` override or uses the default voice, and maps a missing package to unavailable.
- `FixtureTts`: it returns the file's bytes, and a missing file means unavailable.

**Route tests:** `tests/systems/test_voice_tts.py`, using FastAPI's `TestClient` and a tiny committed fixture, `tests/systems/fixtures/tts-hello.wav`.
- A fake provider returns the fixture. The response is 200, the `content-type` is `audio/wav`, the `content-length` is correct, and the bytes are identical.
- The `voice` field reaches the provider.
- Validation, each returning 400 `INVALID_INPUT` in the shared error shape: empty text, whitespace-only text, 1001 characters, a missing `text`, and a non-string `text`.
- Exactly 1000 characters is allowed.
- Unicode and emoji text is passed through unchanged.
- Provider `none`, or a missing model, returns 503 `TTS_UNAVAILABLE`.
- A slow provider past the timeout returns 504 `TTS_TIMEOUT`.
- An unexpected provider exception returns 503, not 500, and the server keeps running.
- Concurrency: 5 parallel requests all succeed, so the event loop isn't blocked.
- CORS: preflight from `http://localhost:5173` and `http://tauri.localhost` is allowed, and preflight from `http://evil.example` is refused.
- `GET /api/v1/health` still works with each provider.

---

## Part 2: Shell `SpeechSink`, playback and mute (#36)

**New `src/shell/voice/speechSink.ts`**, implementing the interface in `plan.md` §3:

```ts
interface SpeechSink {
  speak(text: string, opts?: { source?: 'run' | 'alert' }): Promise<void> // resolves when playback ends or falls back
  stop(): void                       // barge-in
  readonly muted: boolean            // Settings toggle, persisted
  setMuted(muted: boolean): void
  getState(): { phase: 'idle' | 'loading' | 'playing'; degraded: boolean }
  subscribe(listener: () => void): () => void
}
```

- `speak` POSTs `/api/v1/voice/tts` with an `AbortController` timeout, then plays a Blob URL through an injectable `createAudio` (an `HTMLAudioElement` by default).
- It **never rejects.** It resolves when playback ends, when `stop()` is called, or immediately when muted, when the request fails, or when it times out. A failed or timed-out request sets `degraded`.
- A new `speak` replaces the current one, and the replaced call resolves.
- Mute is persisted under the localStorage key `nexus-voice-v1`. Muting while audio is playing stops it.
- A `SpeechSinkProvider` and `useSpeechSink()` context give the shell one sink.

**`agentStore.tsx`:**
- `createAgentStore(run, { sink? })`.
- With a sink, `say()` keeps `speaking` until both `sink.speak(text)` has resolved and the existing visual minimum has passed. It only goes back to `idle` if no newer reply has arrived. Error replies aren't spoken.
- Without a sink, the current timer behaviour stays.

**`Desktop.tsx`:**
- Create the sink in `AgentLayer` and pass it to `AgentProvider`.
- Barge-in: pass `beforeListen: () => sink.stop()` to `createVoiceStore`.

**Settings** (`internal-apps/settings/frontend/src/App.tsx`): add a **voice** section with a `Switch` labelled "speak replies", bound to `sink.setMuted`, with the hint "replies stay in the bubble when off".

**Out-of-session speech (M3):** attention and proactive alerts call the same `sink.speak(text, { source: 'alert' })`, so they follow the same mute setting and degraded mode. This is documented in 07 as the entry point for M3.

**Unit tests:**
- `speechSink.test.ts`, the playback state machine, using a fake fetch, a fake Audio element and fake timers:
  - States go idle → loading → playing → idle, and `subscribe` fires on each change.
  - The request body is `{text, voice?}`, sent to `/api/v1/voice/tts` with the configured base URL.
  - Muted, empty text or whitespace-only text means no fetch, and `speak` resolves immediately.
  - Each of these resolves with `degraded: true`, never rejects, and leaves the phase `idle`: HTTP 400, 503 and 504; a network `TypeError`; an empty body; and an `audio.play()` rejection (for example, autoplay blocked).
  - A successful `speak` afterwards clears `degraded`.
  - A timeout aborts the request (`AbortSignal` is aborted) and resolves.
  - `stop()` while loading aborts the fetch, and no audio is created afterwards.
  - `stop()` while playing pauses the audio, revokes the Blob URL, and resolves the pending `speak`.
  - `stop()` while idle does nothing.
  - A second `speak` replaces the first: the first resolves, its audio is stopped, and only the second plays.
  - A late response from a replaced `speak` is ignored.
  - The Blob URL is revoked on every exit path: ended, error, stop and replace.
  - `setMuted(true)` while playing stops the audio.
  - Mute is read back from `nexus-voice-v1` on creation. Corrupt JSON, or storage that throws, falls back to unmuted.
  - `setMuted` with the same value doesn't notify listeners.
  - `source: 'alert'` uses the same request, the same mute rule and the same degraded rule as `'run'`.
- `SpeechSinkProvider` test: `useSpeechSink()` outside the provider throws a clear error, and two consumers share one sink.
- `agentStore.test.ts`:
  - With a sink, `speaking` lasts until `speak` resolves, and the status goes `idle` afterwards.
  - A sink that resolves quickly still shows the visual minimum.
  - A newer reply during playback isn't cut back to `idle` by the older `speak` resolving.
  - Error replies don't call `speak`.
  - A degraded sink still lets `ask()` resolve `true`.
  - `listen()` during `speaking` switches to `listening`.
  - Without a sink, the existing timer behaviour stays as it is.
- `voiceStore.test.ts`: `start()` calls `beforeListen` before switching to `listening`.
- Settings `App.test.tsx`:
  - The "speak replies" switch reflects the stored mute.
  - Toggling it calls `setMuted` and persists.
  - It's keyboard-operable with Space.
  - The 1×1 size still shows only the theme.

---

## Part 3: Opt-in engine run path (unblocks #37 without taking over #41)

**New `src/shell/agent/engineAgentRun.ts`:** `createEngineAgentRun({ client, desktop, timeoutMs })` returns an `AgentRun`.
- It calls `connect()` the first time it's used, then `startRun(text, meta.source)`, and waits for events with that `run_id`.
- `run.response.speech` resolves the reply.
- `run.interrupt` resolves with the prompt text.
- `run.error`, a failed start, or a timeout rejects. That produces the existing error bubble and the voice `engine-unreachable` state.
- A minimal `onUiCommand` handles `open_app` and `close_app` through the desktop store. Everything else returns `ok: false`, because #41 owns the full mapping.

**Flag:** `VITE_NEXUS_ENGINE=1`, declared in `vite-env.d.ts`.
- When it's set, `Desktop.tsx` uses `engineAgentRun`.
- Otherwise it keeps `runCommand`, which stays the default.
- A second variable, `VITE_NEXUS_ENGINE_URL`, defaults to `http://127.0.0.1:8000`. Both the run client and the sink use it, so the E2E tests can point at an engine on a random port.

**Unit tests:** `engineAgentRun.test.ts`, with an injected fake `WebSocketImpl` and `fetchImpl`.
- `startRun` receives the text and `meta.source` (`voice`, `text`).
- `run.response.speech` resolves the reply.
- Events for another `run_id` are ignored.
- An interrupt resolves with the prompt text.
- `run.error` rejects with its message.
- A failed `startRun` (network error, or HTTP 4xx/5xx) rejects.
- No response before the timeout rejects, and its listener is removed.
- `connect()` is called once across several runs.
- Two overlapping runs each get their own reply.
- `run.completed` without a `run.response` resolves with an empty reply rather than hanging.
- `onUiCommand`: `open_app` and `close_app` call the desktop store and return `ok: true`, and an unknown verb returns `ok: false` with a reason.
- Flag selection in `Desktop.tsx` (a small RTL test): without the flag, `runCommand` answers; with the flag, the engine run is used.

---

## Part 4: Voice loop verification (#37)

**Shell pipeline test, `src/shell/voice/voiceLoop.test.ts`:**
- It wires the real `voiceStore`, `agentStore`, `engineAgentRun` and `speechSink`, and mocks only the edges:
  - STT: `fakeSpeechRecognition`.
  - The engine run: a fake socket and a fake fetch.
  - `/voice/tts`: a fake fetch that returns fixture WAV bytes, played through a fake Audio element.
- The phrases come from `scripts/voice-bench/phrases.json`.
- For each phrase, it checks:
  - The agent status order is `listening → thinking → speaking → idle`.
  - The sink receives the text from `run.response.speech`.
- Degraded cases: TTS returning 503, a network error and a timeout each still end `idle`, with the reply text in the bubble, and the run resolves `true`.
- Muted case: there's no TTS request, the status still passes through `speaking` (the visual minimum) and then goes `idle`.
- Barge-in case: starting to listen while audio is playing calls `sink.stop()`, pauses the audio, and the status goes straight to `listening`.
- Engine down: `startRun` fails, so the voice store shows `engine-unreachable`, the transcript is kept, and there's no TTS request.
- Esc during preview: nothing is sent, and there's no run and no TTS request.
- Back-to-back: two phrases in a row each get spoken, in order, without overlapping audio.
- Alert during idle: `sink.speak(text, { source: 'alert' })` plays through the same sink. If a run reply arrives while it's playing, the reply replaces it.

**Desktop-level RTL test, `src/shell/Desktop.voice.test.tsx`:**
- It renders the real `Desktop` with the fake recognizer and fake fetch and Audio installed.
- It clicks the mic, emits a final transcript, and presses Enter in Spotlight.
- Then it checks that the avatar's `data-status` goes `listening → thinking → speaking → idle` and that the bubble shows the reply.
- It also covers the Settings switch muting the next reply.

**Engine pipeline tests, `tests/systems/test_voice_loop.py`, with the real engine and a fake TTS provider:**
- A run with `source: "voice"` goes over the WebSocket until `run.response`, its `speech` text goes to `/voice/tts`, and audio comes back.
- The `agent.state` events go `thinking` (then possibly `acting`), then `speaking`, then `idle`, in that order. Each event uses the envelope shape.
- The run record stores `source: "voice"`, checked with `GET /agent/runs/{id}`.
- A run that produces no speech has no `speaking` state, so the shell never calls TTS.
- A failing run sends `run.error`, and `/voice/tts` still works afterwards.
- With the provider set to `none`, the run still completes normally, and only `/voice/tts` returns 503.
- It runs every phrase in `scripts/voice-bench/phrases.json`. Each one completes, and TTS accepts its reply text, which must be 1000 characters or fewer.
- A timing guard: with the deterministic model provider and fake TTS, run plus TTS takes under 2 s per phrase. This catches regressions; the real 5 s target is measured by the latency script.

**Latency script tests, `tests/systems/test_voice_loop_script.py`:** `loop.py` runs against an in-process app (TestClient or uvicorn on a free port) with fake TTS.
- It writes a valid WAV file.
- It prints the timing fields.
- It exits non-zero when the engine can't be reached and when TTS returns 503.
- It respects `--phrase` and `--phrases-file`.

**One-command latency script, `scripts/voice-bench/loop.py --phrase "..." [--play]`:**
- It runs against a live engine: start the run, wait for `run.response`, call TTS, and save or play the WAV.
- It prints the run time, the synth time, and the time to first audio, compared with the **5 s target** (with a local model provider such as Ollama).

**Manual checklist, `docs/voice/loop-checklist.md`:**
- Setup:
  - An Ollama model, with `NEXUS_MODEL_PROVIDER=ollama`.
  - The Piper voice, downloaded with the command in Part 1.
  - `pip install -r requirements-voice.txt`.
  - The shell running with `VITE_NEXUS_ENGINE=1`.
- Run the loop in Chrome and in the Tauri window.
- Steps: speak a phrase, watch the avatar go `listening → thinking → speaking`, and hear the reply.
- Record the latency in the table.
- Degraded checks:
  - With `NEXUS_TTS_PROVIDER=none`, the reply is silent and only shown in the bubble.
  - With mute on, the reply is silent.
  - With the engine down, the error bubble appears and the transcript is kept.
- Barge-in: talking while the reply is playing stops the audio.

---

## Part 5: Browser E2E tests (Playwright, real engine and real shell)

These run the whole stack in Chromium: the real engine process, and the real shell built by Vite with `VITE_NEXUS_ENGINE=1`. Only two edges are faked:
- **STT:** an init script installs a scriptable `webkitSpeechRecognition` that mirrors `fakeSpeechRecognition.ts`. The test drives it with `window.__nexusFakeSpeech.emitFinal(text)`.
- **TTS:** the engine runs with `NEXUS_TTS_PROVIDER=fixture`, so `/voice/tts` returns a committed WAV file. `HTMLMediaElement.prototype.play` is wrapped so it records the call and fires `ended` when the clip finishes, so no speaker is needed.

**Where:** `tests/e2e/voice/`, with its own `conftest.py`.
- A session fixture starts the engine with uvicorn on a free port, a temporary database and the fixture TTS provider.
- A second fixture runs `vite build` with `VITE_NEXUS_ENGINE_URL` pointing at that port, then `vite preview` on a free port.
- They wait for `GET /api/v1/health` and the preview URL to respond, and tear both down afterwards.
- The tests use the existing Python `playwright`. They're behind a `--run-e2e` option and an `e2e` marker added to `pytest.ini`, and skipped by default like `--run-browser`.
- On failure, a status recorder and the page's console and network logs are saved as test artifacts.

**Status recorder:** an init script attaches a `MutationObserver` to the avatar's `data-status` and pushes each change, with its time, onto `window.__statusLog`. Tests assert against that list.

**Test cases** (`test_voice_loop_browser.py`):
1. **Happy path:** click the mic, emit a phrase, press Enter. The status log contains `listening → thinking → speaking → idle` in order. Exactly one `POST /api/v1/voice/tts` is sent, with the reply text. `play()` is called once, and the bubble shows the reply.
2. **Push-to-talk:** hold Ctrl+Shift+Space, emit a phrase, release, press Enter. The flow matches the happy path.
3. **Every bench phrase:** parametrized over `scripts/voice-bench/phrases.json`. Each phrase completes the loop, and the status log ends `idle`.
4. **Mute:** open Settings, turn off "speak replies", run the loop. No TTS request is sent, and the bubble shows the reply. Reload the page and the switch is still off.
5. **Degraded, TTS down:** use a second engine fixture with `NEXUS_TTS_PROVIDER=none`. The `/voice/tts` request returns 503. The reply bubble shows, the status ends `idle`, and the page logs no uncaught errors.
6. **Degraded, slow TTS:** route `/voice/tts` through `page.route` with a delay longer than the sink's timeout. The loop still ends `idle`, with the bubble shown.
7. **Engine down:** stop the engine, then speak. The mic shows `engine offline`, the transcript is kept, and no TTS request is sent. Restart the engine and Retry works.
8. **Barge-in:** use a long fixture clip. Start listening while the reply is playing. The audio is paused and the status goes to `listening`.
9. **Esc cancels:** emit a phrase and press Esc in the preview. No run request and no TTS request are sent.
10. **Typed input still speaks:** asking with typed text in Spotlight also speaks the reply, since the sink isn't only for voice.
11. **Time to first audio:** record the time from Enter to the first `play()` call and attach it to the report. Fail if it's over 5 s with the deterministic model and fixture TTS. The real-model number comes from the latency script and the manual checklist.

**CI:** add a `voice-e2e` job to `.github/workflows/retrieval-checks.yml`. It installs Python and Node, runs `playwright install chromium`, and runs `pytest tests/e2e/voice --run-e2e`. Failure artifacts are uploaded. If the job proves flaky at first, it can start as non-blocking.

---

## Test matrix

| Layer | File | Runs in | Mocks |
|---|---|---|---|
| Engine unit | `tests/systems/test_voice_tts_unit.py` | `pytest tests/systems` | subprocess, edge-tts communicator |
| Engine route | `tests/systems/test_voice_tts.py` | `pytest tests/systems` | TTS provider |
| Engine pipeline | `tests/systems/test_voice_loop.py` | `pytest tests/systems` | TTS provider |
| Latency script | `tests/systems/test_voice_loop_script.py` | `pytest tests/systems` | TTS provider |
| Shell sink | `src/shell/voice/speechSink.test.ts` | `vitest` | fetch, Audio, timers |
| Shell stores | `agentStore.test.ts`, `voiceStore.test.ts` | `vitest` | sink |
| Shell run path | `src/shell/agent/engineAgentRun.test.ts` | `vitest` | WebSocket, fetch |
| Shell Settings | `settings/.../App.test.tsx` | `vitest` | storage |
| Shell pipeline | `src/shell/voice/voiceLoop.test.ts` | `vitest` | STT, engine, TTS |
| Shell Desktop | `src/shell/Desktop.voice.test.tsx` | `vitest` | STT, fetch, Audio |
| Browser E2E | `tests/e2e/voice/test_voice_loop_browser.py` | `pytest --run-e2e` | STT, fixture TTS only |
| Manual | `docs/voice/loop-checklist.md` | a person, on a real device | nothing |

## Part 6: Docs

- `07-api-flow.md`: mark `/voice/tts` as implemented, with the media types, error codes and env vars, and note the M3 alert path through the sink.
- `plan.md` §3 and `docs/ISSUES.md`: update the status of #36 and #37.
- Engine README: add the TTS env vars and the voice download command.
- `tests/README.md`: explain how to run the E2E suite (`--run-e2e`) and what it needs (Node, Chromium).
- This file: tick the status table as each part lands.

## Order of work

1. Part 1: the engine providers, route, and unit and route tests. It doesn't depend on the shell.
2. Part 2: the sink and its tests, then wiring it into `agentStore`, `Desktop` and Settings, with their tests.
3. Part 3: the opt-in engine run path and its tests.
4. Part 4: the pipeline tests on both sides, the Desktop RTL test, the latency script with its tests, and the checklist.
5. Part 5: the Playwright E2E suite and the CI job.
6. Part 6: docs. Then run `pytest tests/systems`, `pytest tests/e2e/voice --run-e2e`, `vitest`, `tsc` and `build`.

## Not in scope

- Full INT-1 (#41): the remaining `ui.command` verbs, `pushWmState`, and making the engine path the default.
- Avatar animation polish (#43).
- The bench numbers in `decision.md` (#34).
- A licence review before distributing Piper. It's flagged in the docs only.
