"""Lightweight local natural-language decision router aligned with AI-Core.

Primary encoder: Model2Vec (``minishlab/potion-base-8M``, ~8 MB static embeddings,
sub-2 ms on CPU, zero PyTorch overhead).
Air-gapped / pre-cache fallback: pure-Python TF-IDF character+word n-gram cosine
classifier (< 1 ms, zero external downloads).

The router proposes structured ``IntentDecision`` data (intent + confidence +
extracted slots); deterministic ``recipes.py``, ``Policy``, and
``ExecutionGateway`` remain the sole authority for execution and approvals.
"""

from __future__ import annotations

import math
import os
import re
from collections import Counter
from dataclasses import dataclass, field
from threading import Lock
from typing import Any, Optional

# Canonical app aliases mirrored from the shell registry.
APP_ALIASES: dict[str, tuple[str, ...]] = {
    "agents": ("agents", "agent manager", "roster", "duties"),
    "browser": ("browser", "web browser", "internet"),
    "calc": ("calc", "calculator", "math"),
    "calendar": ("calendar", "schedule", "month", "dates"),
    "clock": ("clock", "time", "watch"),
    "files": ("files", "file manager", "explorer", "documents", "folders"),
    "gallery": ("gallery", "all apps", "launcher", "apps"),
    "monitor": ("monitor", "system", "system info", "stats", "cpu", "memory", "ram"),
    "notes": ("notes", "note", "notepad", "memo"),
    "reader": ("reader", "document viewer", "pdf viewer"),
    "settings": ("settings", "preferences", "config", "theme", "spaces"),
    "terminal": ("terminal", "term", "console", "cli", "shell"),
    "timer": ("timer", "countdown", "stopwatch"),
    "tools": ("tools", "tool manager", "permissions", "approvals"),
    "video": ("video", "video player", "player", "movie"),
    "wm": ("windows", "wm", "window manager", "layout", "desk"),
}

_INTENT_EXEMPLARS: dict[str, tuple[str, ...]] = {
    "open_app": (
        "open browser",
        "launch my notes",
        "pull up the terminal",
        "start calculator",
        "show me files",
        "bring up settings",
    ),
    "close_app": (
        "close browser",
        "shut down terminal",
        "dismiss notes",
        "quit calculator",
    ),
    "fullscreen_app": (
        "fullscreen reader",
        "maximize browser",
        "expand notes to full screen",
    ),
    "tidy_desk": (
        "tidy up the desktop",
        "arrange my windows",
        "clean up the grid",
        "organize all widgets",
    ),
    "system_diagnostics": (
        "check system diagnostics",
        "how is my cpu and memory",
        "run diagnostic check",
        "show system health status",
    ),
    "web_search": (
        "search the web for python",
        "look up weather in austin",
        "google latest ai news",
        "find a youtube video on rust",
        "show me images of galaxies",
        "search youtube for lo-fi beats",
    ),
    "fetch_page": (
        "read the page https://example.com",
        "fetch https://example.org",
        "open article url https://example.com",
    ),
    "research_report": (
        "research renewable energy and write a report",
        "investigate and summarize quantum computing",
        "compare frameworks and create a report",
    ),
}

_URL_RE = re.compile(r"(https?://\S+)", re.IGNORECASE)
_SEARCH_PREFIX_RE = re.compile(
    r"^(?:please\s+)?(?:can you\s+)?(?:search(?:\s+the\s+web)?(?:\s+for)?|look\s+up|google|find(?:\s+me)?|watch|play\s+(?:a\s+)?(?:youtube|video)(?:\s+of|\s+on|\s+about)?|show\s+me\s+(?:videos?|images?|photos?)(?:\s+of|\s+on|\s+about)?)\s+(.+)$",
    re.IGNORECASE,
)
_VIDEO_WORDS = re.compile(r"\b(video|videos|youtube|yt|watch|clip|trailer)\b", re.IGNORECASE)
_IMAGE_WORDS = re.compile(r"\b(image|images|photo|photos|picture|pictures|diagram|wallpaper)\b", re.IGNORECASE)
_REPORT_WORDS = re.compile(r"\b(report|summary|write-up|writeup|compare|comparison|research|investigate)\b", re.IGNORECASE)


@dataclass(frozen=True)
class IntentDecision:
    intent: str
    confidence: float
    backend: str  # "model2vec" | "tfidf-fallback"
    slots: dict[str, Any] = field(default_factory=dict)


def _tokenize_ngrams(text: str) -> Counter[str]:
    cleaned = f" {re.sub(r'[^a-z0-9:/._-]+', ' ', text.lower()).strip()} "
    counts: Counter[str] = Counter()
    for word in cleaned.split():
        counts[f"w:{word}"] += 1.0
    for i in range(max(0, len(cleaned) - 2)):
        counts[f"c:{cleaned[i:i + 3]}"] += 0.35
    return counts


def _cosine_sparse(a: Counter[str], b: Counter[str]) -> float:
    if not a or not b:
        return 0.0
    dot = sum(v * b[k] for k, v in a.items() if k in b)
    if dot <= 0:
        return 0.0
    na = math.sqrt(sum(v * v for v in a.values()))
    nb = math.sqrt(sum(v * v for v in b.values()))
    return dot / (na * nb) if na > 0 and nb > 0 else 0.0


