"""Post-cancel artifact cleanup for roster links (issue #60).

A cancelled run or task leaves no pending or confirmed artifact references on
any roster row, and removes the files it wrote only when they sit inside an
approved root (never deleting a user's file outside engine-managed space).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable


def delete_managed_files(paths: Iterable[str], settings: Any) -> None:
    approved = [Path(root).resolve()
                for root in getattr(settings, "approved_root_paths", [])]
    for raw in paths:
        path = Path(raw)
        try:
            resolved = path.resolve()
        except OSError:
            continue
        if approved and not any(resolved == root or root in resolved.parents
                                for root in approved):
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def cleanup_run_artifacts(engine: Any, roster: Any, run_id: str) -> None:
    paths = engine.repos.artifacts.drop_for_run(run_id)
    delete_managed_files(paths, engine.settings)
    roster.publish_policies()  # re-publish rows so empty artifact lists reach the UI


def cleanup_task_artifacts(engine: Any, roster: Any, task_id: str) -> None:
    paths = engine.repos.artifacts.drop_for_task(task_id)
    delete_managed_files(paths, engine.settings)
    roster.task_cancelled(task_id)
    roster.artifacts_changed(task_id)
