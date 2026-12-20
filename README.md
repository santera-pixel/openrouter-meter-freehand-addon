# OpenRouter meter — FreeHand add-on

Shows what an OpenRouter account has left and what the current conversation is using. Three places, one job each: the
bar above the composer is this conversation (`tok/s · cache · ctx · cost`), the account card on the sidebar's service
entry is the account (credits left, the key's spend limit, the free-model daily allowance, spend today/this week/this
month), and the **Usage** tab is one conversation's ledger.

![The meter bar above the composer](docs/meter-bar.png)

## What it wires into FreeHand

| Piece | Wired to |
|---|---|
| Limits reader `openrouter` | `GET /api/workbench/limits` fills the service card and the Usage limits section (keyed by the OpenRouter credential row FreeHand already keeps) |
| Workbench actions | `openrouter` (the meter) and `tokens` (the Usage tab) via `api.workbench_action` |
| Service name | `openrouter.ai` is labelled "OpenRouter" in the sidebar from `service_labels` |
| Scripts / styles | `web/or-meter.js`, `web/or-meter-account.js`, `web/tokens.js`, `web/or-meter.css` |
| Drawer view | `tokens.js` registers the **Usage** tab through `window.FreehandAddons.registerPanel` |

Nothing is polled in secret: the account is read from OpenRouter's `/api/v1/key` and `/api/v1/credits` at most every
90 seconds (and cached a further minute by FreeHand's limits reader); the conversation's numbers come from the
session's own `.state/meta.json` and `log/journal.jsonl`. A conversation that is not on OpenRouter draws no bar.

## What it reads from OpenRouter

- **Credits left** — `/api/v1/credits`: `total_credits − total_usage`, the account's balance.
- **Key limit** — `/api/v1/key`: the key's spend limit against its usage (`limit`, `limit_remaining`, `usage`), with
  any reset window (`limit_reset` / `budgets[].reset_interval` / `resets_at`).
- **Free models today** — `free_model_daily_requests`: requests used against the daily allowance.
- **Spend today / this week / this month** — `usage_daily`, `usage_weekly`, `usage_monthly`.
- The quota ring on the sidebar button shows the limit that runs out first: the money limit with the least left
  against its cap (credits, or the key's limit when that is tighter); the free-model allowance is the ring only when
  the account has no money limit at all.

## Install

The add-on lives in `~/.freehand/addons/openrouter-meter` (already enabled). `freehand addons doctor openrouter-meter`
checks it. Restart FreeHand (or the background web server) so it loads, then reload the page. It only shows figures
for sessions whose API base is `https://openrouter.ai/...`; the account is read with the saved `OPENROUTER_API_KEY`
(or the active OpenRouter connection's key).

Remove with `freehand addons remove openrouter-meter`. MIT licensed.

## Files

| File | Purpose |
|---|---|
| `addon.json` | manifest: service label, scripts and styles; `card: false` |
| `addon.py` | registration: limits reader, two workbench actions |
| `ormeter.py` | reads the OpenRouter account endpoints and the session journal |
| `web/or-meter.js` | the composer bar; listens for `freehand-session` and `freehand-state` events |
| `web/or-meter-account.js` | fills the sidebar service card |
| `web/tokens.js`, `web/or-meter.css` | the Usage tab and all three views' styles |