def _extract_app(text: str, allowed_targets: Optional[set[str]] = None) -> Optional[str]:
    lowered = text.lower()
    for app_id, aliases in APP_ALIASES.items():
        if allowed_targets is not None and app_id not in allowed_targets:
            continue
        for alias in aliases:
            if re.search(rf"\b{re.escape(alias)}\b", lowered):
                return app_id
    if allowed_targets:
        for target in sorted(allowed_targets):
            if re.search(rf"\b{re.escape(target)}\b", lowered):
                return target
    return None


def _extract_slots(text: str, intent: str, allowed_targets: Optional[set[str]] = None) -> dict[str, Any]:
    slots: dict[str, Any] = {}
    app_id = _extract_app(text, allowed_targets)
    if app_id:
        slots["application_id"] = app_id

    url_match = _URL_RE.search(text)
    if url_match:
        slots["url"] = url_match.group(1)

    if intent == "web_search":
        m = _SEARCH_PREFIX_RE.match(text.strip())
        query = m.group(1).strip() if m else text.strip()
        slots["query"] = query.rstrip(".!?")
        if _VIDEO_WORDS.search(text):
            slots["media_kind"] = "video"
        elif _IMAGE_WORDS.search(text):
            slots["media_kind"] = "image"
        else:
            slots["media_kind"] = "web"

    return slots


class LocalIntentRouter:
    """Thread-safe local intent router backed by Model2Vec when available,
    with an always-ready pure-Python n-gram cosine fallback."""

    def __init__(self, model_name: Optional[str] = None) -> None:
        self._model_name = model_name or os.getenv("NEXUS_NLU_MODEL", "minishlab/potion-base-8M")
        self._lock = Lock()
        self._encoder: Any = None
        self._centroids: dict[str, Any] = {}
        self._loaded = False
        self._backend = "tfidf-fallback"
        self._fallback_exemplars: dict[str, list[Counter[str]]] = {
            intent: [_tokenize_ngrams(phrase) for phrase in phrases]
            for intent, phrases in _INTENT_EXEMPLARS.items()
        }

    def _ensure_encoder(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            self._loaded = True
            if os.getenv("NEXUS_NLU_DISABLE_MODEL2VEC", "").strip() == "1":
                return
            try:
                import numpy as np
                from model2vec import StaticModel  # type: ignore[import-not-found]

                # Prefer already-cached weights unless user allows online download.
                local_only = os.getenv("NEXUS_NLU_LOCAL_ONLY", "1").strip() != "0"
                encoder = StaticModel.from_pretrained(self._model_name, local_files_only=local_only)
                centroids: dict[str, Any] = {}
                for intent, phrases in _INTENT_EXEMPLARS.items():
                    vecs = encoder.encode(list(phrases))
                    mean = np.mean(vecs, axis=0)
                    norm = float(np.linalg.norm(mean))
                    centroids[intent] = mean / norm if norm > 0 else mean
                self._encoder = encoder
                self._centroids = centroids
                self._backend = "model2vec"
            except Exception:
                # Model2Vec or cached weights unavailable: stay cleanly on pure-Python fallback.
                self._encoder = None
                self._centroids = {}
                self._backend = "tfidf-fallback"

    @property
    def backend(self) -> str:
        self._ensure_encoder()
        return self._backend

    def classify(
        self,
        text: str,
        *,
        allowed_targets: Optional[set[str]] = None,
        threshold: float = 0.42,
    ) -> IntentDecision:
        raw = (text or "").strip()
        if not raw:
            return IntentDecision(intent="unknown", confidence=0.0, backend=self._backend)

        # Deterministic URL / explicit search fast checks boost reliability.
        if _URL_RE.search(raw) and any(w in raw.lower() for w in ("read", "fetch", "open", "summarize")):
            return IntentDecision(
                intent="fetch_page",
                confidence=0.95,
                backend=self._backend,
                slots=_extract_slots(raw, "fetch_page", allowed_targets),
            )

        self._ensure_encoder()
        best_intent = "unknown"
        best_score = 0.0

        if self._encoder is not None:
            import numpy as np

            vec = self._encoder.encode([raw])[0]
            norm = float(np.linalg.norm(vec))
            if norm > 0:
                vec = vec / norm
            for intent, centroid in self._centroids.items():
                score = float(np.dot(vec, centroid))
                if score > best_score:
                    best_score = score
                    best_intent = intent
        else:
            qvec = _tokenize_ngrams(raw)
            for intent, exemplars in self._fallback_exemplars.items():
                score = max(_cosine_sparse(qvec, ex) for ex in exemplars)
                if score > best_score:
                    best_score = score
                    best_intent = intent

        # Disambiguate research report vs simple web search when explicit verbs appear.
        if _REPORT_WORDS.search(raw) and best_intent == "web_search":
            best_intent = "research_report"
        elif _SEARCH_PREFIX_RE.match(raw) and best_score < threshold:
            best_intent = "web_search"
            best_score = max(best_score, 0.72)

        if best_score < threshold:
            return IntentDecision(intent="general_reasoning", confidence=round(best_score, 4), backend=self._backend)

        return IntentDecision(
            intent=best_intent,
            confidence=round(best_score, 4),
            backend=self._backend,
            slots=_extract_slots(raw, best_intent, allowed_targets),
        )


_DEFAULT_ROUTER: Optional[LocalIntentRouter] = None


def default_intent_router() -> LocalIntentRouter:
    global _DEFAULT_ROUTER
    if _DEFAULT_ROUTER is None:
        _DEFAULT_ROUTER = LocalIntentRouter()
    return _DEFAULT_ROUTER
