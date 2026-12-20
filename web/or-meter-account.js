// The account, on the service card in the sidebar. Freehand's own app.js draws that card when the model or reasoning
// effort changes; this fills it with OpenRouter's facts whenever it is rebuilt, and refreshes them while it is open.
// The composer's bar is left to say what this conversation is doing -- the two never repeat each other.
(() => {
  "use strict";
  const zh = () => document.documentElement.lang === "zh-CN";
  const tr = (en, cn) => (zh() && cn ? cn : en);
  const money = (n) => (n === null || n === undefined ? "—"
    : Math.abs(n) >= 100 ? `$${n.toFixed(0)}` : Math.abs(n) >= 0.005 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);
  const count = (n) => Number(n || 0).toLocaleString();
  const pct = (n) => (n >= 10 ? Math.round(n) : n >= 1 ? n.toFixed(1) : n > 0 ? "<1" : "0");
  function resetIn(t) {
    if (!t) return "";
    const mins = Math.max(0, Math.round((t * 1000 - Date.now()) / 60000)), d = Math.floor(mins / 1440);
    const h = Math.floor(mins % 1440 / 60), m = mins % 60;
    const left = d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
    return tr(`Resets in ${left}`, `${left} 后重置`);
  }
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const state = { item: null, at: 0, asking: false, drawn: "" };

  // one limit: its name and share left on the first line, its bar, then the spend or count it is made of
  function limitRow(bits, label, usedPercent, detail) {
    const used = Math.max(0, Math.min(100, Number(usedPercent) || 0)), left = 100 - used;
    const row = el("div", "or-meter-row");
    row.append(el("i", "", label), el("b", "", `${pct(left)}% ${tr("left", "剩余")}`));
    bits.push(row);
    const bar = el("div", "or-cap" + (left <= 10 ? " full" : left <= 25 ? " low" : ""));
    const fill = el("span");
    fill.style.width = `${Math.max(1.5, used)}%`;
    bar.append(fill);
    bits.push(bar);
    if (detail) bits.push(el("div", "or-when", detail));
  }

  function draw() {
    const card = document.getElementById("service-card");
    if (!card) return;
    const item = state.item;
    if (!item || item.state !== "ok") { card.classList.remove("or-meter-card"); return; }
    const credits = item.credits || {}, key = item.key || {}, free = item.free_daily || null, spend = item.spend || {};
    const budgets = item.budgets || [];
    const hasCredits = credits.total > 0 && credits.used !== null && credits.used !== undefined;
    const hasKey = key.limit > 0 && key.usage !== null && key.usage !== undefined;
    const hasFree = Boolean(free && free.limit > 0);
    if (!hasCredits && !hasKey && !budgets.length && !hasFree) { card.classList.remove("or-meter-card"); return; }
    const keySig = JSON.stringify([item.plan, item.checked, credits.used, credits.total, key.usage, key.limit,
      free && free.used, budgets.map((b) => b.used), spend.today]);
    if (keySig === state.drawn && card.querySelector(".or-acct-head")) return;
    state.drawn = keySig;

    const bits = [];
    const head = el("div", "or-acct-head");
    head.append(el("span", "", item.plan ? `OpenRouter · ${item.plan}` : "OpenRouter"));
    bits.push(head);

    if (hasCredits) {
      limitRow(bits, tr("Credits left", "剩余额度"), 100 * credits.used / credits.total,
        tr(`${money(credits.used)} of ${money(credits.total)} used`, `已用 ${money(credits.used)} / ${money(credits.total)}`));
    }
    if (hasKey) {
      let detail = tr(`${money(key.usage)} of ${money(key.limit)} spent`, `已花 ${money(key.usage)} / ${money(key.limit)}`);
      if (key.resets_at) detail += ` · ${resetIn(key.resets_at)}`;
      limitRow(bits, tr("Key limit", "密钥限额"), 100 * key.usage / key.limit, detail);
    }
    for (const b of budgets) {
      const name = b.scope === "guardrail" ? tr("Guardrail", "护栏")
        : String(b.scope || "budget").replace(/[_-]/g, " ").replace(/^./, (c) => c.toUpperCase());
      let detail = tr(`${money(b.used)} of ${money(b.cap)} spent`, `已花 ${money(b.used)} / ${money(b.cap)}`);
      if (b.resets_at) detail += ` · ${resetIn(b.resets_at)}`;
      limitRow(bits, `${name} ${tr("limit", "限额")}`, b.used_percent, detail);
    }
    if (hasFree) {
      limitRow(bits, tr("Free models today", "今日免费模型"), 100 * free.used / free.limit,
        tr(`${count(free.used)} of ${count(free.limit)} requests`, `${count(free.used)} / ${count(free.limit)} 次请求`));
    }

    bits.push(el("div", "or-sep"));
    const spendRow = (label, value) => {
      if (value === null || value === undefined) return;
      const r = el("div", "or-line-row");
      r.append(el("i", "", label), el("b", "", money(value)));
      bits.push(r);
    };
    spendRow(tr("Spent today", "今日花费"), spend.today);
    spendRow(tr("This week", "本周"), spend.week);
    spendRow(tr("This month", "本月"), spend.month);
    if (spend.byok_today > 0) spendRow(tr("BYOK today", "自带密钥今日"), spend.byok_today);

    const stamp = [];
    if (key.label) stamp.push(tr(`Key ${key.label}`, `密钥 ${key.label}`));
    if (key.expires_at) stamp.push(tr(`expires ${new Date(key.expires_at * 1000).toLocaleDateString()}`,
      `${new Date(key.expires_at * 1000).toLocaleDateString()} 到期`));
    if (stamp.length) bits.push(el("div", "or-when or-stamp", stamp.join(" · ")));
    if (item.failures && item.failures.length) {
      bits.push(el("div", "or-when", tr("Some account figures could not be read.", "部分账户数据未能读取。")));
    }
    card.classList.add("or-meter-card");
    card.replaceChildren(...bits);
  }

  // the card is rebuilt by app.js whenever the model changes; fill it again when it is shown
  function watch() {
    const card = document.getElementById("service-card");
    const wrap = document.getElementById("service-wrap");
    if (!card || !wrap) return;
    new MutationObserver(() => {
      const open = !card.hidden && card.matches(":hover") || wrap.matches(":hover")
        || wrap.contains(document.activeElement);
      if (!open) { state.drawn = ""; return; }        // contents replaced while shut: redraw on the way in
      draw();
    }).observe(card, { childList: true });
    wrap.addEventListener("mouseenter", () => { fetchPlan(); draw(); });
    wrap.addEventListener("focusin", () => { fetchPlan(); draw(); });
  }

  async function fetchPlan(fresh = false) {
    if (state.asking) return;
    state.asking = true;
    try {
      const response = await fetch(`/api/workbench/limits${fresh ? "?fresh=1" : ""}`,
        { headers: { ...window.freehandAuthHeaders() } });
      if (!response.ok) throw new Error(String(response.status));
      const found = await response.json();
      state.item = (found.items || []).find((item) => item.service === "OpenRouter") || null;
      state.at = Date.now();
      state.drawn = "";
      draw();
    } catch { /* the card keeps what it last showed */ } finally { state.asking = false; }
  }

  window.freehandOpenRouterAccount = { refresh: () => fetchPlan(true) };
  const start = () => { watch(); if (document.getElementById("service")) fetchPlan(); };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start, { once: true });
  else start();
  // while the card is open, keep it to the minute; otherwise only when it opens
  setInterval(() => {
    const wrap = document.getElementById("service-wrap");
    if (document.hidden || !wrap) return;
    if ((wrap.matches(":hover") || wrap.contains(document.activeElement)) && Date.now() - state.at > 60000) fetchPlan();
  }, 15000);
})();
