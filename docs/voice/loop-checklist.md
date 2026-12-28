# Manual voice loop checklist (#37)

One spoken phrase → transcript → agent run → spoken reply. Target: **≤ 5 s to first audio** with a local model (Ollama).

## Setup

1. Engine venv with voice deps:
   ```powershell
   cd apps\engine\backend
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt -r requirements-voice.txt
   python -m piper.download_voices en_US-lessac-medium --data-dir voices
   ```
2. Local model (optional but needed for the 5 s claim):
   ```powershell
   $env:NEXUS_MODEL_PROVIDER = "ollama"
   $env:NEXUS_MODEL_NAME = "llama3.1:8b"
   ```
3. Start the engine: `python main.py`
4. Shell (connects to the engine automatically; the menu bar reads `engine online`):
   ```powershell
   cd apps\shell\frontend
   npm run dev
   ```
5. Or latency only: `python scripts/voice-bench/loop.py --phrase "run system diagnostics"`

## Checks

| # | Step | Pass? | Notes |
|---|---|---|---|
| 1 | Chrome: click mic, say “run system diagnostics”, Enter | | Avatar: listening → thinking → speaking; hear reply |
| 2 | Tauri window (same phrase) | | Record WebView2 runtime if mic fails |
| 3 | Push-to-talk: hold Ctrl+Shift+Space, speak, release, Enter | | |
| 4 | Latency (`loop.py` or stopwatch to first audio) | | Target ≤ 5000 ms |
| 5 | Settings → turn off “speak replies” | | Silent bubble only; mute survives reload |
| 6 | `NEXUS_TTS_PROVIDER=none` | | Run still completes; TTS 503; bubble only |
| 7 | Engine stopped | | Mic shows engine offline; transcript kept |
| 8 | Barge-in: talk while reply plays | | Audio stops; listening resumes |

## Recorded latency

| Date | Browser | Model | first_audio_ms | Notes |
|---|---|---|---|---|
|  |  |  |  |  |
