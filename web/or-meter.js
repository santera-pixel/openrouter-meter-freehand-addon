// OpenRouter's meter: a chip at the right end of the rail under the composer -- the same row Context Fold's chip
// sits on, so the two read as one quiet line. The chip says what this conversation is doing with the account: its
// throughput, cache hit, context and cost. Click it and a card opens above it with the conversation's numbers (or,
// with no conversation open, the account's own figures). Everything drawn here was read by the server
// (/api/workbench/openrouter): the account from OpenRouter's key and credits endpoints, the numbers from this
// session's own journal. A conversation on another service draws no chip at all.
(() => {
  "use strict";
  if (window.freehandOpenRouter) return;
  const REFRESH_MS = 3000, HIDDEN_MS = 15000, SPEED_WINDOW = 15, SPEED_CAP = 400;
  const API = "/api/workbench/openrouter";
  const zh = () => document.documentElement.lang === "zh-CN";
  const tr = (en, cn) => (zh() && cn ? cn : en);
  // money as money: cents from a cent up, and a third decimal below it, where a conversation's cost lives
  const money = (n) => (n === null || n === undefined ? "—"
    : Math.abs(n) >= 100 ? `$${n.toFixed(0)}` : Math.abs(n) >= 0.005 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);
  const compact = (n) => {
    const v = Number(n) || 0;
    return v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M`
      : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : String(Math.round(v));
  };
  const pct = (n) => (n >= 10 ? Math.round(n) : n >= 1 ? n.toFixed(1) : n > 0 ? "<1" : "0");
  const speed = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n >= 100 ? String(Math.round(n)) : n.toFixed(0));
  function windowName(w) {
    const m = Number(w.minutes) || 0;
    return m >= 1440 ? tr(`${Math.round(m / 1440)}d`, `${Math.round(m / 1440)}天`)
      : m ? `${Math.round(m / 60)}h` : tr("limit", "额度");
  }
  function resetIn(t) {
    if (!t) return "";
    const mins = Math.max(0, Math.round((t * 1000 - Date.now()) / 60000)), d = Math.floor(mins / 1440);
    const h = Math.floor(mins % 1440 / 60), m = mins % 60;
    const left = d ? tr(`${d}d ${h}h`, `${d}天${h}小时`) : h ? tr(`${h}h ${m}m`, `${h}小时${m}分`) : tr(`${m}m`, `${m}分`);
    return tr(`resets in ${left}`, `${left}后重置`);
  }

  const root = document.createElement("div");
  root.id = "or-meter";
  root.className = "or-meter";
  root.hidden = true;
  const chip = document.createElement("button");
  chip.type = "button";
  chip.id = "or-chip";
  chip.className = "or-chip";
  chip.setAttribute("aria-haspopup", "dialog");
  chip.setAttribute("aria-expanded", "false");
  chip.setAttribute("aria-controls", "or-card");
  const card = document.createElement("div");
  card.id = "or-card";
  card.className = "or-card";
  card.hidden = true;
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", tr("OpenRouter usage", "OpenRouter 用量"));
  root.append(chip, card);

  const state = { data: null, at: 0, asking: false, pending: false, session: "", drawn: "", cardDrawn: "",
                  speed: 0, speedAt: 0, busy: false, open: false };

  // The rail is the one row directly under the composer. Context Fold puts its chip on the left of it, this meter
  // puts its chip on the right; the row is 30px tall with or without a chip, so the composer and the hint never
  // move. Whichever add-on loads first makes the row and the other joins it; if the page ever moves the row, it is
  // put back under the composer.
  function rail() {
    const composer = document.getElementById("composer");
    if (!composer || !composer.parentNode) return null;
    let bar = document.getElementById("fh-rail");
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "fh-rail";
      bar.className = "fh-rail";
    }
    if (bar.previousElementSibling !== composer) composer.insertAdjacentElement("afterend", bar);
    if (root.parentNode !== bar) bar.append(root);
    return bar;
  }
  let watching = false;
  function watchRail() {
    if (watching || typeof MutationObserver !== "function") return;
    const composer = document.getElementById("composer");
    const dock = composer && composer.parentNode;
    if (!dock) return;
    watching = true;
    new MutationObserver(() => { rail(); }).observe(dock, { childList: true });
  }

  function icon() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", "M1 7.2h2.1l1.3-3.9 1.9 5.4 1.2-3h3.4");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.2");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }
  function text(cls, value) {
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = value;
    return span;
  }
  const dot = () => text("or-dot", "·");
  function part(cls, label, value) {
    const span = document.createElement("span");
    span.className = cls;
    if (label) span.append(Object.assign(document.createElement("i"), { textContent: label }));
    if (value !== undefined) span.append(Object.assign(document.createElement("b"), { textContent: value }));
    return span;
  }

  // what the chip says when no conversation of this service is open: the account's own figures, shortest first
  function planFacts(plan) {
    const facts = [], c = plan.credits || {}, k = plan.key || {}, sp = plan.spend || {};
    if (c.remaining !== null && c.remaining !== undefined) {
      facts.push(["or-credit", tr("credits", "额度"), `${money(c.remaining)} ${tr("left", "剩余")}`]);
    }
    if (Number(k.limit) > 0 && k.remaining !== null && k.remaining !== undefined) {
      facts.push(["or-key", tr("key", "密钥"), `${money(k.remaining)} ${tr("left", "剩余")}`]);
    }
    const tight = (plan.windows || []).filter((w) => Number(w.minutes) > 0 && Number(w.cap) > 0)
      .sort((a, b) => (Number(b.used_percent) || 0) - (Number(a.used_percent) || 0))[0];
    if (tight) facts.push(["or-win" + (tight.used_percent >= 90 ? " or-low" : ""), windowName(tight),
      `${pct(tight.used_percent)}% ${tr("used", "已用")}`]);
    if (sp.today !== null && sp.today !== undefined) facts.push(["or-today", tr("today", "今日"), money(sp.today)]);
    return facts.slice(0, 3);
  }

  function spark(values) {
    const NS = "http://www.w3.org/2000/svg";
    const points = values.filter((v) => Number.isFinite(v)).slice(-SPEED_WINDOW);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 60 14");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("aria-hidden", "true");
    if (points.length < 2) return svg;
    const top = Math.max(...points, 1), step = 60 / (Math.max(points.length - 1, 1));
    const d = points.map((v, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)} ${(13 - 12 * (v / top)).toFixed(1)}`).join("");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.3");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }

  function draw() {
    if (!rail()) return;
    const data = state.data;
    const plan = data && data.plan && data.plan.state === "ok" ? data.plan : null;
    const usage = data && data.session ? data.session : null;
    const ok = Boolean(plan || usage);
    root.hidden = !ok;
    if (!ok) { if (state.open) setOpen(false); state.drawn = ""; return; }
    const t = usage ? usage.totals || {} : null;
    const live = state.busy && state.speed > 0;
    const shown = live ? state.speed : (t ? t.last_tok_s || 0 : 0);
    const key = JSON.stringify([usage ? usage.id : "", t ? [Math.round(shown), Math.round(t.cache_hit || 0),
      money(t.cost), t.context] : null, live, plan && !usage ? planFacts(plan) : null]);
    if (key !== state.drawn) {
      state.drawn = key;
      const bits = [icon(), text("or-tag", "OpenRouter")];
      if (usage) {
        bits.push(dot(), part("or-speed" + (live ? " on" : ""), "tok/s", speed(shown)));
        bits.push(dot(), part("or-cache", tr("cache", "缓存"), `${pct(t.cache_hit)}%`));
        bits.push(dot(), part("or-ctx", tr("ctx", "上下文"), compact(t.context)));
        bits.push(dot(), part("or-spend", tr("cost", "花费"), money(t.cost)));
      } else {
        for (const [cls, label, value] of planFacts(plan)) bits.push(dot(), part(cls, label, value));
      }
      chip.replaceChildren(...bits);
      chip.title = usage
        ? tr("OpenRouter: this conversation's speed, cache hit, context and cost", "OpenRouter：本次对话的速度、缓存命中、上下文与花费")
        : tr("OpenRouter: credits and limits", "OpenRouter：额度与限额");
    }
    if (state.open) drawCard(plan, usage);
  }

  function row(left, label, value) {
    const r = document.createElement("span");
    r.className = "or-row";
    r.append(Object.assign(document.createElement("i"), { textContent: label }),
      Object.assign(document.createElement("b"), { textContent: value }));
    return r;
  }

  // the account, as the card shows it when no conversation of this service is open
  function accountBits(plan) {
    const bits = [], c = plan.credits || {}, k = plan.key || {}, sp = plan.spend || {};
    if (c.remaining !== null && c.remaining !== undefined) {
      bits.push(row(null, tr("credits left", "剩余额度"), c.total ? `${money(c.remaining)} ${tr("of", "/")} ${money(c.total)}` : money(c.remaining)));
    }
    if (Number(k.limit) > 0) bits.push(row(null, tr("key limit", "密钥限额"), `${money(k.remaining)} ${tr("left of", "/")} ${money(k.limit)}`));
    for (const w of plan.windows || []) {
      if (!(Number(w.cap) > 0)) continue;
      bits.push(row(null, `${windowName(w)} ${tr("window", "窗口")}`, `${pct(w.used_percent)}% ${tr("used", "已用")}`
        + (w.resets_at ? ` · ${resetIn(w.resets_at)}` : "")));
    }
    if (sp.today !== null && sp.today !== undefined) bits.push(row(null, tr("spent today", "今日花费"), money(sp.today)));
    if (sp.month !== null && sp.month !== undefined) bits.push(row(null, tr("this month", "本月"), money(sp.month)));
    return bits;
  }

  function drawCard(plan, usage) {
    const t = usage ? usage.totals || {} : null;
    const stamp = JSON.stringify([usage ? [usage.id, usage.turn, t.calls, t.in, t.out, t.context] : null,
      plan ? plan.checked : null]);
    if (stamp === state.cardDrawn) return;
    state.cardDrawn = stamp;
    const bits = [];
    const head = document.createElement("div");
    head.className = "or-head";
    if (usage) {
      head.textContent = `${tr("This conversation", "本次对话")}${usage.turn ? ` · ${tr(`turn ${usage.turn}`, `第 ${usage.turn} 轮`)}` : ""}`;
      bits.push(head);
      bits.push(row(null, tr("cost", "花费"), money(t.cost)));
      bits.push(row(null, tr("tokens in", "输入"), `${compact(t.in)} (${pct(t.cache_hit)}% ${tr("cached", "命中")})`));
      bits.push(row(null, tr("tokens out", "输出"), `${compact(t.out)}${t.reasoning ? ` (+${compact(t.reasoning)} ${tr("thinking", "思考")})` : ""}`));
      bits.push(row(null, tr("context", "上下文"), compact(t.context)));
      const speeds = (usage.recent || []).map((c) => c.tok_s);
      if (speeds.length > 1) {
        const chart = spark(speeds);
        chart.setAttribute("class", "or-spark or-card-spark");   // the card's chart spans its width
        bits.push(chart);
      }
      bits.push(row(null, tr("average", "平均"), `${speed(t.tok_s)} tok/s`));
      bits.push(row(null, tr("last reply", "最近回复"),
        `${t.last_out} ${tr("tokens", "token")} · ${t.last_latency}s · ${speed(t.last_tok_s)} tok/s`));
      const mostly = (usage.recent || []).slice(-12);
      const cacheNow = mostly.length ? 100 * mostly.reduce((a, c) => a + c.cached, 0) / Math.max(1, mostly.reduce((a, c) => a + c.in, 0)) : 0;
      if (cacheNow > 0) bits.push(row(null, tr("recent cache", "近期缓存"), `${pct(cacheNow)}%`));
      bits.push(row(null, tr("calls", "调用"), String(t.calls)));
      const c = plan ? plan.credits || {} : {};
      if (c.remaining !== null && c.remaining !== undefined) {
        bits.push(row(null, tr("account credits", "账户额度"), `${money(c.remaining)} ${tr("left", "剩余")}`));
      }
    } else {
      head.textContent = `OpenRouter${plan.plan && plan.plan.name ? ` · ${plan.plan.name}` : ""}`;
      bits.push(head);
      bits.push(...accountBits(plan));
    }
    const foot = document.createElement("a");
    foot.className = "or-foot";
    foot.href = "https://openrouter.ai/settings/credits";
    foot.target = "_blank";
    foot.rel = "noopener noreferrer";
    foot.textContent = tr("Account and credits, bottom left", "账户与额度：左下角");
    bits.push(foot);
    card.replaceChildren(...bits);
  }

  function setOpen(open) {
    state.open = Boolean(open);
    card.hidden = !state.open;
    chip.setAttribute("aria-expanded", state.open ? "true" : "false");
    if (state.open) { state.cardDrawn = ""; draw(); ask(true); }
  }

  async function ask(fresh = false) {
    if (state.asking) { state.pending = true; return; }      // the answer in flight is for an older question
    state.asking = true;
    const want = state.session;
    try {
      const query = new URLSearchParams();
      if (want) query.set("session", want);
      if (fresh) query.set("fresh", "1");
      const response = await fetch(`${API}${query.size ? `?${query}` : ""}`,
        { headers: { ...window.freehandAuthHeaders() } });
      if (!response.ok) throw new Error(String(response.status));
      const data = await response.json();
      if (state.session !== want) { state.pending = true; return; }   // answered for a conversation no longer open
      state.data = data;
      state.at = Date.now();
      draw();
    } catch { /* the chip keeps what it last showed for this conversation; a meter that cannot read is not worth an error */ }
    finally {
      state.asking = false;
      if (state.pending) { state.pending = false; ask(fresh); }
    }
  }

  function setSession(sid) {
    const next = sid || "";
    if (next === state.session) return;
    state.session = next;
    // another conversation's numbers are not this one's: the chip goes quiet until this one answers (the rail
    // keeps its height, so nothing under the composer moves)
    state.data = null; state.at = 0; state.drawn = ""; state.cardDrawn = ""; state.speed = 0;
    draw();
    ask();
  }
  function setBusy(busy) {
    if (!busy) {
      const was = state.busy;
      state.busy = false;
      state.speed = 0;
      if (was) ask();                 // the turn that just ended is in the journal: take its speed from there
      draw();
      return;
    }
    if (state.busy) return;
    state.busy = true;
    state.speedAt = 0;
    draw();
  }

  // while a turn runs the chip counts up from the reply streaming in: characters over seconds, on the same
  // 15-second window the server's journal numbers describe, so the two never disagree by much
  let last = null;
  setInterval(() => {
    const log = document.getElementById("log");
    if (!log) return;
    const text = log.textContent || "", now = Date.now();
    if (!state.busy) { last = null; return; }
    if (!last) { last = { text, at: now }; return; }
    if (text === last.text) {
      if (state.speed && now - state.speedAt > 4000) { state.speed = 0; state.speedAt = now; draw(); }
      return;
    }
    const dt = Math.max(0.2, (now - last.at) / 1000), added = Math.max(0, text.length - last.text.length);
    const instant = Math.min(SPEED_CAP, added / 4 / dt);   // about four characters to a token
    state.speed = state.speed ? state.speed * 0.65 + instant * 0.35 : instant;
    state.speedAt = now;
    last = { text, at: now };
    draw();
  }, 500);

  // the conversation's numbers every few seconds (the server answers from its journal, no network); the account
  // itself only when the card is looked at, so an open page costs a handful of requests an hour. A chip that is
  // not shown (another service's conversation) looks again only now and then, in case the connection changes.
  setInterval(() => {
    if (document.hidden) return;
    if (Date.now() - state.at > (root.hidden ? HIDDEN_MS : REFRESH_MS)) ask();
  }, REFRESH_MS);
  chip.addEventListener("click", () => setOpen(!state.open));
  document.addEventListener("pointerdown", (event) => {
    if (state.open && !root.contains(event.target)) setOpen(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.open) { setOpen(false); chip.focus(); }
  });

  window.freehandOpenRouter = { setSession, setBusy, refresh: () => ask(true), toggle: () => setOpen(!state.open),
    get data() { return state.data; } };
  // The page announces the open conversation and each state change; this chip follows both without the host
  // knowing it exists.
  addEventListener("freehand-session", (event) => setSession(event.detail && event.detail.id ? event.detail.id : ""));
  // A new conversation clears the open session without announcing another one, so the open conversation is read
  // from the page's own view on every state change too: a chip never shows numbers that belong to another one.
  addEventListener("freehand-state", () => {
    try { if (typeof view !== "undefined") setSession(view.session || ""); } catch (e) { /* no view yet */ }
    setBusy(Boolean(typeof view !== "undefined" && view.state && view.state.busy));
  });
  const start = () => {
    rail();
    try {
      if (typeof view !== "undefined" && view.session) setSession(view.session);
      setBusy(Boolean(typeof view !== "undefined" && view.state && view.state.busy));
    } catch (e) { /* no conversation open yet */ }
    watchRail();
    ask();                       // with nothing open the account's own figures still belong on the chip
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})();
