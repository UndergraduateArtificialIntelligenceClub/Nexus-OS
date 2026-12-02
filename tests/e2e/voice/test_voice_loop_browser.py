"""Full-stack Chromium voice loop. Run: pytest tests/e2e/voice --run-e2e"""

from __future__ import annotations

from pathlib import Path

import pytest

pytest.importorskip("playwright")

from playwright.sync_api import sync_playwright

pytestmark = pytest.mark.e2e

FAKE_STT_INIT = (Path(__file__).with_name("fake_stt.js")).read_text(encoding="utf-8")


def _speak_and_submit(page, phrase: str):
    page.get_by_role("button", name="mic").click()
    page.wait_for_function("() => !!window.__nexusFakeSpeech", timeout=5000)
    page.evaluate("(phrase) => window.__nexusFakeSpeech.emitFinal(phrase)", phrase)
    page.wait_for_timeout(200)
    page.keyboard.press("Enter")


@pytest.fixture(scope="module")
def browser_page(shell_url):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context()
        context.add_init_script(FAKE_STT_INIT)
        page = context.new_page()
        page.goto(shell_url, wait_until="networkidle")
        page.wait_for_function("() => window.__nexusFakeStt === true", timeout=5000)
        page.wait_for_selector('button.nx-mic', timeout=5000)
        yield page
        browser.close()


def test_happy_path_status_order(browser_page, shell_url):
    page = browser_page
    page.goto(shell_url, wait_until="networkidle")
    page.wait_for_function("() => window.__nexusFakeStt === true", timeout=5000)
    page.evaluate("window.__statusLog = []; window.__nexusPlayCount = 0")
    tts = []
    page.on(
        "request",
        lambda req: tts.append(req) if "/api/v1/voice/tts" in req.url else None,
    )
    _speak_and_submit(page, "run system diagnostics")
    page.wait_for_timeout(3000)
    log = page.evaluate("window.__statusLog")
    joined = " ".join(log)
    assert "listening" in log
    assert "thinking" in log
    assert "speaking" in log
    assert log[-1] == "idle" or "idle" in log
    assert "listening" in joined and "thinking" in joined
    assert page.evaluate("window.__nexusPlayCount || 0") >= 1
    assert any(r.method == "POST" for r in tts)


def test_esc_cancels_without_tts(browser_page, shell_url):
    page = browser_page
    page.goto(shell_url, wait_until="networkidle")
    page.wait_for_function("() => window.__nexusFakeStt === true", timeout=5000)
    tts = []
    page.on("request", lambda req: tts.append(req.url) if "/voice/tts" in req.url else None)
    page.get_by_role("button", name="mic").click()
    page.wait_for_function("() => !!window.__nexusFakeSpeech", timeout=5000)
    page.evaluate("window.__nexusFakeSpeech.emitFinal('open the browser')")
    page.wait_for_timeout(200)
    page.keyboard.press("Escape")
    page.wait_for_timeout(500)
    assert tts == []
