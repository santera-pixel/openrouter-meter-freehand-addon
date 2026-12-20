# OpenRouter meter — FreeHand add-on

Shows what an OpenRouter account has left and what the current conversation is using. Three places, one job each:
the chip under the composer is this conversation (`tok/s · cache · ctx · cost`), the card behind a click on that chip
is the same conversation in full, the account card on the sidebar's service entry is the account (credits left, the
key's spend limit, the free-model daily allowance, spend today/this week/this month), and the **Usage** tab is one
conversation's ledger.

![The meter chip under the composer](docs/meter-bar.png)

## The chip under the composer

The chip sits on the right of the shared rail directly under the composer — the same 30 px row as the Context Fold
chip, which stays on the left (`Fold 3 · 77% ctx left` … `OpenRouter · tok/s 262 · cache 91% · ctx 105.9K · cost $0.48`).
The rail keeps its height when a chip hides, so the composer never moves and the chips never jump.

- **With session usage** the chip lists `tok/s N · cache N% · ctx N · cost $N` (speed is accented while a reply streams,
  context turns amber near the window).
- **Without usage** — a new conversation, or a session that is not on OpenRouter — the chip shows the account's plan
  facts instead of stale numbers: `credits $X left`, `key $X left` (when the key has a spend limit), the tightest
  non-credit window (`N% used`), and `today $X`.
- **Click** opens the card; `Escape` or a click outside closes it; the chip carries `aria-expanded` / `aria-controls`.
  Hovering does nothing (the old hover card swallowed pointer events and opened by accident).
- **Session changes** are followed through both `freehand-session` and `freehand-state` (the app's *New conversation*
  button fires only the latter), so the welcome screen never shows the previous conversation's figures. Answers to a
  request issued for a session that is no longer current are dropped, and a request made while another is in flight is
  queued instead of lost.
- **Polling** is 3 s while the page is visible, 15 s while it is hidden; the account endpoints are read at most every
  90 s (and cached a further minute by FreeHand's limits reader).

![The card behind the chip](docs/meter-card.png)

The card repeats the chip's numbers with detail: cost, tokens in (cached %), tokens out (+ thinking), context, a
sparkline of recent reply speeds, average tok/s, the last reply, recent cache hit, call count, and the account's
remaining credits. On a conversation with no usage it shows the account alone.

## What it wires into FreeHand

| Piece | Wired to |
|---|---|
| Limits reader `openrouter` | `GET /api/workbench/limits` fills the service card and the Usage limits section (keyed by the OpenRouter credential row FreeHand already keeps) |
| Workbench actions | `openrouter` (the meter) and `tokens` (the Usage tab) via `api.workbench_action` |
| Service name | `openrouter.ai` is labelled "OpenRouter" in the sidebar from `service_labels` |
| Scripts / styles | `web/or-meter.js`, `web/or-meter-account.js`, `web/tokens.js`, `web/or-meter.css` |
| Drawer view | `tokens.js` registers the **Usage** tab through `window.FreehandAddons.registerPanel` |

The conversation's numbers come from the session's own `.state/meta.json` and `log/journal.jsonl`; the account is
read from OpenRouter's `/api/v1/key` and `/api/v1/credits`.

## What it reads from OpenRouter

- **Credits left** — `/api/v1/credits`: `total_credits - total_usage`, the account's balance.
- **Key limit** — `/api/v1/key`: the key's spend limit against its usage (`limit`, `limit_remaining`, `usage`), with
  any reset window (`limit_reset` / `budgets[].reset_interval` / `resets_at`).
- **Free models today** — `free_model_daily_requests`: requests used against the daily allowance.
- **Spend today / this week / this month** — `usage_daily`, `usage_weekly`, `usage_monthly`.
- The quota ring on the sidebar button shows the limit that runs out first: the money limit with the least left
  against its cap (credits, or the key's limit when that is tighter); the free-model allowance is the ring only when
  the account has no money limit at all.

## Install

The add-on lives in `~/.freehand/addons/openrouter-meter`. `freehand addons doctor openrouter-meter` checks it.
Restart FreeHand (or the background web server) so it loads, then reload the page. It only shows figures for sessions
whose API base is `https://openrouter.ai/...`; the account is read with the saved `OPENROUTER_API_KEY` (or the active
OpenRouter connection's key).

Remove with `freehand addons remove openrouter-meter`. MIT licensed.

## Files

| File | Purpose |
|---|---|
| `addon.json` | manifest: service label, scripts and styles; `card: false` |
| `addon.py` | registration: limits reader, two workbench actions |
| `ormeter.py` | reads the OpenRouter account endpoints and the session journal |
| `web/or-meter.js` | the chip and its card on the rail under the composer; follows `freehand-session` and `freehand-state` |
| `web/or-meter-account.js` | fills the sidebar service card |
| `web/tokens.js`, `web/or-meter.css` | the Usage tab and all three views' styles |
