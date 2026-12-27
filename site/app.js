"use strict";
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const main = $("#main"), tip = $("#tip");
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = u => /^https:\/\/www\.sec\.gov\//.test(u) ? esc(u) : "#";
const has = v => v !== null && v !== undefined && Number.isFinite(v);
const DASH = '<span class="mute" title="公司未提供，或無法計算">—</span>';
const CUR = { USD: "美元", TWD: "新台幣", EUR: "歐元", JPY: "日圓", CNY: "人民幣", GBP: "英鎊", KRW: "韓元", CAD: "加幣", DKK: "丹麥克朗", CHF: "瑞士法郎" };
const cur = c => CUR[c] || c;
const COLORS = ["--s1", "--s2", "--s3", "--s4", "--s5", "--s6"].map(v => `var(${v})`);

let DB, by = {};
const store = {
  get(k, f) { try { return JSON.parse(localStorage.getItem(k)) ?? f; } catch { return f; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 無痕模式 */ } }
};

/* ---------- 數字格式 ---------- */
const nf = (v, n) => v.toLocaleString("zh-TW", { minimumFractionDigits: n, maximumFractionDigits: n });
function yi(v) { const x = v / 1e8, a = Math.abs(x); return nf(x, a >= 1000 ? 0 : a >= 10 ? 1 : 2); }
const pct = v => nf(v * 100, 1) + "%";
const neg = (v, s) => v < 0 ? `<span class="neg">${s}</span>` : s;
const money = v => has(v) ? neg(v, yi(v)) : DASH;
const epsF = v => has(v) ? neg(v, nf(v, 2)) : DASH;
const pctF = v => has(v) ? neg(v, pct(v)) : DASH;
const growF = v => typeof v === "string" ? (v === "轉虧" || v === "虧損擴大" ? `<span class="neg">${v}</span>` : v)
  : has(v) ? neg(v, (v > 0 ? "+" : "") + pct(v)) : DASH;

/* ---------- 計算 ---------- */
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 864e5;
const div = (a, b) => has(a) && has(b) && b > 0 ? a / b : null;
function growth(now, old) {
  if (!has(now) || !has(old)) return null;
  if (old > 0) return now < 0 ? "轉虧" : now / old - 1;
  if (now > 0) return "轉盈";
  return now < old ? "虧損擴大" : "虧損縮小";
}
const yearAgo = (rows, r) => rows.find(x => Math.abs(days(x.end, r.end) - 364.5) <= 13);
function yoy(rows, r, k) { const p = r && yearAgo(rows, r); return p ? growth(r[k], p[k]) : null; }
/* 近四季合計；四季必須連續，否則回傳 null */
function ttm(c) {
  const q = c.quarters.slice(-4), a = c.annual.at(-1);
  if (c.quarters.length >= 4 && Math.abs(days(q[0].end, q[3].end) - 273) <= 15) {
    const s = { end: q[3].end, kind: "近四季" };
    for (const k of ["rev", "gp", "op", "ni", "rd", "fcf"]) s[k] = q.every(x => has(x[k])) ? q.reduce((t, x) => t + x[k], 0) : null;
    const base = c.quarters.slice(-8, -4);
    s.g = base.length === 4 && Math.abs(days(base[0].end, q[0].end) - 364) <= 15 && base.every(x => has(x.rev)) ? growth(s.rev, base.reduce((t, x) => t + x.rev, 0)) : null;
    s.gni = base.length === 4 && Math.abs(days(base[0].end, q[0].end) - 364) <= 15 && base.every(x => has(x.ni)) ? growth(s.ni, base.reduce((t, x) => t + x.ni, 0)) : null;
    s.equity = q[3].equity; s.assets = q[3].assets; s.liab = q[3].liab;
    return s;
  }
  if (!a) return null;
  return { ...a, kind: a.label, g: yoy(c.annual, a, "rev"), gni: yoy(c.annual, a, "ni") };
}
const latest = c => c.quarters.at(-1) || c.annual.at(-1);
const series = c => c.quarters.length ? c.quarters : c.annual;

const PM = {
  rev: { n: "營收", t: "m", f: r => r.rev }, ni: { n: "淨利", t: "m", f: r => r.ni },
  op: { n: "營業利益", t: "m", f: r => r.op }, fcf: { n: "自由現金流", t: "m", f: r => r.fcf },
  eps: { n: "每股盈餘（稀釋）", t: "e", f: r => r.eps },
  gm: { n: "毛利率", t: "p", f: r => div(r.gp, r.rev) }, om: { n: "營業利益率", t: "p", f: r => div(r.op, r.rev) },
  nm: { n: "淨利率", t: "p", f: r => div(r.ni, r.rev) },
  g: { n: "營收年增率", t: "p", f: (r, rows) => { const v = yoy(rows, r, "rev"); return has(v) ? v : null; } }
};
const TM = {
  rev: { n: "營收", t: "m", f: t => t.rev }, g: { n: "營收年增", t: "g", f: t => t.g },
  ni: { n: "淨利", t: "m", f: t => t.ni }, gni: { n: "淨利年增", t: "g", f: t => t.gni },
  gm: { n: "毛利率", t: "p", f: t => div(t.gp, t.rev) }, om: { n: "營業利益率", t: "p", f: t => div(t.op, t.rev) },
  nm: { n: "淨利率", t: "p", f: t => div(t.ni, t.rev) }, fm: { n: "自由現金流率", t: "p", f: t => div(t.fcf, t.rev) },
  rd: { n: "研發占營收", t: "p", f: t => div(t.rd, t.rev) }, roe: { n: "股東權益報酬率", t: "p", f: t => div(t.ni, t.equity) },
  debt: { n: "負債比率", t: "p", f: t => div(t.liab, t.assets) }
};
const show = (t, v) => ({ m: money, e: epsF, p: pctF, g: growF }[t])(v);
const plain = (t, v) => !has(v) ? "—" : t === "m" ? yi(v) : t === "e" ? nf(v, 2) : pct(v);

