import fs from "node:fs";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9237;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-memberview-prof";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

// 选一个播放记录最多的真实成员，为他临时建一个会话（截图后删除）
const db = new DatabaseSync("apps/server/data/panel.db");
const who = db.prepare(
  `SELECT p.id, p.name, p.emby_user_id,
          (SELECT COUNT(*) FROM play_records r WHERE r.emby_user_id = p.emby_user_id) AS plays
     FROM panel_users p
    WHERE p.emby_user_id IS NOT NULL
    ORDER BY plays DESC LIMIT 1`,
).get();
if (!who) throw new Error("no member with emby id");
const sid = randomBytes(32).toString("hex");
db.prepare("INSERT INTO sessions (id, user_id, role, expires_at, ip, ua) VALUES (?, ?, 'member', ?, '127.0.0.1', 'preview')").run(
  sid,
  who.id,
  new Date(Date.now() + 3600_000).toISOString(),
);
console.log("previewing member:", who.name, "plays:", who.plays);

const chrome = spawn(
  CHROME,
  [
    "--headless=new", "--disable-gpu", "--disable-breakpad", "--no-first-run", "--no-sandbox",
    "--hide-scrollbars", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*",
    `--user-data-dir=${USER_DIR}`, "about:blank",
  ],
  { stdio: "ignore" },
);
try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
    await sleep(250);
  }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws")); });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, awaitPromise = false) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
    return r.result?.value;
  };
  const shot = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, "base64"));
    console.log("shot:", name);
  };
  const viewport = (width, height, mobile = false) =>
    send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCookie", { name: "ep_session", value: sid, domain: "127.0.0.1", path: "/", httpOnly: true });

  const measure = `(() => {
    const wrap = document.querySelector('.table-wrap');
    return {
      loc: location.pathname,
      docOverflow: document.documentElement.scrollWidth > window.innerWidth,
      rows: document.querySelectorAll('tbody tr').length,
      wrapOverflow: wrap ? wrap.scrollWidth > wrap.clientWidth + 1 : null,
      lede: document.querySelector('.page-head .lede')?.textContent || null,
      empty: document.querySelector('.table-wrap .empty')?.textContent || null,
      cards: document.querySelectorAll('.history-card').length,
      bars: document.querySelectorAll('.history-card .watch-bar').length,
      btns: [...document.querySelectorAll('.history-card .btn')].map((e) => e.textContent),
      first: (document.querySelector('.history-card')?.innerText || '').replace(/\\n+/g, ' | '),
      facts: [...document.querySelectorAll('.facts .k')].map((e) => e.textContent),
      plazaTitle: document.querySelector('.plaza-title')?.textContent || null,
      statusTabs: [...document.querySelectorAll('.status-tab')].map((e) => e.textContent),
      activeTab: document.querySelector('.status-tab.active')?.textContent || null,
      movieCards: document.querySelectorAll('.movie-card').length,
      gridCols: getComputedStyle(document.querySelector('.movie-grid') || document.body).gridTemplateColumns,
      firstCard: (document.querySelector('.movie-card')?.innerText || '').replace(/\\n+/g, ' | '),
      cardBtns: [...document.querySelectorAll('.movie-card .card-actions .btn')].map((e) => e.textContent),
      ticket: document.querySelector('.add-request')?.innerText || null,
    };
  })()`;

  const clickTest = `(async () => {
    const card = [...document.querySelectorAll('.history-card')].find((c) => c.querySelector('.btn')?.textContent === '标记已看完');
    if (!card) return 'no watching card';
    const btn = card.querySelector('.btn');
    const before = btn.textContent;
    btn.click();
    await new Promise((r) => setTimeout(r, 900));
    const after = btn.textContent;
    const label = btn.textContent;
    const res = await fetch('/api/me/plays', { credentials: 'include' }).then((r) => r.json());
    const key = [...document.querySelectorAll('.history-card')].indexOf(card);
    const saved = res.items[key]?.status;
    // 再点一次，恢复原状态，不污染数据
    (card.querySelector('.btn') || btn).click();
    await new Promise((r) => setTimeout(r, 900));
    return JSON.stringify({ before, after, saved, restored: card.querySelector('.btn')?.textContent });
  })()`;

  await viewport(1440, 1000);
  for (const [name, path, wait] of [
    ["27-me", "/me", 2400],
    ["27-member-requests", "/requests", 2200],
    ["27-member-overview", "/overview", 2200],
    ["27-member-library", "/library", 2600],
  ]) {
    await send("Page.navigate", { url: BASE + path });
    await sleep(wait);
    console.log(name + ":", JSON.stringify(await evaluate(measure)));
    if (path === "/me") console.log("mark toggle:", await evaluate(clickTest, true));
    await shot(name);
  }

  await viewport(390, 844, true);
  await send("Page.navigate", { url: BASE + "/me" });
  await sleep(2200);
  console.log("me mobile:", JSON.stringify(await evaluate(measure)));
  await shot("28-me-mobile");
  await send("Page.navigate", { url: BASE + "/requests" });
  await sleep(2200);
  console.log("requests mobile:", JSON.stringify(await evaluate(measure)));
  await shot("28-requests-mobile");

  ws.close();
} finally {
  chrome.kill();
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sid);
  db.close();
  console.log("preview session removed");
}
process.exit(0);
