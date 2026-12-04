import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9225;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-widths-prof";

const env = fs.readFileSync(".env", "utf8");
const pick = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });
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
await send("Page.navigate", { url: BASE + "/admin" });
await sleep(1800);

const info = await evaluate(`(() => {
  const g = (s, p) => { const e = document.querySelector(s); return e ? getComputedStyle(e)[p] : null; };
  return {
    overviewCols: g('.overview-grid', 'gridTemplateColumns'),
    pendingRows: document.querySelectorAll('.pending-row').length,
    sideW: Math.round(document.querySelector('.side').getBoundingClientRect().width),
    innerW: Math.round(document.querySelector('.content-inner').getBoundingClientRect().width),
    docW: document.documentElement.scrollWidth,
    h1: document.querySelector('.page-head h1')?.textContent,
  };
})()`);
console.log("overview:", JSON.stringify(info));
await shot("14-overview-224");

for (const w of [200, 248]) {
  await evaluate(`document.documentElement.style.setProperty('--side-w', '${w}px')`);
  await sleep(400);
  await shot(`15-side-${w}`);
}

await evaluate(`document.documentElement.style.removeProperty('--side-w')`);
await send("Page.navigate", { url: BASE + "/overview" });
await sleep(1600);
await shot("16-member-overview-224");
const member = await evaluate(`document.querySelectorAll('.nav-item').length + '/' + Math.round(document.querySelector('.side').getBoundingClientRect().width)`);
console.log("member nav/side:", member);

ws.close();
chrome.kill();
process.exit(0);
