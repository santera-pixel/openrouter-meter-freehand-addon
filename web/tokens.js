// Usage tab: one conversation's tokens, spelled out. Registered as a drawer panel and filled from
// /api/workbench/tokens (served by this add-on). Nothing here is estimated from text length.
(() => {
  "use strict";
  if (window.freehandOrTokensAddon) return;
  window.freehandOrTokensAddon = true;
  const zh = () => document.documentElement.lang === "zh-CN";
  const tr = (en, cn) => (zh() && cn ? cn : en);
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const text = (value, cls = "lede") => el("p", cls, value);
  const active = (body) => body.isConnected;
  async function request(name, data = {}, sid = "") {
    const query = new URLSearchParams({ ...(sid ? { session: sid } : {}), ...data });
    const headers = window.freehandAuthHeaders ? window.freehandAuthHeaders() : {};
    const response = await fetch(`/api/workbench/${name}?${query}`, { headers });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    return response.json();
  }

  async function tokens(body, sid) {
    // this workbench puts a "Loading…" line in the body first: what the view shows replaces it
    if (!sid) { body.replaceChildren(text(tr("Open a conversation to see what it used.", "打开一个对话以查看用量。"))); return; }
    const data = await request("tokens", {}, sid);
    if (!active(body)) return;
    if (data.state !== "ok") { body.replaceChildren(text(data.detail || tr("No figures yet.", "暂无数据。"))); return; }
    const n = (v) => Number(v || 0).toLocaleString();
    const big = (v) => {
      const x = Number(v) || 0;
      return x >= 1e9 ? `${(x / 1e9).toFixed(2)}B` : x >= 1e6 ? `${(x / 1e6).toFixed(2)}M`
        : x >= 1e3 ? `${(x / 1e3).toFixed(1)}K` : String(Math.round(x));
    };
    const pct = (v) => (v >= 10 ? Math.round(v) : v >= 1 ? Number(v).toFixed(1) : v > 0 ? "<1" : "0");
    const cost = (v) => (v === null || v === undefined ? "—" : "$" + (v >= 10 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(3) : v.toFixed(4)));

    // the one picture: a bar split into what the cache served and what it did not, then what came out
    const shell = el("div", "tok");
    const head = el("div", "tok-head");
    head.append(el("div", "tok-title", tr(`${big(data.total)} tokens this conversation`,
      `本次对话 ${big(data.total)} token`)),
      el("div", "tok-sub", `${n(data.calls)} ${tr("model calls", "次模型调用")} · ${data.model || ""}`));
    shell.append(head);

    const bar = el("div", "tok-bar");
    const cached = el("span", "tok-seg cached"), fresh = el("span", "tok-seg fresh"), out = el("span", "tok-seg out");
    const total = Math.max(1, data.total);
    cached.style.width = `${(data.cached / total) * 100}%`;
    fresh.style.width = `${(data.plain / total) * 100}%`;
    out.style.width = `${(data.out / total) * 100}%`;
    cached.title = tr(`cached input ${n(data.cached)}`, `缓存输入 ${n(data.cached)}`);
    fresh.title = tr(`new input ${n(data.plain)}`, `新增输入 ${n(data.plain)}`);
    out.title = tr(`output ${n(data.out)}`, `输出 ${n(data.out)}`);
    bar.append(cached, fresh, out);
    shell.append(bar);

    const legend = el("div", "tok-legend");
    const item = (cls, label, value) => {
      const row = el("span", "tok-key");
      row.append(el("i", `tok-dot ${cls}`), el("span", "", label), el("b", "", value));
      return row;
    };
    legend.append(item("cached", tr("cached input", "缓存输入"), big(data.cached)),
      item("fresh", tr("new input", "新增输入"), big(data.plain)),
      item("out", tr("output", "输出"), big(data.out)));
    shell.append(legend);

    // the figures, as rows: each with its share of the whole where that is the point
    const grid = el("div", "tok-grid");
    const line = (label, value, hint, cls = "") => {
      const row = el("div", `tok-row ${cls}`);
      row.append(el("i", "", label), el("b", "", value));
      if (hint) row.append(el("span", "tok-hint", hint));
      grid.append(row);
    };
    line(tr("input", "输入"), n(data.in), tr(`${pct(data.cache_hit)}% of it cached`, `其中 ${pct(data.cache_hit)}% 命中缓存`));
    line(tr("output", "输出"), n(data.out),
      data.thinking ? tr(`${n(data.thinking)} of it thinking`, `其中 ${n(data.thinking)} 为思考`) : "");
    line(tr("total", "总计"), n(data.total), tr(`${pct(data.blended_cache)}% of every token was cached`, `全部 token 中 ${pct(data.blended_cache)}% 命中缓存`), "tok-total");
    line(tr("context now", "当前上下文"), n(data.context), tr("what the next request carries", "下一次请求携带的量"));
    line(tr("cost", "花费"), data.cost_known ? cost(data.cost) : tr("unknown", "未知"),
      data.per_million !== null ? tr(`${cost(data.per_million)} per million blended`, `混合价 ${cost(data.per_million)}/百万`) : "");
    if (data.cost_known) {
      line(tr("of which input", "其中输入"), cost(data.cost_in), "");
      line(tr("of which output", "其中输出"), cost(data.cost_out),
        data.out && data.cost_out ? tr(`${cost((data.cost_out / data.out) * 1e6)} per million out`, `输出 ${cost((data.cost_out / data.out) * 1e6)}/百万`) : "");
    }
    shell.append(grid);

    // the last calls, so a slow one can be found without opening the journal
    if (data.calls_detail && data.calls_detail.length) {
      const table = el("table", "tok-calls");
      const thead = el("thead");
      const hr = el("tr");
      for (const h of [tr("turn", "轮次"), tr("in", "输入"), tr("cached", "缓存"), tr("out", "输出"),
        tr("thinking", "思考"), tr("time", "耗时"), tr("tok/s", "tok/s")]) hr.append(el("th", "", h));
      thead.append(hr);
      const tbody = el("tbody");
      for (const c of data.calls_detail.slice(-12).reverse()) {
        const tr_ = el("tr");
        tr_.append(el("td", "", String(c.turn || "")), el("td", "", big(c.in)), el("td", "", big(c.cached)),
          el("td", "", big(c.output)), el("td", "", big(c.reasoning)), el("td", "", `${c.latency}s`),
          el("td", "", String(Math.round(c.tok_s))));
        tbody.append(tr_);
      }
      table.append(thead, tbody);
      const fold = el("details", "tok-more");
      fold.append(el("summary", "", tr("The last calls", "最近调用")), table);
      shell.append(fold);
    }
    body.replaceChildren(shell);
  }

  if (window.FreehandAddons) {
    window.FreehandAddons.registerPanel({ id: "tokens", en: "Usage", cn: "用量", render: tokens });
  }
})();
