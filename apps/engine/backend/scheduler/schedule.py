"""When a scheduled job is due (issue #59).

Two shapes, validated at the boundary:

- ``{"kind": "daily", "at": "07:00"}``: every day at HH:MM *local* time. The
  engine and the shell run on the same machine, so they share its timezone;
  the slot follows daylight-saving changes.
- ``{"kind": "once", "at": "2026-12-05T09:00:00Z"}``: one instant (ISO 8601;
  without an offset it is local time). Reminders (#64) need this shape.
"""

from __future__ import annotations

import re
from datetime import datetime, time, timedelta, timezone
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, model_validator

_HHMM = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")


def to_iso(moment: datetime) -> str:
    """UTC with second precision: the engine's canonical timestamp format."""
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_iso(value: str) -> datetime:
    """An ISO 8601 instant; a value without an offset is local time."""
    moment = datetime.fromisoformat(value)
    return moment if moment.tzinfo is not None else moment.astimezone()


def local_hhmm(value: str) -> str:
    """``HH:MM`` local time of an ISO instant, for row activity lines."""
    return parse_iso(value).astimezone().strftime("%H:%M")


class Schedule(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    kind: Literal["daily", "once"]
    at: str

    @model_validator(mode="after")
    def _valid_at(self) -> "Schedule":
        if self.kind == "daily":
            if not _HHMM.match(self.at):
                raise ValueError("a daily schedule's `at` is HH:MM (24h, local time)")
        else:
            try:
                parse_iso(self.at)
            except ValueError:
                raise ValueError("a once schedule's `at` is an ISO 8601 time") from None
        return self

    def next_after(self, moment: datetime) -> Optional[datetime]:
        """The first slot strictly after ``moment`` (aware), in UTC. None when
        nothing is left: a once slot that already passed."""
        if self.kind == "once":
            slot = parse_iso(self.at)
            return slot.astimezone(timezone.utc) if slot > moment else None
        hour, minute = (int(part) for part in self.at.split(":"))
        day = moment.astimezone().date()
        # A naive datetime's astimezone() reads it as local time, DST included.
        slot = datetime.combine(day, time(hour, minute)).astimezone()
        if slot <= moment:
            slot = datetime.combine(day + timedelta(days=1), time(hour, minute)).astimezone()
        return slot.astimezone(timezone.utc)

    def describe(self) -> str:
        if self.kind == "daily":
            return f"daily at {self.at}"
        return f"once at {parse_iso(self.at).astimezone().strftime('%Y-%m-%d %H:%M')}"
