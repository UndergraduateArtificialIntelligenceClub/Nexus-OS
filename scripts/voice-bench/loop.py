#!/usr/bin/env python3
"""One-command voice loop latency: agent run → TTS → optional play (#37).

    python scripts/voice-bench/loop.py --phrase "open the browser"
    python scripts/voice-bench/loop.py --phrases-file phrases.json --out-dir results/loop

Requires a running engine (default http://127.0.0.1:8000) with TTS available.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import uuid
from pathlib import Path
from typing import Any, Optional

try:
    import httpx
except ImportError:  # pragma: no cover
    print("httpx is required: pip install httpx", file=sys.stderr)
    sys.exit(2)

try:
    import websockets
except ImportError:
    websockets = None  # type: ignore


TARGET_MS = 5000


def _run_once(base: str, phrase: str, out: Optional[Path], play: bool) -> dict[str, Any]:
    session_id = str(uuid.uuid4())
    result: dict[str, Any] = {"phrase": phrase, "ok": False}
    t0 = time.perf_counter()

    # Prefer sync HTTP + polling run snapshot if websockets missing.
    with httpx.Client(base_url=base, timeout=60.0) as client:
        health = client.get("/api/v1/health")
        if health.status_code != 200:
            result["error"] = f"engine health {health.status_code}"
            return result

        start = client.post(
            "/api/v1/agent/runs",
            json={"session_id": session_id, "text": phrase, "source": "voice"},
        )
        if start.status_code != 202:
            result["error"] = f"startRun {start.status_code}: {start.text}"
            return result
        run_id = start.json()["run_id"]

        speech = ""
        deadline = time.time() + 45
        while time.time() < deadline:
            snap = client.get(f"/api/v1/agent/runs/{run_id}")
            if snap.status_code != 200:
                time.sleep(0.05)
                continue
            body = snap.json()
            if body.get("response") and body["response"].get("speech") is not None:
                speech = body["response"]["speech"]
                break
            if body.get("status") in {"failed", "cancelled"}:
                result["error"] = f"run {body.get('status')}"
                return result
            time.sleep(0.05)
        else:
            result["error"] = "run timed out waiting for response"
            return result

        run_ms = (time.perf_counter() - t0) * 1000
        t1 = time.perf_counter()
        tts = client.post("/api/v1/voice/tts", json={"text": speech})
        synth_ms = (time.perf_counter() - t1) * 1000
        if tts.status_code != 200:
            result.update(
                {
                    "error": f"tts {tts.status_code}",
                    "run_ms": run_ms,
                    "speech": speech,
                }
            )
            return result

        first_audio_ms = (time.perf_counter() - t0) * 1000
        audio = tts.content
        if out:
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(audio)

        if play:
            try:
                import subprocess
                import tempfile

                with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
                    handle.write(audio)
                    path = handle.name
                if sys.platform == "win32":
                    subprocess.Popen(["powershell", "-c", f'(New-Object Media.SoundPlayer "{path}").PlaySync()'])
                else:
                    subprocess.Popen(["afplay" if sys.platform == "darwin" else "aplay", path])
            except Exception as error:  # pragma: no cover
                result["play_error"] = str(error)

        result.update(
            {
                "ok": True,
                "run_id": run_id,
                "speech": speech,
                "run_ms": round(run_ms, 1),
                "synth_ms": round(synth_ms, 1),
                "first_audio_ms": round(first_audio_ms, 1),
                "under_target": first_audio_ms <= TARGET_MS,
                "bytes": len(audio),
                "out": str(out) if out else None,
            }
        )
        return result


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--phrase", default=None)
    parser.add_argument("--phrases-file", type=Path, default=None)
    parser.add_argument("--out-dir", type=Path, default=None)
    parser.add_argument("--play", action="store_true")
    args = parser.parse_args(argv)

    phrases: list[str] = []
    if args.phrase:
        phrases.append(args.phrase)
    if args.phrases_file:
        data = json.loads(args.phrases_file.read_text(encoding="utf-8"))
        phrases.extend(p["text"] for p in data.get("phrases", data))
    if not phrases:
        phrases = ["open the browser"]

    base = args.base_url.rstrip("/")
    exit_code = 0
    for index, phrase in enumerate(phrases):
        out = None
        if args.out_dir:
            out = args.out_dir / f"loop-{index:02d}.wav"
        row = _run_once(base, phrase, out, args.play)
        print(json.dumps(row, ensure_ascii=False))
        if not row.get("ok"):
            exit_code = 1
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
