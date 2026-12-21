"""Deterministic recipes for the fast_direct route (doc 03 section 1, D2).

A recipe is a known bounded operation with no open-ended planning: intent,
target, arguments, and risk class must be unambiguous. "Open my browser" may
qualify once the target is resolved; "clean up my downloads" never does.

Recipes produce the deterministic TaskPacket inputs; they never execute.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass(frozen=True)
class RecipeMatch:
    """A resolved direct-task recipe: everything the worker needs to build
    a C3 packet and a C4 proposal deterministically."""

    recipe_id: str
    tool_id: str
    objective: str
    args: dict[str, Any] = field(default_factory=dict)
    target_refs: list[str] = field(default_factory=list)
    clarify_question: Optional[str] = None


_OPEN = re.compile(r"\bopen\s+(?P<app>[a-zA-Z0-9_\-]+)\b", re.IGNORECASE)
_DIAGNOSTIC = re.compile(r"\b(system diagnostics|system status|run diagnostics|diagnostic check)\b", re.IGNORECASE)
_BRIEFING = re.compile(
    r"\b(daily\s+briefing|morning\s+brief(?:ing)?|brief\s+me|today'?s\s+briefing)\b",
    re.IGNORECASE,
)
_WEATHER = re.compile(
    r"(?:what(?:'s|\s+is)\s+the\s+weather|check\s+(?:the\s+)?weather|weather\s+(?:report|forecast)?)"
    r"(?:\s+(?:in|for|at)\s+(?P<location>[a-zA-Z0-9\s,.\-]+?))?[.?!]*$",
    re.IGNORECASE,
)


def match_recipe(user_input: str, settings: Any) -> Optional[RecipeMatch]:
    """Resolve a direct recipe from raw user input, or return None / a
    clarify question when the target is ambiguous."""
    if _BRIEFING.search(user_input):
        return RecipeMatch(
            recipe_id="daily_briefing",
            tool_id="daily_briefing",
            objective="Generate daily briefing with weather, calendar, and mail summary",
            args={"location": "auto", "units": "m"},
            target_refs=["engine:local"],
        )

    weather = _WEATHER.search(user_input.strip())
    if weather:
        loc = (weather.group("location") or "").strip() or "auto"
        return RecipeMatch(
            recipe_id="weather_report",
            tool_id="weather_report",
            objective=f"Fetch weather report for {loc}",
            args={"location": loc, "units": "m"},
            target_refs=["engine:local"],
        )

    diagnostics = _DIAGNOSTIC.search(user_input)
    if diagnostics:
        return RecipeMatch(
            recipe_id="system_diagnostics",
            tool_id="system_diagnostics",
            objective="Run local system diagnostics and record observations",
            args={},
            target_refs=["engine:local"],
        )

    if re.fullmatch(r"(?:please )?tidy(?: (?:the )?(?:desk|desktop|grid))?[.!]?", user_input.strip(), re.I):
        return RecipeMatch("tidy_desktop", "tidy_desktop", "Tidy the desktop grid",
                           target_refs=["engine:desktop"])
    action = re.fullmatch(r"(?:please )?(close|fullscreen) ([\w-]+)[.!]?", user_input.strip(), re.I)
    if action:
        verb, app = (value.lower() for value in action.groups())
        tool = f"{verb}_application"
        known = {name.strip().lower() for name in settings.app_targets.split(",")}
        return RecipeMatch(tool, tool, f"{verb} {app}", {"application_id": app}, [f"app:{app}"],
                           None if app in known else f"Which application should I {verb}?")
    opened = _OPEN.search(user_input)
    if opened:
        app = opened.group("app").lower()
        known = {name.strip().lower() for name in settings.app_targets.split(",") if name.strip()}
        if app in known:
            return RecipeMatch(
                recipe_id="open_application",
                tool_id="open_application",
                objective=f"Open application {app}",
                args={"application_id": app},
                target_refs=[f"app:{app}"],
            )
        return RecipeMatch(
            recipe_id="open_application",
            tool_id="open_application",
            objective=f"Open application {app}",
            args={"application_id": app},
            target_refs=[f"app:{app}"],
            clarify_question=(
                f"I can open {' or '.join(sorted(known)) if known else 'a known application'}. "
                f"Which application is '{app}'?"
            ),
        )

    # Local lightweight NLU fast-path for natural phrasing (e.g. "launch my notes",
    # "check cpu usage", "clean up the grid") without waiting for an external LLM.
    from agent.nlu.router import default_intent_router

    known = {name.strip().lower() for name in settings.app_targets.split(",") if name.strip()}
    decision = default_intent_router().classify(user_input, allowed_targets=known, threshold=0.48)
    if decision.intent == "system_diagnostics":
        return RecipeMatch(
            recipe_id="system_diagnostics",
            tool_id="system_diagnostics",
            objective="Run local system diagnostics and record observations",
            args={},
            target_refs=["engine:local"],
        )
    if decision.intent == "tidy_desk":
        return RecipeMatch("tidy_desktop", "tidy_desktop", "Tidy the desktop grid", target_refs=["engine:desktop"])
    app = decision.slots.get("application_id")
    if app and app in known:
        if decision.intent == "open_app":
            return RecipeMatch("open_application", "open_application", f"Open application {app}", {"application_id": app}, [f"app:{app}"])
        if decision.intent == "close_app":
            return RecipeMatch("close_application", "close_application", f"close {app}", {"application_id": app}, [f"app:{app}"])
        if decision.intent == "fullscreen_app":
            return RecipeMatch("fullscreen_application", "fullscreen_application", f"fullscreen {app}", {"application_id": app}, [f"app:{app}"])
    return None


def is_open_request(user_input: str) -> bool:
    """True when the user asks to open something (clarify signal when the
    requested target cannot be resolved)."""
    return _OPEN.search(user_input) is not None
