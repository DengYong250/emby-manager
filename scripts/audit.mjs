import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9224;
const BASE = "http://127.0.0.1:8989";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-audit-prof";

const env = fs.readFileSync(".env", "utf8");
const pick = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(
  CHROME,
  [
    "--headless=new", "--disable-gpu", "--disable-breakpad", "--no-first-run", "--no-sandbox",
    "--hide-scrollbars", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*",
    `--user-data-dir=${USER_DIR}`, "about:blank",
  ],
  { stdio: "ignore" },
);

for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break;
  } catch {}
  await sleep(250);
}

const target = await (
  await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })
).json();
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
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression, awaitPromise = false) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text);
  return r.result?.value;
};

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: BASE + "/login" });
await sleep(1000);
await evaluate(
  `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(
    pick("ADMIN_USER"),
  )},password:${JSON.stringify(pick("ADMIN_PASSWORD"))}})}).then(r=>r.text())`,
  true,
);

const AUDIT = `(() => {
  const out = { path: location.pathname, docOverflow: document.documentElement.scrollWidth - innerWidth, issues: [], metrics: {} };
  const overlow = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!(el instanceof HTMLElement)) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0 && cs.overflowX === 'visible') {
      overlow.push(el.tagName.toLowerCase() + '.' + (el.className && typeof el.className === 'string' ? el.className.split(' ').slice(0, 2).join('.') : '') + ' ' + el.scrollWidth + '>' + el.clientWidth);
    }
  }
  out.issues = overlow.slice(0, 8);
  const g = (sel, prop) => { const e = document.querySelector(sel); return e ? getComputedStyle(e)[prop] : null; };
  const box = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), t: Math.round(r.top), b: Math.round(r.bottom), l: Math.round(r.left) }; };
  out.metrics = {
    statCols: g('.stat-band', 'gridTemplateColumns'),
    sideBrand: box('.side-brand'),
    sideFoot: box('.side-foot'),
    firstStat: box('.stat'),
    tableWrap: box('.table-wrap'),
    section: box('.section'),
    posterGrid: g('.poster-grid', 'gridTemplateColumns'),
    pageHeadH1: box('.page-head h1'),
    navActive: box('.nav-item.active'),
    chipRow: box('.chip-row'),
  };
  return out;
})()`;

const pages = ["/admin", "/admin/library", "/admin/plays", "/admin/requests", "/admin/invites", "/admin/users", "/admin/settings", "/overview"];
for (const path of pages) {
  await send("Page.navigate", { url: BASE + path });
  await sleep(1500);
  const r = await evaluate(AUDIT);
  console.log(JSON.stringify(r));
}

// login split layout
await send("Page.navigate", { url: BASE + "/login" });
await sleep(900);
const split = await evaluate(`(() => {
  const box = (s) => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), l: Math.round(r.left), t: Math.round(r.top) }; };
  return { split: box('.split'), copy: box('.split-copy'), form: box('.split-form'), formCol: box('.form-col'), brand: box('.split-brand'), h1: (document.querySelector('.split-hero h1')||{}).textContent };
})()`);
console.log("login:", JSON.stringify(split));

// mobile drawer
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send("Page.navigate", { url: BASE + "/admin" });
await sleep(1500);
const closed = await evaluate(`(() => { const s = document.querySelector('.side'); const r = s.getBoundingClientRect(); return { x: Math.round(r.x), w: Math.round(r.width), toggleVisible: getComputedStyle(document.querySelector('.nav-toggle')).display }; })()`);
await evaluate(`document.querySelector('.nav-toggle').click()`);
await sleep(600);
const open = await evaluate(`(() => { const s = document.querySelector('.side'); const r = s.getBoundingClientRect(); const scrim = document.querySelector('.nav-scrim'); return { x: Math.round(r.x), scrim: !!scrim, bodyLock: document.body.style.overflow, focusable: document.activeElement?.className }; })()`);
const mobileAudit = await evaluate(AUDIT);
console.log("mobile closed:", JSON.stringify(closed));
console.log("mobile open:", JSON.stringify(open));
console.log("mobile audit:", JSON.stringify(mobileAudit));

ws.close();
chrome.kill();
process.exit(0);
