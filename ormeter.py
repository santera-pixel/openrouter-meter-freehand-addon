"""OpenRouter: what the account has left, and what this conversation is doing with it.

An account. OpenRouter answers two endpoints with the same key the conversation uses: /api/v1/key (this key's spend
limit and what is left of it, its spend today, this week and this month, whether the account is on the free tier, the
free-model daily request allowance and the key's expiry) and /api/v1/credits (the account's bought and spent credits).
They are fetched together; each may fail alone and the report keeps the failure instead of inventing a number. Read at
most every 90 seconds, because the page may be open all day.

A conversation. Freehand already writes down every model call: .state/meta.json holds the running totals and
log/journal.jsonl holds one line per call with its tokens and its latency. Throughput and cache hit are computed from
those lines -- output tokens over latency, and the share of input the provider reported as cached -- and nothing here
is guessed when a field is missing.
"""
from __future__ import annotations

import hashlib
import json
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from freehand import __version__, connections, session
from freehand.runtime import providers

HOST = "openrouter.ai"            # the address whose account endpoints are read; any port or /v1 suffix is ignored
TIMEOUT_S = 8
CACHE_S = 90                      # the page polls every few seconds; the account is read at most this often
DAY_MIN = 1440                    # minutes in the one periodic allowance OpenRouter reports: the free-model day
RESET_MINUTES = {"daily": 1440, "weekly": 10080, "monthly": 43200}
DASHBOARD = "https://openrouter.ai/settings/credits"

_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_lock = threading.Lock()
_journal: dict[str, tuple[float, int, list[dict[str, Any]]]] = {}   # session directory -> (mtime, size, calls kept)


def base_of(api_base: str | None) -> str:
    """The service's origin from an API base: https://openrouter.ai/api/v1 -> https://openrouter.ai."""
    parts = urlsplit(str(api_base or ""))
    return f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else ""


def is_openrouter(config: dict[str, Any] | None) -> bool:
    """Whether a session config is spoken to OpenRouter itself (a mirror or a gateway is somebody else's)."""
    config = config or {}
    return bool(not config.get("gateway") and base_of(config.get("api_base")).endswith(HOST))


def key_of(config: dict[str, Any] | None = None) -> str | None:
    """The key that config signs with, else the one saved under OpenRouter's own name."""
    env = (config or {}).get("api_key_env")
    return (providers.api_key(env) if env else None) or providers.api_key("OPENROUTER_API_KEY")


def current() -> dict[str, Any] | None:
    """The saved connection this conversation runs on when it is OpenRouter, with its key. Never returns the key
    to a caller that would show it: only `plan()` uses it, and only in a request header."""
    try:
        data = connections.materialize(session.read_settings())
    except Exception:  # noqa: BLE001  unreadable settings: no account to read then
        return None
    cid = data.get("active_connection")
    config = (data.get("connections", {}).get(cid) or {}).get("config") or data
    if not is_openrouter(config):
        return None
    key = key_of(config)
    return {"config": config, "key": key, "id": cid} if key else None


