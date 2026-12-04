import fs from "node:fs";
import { spawn } from "node:child_process";
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9243;
const BASE = "http://127.0.0.1:3210";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-finder-prof2";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(CHROME, ["--headless=new","--disable-gpu","--disable-breakpad","--no-first-run","--no-sandbox","--hide-scrollbars",`--remote-debugging-port=${PORT}`,"--remote-allow-origins=*",`--user-data-dir=${USER_DIR}`,"about:blank"], { stdio: "ignore" });
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch {} await sleep(250); }
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws")); });
  let seq = 0; const pending = new Map();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression, awaitPromise = false) => { const r = await send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result?.value; };
  const shot = async (name) => { const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false }); fs.writeFileSync(`shots/${name}.png`, Buffer.from(r.data, "base64")); console.log("shot:", name); };
  await send("Page.enable"); await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 3, mobile: false });
  await send("Page.navigate", { url: BASE + "/admin.html" });
  await sleep(1200);
  const res = await evaluate(`fetch('/api/admin/login',{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify({password:'123456'})}).then(async r=>r.status+':'+(await r.text()).slice(0,120))`);
  console.log("login:", res);
  const s = await evaluate(`fetch('/api/admin/session',{credentials:'include'}).then(r=>r.text())`);
  console.log("session:", s);
  await send("Page.navigate", { url: BASE + "/admin.html" });
  await sleep(2500);
  await shot("finder-admin");
  console.log("rows:", await evaluate("document.querySelectorAll('tbody tr').length"));
  await evaluate("document.querySelector('.table-action .btn')?.click()");
  await sleep(1500);
  await shot("finder-admin-detail");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url: BASE + "/admin.html" });
  await sleep(2500);
  await shot("finder-admin-mobile");
} finally { chrome.kill(); }
