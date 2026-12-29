"""Task-local execution context for engine adapters (issue #60).

Set by the run manager / worker / gateway so the trusted adapter that writes a
file knows which task, run, and execution owns it. LangGraph and asyncio copy
contextvars into spawned tasks, so artifacts stay attributed without passing
mutable state through agent prompts.
"""

from __future__ import annotations

import contextvars
from typing import Optional

current_session_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "nexus_current_session_id", default=None
)
current_run_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "nexus_current_run_id", default=None
)
current_task_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "nexus_current_task_id", default=None
)
current_execution_id: contextvars.ContextVar[Optional[str]] = contextvars.ContextVar(
    "nexus_current_execution_id", default=None
)
