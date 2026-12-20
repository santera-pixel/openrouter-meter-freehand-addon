"""Registers the OpenRouter meter with FreeHand: its limits reader (keyed by the OpenRouter credential row the core
already keeps), its two workbench actions, and the service name shown in the sidebar."""
from __future__ import annotations

from typing import Any

import ormeter


def _openrouter(data: dict[str, Any]) -> Any:
    """The meter above the composer: credits left, spend, tok/s, cache hit."""
    return ormeter.status(str(data.get("session") or ""), data.get("fresh") == "1")


def _tokens(data: dict[str, Any]) -> Any:
    """The drawer: one conversation's tokens, spelled out."""
    return ormeter.breakdown(str(data.get("session") or ""))


def register(api: Any) -> None:
    # OpenRouter is a built-in FreeHand service, so its credential row already exists: the limits reader is keyed by
    # that row's id ("openrouter") and reads the saved key itself.
    api.limits_reader("openrouter", ormeter.limits)
    api.workbench_action("openrouter", _openrouter)
    api.workbench_action("tokens", _tokens)
