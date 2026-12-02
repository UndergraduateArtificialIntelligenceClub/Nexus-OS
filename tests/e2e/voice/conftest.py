"""Voice browser E2E fixtures. Enable with: pytest tests/e2e/voice --run-e2e"""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from fastapi import FastAPI

REPO = Path(__file__).resolve().parents[3]
BACKEND = REPO / "apps" / "engine" / "backend"
FIXTURE = REPO / "tests" / "systems" / "fixtures" / "tts-hello.wav"
SHELL = REPO / "apps" / "shell" / "frontend"

sys.path.insert(0, str(BACKEND))

from api import ApiRuntime, create_v1_router, install_error_handlers, install_local_cors  # noqa: E402
from config.engine_settings import EngineSettings  # noqa: E402
from voice.tts import FixtureTts  # noqa: E402


def pytest_addoption(parser):
    parser.addoption("--run-e2e", action="store_true", help="Run full-stack voice Chromium tests")


def pytest_collection_modifyitems(config, items):
    if config.getoption("--run-e2e"):
        return
    skip = pytest.mark.skip(reason="enable with --run-e2e")
    for item in items:
        if "e2e" in item.keywords:
            item.add_marker(skip)


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def engine_base(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("engine")
    runtime = ApiRuntime.build(
        EngineSettings.for_test(tmp, tts_provider="fixture", tts_fixture_path=FIXTURE, ui_ack_timeout_seconds=0.5)
    )
    runtime.tts = FixtureTts(FIXTURE)
    app = FastAPI()
    app.include_router(create_v1_router(lambda: runtime))
    install_error_handlers(app)
    install_local_cors(app)
    port = _free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 8
    while time.time() < deadline and not server.started:
        time.sleep(0.05)
    assert server.started
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        thread.join(timeout=5)
        runtime.engine.close()


@pytest.fixture(scope="session")
def shell_url(engine_base, tmp_path_factory):
    """Build + preview the shell pointed at the test engine."""
    env = os.environ.copy()
    env["VITE_NEXUS_ENGINE_URL"] = engine_base
    env["VITE_NEXUS_ROSTER"] = "fixture"
    # npm/npx are .cmd shims on Windows and need a shell there; on POSIX a list with
    # shell=True would run bare `npm` and drop the arguments.
    use_shell = os.name == "nt"
    subprocess.run(["npm", "run", "build"], cwd=SHELL, env=env, check=True, shell=use_shell)
    port = _free_port()
    preview = subprocess.Popen(
        ["npx", "vite", "preview", "--host", "127.0.0.1", "--port", str(port)],
        cwd=SHELL,
        env=env,
        shell=use_shell,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    url = f"http://127.0.0.1:{port}"
    deadline = time.time() + 30
    import urllib.request

    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url) as response:
                if response.status == 200:
                    break
        except Exception:
            time.sleep(0.2)
    else:
        preview.kill()
        raise RuntimeError("vite preview did not start")
    try:
        yield url
    finally:
        preview.terminate()
        preview.wait(timeout=10)


FAKE_STT_INIT = (Path(__file__).with_name("fake_stt.js")).read_text(encoding="utf-8")