# ---- the account ------------------------------------------------------------------------------------------------------ #
def _get(url: str, key: str) -> tuple[Any, str]:
    """One account endpoint: its JSON, or why it could not be read."""
    request = urllib.request.Request(url, headers={
        "Authorization": f"Bearer {key}", "Accept": "application/json", "User-Agent": f"freehand/{__version__}"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:
            return json.loads(response.read() or b"{}"), ""
    except urllib.error.HTTPError as exc:
        try:
            body = exc.read()[:300].decode("utf-8", "replace").strip()
        except Exception:  # noqa: BLE001
            body = ""
        return None, f"HTTP {exc.code}" + (f": {body}" if body else "")
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return None, str(getattr(exc, "reason", exc))[:200]
    except ValueError:
        return None, "the answer was not JSON"


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _ms(value: Any) -> float | None:
    """A timestamp in seconds, from seconds, milliseconds or an ISO string written in UTC."""
    if isinstance(value, str) and value:
        try:
            return time.mktime(time.strptime(value[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
        except ValueError:
            return None
    n = _number(value)
    return n / 1000 if n and n > 1e11 else (n or None)


def _window(wid: str, minutes: int, used: float, cap: float, resets_at: float | None = None, exceeded: bool = False) -> dict[str, Any]:
    """One limit in the shape the page draws (see freehand/limits.py): used against a cap, and when it resets."""
    return {"id": wid, "minutes": minutes, "used": round(used, 4), "cap": round(cap, 4),
            "used_percent": round(min(100.0, 100 * used / cap), 2) if cap > 0 else 0.0,
            "resets_at": resets_at or None, "exceeded": bool(exceeded)}


def _left_money(window: dict[str, Any]) -> float:
    return window["cap"] - window["used"]


def plan(key: str) -> dict[str, Any]:
    """Both account endpoints, together, in one shape the page can draw."""
    origin = f"https://{HOST}/api/v1"
    key_reply, key_err = _get(f"{origin}/key", key)
    credits_reply, credits_err = _get(f"{origin}/credits", key)
    k = key_reply.get("data") if isinstance(key_reply, dict) else None
    c = credits_reply.get("data") if isinstance(credits_reply, dict) else None
    if not isinstance(k, dict) and not isinstance(c, dict):
        detail = key_err or credits_err or "no answer"
        return {"state": "signed_out" if detail.startswith("HTTP 401") else "error", "detail": detail,
                "checked": time.time()}
    k, c = (k if isinstance(k, dict) else {}), (c if isinstance(c, dict) else {})

    # the limits this account has, each as used against a cap: the account's credits, the key's spend limit and any
    # other budget OpenRouter reports beside it. The free-model daily allowance is a count, not money, and is kept
    # apart so it never takes the quota ring from a money limit that runs out first.
    candidates: list[dict[str, Any]] = []
    total, used_credits = _number(c.get("total_credits")), _number(c.get("total_usage"))
    credits = {"total": total, "used": used_credits,
               "remaining": round(total - used_credits, 6) if total is not None and used_credits is not None else None}
    if total is not None and total > 0 and used_credits is not None:
        candidates.append(_window("credits", 0, used_credits, total, None, used_credits >= total))

    usage = _number(k.get("usage")) or 0.0
    limit = _number(k.get("limit"))
    budget = k.get("effective_budget") if isinstance(k.get("effective_budget"), dict) else {}
    reset = str(k.get("limit_reset") or budget.get("reset_interval") or "").lower()
    key_resets = _ms(budget.get("resets_at")) if budget.get("scope") == "key_limit" else None
    if limit is not None and limit > 0:
        candidates.append(_window("key", RESET_MINUTES.get(reset, 0), usage, limit, key_resets, usage >= limit))

    for block in (k.get("budgets") or []):
        if not isinstance(block, dict):
            continue
        scope = str(block.get("scope") or "budget")
        if scope == "key_limit":
            continue                       # the key's own limit is already above; a budget row must not repeat it
        cap, spent = _number(block.get("limit_usd")), _number(block.get("spend_usd"))
        if cap is None or cap <= 0 or spent is None:
            continue
        again = str(block.get("reset_interval") or "").lower()
        candidates.append(_window(f"budget:{scope}", RESET_MINUTES.get(again, 0), spent, cap,
                                  _ms(block.get("resets_at")), spent >= cap))

    free = k.get("free_model_daily_requests") if isinstance(k.get("free_model_daily_requests"), dict) else None
    free_daily = None
    if free is not None:
        cap, spent = _number(free.get("limit")) or 0.0, _number(free.get("used")) or 0.0
        left = _number(free.get("remaining"))
        free_daily = {"used": int(spent), "limit": int(cap),
                      "remaining": int(left if left is not None else max(cap - spent, 0))}
        if cap > 0 and not candidates:     # nothing bought and no key limit: the free-model day is the only limit
            candidates.append(_window("free_daily", DAY_MIN, spent, cap, None, free_daily["remaining"] <= 0))

    budgets = [{"id": w["id"], "scope": str(w["id"]).split(":", 1)[-1], "minutes": w["minutes"], "used": w["used"],
                "cap": w["cap"], "used_percent": w["used_percent"], "resets_at": w["resets_at"]}
               for w in candidates if str(w["id"]).startswith("budget:")]
    remaining = _number(k.get("limit_remaining"))
    if remaining is None and limit is not None:
        remaining = round(limit - usage, 6)
    free_tier = bool(k.get("is_free_tier"))
    plan_name = "Free tier" if free_tier else ("Pay as you go" if k else "")
    return {
        "state": "ok",
        "account": {"label": str(k.get("label") or ""), "is_free_tier": free_tier},
        "plan": {"id": "free" if free_tier else "payg", "name": plan_name},
        "credits": credits,
        "key": {"label": str(k.get("label") or ""), "limit": limit, "remaining": remaining, "usage": usage,
                "reset": str(k.get("limit_reset") or budget.get("reset_interval") or "") or None,
                "resets_at": key_resets, "expires_at": _ms(k.get("expires_at")) or None,
                "is_free_tier": free_tier, "is_management_key": bool(k.get("is_management_key")),
                "is_provisioning_key": bool(k.get("is_provisioning_key"))},
        "budgets": budgets,
        "free_daily": free_daily,
        "spend": {"today": _number(k.get("usage_daily")), "week": _number(k.get("usage_weekly")),
                  "month": _number(k.get("usage_monthly")), "total": _number(k.get("usage")),
                  "byok_today": _number(k.get("byok_usage_daily")), "byok_week": _number(k.get("byok_usage_weekly")),
                  "byok_month": _number(k.get("byok_usage_monthly")), "byok_total": _number(k.get("byok_usage"))},
        # the limit a long task runs into first is the one with the least money left against its cap
        "windows": [min(candidates, key=_left_money)] if candidates else [],
        "failures": [f"{name}: {err}" for name, err in
                     (("key", key_err), ("credits", credits_err)) if err],
        "checked": time.time(),
    }


def saved_key() -> str | None:
    """The key the account is read with: the active connection's when that is OpenRouter, else the saved OpenRouter key.
    The key itself is never returned to a caller that would show it: only `plan()` puts it in a request header."""
    found = current()
    return found["key"] if found else providers.api_key("OPENROUTER_API_KEY")


def _report(key: str, fresh: bool = False) -> dict[str, Any]:
    """The account as OpenRouter reports it, cached for a minute and a half, per key."""
    ident = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    now = time.time()
    with _lock:
        hit = _cache.get(ident)
        if hit and not fresh and now - hit[0] < CACHE_S:
            return hit[1]
    value = plan(key)
    with _lock:
        _cache[ident] = (now, value)
    return value


def limits() -> dict[str, Any]:
    """The same facts in the shape the header's quota ring reads (see freehand/limits.py): read for the saved
    OpenRouter key whichever connection the current conversation uses, as the other services' limits are."""
    key = saved_key()
    if not key:
        return {"state": "missing", "service": "OpenRouter", "detail": "No OpenRouter API key is saved."}
    base = {"source": "OpenRouter API", "service": "OpenRouter", "manage": DASHBOARD}
    got = _report(key)
    if got.get("state") != "ok":
        return {**base, **got}
    # everything the sidebar card shows: credits left, the key's limit, the free-model day, today's spend
    return {**base, "state": "ok", "plan": got["plan"]["name"], "checked": got["checked"],
            "windows": got["windows"], "credits": got["credits"], "key": got["key"], "budgets": got["budgets"],
            "free_daily": got["free_daily"], "spend": got["spend"], "failures": got["failures"],
            "account": got["account"]}


# ---- the conversation ------------------------------------------------------------------------------------------------- #
def _calls(path: Path, since: int = 0) -> list[dict[str, Any]]:
    """The model_call lines of a journal, from byte *since* on. A half-written last line is skipped, never fatal."""
    rows: list[dict[str, Any]] = []
    try:
        with open(path, "rb") as stream:
            stream.seek(since)
            for raw in stream:
                try:
                    row = json.loads(raw)
                except ValueError:
                    continue
                if isinstance(row, dict) and row.get("kind") == "model_call":
                    rows.append(row)
    except OSError:
        return []
    return rows


def calls(directory: Path) -> list[dict[str, Any]]:
    """Every model call of a session; only the part appended since the last read is parsed again."""
    path = directory / "log" / "journal.jsonl"
    try:
        st = path.stat()
    except OSError:
        return []
    hit = _journal.get(str(directory))
    if hit and hit[0] == st.st_mtime and hit[1] == st.st_size:
        return hit[2]
    rows, since = (list(hit[2]), hit[1]) if hit and st.st_size > hit[1] else ([], 0)
    rows.extend(_calls(path, since))
    _journal[str(directory)] = (st.st_mtime, st.st_size, rows)
    return rows


def _read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def session_usage(sid: str) -> dict[str, Any] | None:
    """What one conversation used, how fast its last calls went, and how much of it the cache served."""
    if not sid:
        return None
    directory = session.find(sid)
    if directory is None:
        return None
    meta, cfg = _read_json(directory / ".state" / "meta.json"), _read_json(directory / "config.json")
    rows = calls(directory)
    shots: list[dict[str, Any]] = []
    for row in rows[-40:]:
        out = _number(row.get("output_tokens")) or 0.0
        latency = _number(row.get("latency_s")) or 0.0
        if out > 0 and latency > 0:                     # a call that wrote nothing has no speed to report
            shots.append({"t": _number(row.get("ts")) or 0.0, "tok_s": round(out / latency, 1), "output": int(out),
                          "latency": round(latency, 2), "in": int(_number(row.get("input_tokens")) or 0),
                          "cached": int(_number(row.get("cached_tokens")) or 0),
                          "reasoning": int(_number(row.get("reasoning_tokens")) or 0),
                          "model": str(row.get("model") or ""), "turn": int(_number(row.get("turn")) or 0)})
    total_in = int(_number(meta.get("input_tokens")) or 0)
    cached = int(_number(meta.get("cached_tokens")) or 0)
    written = int(_number(meta.get("cache_write_tokens")) or 0)
    spent_s = sum(s["latency"] for s in shots)
    last = shots[-1] if shots else {}
    return {
        "id": directory.name,
        "calls": shots,
        "totals": {
            "calls": int(_number(meta.get("model_calls")) or len(rows)),
            "in": total_in, "cached": cached, "written": written, "plain": max(total_in - cached - written, 0),
            "out": int(_number(meta.get("output_tokens")) or 0),
            "reasoning": int(_number(meta.get("reasoning_tokens")) or 0),
            "cost": round(_number(meta.get("cost_usd")) or 0.0, 6), "cost_known": bool(meta.get("cost_known", True)),
            "cache_hit": round(100 * cached / total_in, 1) if total_in else 0.0,
            "tok_s": round(sum(s["output"] for s in shots) / spent_s, 1) if spent_s > 0 else 0.0,
            "last_tok_s": last.get("tok_s", 0.0), "last_out": last.get("output", 0),
            "last_latency": last.get("latency", 0.0), "last_cache_hit": 0.0,
            "context": int(_number(meta.get("last_context_tokens")) or 0),
            "latency_s": _number(meta.get("model_latency_s")) or 0.0,
        },
        "recent": [{k: s[k] for k in ("tok_s", "output", "latency", "cached", "in", "turn")} for s in shots[-24:]],
        "status": str(meta.get("status") or ""), "elapsed_s": _number(meta.get("elapsed_s")) or 0.0,
        "turn": int(_number(meta.get("turn")) or 0),
        "model": str(cfg.get("model") or ""),
        "on": is_openrouter(cfg),
        "cwd": str((_read_json(directory / "session.json").get("cwd")) or ""),
    }


def breakdown(sid: str) -> dict[str, Any]:
    """One conversation's tokens as the right panel shows them: input (of which cached), output (of which thinking),
    the total, and the blended figures -- cost per million tokens in and out, and the share of all tokens cached."""
    usage = session_usage(sid)
    if usage is None:
        return {"state": "missing", "detail": "No conversation is open."}
    t, cfg = usage["totals"], usage
    rows = calls(session.find(sid)) if sid else []
    total = t["in"] + t["out"]
    priced = sum(int(_number(r.get("input_tokens")) or 0) for r in rows)
    priced_cached = sum(int(_number(r.get("cached_tokens")) or 0) for r in rows)
    return {
        "state": "ok",
        "on": usage["on"], "model": cfg["model"], "turn": cfg["turn"], "status": cfg["status"],
        "in": t["in"], "cached": t["cached"], "written": t["written"], "plain": t["plain"],
        "out": t["out"], "thinking": t["reasoning"], "total": total,
        "cache_hit": t["cache_hit"], "blended_cache": round(100 * t["cached"] / total, 1) if total else 0.0,
        "cost": t["cost"], "cost_known": t["cost_known"],
        "per_million": round(t["cost"] / total * 1e6, 4) if total and t["cost_known"] else None,
        "cost_in": round(t["cost"] * (t["in"] / total), 6) if total else 0.0,
        "cost_out": round(t["cost"] * (t["out"] / total), 6) if total else 0.0,
        "context": t["context"], "calls": t["calls"],
        "session_cache": round(100 * priced_cached / priced, 1) if priced else 0.0,
        "calls_detail": [{k: s[k] for k in ("turn", "in", "cached", "output", "reasoning", "latency", "tok_s")}
                          for s in usage["calls"]],
    }


def status(sid: str = "", fresh: bool = False) -> dict[str, Any]:
    """One answer for the bar: the account, and the conversation's own numbers. A conversation whose own config is
    not OpenRouter (an older one, or another service's) draws nothing, and neither does a new conversation while
    another service is the active connection."""
    usage = session_usage(sid)
    key = saved_key()
    on = bool(usage["on"]) if usage is not None else current() is not None
    connected = bool(key) and on
    return {"connected": connected, "plan": _report(key, fresh) if connected else {"state": "missing"},
            "session": usage if connected else None, "at": time.time()}
