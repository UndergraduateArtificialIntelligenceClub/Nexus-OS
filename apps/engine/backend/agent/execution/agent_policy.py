"""Call-time tool authorization for per-agent permissions (issue #61).

Layers evaluated in order on every tool call inside ``ExecutionGateway``:

1. ``global_policy`` - registry availability / global settings.
2. ``agent_policy`` - the effective narrowing of the target agent AND every
   agent in its delegation chain (``parent_task_id``). Effective tools are the
   overlap of global policy, each delegating agent's policy, and the target
   agent's own policy; a narrowed agent cannot borrow a broader agent's access
   by delegating a gated call.

Every denial carries the denying layer and a stable rule id so audit events and
roster rows can say *"blocked by agent policy: network"* instead of a generic
failure. Rules are read from the repository at call time, so edits in the Tools
manager affect runs that are already in flight.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from typing import Any, Optional


SUPERVISOR_ROLE = "supervisor"


@dataclass(frozen=True)
class PolicyDenial:
    layer: str  # "global_policy" | "agent_policy"
    rule_id: str
    message: str
    agent_role: Optional[str] = None
    denying_role: Optional[str] = None
    tool_id: Optional[str] = None
    detail: dict[str, Any] = field(default_factory=dict)

    def audit_detail(self) -> dict[str, Any]:
        return {
            "denied_by": self.layer,
            "rule_id": self.rule_id,
            "agent_role": self.agent_role,
            "denying_role": self.denying_role,
            "tool_id": self.tool_id,
            **self.detail,
        }


def group_label(group: str) -> str:
    """Short human label for a capability group (network.web -> network)."""
    if group == "network.web":
        return "network"
    return group.split(".")[-1]


def _arg_values(args: dict[str, Any], target_refs: list[str], field_path: str) -> list[Any]:
    if field_path == "target_refs":
        return list(target_refs or [])
    node: Any = args
    for part in field_path.split("."):
        if not isinstance(node, dict) or part not in node:
            return []
        node = node[part]
    return node if isinstance(node, list) else ([node] if node is not None else [])


def _rule_matches(
    rule: dict[str, Any], tool_id: str, args: dict[str, Any], target_refs: list[str]
) -> Optional[str]:
    """Return the matched field when an argument-level deny rule fires."""
    if rule.get("tool_id") not in (None, tool_id):
        return None
    field_path = rule.get("field")
    if not isinstance(field_path, str) or not field_path:
        return None
    for value in _arg_values(args, target_refs, field_path):
        if not isinstance(value, (str, int, float, bool)):
            continue
        text = str(value)
        if "equals" in rule and text == str(rule["equals"]):
            return field_path
        if "prefix" in rule and text.startswith(str(rule["prefix"])):
            return field_path
        if "contains" in rule and str(rule["contains"]) in text:
            return field_path
    return None


def _delegation_roles(repos: Any, task_id: Optional[str]) -> list[str]:
    """Target agent role first, then every delegating ancestor role.

    The supervisor plans every task but is not a task itself, so the parent
    chain never names it; it is always the outermost delegator.
    """
    roles: list[str] = []
    seen_tasks: set[str] = set()
    task_id_now = task_id
    while task_id_now and task_id_now not in seen_tasks:
        seen_tasks.add(task_id_now)
        task = repos.tasks.get(task_id_now)
        if task is None:
            break
        role = task.get("assigned_to")
        if role and role not in roles:
            roles.append(role)
        payload: dict[str, Any] = {}
        if task.get("payload"):
            try:
                payload = json.loads(task["payload"]) if isinstance(task["payload"], str) else task["payload"]
            except (TypeError, ValueError):
                payload = {}
        task_id_now = task.get("parent_task_id") or payload.get("parent_task_id")
    if roles and SUPERVISOR_ROLE not in roles:
        roles.append(SUPERVISOR_ROLE)
    return roles


def evaluate_call(
    repos: Any,
    global_policy: Any,
    entry: Any,
    tool_id: str,
    args: dict[str, Any],
    target_refs: list[str],
    task_id: Optional[str],
) -> Optional[PolicyDenial]:
    """Evaluate one tool call with its actual arguments at call time."""
    # Layer 1: global policy.
    if getattr(entry, "availability", "enabled") != "enabled":
        return PolicyDenial(
            layer="global_policy",
            rule_id=f"global_policy:availability:{tool_id}",
            message=f"blocked by global policy: {tool_id} is disabled "
                    f"(global_policy:availability:{tool_id})",
            tool_id=tool_id,
        )

    # Layer 2: per-agent narrowing, intersected across the delegation chain.
    roles = _delegation_roles(repos, task_id)
    if not roles:
        return None
    target_role = roles[0]
    for index, role in enumerate(roles):
        policy = repos.agent_tool_policies.get(role)
        denied_tools = set(policy.get("denied_tools") or [])
        denied_groups = set(policy.get("denied_capability_groups") or [])
        denied_arguments = policy.get("denied_arguments") or []

        def denial(rule_id: str, label: str, **extra: Any) -> PolicyDenial:
            suffix = f" — delegated from '{role}'" if index > 0 else ""
            return PolicyDenial(
                layer="agent_policy",
                rule_id=rule_id,
                message=f"blocked by agent policy: {label} ({rule_id}){suffix}",
                agent_role=target_role,
                denying_role=role,
                tool_id=tool_id,
                detail=extra,
            )

        if tool_id in denied_tools:
            rule_id = f"agent_policy:tool:{tool_id}"
            return denial(rule_id, tool_id)
        if getattr(entry, "capability_group", None) in denied_groups:
            group = getattr(entry, "capability_group", "")
            rule_id = f"agent_policy:group:{group}"
            return denial(rule_id, group_label(group), capability_group=group)
        for rule in denied_arguments:
            matched = _rule_matches(rule, tool_id, args or {}, target_refs or [])
            if matched is not None:
                rule_id = f"agent_policy:arg:{tool_id}:{matched}"
                return denial(rule_id, f"{matched} on {tool_id}", field=matched)
    return None