/* ---------- 圖表 ---------- */
function ticks(lo, hi, n = 4) {
  if (lo === hi) { hi = lo + 1; }
  const raw = (hi - lo) / n, p = 10 ** Math.floor(Math.log10(raw)), s = [1, 2, 2.5, 5, 10].find(m => m * p >= raw) * p;
  const out = []; for (let v = Math.floor(lo / s + 1e-9) * s; v < hi + s * .999; v += s) out.push(Math.abs(v) < s / 1e6 ? 0 : v);
  return out;
}
const tickF = (t, v, step) => t === "p" ? nf(v * 100, step < .01 ? 1 : 0) + "%" : t === "m" ? nf(v / 1e8, step / 1e8 < 1 ? 1 : 0) : nf(v, step < 1 ? (step < .1 ? 2 : 1) : 0);
function frame(vals, t, w, h, n) {
  const all = vals.filter(has), tk = ticks(Math.min(0, ...all), Math.max(0, ...all));
  const lo = tk[0], hi = tk.at(-1), step = tk[1] - tk[0], labs = tk.map(v => tickF(t, v, step));
  const L = 10 + Math.max(...labs.map(s => s.length)) * 7, T = 14, B = h - 24, R = w - 6;
  const y = v => B - (v - lo) / (hi - lo) * (B - T), bw = (R - L) / n, x = i => L + bw * (i + .5);
  const g = tk.map((v, i) => `<line class="${v === 0 ? "base" : "grid"}" x1="${L}" x2="${R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${labs[i]}</text>`).join("");
  return { L, R, T, B, x, y, bw, g };
}
const xlab = (f, labels, h) => { const every = Math.ceil(labels.length * 52 / (f.R - f.L)); return labels.map((l, i) => (labels.length - 1 - i) % every ? "" : `<text x="${f.x(i)}" y="${h - 6}" text-anchor="middle">${esc(l)}</text>`).join(""); };
const hits = (f, tips) => tips.map((t, i) => `<rect class="hit" x="${f.x(i) - f.bw / 2}" y="${f.T}" width="${f.bw}" height="${f.B - f.T}" data-tip="${esc(t)}"/>`).join("");
function columns(vals, labels, tips, t) {
  const w = 350, h = 185, f = frame(vals, t, w, h, vals.length), b = Math.min(24, f.bw - 3);
  const bars = vals.map((v, i) => {
    if (!has(v) || v === 0) return "";
    const y0 = f.y(0), y1 = f.y(v), s = v > 0 ? 1 : -1, r = Math.min(4, Math.abs(y0 - y1), b / 2), a = f.x(i) - b / 2;
    return `<path d="M${a},${y0}V${y1 + s * r}Q${a},${y1} ${a + r},${y1}H${a + b - r}Q${a + b},${y1} ${a + b},${y1 + s * r}V${y0}Z" fill="${v < 0 ? "var(--red)" : "var(--s1)"}"/>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="長條圖，數值同上方表格">${f.g}${bars}${xlab(f, labels, h)}${hits(f, tips)}</svg>`;
}
function lines(sets, labels, tips, t, w = 350, h = 185) {
  const f = frame(sets.flatMap(s => s.v), t, w, h, labels.length);
  const paths = sets.map(s => {
    let p = "", pen = false, last = -1;
    s.v.forEach((v, i) => { if (!has(v)) { pen = false; return; } p += `${pen ? "L" : "M"}${f.x(i)},${f.y(v)}`; pen = true; last = i; });
    const solo = s.v.map((v, i) => has(v) && !has(s.v[i - 1]) && !has(s.v[i + 1]) && i !== last ? `<circle cx="${f.x(i)}" cy="${f.y(v)}" r="3" fill="${s.c}"/>` : "").join("");
    return last < 0 ? "" : `<path d="${p}" fill="none" stroke="${s.c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${solo}<circle cx="${f.x(last)}" cy="${f.y(s.v[last])}" r="4.5" fill="${s.c}" stroke="var(--sheet)" stroke-width="2"/>`;
  }).join("");
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="折線圖：${esc(sets.map(s => s.n).join("、"))}">${f.g}${paths}${xlab(f, labels, h)}${hits(f, tips)}</svg>`;
}
const legend = sets => `<ul class="legend">${sets.map(s => `<li><span class="key" style="background:${s.c}"></span>${esc(s.n)}</li>`).join("")}</ul>`;
function spark(c) {
  const v = series(c).slice(-8).map(r => r.rev), m = Math.max(...v.filter(has), 0);
  if (!m) return "";
  return `<svg viewBox="0 0 ${v.length * 10} 26" style="width:${v.length * 10}px" aria-hidden="true">${v.map((x, i) => has(x) && x > 0 ? `<rect x="${i * 10}" y="${26 - x / m * 26}" width="8" height="${x / m * 26}" fill="var(--s1)" ${i < v.length - 1 ? 'opacity=".5"' : ""}/>` : "").join("")}</svg>`;
}
/* tip 內容一律先 esc，再把 \n 與第一行加粗 */
function showTip(el, x, y) {
  const [a, ...r] = el.dataset.tip.split("\n");
  tip.innerHTML = `<b>${esc(a)}</b>${r.map(s => "<br>" + esc(s)).join("")}`; tip.hidden = false;
  const b = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(x + 14, innerWidth - b.width - 8)) + "px";
  tip.style.top = (y + 18 + b.height > innerHeight ? y - b.height - 12 : y + 18) + "px";
}
document.addEventListener("pointermove", e => { const h = e.target.closest?.("[data-tip]"); h ? showTip(h, e.clientX, e.clientY) : tip.hidden = true; });
document.addEventListener("pointerdown", e => { const h = e.target.closest?.("[data-tip]"); if (h) showTip(h, e.clientX, e.clientY); });
document.addEventListener("scroll", () => tip.hidden = true, true);

/* ---------- 共用元件 ---------- */
const nameOf = c => c.zh || c.name;
const coLink = c => `<a class="co" href="#/c/${encodeURIComponent(c.ticker)}"><b>${esc(c.ticker)}</b><small>${esc(nameOf(c))}</small></a>`;
const md = s => s.slice(5).replace("-", "/");
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
const isPast = c => c.next && c.next.date < today();
function nextF(c) {
  if (!c.next) return DASH;
  const k = c.next.kind === "scheduled" ? "預定" : "推估";
  return `${md(c.next.date)} <small>${isPast(c) ? "日期已過，待更新" : k}</small>`;
}
const empty = (h, p) => `<div class="empty"><h1>${h}</h1>${p}</div>`;
const opts = (list, v) => list.map(([k, n]) => `<option value="${esc(k)}"${k === v ? " selected" : ""}>${esc(n)}</option>`).join("");
const seg = (id, list, v) => `<div class="seg" id="${id}">${list.map(([k, n]) => `<button type="button" data-v="${k}" aria-pressed="${k === v}">${n}</button>`).join("")}</div>`;
const onSeg = (id, fn) => $$(`#${id} button`).forEach(b => b.onclick = async () => { await fn(b.dataset.v); $(`#${id} [data-v="${b.dataset.v}"]`)?.focus(); });
/* ---------- 管理追蹤清單：直接改 GitHub 上的 config/watchlist.txt ---------- */
const TK = "ghToken", LIST = "config/watchlist.txt";
const ZH = {
  TSM: "台積電", ASML: "艾司摩爾", INTC: "英特爾", QCOM: "高通", TXN: "德州儀器", ARM: "安謀", AMAT: "應用材料", LRCX: "科林研發", KLAC: "科磊", MRVL: "邁威爾",
  ORCL: "甲骨文", CRM: "賽富時", ADBE: "奧多比", IBM: "IBM", CSCO: "思科", NFLX: "網飛", DIS: "迪士尼", PLTR: "Palantir", SHOP: "Shopify", UBER: "優步", SPOT: "Spotify", SONY: "索尼",
  COST: "好市多", HD: "家得寶", TGT: "塔吉特", NKE: "耐吉", SBUX: "星巴克", MCD: "麥當勞", KO: "可口可樂", PEP: "百事", PG: "寶僑", PM: "菲利普莫里斯",
  BAC: "美國銀行", WFC: "富國銀行", C: "花旗", GS: "高盛", MS: "摩根士丹利", BLK: "貝萊德", AXP: "美國運通", PYPL: "PayPal", COIN: "Coinbase", SCHW: "嘉信理財",
  UNH: "聯合健康", ABBV: "艾伯維", MRK: "默克", PFE: "輝瑞", NVO: "諾和諾德", MRNA: "莫德納", AMGN: "安進", TMO: "賽默飛世爾", ABT: "亞培",
  CVX: "雪佛龍", COP: "康菲石油", BA: "波音", GE: "奇異航太", CAT: "開拓重工", LMT: "洛克希德馬丁", F: "福特", GM: "通用汽車", TM: "豐田", RIVN: "Rivian",
  T: "AT&T", VZ: "威瑞森", TMUS: "T-Mobile", BABA: "阿里巴巴", PDD: "拼多多", JD: "京東", BIDU: "百度", NIO: "蔚來", SMCI: "美超微", DELL: "戴爾", HPQ: "惠普", SNDK: "晟碟", WDC: "威騰電子", ABNB: "Airbnb", UMC: "聯電", ASX: "日月光"
};
const normT = t => t.trim().toUpperCase().replace(/[./\s]+/g, "-");
const token = () => { try { return localStorage.getItem(TK) || ""; } catch { return ""; } };
const mgr = $("#mgr"), M = { add: new Map(), del: new Set(), q: "", all: null, msg: "", err: false, busy: false };
const pending = () => { const p = store.get("pending", null); return p && Date.now() - p.at < 36e5 ? p : null; };

/* 清單的每一行可能有多個代號；保留註解與沒動到的內容 */
function editList(text, add, del) {
  const nl = text.includes("\r\n") ? "\r\n" : "\n", have = new Set();
  const lines = text.replace(/\s+$/, "").split(/\r?\n/).flatMap(line => {
    const hash = line.indexOf("#"), body = hash < 0 ? line : line.slice(0, hash), cm = hash < 0 ? "" : line.slice(hash);
    if (!body.trim()) return [line];
    const cut = body.search(/[|｜]/), head = cut < 0 ? body : body.slice(0, cut), rest = cut < 0 ? "" : body.slice(cut);
    const ts = head.replace(/^\ufeff/, "").split(/[,，、\s]+/).filter(Boolean), keep = ts.filter(t => !del.has(normT(t)));
    keep.forEach(t => have.add(normT(t)));
    if (keep.length === ts.length) return [line];
    return keep.length ? [keep.join(", ") + (rest ? " " + rest : "") + cm] : cm ? [cm] : [];
  });
  const clean = s => (s || "").replace(/[|｜#\r\n]/g, " ").trim();
  for (const [t, x] of add) if (!have.has(t)) lines.push([t, clean(x.zh), clean(x.ind)].join(" | ").replace(/[ |]+$/, ""));
  return lines.join(nl) + nl;
}
async function gh(method, body) {
  const url = `https://api.github.com/repos/${DB.repo}/contents/${LIST}` + (method === "GET" ? `?ref=${encodeURIComponent(DB.branch)}` : "");
  let r;
  try { r = await fetch(url, { method, cache: "no-store", headers: { Authorization: "Bearer " + token(), Accept: "application/vnd.github+json" }, body: body && JSON.stringify(body) }); }
  catch { throw new Error("連不到 GitHub，請檢查網路後再試。"); }
  if (r.ok) return r.json();
  const e = new Error(r.status === 401 ? "權杖無效或已過期，請重新連接。" : r.status === 403 || r.status === 404 ? "權杖沒有這個專案的寫入權限。請確認選了正確的專案，且 Contents 是 Read and write。" : `GitHub 回應錯誤（${r.status}），請稍後再試。`);
  e.status = r.status; throw e;
}
const b64d = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), c => c.charCodeAt(0)));
const b64e = s => { let o = ""; for (const b of new TextEncoder().encode(s)) o += String.fromCharCode(b); return btoa(o); };
async function saveList() {
  const add = [...M.add], del = new Set(M.del);
  for (let i = 0; ; i++) {
    const f = await gh("GET"), old = b64d(f.content), text = editList(old, add, del);
    if (text === old) return false;
    if (!text.split(/\r?\n/).some(l => l.split("#")[0].trim())) throw new Error("清單至少要留一家公司。");
    const what = [add.length ? "新增 " + add.map(a => a[0]).join("、") : "", del.size ? "移除 " + [...del].join("、") : ""].filter(Boolean).join("，");
    try { await gh("PUT", { message: what, content: b64e(text), sha: f.sha, branch: DB.branch }); return true; }
    catch (e) { if (i || (e.status !== 409 && e.status !== 422)) throw e; }   /* 剛好有人同時修改，重讀一次再試 */
  }
}
function openMgr(t) {
  if (t && !by[t]) M.add.set(t, { zh: ZH[t] || "", ind: "" });
  M.msg = ""; M.err = false; M.q = ""; drawMgr(); if (!mgr.open) mgr.showModal();
  if (M.all === null) fetch(`data/tickers.json?v=${encodeURIComponent(DB.updated)}`).then(r => r.ok ? r.json() : []).catch(() => []).then(a => { M.all = a; if ($("#q", mgr)) drawHits(); });
}
function drawMgr() {
  if (!DB.repo) { mgr.innerHTML = `<div class="mh"><h2>管理追蹤清單</h2><button type="button" data-m="close">關閉</button></div><p>這個網站不是由 GitHub Actions 產生，請直接編輯 config/watchlist.txt。</p>`; return; }
  const [owner, name] = DB.repo.split("/"), inds = [...new Set(DB.companies.map(c => c.industry))];
  if (!token()) {
    const url = `https://github.com/settings/personal-access-tokens/new?name=${encodeURIComponent(name + "-list")}&description=${encodeURIComponent("美股財報簿：修改追蹤清單")}&target_name=${encodeURIComponent(owner)}&expires_in=365&contents=write`;
    mgr.innerHTML = `<div class="mh"><h2 id="mgr-t">管理追蹤清單</h2><button type="button" data-m="close">關閉</button></div>
    <p>第一次使用要先連接 GitHub，確認你是網站的主人。這台裝置只需做一次。</p>
    <ol><li><a href="${esc(url)}" target="_blank" rel="noopener">打開 GitHub 建立權杖</a>（名稱和權限會先填好）</li>
    <li><b>Repository access</b> 選 <b>Only select repositories</b>，再選 <b>${esc(name)}</b></li>
    <li>確認 <b>Permissions</b> 裡的 <b>Contents</b> 是 <b>Read and write</b></li>
    <li>按 <b>Generate token</b>，複製權杖，貼到下面</li></ol>
    <input id="tok" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…" aria-label="GitHub 權杖">
    <p class="foot">權杖只存在這個瀏覽器，只會傳給 GitHub。請不要在共用電腦上連接，也不要把權杖貼給別人。</p>
    <div class="mf"><span class="msg${M.err ? " err" : ""}" role="status">${esc(M.msg)}</span><button type="button" class="primary" data-m="connect">連接</button></div>
    <p class="foot">不想連接的話，也可以<a href="${esc(editUrl())}" target="_blank" rel="noopener">到 GitHub 直接編輯清單</a>。</p>`;
    return;
  }
  const n = M.add.size + M.del.size;
  mgr.innerHTML = `<div class="mh"><h2 id="mgr-t">管理追蹤清單</h2><button type="button" data-m="close">關閉</button></div>
  <h3>搜尋並新增</h3><input id="q" type="search" autocomplete="off" placeholder="輸入代號或公司名，例如 TSM、台積電、Costco" aria-label="搜尋股票" value="${esc(M.q)}"><ul class="hits" id="hits"></ul>
  <h3>追蹤中（${DB.companies.length - M.del.size + M.add.size}）</h3>
  <datalist id="inds">${inds.map(i => `<option value="${esc(i)}">`).join("")}</datalist>
  <ul class="mine">${[...M.add].map(([t, x]) => `<li class="new"><span class="nm"><b>${esc(t)}</b><small>新增</small></span><input data-f="zh" data-t="${esc(t)}" placeholder="中文名（可空白）" aria-label="${esc(t)} 中文名" value="${esc(x.zh)}"><input data-f="ind" data-t="${esc(t)}" list="inds" placeholder="產業（自動判斷）" aria-label="${esc(t)} 產業" value="${esc(x.ind)}"><button type="button" data-m="undo-add" data-t="${esc(t)}">取消</button></li>`).join("")}
  ${DB.companies.map(c => M.del.has(c.ticker) ? `<li class="gone"><span class="nm"><b>${esc(c.ticker)}</b><small>${esc(nameOf(c))}</small></span><button type="button" data-m="undo-del" data-t="${esc(c.ticker)}">復原</button></li>` : `<li><span class="nm"><b>${esc(c.ticker)}</b><small>${esc(nameOf(c))}，${esc(c.industry)}</small></span><button type="button" data-m="del" data-t="${esc(c.ticker)}">移除</button></li>`).join("")}</ul>
  <div class="mf"><span class="msg${M.err ? " err" : ""}" role="status">${esc(M.msg || (n ? `新增 ${M.add.size} 家，移除 ${M.del.size} 家，儲存後才會生效` : "還沒有變更"))}</span><button type="button" class="primary" data-m="save"${!n || M.busy ? " disabled" : ""}>${M.busy ? "儲存中…" : "儲存"}</button></div>
  <p class="foot">已連接 GitHub。<button type="button" class="rm" style="font-size:14px;text-decoration:underline" data-m="logout">中斷連接</button></p>`;
  drawHits();
}
function drawHits() {
  const q = M.q.trim(), el = $("#hits", mgr); if (!el) return;
  if (!q) { el.innerHTML = ""; return; }
  if (M.all === null) { el.innerHTML = "<li>載入股票清單中…</li>"; return; }
  const T = normT(q), U = q.toUpperCase(), sc = ([t, n]) => t === T ? 0 : ZH[t]?.includes(q) || by[t]?.zh.includes(q) ? 1 : t.startsWith(T) ? 2 : n.toUpperCase().startsWith(U) ? 3 : n.toUpperCase().includes(U) ? 4 : 9;
  const list = M.all.map((r, i) => [sc(r), i, r]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 8).map(x => x[2]);
  if (!list.length && !M.all.length && /^[A-Z][A-Z0-9-]{0,9}$/.test(T)) list.push([T, "尚未取得股票清單，請自行確認代號"]);
  el.innerHTML = list.map(([t, n]) => { const on = (by[t] && !M.del.has(t)) || M.add.has(t); return `<li><span class="nm"><b>${esc(t)}</b><small>${esc([by[t]?.zh || ZH[t], n].filter(Boolean).join("，"))}</small></span><button type="button" data-m="add" data-t="${esc(t)}"${on ? " disabled" : ""}>${on ? "已在清單" : "加入"}</button></li>`; }).join("") || "<li>找不到。中文名只支援部分常見公司，請改用代號或英文名。</li>";
}
mgr.addEventListener("input", e => {
  if (e.target.id === "q") { M.q = e.target.value; drawHits(); }
  const { f, t } = e.target.dataset; if (f && M.add.has(t)) M.add.get(t)[f] = e.target.value;
});
mgr.addEventListener("keydown", e => {
  if (e.key !== "Enter" || e.isComposing) return;
  if (e.target.id === "q") { e.preventDefault(); $("#hits button:not(:disabled)", mgr)?.click(); }
  if (e.target.id === "tok") { e.preventDefault(); $('[data-m="connect"]', mgr).click(); }
});
mgr.addEventListener("click", async e => {
  const b = e.target.closest("[data-m]"); if (!b || M.busy) return;
  const { m, t } = b.dataset, top = mgr.scrollTop; M.msg = ""; M.err = false;
  if (m === "close") return mgr.close();
  if (m === "add") { if (by[t]) M.del.delete(t); else M.add.set(t, { zh: ZH[t] || "", ind: "" }); M.q = ""; drawMgr(); $("#q", mgr).focus(); return; }
  if (m === "undo-add") M.add.delete(t);
  if (m === "del") M.del.add(t);
  if (m === "undo-del") M.del.delete(t);
  if (m === "logout") { try { localStorage.removeItem(TK); } catch { /* 無法存取 */ } }
  if (m === "connect") {
    const v = $("#tok", mgr).value.trim();
    if (!v.startsWith("github_pat_")) { M.err = true; M.msg = v.startsWith("ghp_") ? "這是舊式權杖，權限太大。請用上面的連結建立新的。" : "權杖應該以 github_pat_ 開頭，請重新複製。"; return drawMgr(); }
    try { localStorage.setItem(TK, v); } catch { M.err = true; M.msg = "瀏覽器不允許儲存資料，請關閉無痕模式再試。"; return drawMgr(); }
    try { await gh("GET"); M.msg = "已連接，可以開始搜尋新增。"; } catch (x) { try { localStorage.removeItem(TK); } catch { /* 無法存取 */ } M.err = true; M.msg = x.message; }
    drawMgr(); $("#q", mgr)?.focus(); return;
  }
  if (m === "save") {
    M.busy = true; drawMgr();
    try {
      const changed = await saveList();
      if (changed) store.set("pending", { at: Date.now(), add: [...M.add.keys()], del: [...M.del] });
      M.add.clear(); M.del.clear(); M.busy = false; mgr.close(); render(); watch(); return;
    } catch (x) { M.err = true; M.msg = x.message; if (x.status === 401) try { localStorage.removeItem(TK); } catch { /* 無法存取 */ } }
    M.busy = false;
  }
  drawMgr(); mgr.scrollTop = top;
});
/* 儲存後每 20 秒檢查一次，新資料上線就自動換上 */
let timer;
const settled = (p, db) => { const have = new Set(db.companies.map(c => c.ticker)), w = db.warnings.join(" "); return p.add.every(t => have.has(t) || w.includes(t)) && p.del.every(t => !have.has(t)); };
function watch() {
  clearTimeout(timer); const p = pending(); if (!p) return;
  timer = setTimeout(async () => {
    try {
      const r = await fetch("data/index.json?t=" + Date.now(), { cache: "no-store" }), db = r.ok && await r.json();
      if (db && settled(p, db)) { store.set("pending", null); useDb(db); if (!mgr.open) render(); return; }
    } catch { /* 下次再試 */ }
    watch();
  }, 20000);
}
const pendingNote = () => { const p = pending(); if (!p) return ""; return `<div class="note" role="status"><p>清單已儲存：${esc([p.add.length ? "新增 " + p.add.join("、") : "", p.del.length ? "移除 " + p.del.join("、") : ""].filter(Boolean).join("，"))}。正在抓取財報，通常幾分鐘後會自動出現在這裡。<a href="https://github.com/${esc(DB.repo)}/actions" target="_blank" rel="noopener">查看進度</a></p></div>`; };
document.addEventListener("click", e => { const b = e.target.closest?.("[data-mgr]"); if (b) openMgr(b.dataset.mgr); });

const editUrl = () => DB?.repo ? `https://github.com/${DB.repo}/edit/${DB.branch}/config/watchlist.txt` : "";

/* ---------- 總覽 ---------- */
const home = { sort: "ticker0", dir: 1, ind: "", ...store.get("home", {}) };
function viewHome() {
  const cols = [
    ["ticker0", "公司", c => DB.companies.indexOf(c), coLink],
    ["ind", "產業", c => c.industry, c => esc(c.industry), "l"],
    ["end", "最新財報", c => latest(c)?.end, c => { const r = latest(c); return r ? `${esc(r.label)} <small>${r.end.slice(0, 7).replace("-", "/")}</small>` : DASH; }, "l"],
    ["rev", "營收（億）", c => latest(c)?.rev, c => money(latest(c)?.rev) + (c.currency !== "USD" ? ` <small>${esc(cur(c.currency))}</small>` : "")],
    ["g", "營收年增", c => yoy(series(c), latest(c), "rev"), c => growF(yoy(series(c), latest(c), "rev"))],
    ["ni", "淨利（億）", c => latest(c)?.ni, c => money(latest(c)?.ni)],
    ["gni", "淨利年增", c => yoy(series(c), latest(c), "ni"), c => growF(yoy(series(c), latest(c), "ni"))],
    ["ggp", "毛利年增", c => yoy(series(c), latest(c), "gp"), c => growF(yoy(series(c), latest(c), "gp"))],
    ["eps", "EPS", c => latest(c)?.eps, c => epsF(latest(c)?.eps)],
    ["nm", "淨利率", c => latest(c) && PM.nm.f(latest(c)), c => pctF(latest(c) && PM.nm.f(latest(c)))],
    ["spark", "近 8 期營收", null, spark],
    ["next", "下次公布", c => c.next?.date, nextF]
  ];
  const inds = [...new Set(DB.companies.map(c => c.industry))];
  if (!cols.some(c => c[2] && c[0] === home.sort)) home.sort = "ticker0";
  if (!inds.includes(home.ind)) home.ind = "";
  store.set("home", home);
  const first = k => ["ticker0", "ind", "next"].includes(k) ? 1 : -1;
  const col = cols.find(c => c[0] === home.sort), val = c => { const v = col[2](c); return home.sort !== "ind" && home.sort !== "end" && home.sort !== "next" && typeof v === "string" ? null : v ?? null; };
  const gone = new Set(pending()?.del);
  const rows = DB.companies.filter(c => !gone.has(c.ticker)).filter(c => !home.ind || c.industry === home.ind).sort((a, b) => {
    const x = val(a), y = val(b);
    if (x === null || y === null) return (x === null) - (y === null);
    return (typeof x === "string" ? x.localeCompare(y, "zh-Hant") : x - y) * home.dir;
  });
  const soon = DB.companies.filter(c => c.next && !isPast(c)).sort((a, b) => a.next.date.localeCompare(b.next.date)).slice(0, 6);
  main.innerHTML = `<h1>追蹤中的 ${DB.companies.length} 家公司</h1>
  <p class="sub">最新一期財報，點公司看完整數據與申報文件。</p>${pendingNote()}${warn()}
  ${soon.length ? `<ul class="upnext" aria-label="即將公布財報">${soon.map(c => `<li><a href="#/c/${encodeURIComponent(c.ticker)}">${esc(c.ticker)}</a> ${md(c.next.date)}${c.next.kind === "estimated" ? "（推估）" : ""}</li>`).join("")}</ul>` : ""}
  <div class="bar"><label>產業 <select id="ind">${opts([["", "全部"], ...inds.map(i => [i, i])], home.ind)}</select></label>
  <label>排序 <select id="srt">${opts(cols.filter(c => c[2]).map(c => [c[0], c[0] === "ticker0" ? "清單順序" : c[1].replace("（億）", "")]), home.sort)}</select></label>
  <button type="button" id="dir">${home.sort === "ticker0" ? (home.dir > 0 ? "由上到下" : "由下到上") : home.sort === "next" ? (home.dir > 0 ? "由近到遠" : "由遠到近") : ["ind", "end"].includes(home.sort) ? (home.dir > 0 ? "順序 ▲" : "倒序 ▼") : home.dir > 0 ? "由低到高 ▲" : "由高到低 ▼"}</button>
  <button type="button" class="push primary" data-mgr="">新增或移除股票</button></div>
  <div class="sheet"><table><thead><tr>${cols.map(([k, n, f, , cl]) => `<th scope="col" class="${cl || ""}"${k === home.sort ? ` aria-sort="${home.dir > 0 ? "ascending" : "descending"}"` : ""}>${f ? `<button type="button" data-s="${k}">${n}</button>` : n}</th>`).join("")}</tr></thead>
  <tbody>${rows.map(c => `<tr>${cols.map(([, , , f, cl]) => `<td class="${cl || ""}">${f(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
  <p class="foot">金額單位為億，未註明者為美元。紅字代表負數或衰退。只交年報的外國公司顯示全年數字。</p>`;
  $("#ind").onchange = e => { home.ind = e.target.value; viewHome(); $("#ind").focus(); };
  $("#srt").onchange = e => { home.sort = e.target.value; home.dir = first(home.sort); viewHome(); $("#srt").focus(); };
  $("#dir").onclick = () => { home.dir = -home.dir; viewHome(); $("#dir").focus(); };
  $$("[data-s]").forEach(b => b.onclick = () => { const k = b.dataset.s; home.dir = home.sort === k ? -home.dir : first(k); home.sort = k; viewHome(); $(`[data-s="${k}"]`).focus(); });
}
const warn = () => DB.warnings?.length ? `<div class="note">${DB.warnings.map(w => `<p>${esc(w)}</p>`).join("")}</div>` : "";

/* ---------- 成長排行 ---------- */
const rank = { src: "mine" };
let market;
async function viewRank() {
  if (rank.src === "all" && market === undefined) {
    main.innerHTML = `<p class="empty">載入中…</p>`;
    try { const r = await fetch(`data/market.json?v=${encodeURIComponent(DB.updated)}`); if (!r.ok) throw 0; market = await r.json(); } catch { market = null; }
    if (route().v !== "rank") return;
  }
  const mine = rank.src === "mine";
  const own = k => DB.companies.map(c => {
    const r = c.quarters.at(-1), p = r && yearAgo(c.quarters, r);
    return r && p && has(r[k]) && p[k] > 0 ? { c, end: r.end, now: r[k], old: p[k], gm: div(r.gp, r.rev), gmOld: div(p.gp, p.rev) } : null;
  }).filter(Boolean).sort((a, b) => b.now / b.old - a.now / a.old);
  const who = r => {
    const c = r.c || by[r.ticker];
    return c ? coLink(c) : `<a class="co" href="https://www.sec.gov/edgar/browse/?CIK=${+r.cik}" target="_blank" rel="noopener"><b>${esc(r.ticker)}</b><small>${esc(r.name)}</small></a><button type="button" class="rm" data-mgr="${esc(r.ticker)}" title="加進追蹤清單" aria-label="把 ${esc(r.ticker)} 加進追蹤清單">＋</button>`;
  };
  const pp = r => { if (!has(r.gm) || !has(r.gmOld)) return ""; const x = (r.gm - r.gmOld) * 100; return ` <small>${neg(x, (x > 0 ? "+" : "") + nf(x, 1))}</small>`; };
  const table = (rows, g) => !rows.length ? `<p class="empty">目前沒有符合條件的公司。</p>` : `<div class="sheet"><table><thead><tr><th scope="col">公司</th><th scope="col">${g ? "毛利" : "營收"}年增</th><th scope="col">本季（億）</th><th scope="col">去年同期（億）</th>${g ? `<th scope="col">毛利率</th>` : ""}<th scope="col" class="l">${mine ? "本季截止" : "產業"}</th></tr></thead><tbody>
  ${rows.slice(0, 5).map((r, i) => `<tr><td><div class="rk"><span>${i + 1}</span>${who(r)}</div></td><td class="big">${growF(r.now / r.old - 1)}</td><td>${money(r.now)}</td><td>${money(r.old)}</td>${g ? `<td>${pctF(r.gm)}${pp(r)}</td>` : ""}<td class="l">${mine ? r.end.slice(0, 7).replace("-", "/") : esc(r.industry)}</td></tr>`).join("")}</tbody></table></div>`;
  const rv = mine ? own("rev") : market?.rev || [], gp = mine ? own("gp") : market?.gp || [];
  const noGp = mine ? DB.companies.filter(c => c.quarters.length && !gp.some(r => r.c === c)).map(c => c.ticker) : [];
  main.innerHTML = `<h1>當季成長前五名</h1><p class="sub">和去年同一季相比，每次更新資料時自動重新計算。</p>
  <div class="bar">${seg("rsrc", [["mine", "我的追蹤清單"], ["all", "全美股"]], rank.src)}</div>
  ${!mine && !market ? empty("全美股掃描還沒有結果", "<p>下次自動更新後就會出現。想馬上執行，可以到 GitHub 的 Actions 頁面按 Run workflow。</p>") : `
  <div class="ranks${mine ? "" : " one"}"><section><h2>營收成長</h2>${table(rv, false)}</section><section><h2>毛利成長</h2>${table(gp, true)}</section></div>
  <p class="foot">${mine ? `從 ${DB.companies.length} 家追蹤公司中比較各自最新一季，各公司的會計季不同。${noGp.length ? `沒有列入毛利排行：${noGp.map(esc).join("、")}（未提供毛利，或沒有可比較的去年同期數字）。` : ""}`
    : `日曆季 ${esc(market.quarter)}，掃描 ${nf(market.count, 0)} 家在美國交易所上市、以美元申報季報的公司，其中 ${nf(market.gpCount, 0)} 家有毛利。只計入去年同期營收至少 ${nf(market.minRev / 1e8, 0)} 億美元的公司，毛利排行另需去年同期毛利至少 ${nf(market.minGp / 1e4, 0)} 萬美元。`}</p>
  <p class="foot">毛利率旁的小字是和去年同期相差的百分點。高成長可能來自併購、一次性收入或去年基期偏低，不代表會持續。${mine ? "" : "按公司旁的 ＋ 就能加進追蹤清單，查看完整數據。"}</p>`}`;
  onSeg("rsrc", v => { rank.src = v; return viewRank(); });
}

/* ---------- 單一公司 ---------- */
const ROWS = [
  ["營收", "m", r => r.rev], ["營收年增", "g", (r, a) => yoy(a, r, "rev")], ["毛利", "m", r => r.gp], ["毛利率", "p", PM.gm.f],
  ["研發費用", "m", r => r.rd], ["營業利益", "m", r => r.op], ["營業利益率", "p", PM.om.f],
  ["淨利", "m", r => r.ni], ["淨利年增", "g", (r, a) => yoy(a, r, "ni")], ["淨利率", "p", PM.nm.f], ["每股盈餘（稀釋）", "e", r => r.eps],
  ["營業現金流", "m", r => r.cfo], ["資本支出", "m", r => r.capex], ["自由現金流", "m", r => r.fcf],
  ["現金", "m", r => r.cash], ["總資產", "m", r => r.assets], ["總負債", "m", r => r.liab], ["股東權益", "m", r => r.equity]
];
const ITEMS = { "1.01": "簽訂重大合約", "2.01": "完成收購或處分資產", "2.02": "公布業績", "2.03": "新增重大債務", "2.05": "重組或裁員費用", "3.02": "發行未登記股份", "4.01": "更換會計師", "4.02": "過往財報不可信賴", "5.02": "董事或高階主管異動", "5.03": "修改章程", "5.07": "股東會投票結果", "7.01": "公平揭露", "8.01": "其他事項" };
const FORMS = { "10-K": "年報", "20-F": "年報（外國公司）", "40-F": "年報（加拿大公司）", "10-Q": "季報", "8-K": "重大公告", "6-K": "外國公司公告", "10-KT": "過渡期年報", "10-QT": "過渡期季報" };
const formName = f => (FORMS[f.replace("/A", "")] || f) + (f.endsWith("/A") ? "修正" : "");
const comp = { per: "q", fil: "all", more: false, t: "" };
const cache = {};
async function viewCompany(t) {
  if (!by[t]) { main.innerHTML = empty(`清單裡沒有 ${esc(t)}`, `<p>加進追蹤清單後，幾分鐘就會出現。</p><p><button type="button" class="primary" data-mgr="${esc(t)}">把 ${esc(t)} 加進清單</button></p>`); return; }
  if (comp.t !== t) Object.assign(comp, { t, fil: "all", more: false });
  if (!cache[t]) {
    main.innerHTML = `<p class="empty">載入中…</p>`;
    try { const r = await fetch(`data/company/${encodeURIComponent(t)}.json?v=${encodeURIComponent(DB.updated)}`); if (!r.ok) throw 0; cache[t] = { ...await r.json(), next: by[t].next }; }
    catch { if (route().arg === t) main.innerHTML = empty("讀不到這家公司的資料", "<p>請檢查網路後重新整理頁面。</p>"); return; }
    if (route().arg !== t) return;
  }
  const c = cache[t];
  if (!c.quarters.length) comp.per = "y"; else if (!c.annual.length) comp.per = "q";
  const all = comp.per === "q" ? c.quarters : c.annual, tab = all.slice(comp.per === "q" ? -8 : -6), ch = all.slice(-12);
  const lab = r => comp.per === "q" ? r.end.slice(2, 7).replace("-", "/") : r.label.replace("FY", "");
  const fig = (n, u, svg, leg = "") => `<figure><figcaption>${n}<span>${u}</span></figcaption>${svg}${leg}</figure>`;
  const colFig = (n, k, t2, u) => ch.some(r => has(r[k])) ? fig(n, u, columns(ch.map(r => r[k]), ch.map(lab), ch.map(r => `${r.label}（至 ${r.end}）\n${n} ${plain(t2, r[k])}${t2 === "m" ? " 億" : ""}`), t2)) : "";
  const mset = [["毛利率", PM.gm.f], ["營業利益率", PM.om.f], ["淨利率", PM.nm.f]].map(([n, f], i) => ({ n, v: ch.map(f), c: COLORS[i] })).filter(s => s.v.some(has));
  const fil = c.filings.filter(f => comp.fil === "all" || (comp.fil === "fin" ? /^(10|20|40)-/.test(f.form) : comp.fil === "res" ? f.items.includes("2.02") : /^[68]-K/.test(f.form)));
  const filShow = comp.more ? fil : fil.slice(0, 15), U = cur(c.currency);
  main.innerHTML = `<h1>${esc(c.ticker)} ${esc(nameOf(c))}</h1>
  <p class="sub">${esc(c.name)}，${esc(c.industry)}。${c.next ? `下次財報${c.next.kind === "scheduled" ? "預定" : "推估"} ${c.next.date}${isPast(by[t]) ? "（日期已過，待更新）" : ""}${has(c.next.epsEst) ? `，市場預估 EPS ${nf(c.next.epsEst, 2)}` : ""}。` : ""}<a href="https://www.sec.gov/edgar/browse/?CIK=${+c.cik}" target="_blank" rel="noopener">SEC 官方頁面</a></p>
  ${c.note ? `<div class="note"><p>${esc(c.note)}</p></div>` : ""}
  ${all.length ? `<div class="bar">${seg("per", [["q", "單季"], ["y", "全年"]].filter(([k]) => (k === "q" ? c.quarters : c.annual).length), comp.per)}
  <button type="button" id="csv" class="push">下載 CSV</button></div>
  <div class="sheet"><table><thead><tr><th scope="col">億${esc(U)}</th>${tab.map(r => `<th scope="col">${esc(r.label)}<br><small>${r.end.replaceAll("-", "/")}</small></th>`).join("")}</tr></thead>
  <tbody>${ROWS.filter(([, , f]) => tab.some(r => { const v = f(r, all); return has(v) || typeof v === "string"; })).map(([n, ty, f]) => `<tr><th scope="row">${n}</th>${tab.map(r => `<td>${show(ty, f(r, all))}${ty === "e" && r.epsCalc && has(r.eps) ? '<small title="由全年減前三季推算">*</small>' : ""}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
  <p class="foot">EPS 單位為${esc(U)}，已依股票分割調整。${tab.some(r => r.epsCalc) ? "標 * 的 EPS 由全年減前三季推算，可能和公司新聞稿差幾分錢。" : ""}第四季數字由全年減前三季得出。</p>
  <h2>趨勢</h2><div class="charts">${colFig("營收", "rev", "m", `億${esc(U)}`)}${colFig("淨利", "ni", "m", `億${esc(U)}`)}${mset.length ? fig("利潤率", "占營收", lines(mset, ch.map(lab), ch.map((r, i) => [r.label, ...mset.map(s => `${s.n} ${plain("p", s.v[i])}`)].join("\n")), "p"), legend(mset)) : ""}${colFig("每股盈餘", "eps", "e", esc(U))}${colFig("自由現金流", "fcf", "m", `億${esc(U)}`)}</div>` : ""}
  <h2>申報文件</h2><div class="bar">${seg("fil", [["all", "全部"], ["fin", "年報與季報"], ["res", "業績公告"], ["ann", "所有公告"]], comp.fil)}</div>
  <div class="sheet"><table><thead><tr><th scope="col">文件</th><th scope="col" class="l">內容</th><th scope="col">財報期間</th><th scope="col">提交日</th></tr></thead><tbody>
  ${filShow.map(f => `<tr><td><a href="${safeUrl(f.url)}" target="_blank" rel="noopener">${esc(f.form)}</a></td><td class="l">${esc(f.form.startsWith("8-K") ? f.items.split(",").map(i => ITEMS[i.trim()]).filter(Boolean).join("、") || "重大公告" : formName(f.form))}</td><td>${/^[68]-K/.test(f.form) || !f.period ? "" : esc(f.period)}</td><td>${esc(f.date)}</td></tr>`).join("") || `<tr><td colspan="4">沒有這類文件</td></tr>`}</tbody></table></div>
  ${fil.length > filShow.length ? `<p><button type="button" id="more">顯示全部 ${fil.length} 份</button></p>` : ""}`;
  const sh = $(".sheet"); if (all.length) sh.scrollLeft = sh.scrollWidth;  /* 窄螢幕先顯示最新一期 */
  onSeg("per", v => { comp.per = v; viewCompany(t); }); onSeg("fil", v => { comp.fil = v; comp.more = false; viewCompany(t); });
  if ($("#more")) $("#more").onclick = () => { comp.more = true; viewCompany(t); };
  if ($("#csv")) $("#csv").onclick = () => csv(c, all);
}
function csv(c, rows) {
  const K = [["label", "期間"], ["end", "截止日"], ["rev", "營收"], ["gp", "毛利"], ["rd", "研發費用"], ["op", "營業利益"], ["ni", "淨利"], ["eps", "EPS"], ["cfo", "營業現金流"], ["capex", "資本支出"], ["fcf", "自由現金流"], ["cash", "現金"], ["assets", "總資產"], ["liab", "總負債"], ["equity", "股東權益"]];
  const s = [K.map(k => k[1]).concat("幣別").join(","), ...rows.map(r => K.map(k => r[k[0]] ?? "").concat(c.currency).join(","))].join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + s], { type: "text/csv" }));
  a.download = `${c.ticker}_${comp.per === "q" ? "單季" : "全年"}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1e3);
}

/* ---------- 公司比較 ---------- */
const cmp = { m: "rev", per: "q", idx: "0" };
function viewCompare(arg) {
  let sel = (arg ? arg.split(",") : store.get("cmp", [])).filter(t => by[t]).slice(0, 6);
  if (!sel.length && !arg) sel = DB.companies.filter(c => latest(c)).slice(0, 3).map(c => c.ticker);
  store.set("cmp", sel);
  const go = l => { store.set("cmp", l); history.replaceState(null, "", "#/compare/" + l.join(",")); viewCompare(l.join(",") || "-"); };
  const cs = sel.map(t => by[t]), M = PM[cmp.m], mixed = new Set(cs.map(c => c.currency)).size > 1;
  const idx = cmp.idx === "1" && M.t !== "p";
  const src = c => cmp.per === "q" ? c.quarters : c.annual;
  const keys = [...new Set(cs.flatMap(c => src(c).map(r => r.cal)))].sort().slice(cmp.per === "q" ? -16 : -8);
  let sets = cs.map((c, i) => { const m = Object.fromEntries(src(c).map(r => [r.cal, M.f(r, src(c)) ?? null])); return { n: `${c.ticker} ${nameOf(c)}`, k: c.ticker, v: keys.map(k => m[k] ?? null), c: COLORS[i] }; });
  let bad = [];
  if (idx) {
    /* 指數化需要共同起點：找第一個所有公司都有正值的期間 */
    const st = keys.findIndex((_, i) => sets.every(s => s.v[i] > 0));
    if (st < 0) bad = ["這幾家公司沒有共同的起始期間（或數值為負），無法換算成指數。"];
    else { keys.splice(0, st); sets = sets.map(s => { const v = s.v.slice(st); return { ...s, v: v.map(x => has(x) ? x / v[0] * 100 : null) }; }); }
  }
  const T = idx ? "e" : M.t, warnCur = mixed && (M.t === "m" || M.t === "e") && !idx;
  const nice = k => cmp.per === "q" ? k.slice(2).replace("Q", " Q") : k;
  const tips = keys.map((k, i) => [k.replace("Q", " Q"), ...sets.map(s => `${s.k} ${idx ? (has(s.v[i]) ? nf(s.v[i], 0) : "—") : plain(T, s.v[i])}`)].join("\n"));
  const has2 = sets.some(s => s.v.some(has));
  const w = Math.max(300, Math.min(1310, main.clientWidth - (innerWidth < 640 ? 68 : 132)));
  main.innerHTML = `<h1>公司比較</h1><p class="sub">最多選 6 家。各公司會計年度不同，這裡依實際日期對齊到相同的日曆季。</p>
  <div class="chips" id="pick" role="group" aria-label="選擇公司">${DB.companies.map(c => `<button type="button" class="chip" data-t="${esc(c.ticker)}" aria-pressed="${sel.includes(c.ticker)}" title="${esc(nameOf(c))}"${!sel.includes(c.ticker) && sel.length >= 6 ? " disabled" : ""}>${esc(c.ticker)}</button>`).join("")}</div>
  <div class="bar" style="margin-top:20px"><label>指標 <select id="met">${opts(Object.entries(PM).map(([k, v]) => [k, v.n]), cmp.m)}</select></label>
  ${seg("per", [["q", "單季"], ["y", "全年"]], cmp.per)}${M.t !== "p" ? seg("idx", [["0", "實際數字"], ["1", "起點 = 100"]], cmp.idx) : ""}</div>
  ${warnCur ? '<div class="note"><p>這幾家公司的申報幣別不同，金額不能直接比大小。改看「起點 = 100」或利潤率較合適。</p></div>' : ""}
  ${!cs.length ? '<p class="empty">從上方選幾家公司開始比較。</p>' : bad.length || !has2 ? `<p class="empty">${bad[0] || "這幾家公司沒有這項數據，請換一個指標或改看全年。"}</p>` : `<figure><figcaption>${M.n}<span>${idx ? "起點 = 100" : T === "m" ? "億" + (mixed ? "（各自幣別）" : esc(cur(cs[0].currency))) : T === "p" ? "" : "每股"}</span></figcaption>${lines(sets, keys.map(nice), tips, T, w, 320)}${legend(sets.filter(s => s.v.some(has)))}${sets.some(s => !s.v.some(has)) ? `<p class="foot">沒有這項數據：${sets.filter(s => !s.v.some(has)).map(s => esc(s.k)).join("、")}。${cmp.per === "q" ? "只交年報的公司請改看「全年」。" : ""}</p>` : ""}</figure>`}
  ${cs.length ? `<h2>近四季並排</h2>${tmTable(cs, false)}` : ""}`;
  $$("#pick button").forEach(b => b.onclick = () => { const t = b.dataset.t; go(sel.includes(t) ? sel.filter(x => x !== t) : [...sel, t]); $(`#pick [data-t="${CSS.escape(t)}"]`)?.focus(); });
  const again = () => viewCompare(sel.join(",") || "-");
  $("#met").onchange = e => { cmp.m = e.target.value; again(); $("#met").focus(); };
  onSeg("per", v => { cmp.per = v; again(); }); onSeg("idx", v => { cmp.idx = v; again(); });
}
function median(a) { const s = a.filter(has).sort((x, y) => x - y), n = s.length; return n ? (s[(n - 1) >> 1] + s[n >> 1]) / 2 : null; }
function tmTable(cs, med) {
  const d = cs.map(c => [c, ttm(c)]), mixed = new Set(cs.map(c => c.currency)).size > 1;
  return `<div class="sheet"><table class="sortable"><thead><tr><th scope="col"><button type="button">公司</button></th><th scope="col" class="l">期間</th>${Object.values(TM).map(m => `<th scope="col"><button type="button">${m.n}${m.t === "m" ? "（億）" : ""}</button></th>`).join("")}</tr></thead><tbody>
  ${d.map(([c, t]) => `<tr><td data-v="${esc(c.ticker)}">${coLink(c)}</td><td class="l">${t ? `${esc(t.kind)} <small>至 ${t.end.slice(0, 7).replace("-", "/")}</small>` : DASH}</td>${Object.values(TM).map(m => `<td data-v="${t && has(m.f(t)) ? m.f(t) : ""}">${t ? show(m.t, m.f(t)) : DASH}${t && m.t === "m" && c.currency !== "USD" ? ` <small>${esc(cur(c.currency))}</small>` : ""}</td>`).join("")}</tr>`).join("")}
  ${med && cs.length > 1 ? `<tr class="sum"><td>中位數</td><td></td>${Object.values(TM).map(m => `<td>${m.t === "m" && mixed ? DASH : show(m.t, median(d.map(([, t]) => t ? m.f(t) : null)))}</td>`).join("")}</tr>` : ""}</tbody></table></div>
  <p class="foot">不足連續四季的公司改用最近一個完整年度。股東權益報酬率以期末股東權益計算。金融業沒有毛利與一般定義的營業利益，因此留白。</p>`;
}

/* 點欄位標題就地排序；空值與中位數固定在最後 */
document.addEventListener("click", e => {
  const b = e.target.closest?.("table.sortable thead button"); if (!b) return;
  const th = b.closest("th"), i = th.cellIndex, body = th.closest("table").tBodies[0], text = i === 0;
  const dir = th.getAttribute("aria-sort") === (text ? "ascending" : "descending") ? (text ? -1 : 1) : (text ? 1 : -1);
  th.parentNode.querySelectorAll("[aria-sort]").forEach(x => x.removeAttribute("aria-sort"));
  th.setAttribute("aria-sort", dir > 0 ? "ascending" : "descending");
  const v = r => r.cells[i].dataset.v ?? "";
  const rows = [...body.rows].filter(r => !r.classList.contains("sum")), sum = body.querySelector(".sum");
  rows.sort((x, y) => { const a = v(x), c = v(y); return a === "" || c === "" ? (a === "") - (c === "") : (text ? a.localeCompare(c) : a - c) * dir; });
  body.append(...rows, ...(sum ? [sum] : []));
});

/* ---------- 同產業 ---------- */
const ind = { m: "g" };
function viewIndustry(arg) {
  const g = {}; DB.companies.forEach(c => (g[c.industry] ??= []).push(c));
  const names = Object.keys(g).sort((a, b) => g[b].length - g[a].length), cur1 = g[arg] ? arg : names[0];
  if (!cur1) { main.innerHTML = empty("還沒有公司", "<p>先在追蹤清單加入股票。</p>"); return; }
  const cs = g[cur1], M = TM[ind.m], mixed = new Set(cs.map(c => c.currency)).size > 1;
  const vals = cs.map(c => { const t = ttm(c), v = t && M.f(t); return [c, has(v) ? v : null, v]; });
  const ok = vals.filter(v => v[1] !== null).sort((a, b) => b[1] - a[1]), no = vals.filter(v => v[1] === null);
  const lo = Math.min(0, ...ok.map(v => v[1])), hi = Math.max(0, ...ok.map(v => v[1])), span = hi - lo || 1, P = v => (v - lo) / span * 100, md1 = median(ok.map(v => v[1]));
  const cant = mixed && M.t === "m";
  main.innerHTML = `<h1>同產業比較</h1><p class="sub">把追蹤清單裡同一產業的公司放在一起，用近四季合計比較。</p>
  <div class="chips">${names.map(n => `<button type="button" class="chip" data-i="${esc(n)}" aria-pressed="${n === cur1}">${esc(n)} ${g[n].length}</button>`).join("")}</div>
  ${cs.length < 2 ? `<div class="note" style="margin-top:20px"><p>「${esc(cur1)}」目前只有 ${esc(cs[0].ticker)}。<button type="button" data-mgr="">新增同業</button> 產業欄填「${esc(cur1)}」，就能在這裡比較。</p></div>` : `
  <div class="bar" style="margin-top:20px"><label>排序指標 <select id="met">${opts(Object.entries(TM).map(([k, v]) => [k, v.n]), ind.m)}</select></label></div>
  ${cant ? '<div class="note"><p>這個產業的公司申報幣別不同，金額不能直接排名，請改選比率類指標。</p></div>' : `<figure><figcaption>${M.n}<span>${M.t === "m" ? "億" + esc(cur(cs[0].currency)) : ""}${has(md1) && ok.length > 1 ? `　虛線為中位數 ${plain(M.t === "g" ? "p" : M.t, md1)}` : ""}</span></figcaption><div class="hbars" style="margin:14px 0">${ok.map(([c, v]) => `<div>${esc(c.ticker)}</div><div class="track" data-tip="${esc(`${nameOf(c)}\n${M.n} ${plain(M.t === "g" ? "p" : M.t, v)}`)}"><div class="fill${v < 0 ? " n" : ""}" style="left:${P(Math.min(0, v))}%;width:${Math.abs(v) / span * 100}%${v < 0 ? ";background:var(--red)" : ""}"></div>${ok.length > 1 ? `<div class="med" style="left:${P(md1)}%"></div>` : ""}<div class="num" style="left:${P(Math.max(0, v))}%">${plain(M.t === "g" ? "p" : M.t, v)}</div></div>`).join("") || "<p>這個產業沒有這項數據。</p>"}</div>${no.length ? `<p class="foot">無法列入排名：${no.map(([c, , r]) => esc(c.ticker) + (typeof r === "string" ? `（${r}）` : "")).join("、")}</p>` : ""}</figure>`}`}
  <h2>${esc(cur1)}</h2>${tmTable(cs, true)}
  ${cs.length > 1 ? `<p><a href="#/compare/${cs.slice(0, 6).map(c => encodeURIComponent(c.ticker)).join(",")}">看這幾家公司的歷年走勢</a></p>` : ""}`;
  $$("[data-i]").forEach(b => b.onclick = () => { const n = b.dataset.i; history.replaceState(null, "", "#/industry/" + encodeURIComponent(n)); viewIndustry(n); $(`[data-i="${CSS.escape(n)}"]`).focus(); });
  if ($("#met")) $("#met").onchange = e => { ind.m = e.target.value; viewIndustry(cur1); $("#met").focus(); };
}

/* ---------- 日曆 ---------- */
let month = null;
function viewCalendar() {
  const now = today(); month ??= now.slice(0, 7);
  const ev = DB.companies.flatMap(c => [...c.past.map(p => ({ c, date: p.date, kind: "past", period: p.end.slice(0, 7), url: p.url })), ...(c.next ? [{ c, date: c.next.date, kind: c.next.kind, period: c.next.period, est: c.next.epsEst }] : [])]);
  const [Y, M] = month.split("-").map(Number), first = new Date(Date.UTC(Y, M - 1, 1)).getUTCDay(), n = new Date(Date.UTC(Y, M, 0)).getUTCDate();
  const K = { past: "已公布", scheduled: "預定", estimated: "推估" };
  const per = p => p ? p.replace("-", "/") + " 止" : "";
  const link = e => e.kind === "past" ? `href="${safeUrl(e.url)}" target="_blank" rel="noopener"` : `href="#/c/${encodeURIComponent(e.c.ticker)}"`;
  const cells = [...Array(Math.ceil((first + n) / 7) * 7)].map((_, i) => {
    const dd = i - first + 1; if (dd < 1 || dd > n) return "<div></div>";
    const ds = `${month}-${String(dd).padStart(2, "0")}`;
    return `<div class="${ds === now ? "today" : ""}"><span class="n">${dd}</span>${ev.filter(e => e.date === ds).map(e => `<a class="ev ${e.kind}" ${link(e)} data-tip="${esc(`${e.c.ticker} ${nameOf(e.c)}\n${K[e.kind]}，財報期間 ${per(e.period)}${has(e.est) ? `\n市場預估 EPS ${nf(e.est, 2)}` : ""}`)}">${esc(e.c.ticker)}</a>`).join("")}</div>`;
  }).join("");
  const list = ev.filter(e => e.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
  const mv = k => { const x = new Date(Date.UTC(Y, M - 1 + k, 1)); month = x.toISOString().slice(0, 7); viewCalendar(); $(k < 0 ? "#prev" : "#nxt").focus(); };
  main.innerHTML = `<h1>財報公布日曆</h1><p class="sub">日期為美國時間。盤前公布約是台灣當天晚上，盤後公布則是隔天清晨。</p>
  <div class="bar"><button type="button" id="prev" aria-label="上個月">◀</button><strong aria-live="polite">${Y} 年 ${M} 月</strong><button type="button" id="nxt" aria-label="下個月">▶</button><button type="button" id="now">回到本月</button></div>
  <div class="month">${"日一二三四五六".split("").map(x => `<div class="dow">${x}</div>`).join("")}${cells}</div>
  <div class="keyrow"><span><span class="ev past">AAPL</span>已公布，點選看公告原文</span><span><span class="ev scheduled">AAPL</span>預定</span><span><span class="ev estimated">AAPL</span>推估</span></div>
  <p class="foot">${DB.scheduled ? "預定日來自 Alpha Vantage，公司仍可能更改。查不到預定日的公司以去年同期推估。" : "目前的未來日期都是用去年同期公布日推估，可能差幾天。設定免費的 Alpha Vantage 金鑰後會改用預定日，做法見 README。"}</p>
  <h2>${M} 月清單</h2>${list.length ? `<div class="sheet"><table><thead><tr><th scope="col">公司</th><th scope="col">日期</th><th scope="col">狀態</th><th scope="col">財報期間</th><th scope="col">市場預估 EPS</th></tr></thead><tbody>${list.map(e => `<tr><td>${coLink(e.c)}</td><td>${md(e.date)}</td><td>${e.kind === "past" ? `<a ${link(e)}>已公布</a>` : K[e.kind]}</td><td>${per(e.period)}</td><td>${epsF(e.est)}</td></tr>`).join("")}</tbody></table></div>` : `<p class="empty">這個月沒有追蹤公司公布財報。</p>`}`;
  $("#prev").onclick = () => mv(-1); $("#nxt").onclick = () => mv(1); $("#now").onclick = () => { month = null; viewCalendar(); };
}

/* ---------- 路由 ---------- */
function route() {
  const [, v = "", ...a] = location.hash.split("/");
  let arg = a.join("/"); try { arg = decodeURIComponent(arg); } catch { /* 保留原字串 */ }
  return { v, arg };
}
function render() {
  tip.hidden = true;
  const { v, arg } = route(), nav = { rank: "rank", compare: "compare", industry: "industry", calendar: "calendar" }[v] || "home";
  $$("[data-nav]").forEach(a => a.dataset.nav === nav ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  document.title = (v === "c" ? `${arg} 財報` : { rank: "成長排行", compare: "公司比較", industry: "同產業比較", calendar: "財報公布日曆" }[v] || "總覽") + "｜美股財報簿";
  ({ rank: viewRank, c: () => viewCompany(arg), compare: () => viewCompare(arg), industry: () => viewIndustry(arg), calendar: viewCalendar }[v] || viewHome)();
}
$("#jump").onsubmit = e => {
  e.preventDefault(); const q = $("#jumpbox").value.trim().toUpperCase().replace(/[./]/g, "-"); if (!q) return;
  const c = by[q] || DB?.companies.find(c => (c.zh + " " + c.name).toUpperCase().replace(/[./]/g, "-").includes(q));
  location.hash = "#/c/" + encodeURIComponent(c ? c.ticker : q); $("#jumpbox").value = "";
};
(async () => {
  try {
    const r = await fetch("data/index.json", { cache: "no-cache" }); if (!r.ok) throw 0; DB = await r.json();
  } catch {
    main.innerHTML = empty("還沒有財報資料", "<p>到 GitHub 專案的 Actions 頁面，執行一次「更新財報並發布網站」，完成後重新整理這一頁。</p>"); return;
  }
  useDb(DB);
  if (pending() && settled(pending(), DB)) store.set("pending", null);
  watch();
  addEventListener("hashchange", () => { scrollTo(0, 0); render(); main.focus({ preventScroll: true }); });
  render();
})();
function useDb(db) {
  DB = db; by = Object.fromEntries(DB.companies.map(c => [c.ticker, c]));
  Object.keys(cache).forEach(k => delete cache[k]); market = undefined;
  $("#tickers").innerHTML = DB.companies.map(c => `<option value="${esc(c.ticker)}">${esc(nameOf(c))}</option>`).join("");
  $("#foot").innerHTML = `<p>資料來源：美國證券交易委員會（SEC）EDGAR。更新於 ${new Date(DB.updated).toLocaleString("zh-TW", { dateStyle: "medium", timeStyle: "short" })}。</p><p>數字由程式自動整理，僅供參考，不構成投資建議。重要數字請以申報文件原文為準。</p>`;
}
