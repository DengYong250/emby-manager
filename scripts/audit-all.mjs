import fs from "node:fs";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9247;
const BASE = "http://127.0.0.1:8989";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-audit-prof";

const env = fs.readFileSync(".env", "utf8");
const pick = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const db = new DatabaseSync("apps/server/data/panel.db");
const who = db.prepare(
  `SELECT id, name FROM panel_users WHERE emby_user_id IS NOT NULL ORDER BY id LIMIT 1`,
).get();
const sid = randomBytes(32).toString("hex");
db.prepare("INSERT INTO sessions (id, user_id, role, expires_at, ip, ua) VALUES (?, ?, 'member', ?, '127.0.0.1', 'audit')").run(
  sid, who.id, new Date(Date.now() + 3600_000).toISOString(),
);

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--disable-breakpad", "--no-first-run", "--no-sandbox",
  "--hide-scrollbars", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*",
  `--user-data-dir=${USER_DIR}`, "about:blank",
], { stdio: "ignore" });

try {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
    await sleep(250);
  }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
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
  const viewport = (width, height, mobile = false) =>
    send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");

  const probe = `(() => {
    const vw = window.innerWidth;
    const clipped = (el) => {
      let p = el.parentElement;
      while (p && p !== document.body) {
        const ox = getComputedStyle(p).overflowX;
        if (ox !== 'visible') return true;
        p = p.parentElement;
      }
      return false;
    };
    const over = [...document.querySelectorAll('body *')]
      .filter((el) => !el.closest('.side, .nav-scrim') && !clipped(el))
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0 && (r.right > vw + 1 || r.left < -1))
      .map((r) => Math.round(r.right))
      .slice(0, 4);
    const band = document.querySelector('.stat-band');
    const card = document.querySelector('.table-wrap tbody tr');
    const side = document.querySelector('.side');
    return {
      w: vw,
      docW: document.documentElement.scrollWidth,
      docOverflow: document.documentElement.scrollWidth > vw,
      overflowing: over,
      bandCols: band ? getComputedStyle(band).gridTemplateColumns.split(' ').length : null,
      cardMode: card ? getComputedStyle(card).display === 'block' : null,
      sideW: side ? Math.round(side.getBoundingClientRect().width) : null,
      sideX: side ? Math.round(side.getBoundingClientRect().x) : null,
      toggle: !!document.querySelector('.nav-toggle') && getComputedStyle(document.querySelector('.nav-toggle')).display !== 'none',
      contentPad: getComputedStyle(document.querySelector('.content') || document.body).padding,
      h1: document.querySelector('h1')?.textContent?.slice(0, 40) || null,
    };
  })()`;

  async function login(user, pass) {
    await send("Page.navigate", { url: BASE + "/login" });
    await sleep(700);
    await evaluate(
      `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(user)},password:${JSON.stringify(pass)}})}).then(r=>r.status)`,
      true,
    );
    await send("Network.clearBrowserCookies");
  }

  async function useCookie(value) {
    await send("Network.setCookie", { name: "ep_session", value, domain: "127.0.0.1", path: "/", httpOnly: true });
  }

  const rows = [];
  async function run(label, path, cookie) {
    await useCookie(cookie);
    await send("Page.navigate", { url: BASE + path });
    await sleep(2300);
    const m = await evaluate(probe);
    rows.push({ page: label, ...m, path });
  }

  // 取管理员会话 cookie
  await send("Page.navigate", { url: BASE + "/login" });
  await sleep(700);
  const adminCookie = await evaluate(
    `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(pick("ADMIN_USER"))},password:${JSON.stringify(pick("ADMIN_PASSWORD"))}})}).then(async()=>{const s=await fetch('/api/me');return document.cookie})`,
    true,
  );
  // cookie 是 httpOnly，document.cookie 拿不到；直接用 Network.getAllCookies
  const cookies = await send("Network.getAllCookies");
  const adminSid = cookies.cookies.find((c) => c.name === "ep_session")?.value;
  if (!adminSid) throw new Error("no admin cookie");

  const adminPages = [
    ["概览", "/admin"], ["片库", "/admin/library"], ["播放记录", "/admin/plays"],
    ["求片管理", "/admin/requests"], ["邀请码", "/admin/invites"], ["用户", "/admin/users"], ["设置", "/admin/settings"],
  ];
  const memberPages = [
    ["成员概览", "/overview"], ["成员片库", "/library"], ["观影账本", "/me"], ["成员求片", "/requests"],
  ];
  const publicPages = [["登录", "/login"], ["加入", "/join"]];

  for (const [w, h, tag, mob] of [[1440, 1000, "desktop", false], [1024, 900, "tablet", false], [390, 844, "mobile", true]]) {
    await viewport(w, h, mob);
    for (const [label, path] of adminPages) await run(`${label}@${tag}`, path, adminSid);
    for (const [label, path] of memberPages) await run(`${label}@${tag}`, path, sid);
    for (const [label, path] of publicPages) {
      await send("Network.clearBrowserCookies");
      await send("Page.navigate", { url: BASE + path });
      await sleep(1500);
      const m = await evaluate(probe);
      rows.push({ page: `${label}@${tag}`, ...m });
    }
  }

  // 移动端抽屉开合
  await viewport(390, 844, true);
  await useCookie(adminSid);
  await send("Page.navigate", { url: BASE + "/admin" });
  await sleep(2000);
  const drawer = await evaluate(`(async () => {
    const side = document.querySelector('.side');
    document.querySelector('.nav-toggle')?.click();
    await new Promise((r) => setTimeout(r, 420));
    const scrim = document.querySelector('.nav-scrim');
    const open = {
      x: Math.round(side.getBoundingClientRect().x),
      scrim: scrim ? getComputedStyle(scrim).display !== 'none' : null,
      bodyOverflow: getComputedStyle(document.body).overflow,
    };
    scrim?.click();
    await new Promise((r) => setTimeout(r, 420));
    const closed = { x: Math.round(side.getBoundingClientRect().x), bodyOverflow: getComputedStyle(document.body).overflow };
    return { open, closed };
  })()`, true);
  console.log("\ndrawer:", JSON.stringify(drawer));

  const bad = rows.filter((r) => r.docOverflow || (r.overflowing && r.overflowing.length > 0));
  for (const r of rows) {
    const flag = r.docOverflow || (r.overflowing && r.overflowing.length) ? "!!" : "ok";
    console.log(
      `${flag} ${r.page.padEnd(22)} docW=${String(r.docW).padEnd(5)} band=${String(r.bandCols).padEnd(4)} side=${String(r.sideW).padEnd(4)} x=${String(r.sideX).padEnd(5)} card=${String(r.cardMode).padEnd(5)} pad=${r.contentPad} over=[${(r.overflowing || []).join(",")}]`,
    );
  }
  console.log("\nissues:", bad.length);
  console.log("member preview:", who.name);

  ws.close();
} finally {
  chrome.kill();
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sid);
  db.close();
}
process.exit(0);
