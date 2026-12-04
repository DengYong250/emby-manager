import fs from "node:fs";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9241;
const BASE = process.env.BASE || "http://127.0.0.1:8989";
const PFX = process.env.PFX || "";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-plaza-prof";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const env = fs.readFileSync(".env", "utf8");
const pick = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};

const db = new DatabaseSync(process.env.DB || "apps/server/data/panel.db");
const who = db.prepare("SELECT id, name FROM panel_users WHERE emby_user_id IS NOT NULL ORDER BY id LIMIT 1").get();
const sid = randomBytes(32).toString("hex");
db.prepare("INSERT INTO sessions (id, user_id, role, expires_at, ip, ua) VALUES (?, ?, 'member', ?, '127.0.0.1', 'preview')").run(
  sid,
  who.id,
  new Date(Date.now() + 3600_000).toISOString(),
);
console.log("member:", who.name);

const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--disable-breakpad", "--no-first-run", "--no-sandbox",
  "--hide-scrollbars", `--remote-debugging-port=${PORT}`, "--remote-allow-origins=*",
  `--user-data-dir=${USER_DIR}`, "about:blank",
], { stdio: "ignore" });

let ws;
try {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {}
    await sleep(250);
  }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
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
    fs.writeFileSync(`${OUT}/${PFX}${name}.png`, Buffer.from(r.data, "base64"));
    console.log("shot:", name);
  };
  const viewport = (width, height, mobile = false) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Network.setCookie", { name: "ep_session", value: sid, domain: "127.0.0.1", path: "/", httpOnly: true });
  await viewport(1440, 1000);

  const theme = (mode) => evaluate(`localStorage.setItem('panel_theme','${mode}')`);
  const go = async (path, name, wait = 1500) => {
    await send("Page.navigate", { url: BASE + path });
    await sleep(wait);
    await shot(name);
    const info = await evaluate(`({ path: location.pathname, dark: document.documentElement.classList.contains('dark'), cards: document.querySelectorAll('.movie-card').length, overflow: document.documentElement.scrollWidth - window.innerWidth })`);
    console.log(name, JSON.stringify(info));
  };

  // member session pages
  await send("Page.navigate", { url: BASE + "/overview" });
  await sleep(900);
  await theme("light");
  await go("/requests", "member-light");
  await evaluate("document.querySelector('.title-button')?.click()");
  await sleep(900);
  await shot("member-detail-light");
  await evaluate("document.querySelector('.plaza-dialog .icon-btn')?.click()");
  await sleep(300);

  await theme("dark");
  await go("/requests", "member-dark");
  await evaluate("document.querySelector('.title-button')?.click()");
  await sleep(900);
  await shot("member-detail-dark");
  await evaluate("document.querySelector('.plaza-dialog .icon-btn')?.click()");
  await sleep(300);
  await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true}))");
  await sleep(900);
  await shot("add-dark");
  await evaluate("document.querySelector('.plaza-dialog .icon-btn')?.click()");
  await theme("light");

  await viewport(390, 844, true);
  await go("/requests", "member-mobile-light");
  await theme("dark");
  await go("/requests", "member-mobile-dark");
  await theme("light");

  // admin pages
  const login = await evaluate(
    `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(pick("ADMIN_USER"))},password:${JSON.stringify(pick("ADMIN_PASSWORD"))}})}).then(r=>r.text())`,
    true,
  );
  console.log("admin login:", login.slice(0, 80));
  await viewport(1440, 1000);
  await go("/admin/requests", "admin-light");
  await evaluate("document.querySelector('.progress-btn')?.click()");
  await sleep(900);
  await shot("admin-detail-light");
  await evaluate("document.querySelector('.plaza-dialog .icon-btn')?.click()");
  await theme("dark");
  await go("/admin/requests", "admin-dark");
  await viewport(390, 844, true);
  await go("/admin/requests", "admin-mobile-dark");
  await theme("light");
} catch (e) {
  console.error("FAILED", e && e.stack ? e.stack : e);
} finally {
  try { ws?.close(); } catch {}
  chrome.kill();
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sid);
  db.close();
  console.log("done");
  process.exit(0);
}
