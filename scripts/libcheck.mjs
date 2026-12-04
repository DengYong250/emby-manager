import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9227;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-lib-prof";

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
await sleep(900);
await evaluate(
  `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(pick("ADMIN_USER"))},password:${JSON.stringify(pick("ADMIN_PASSWORD"))}})}).then(r=>r.text())`,
  true,
);
await send("Page.navigate", { url: BASE + "/admin/library" });
await sleep(2200);

const measure = `(() => { const grid = document.querySelector('.poster-grid'); return {
  cards: document.querySelectorAll('.poster-grid .pick').length,
  cols: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
  status: document.querySelector('.lib-status')?.innerText.replace(/\\s+/g, ' ').trim(),
  empty: !!document.querySelector('.empty'),
  more: !!document.querySelector('.load-more button'),
  overflow: document.documentElement.scrollWidth > window.innerWidth,
  firstTitle: document.querySelector('.pick-title')?.textContent,
  rate: document.querySelectorAll('.pick-rate').length,
} })()`;
console.log("initial:", JSON.stringify(await evaluate(measure)));
await shot("18-library");

const clicked = await evaluate(`(() => { const b = document.querySelector('.load-more button'); if (!b) return false; b.click(); return true })()`);
await sleep(2500);
console.log("afterMore:", JSON.stringify(await evaluate(measure)), "clicked:", clicked);
await shot("19-library-more");

// 搜索
await evaluate(`(() => { const i = document.querySelector('.lib-tools .filter-input'); i.focus(); return true })()`);
await send("Input.insertText", { text: "封神" });
await sleep(2200);
console.log("search:", JSON.stringify(await evaluate(measure)));
await shot("20-library-search");

await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await evaluate(`(() => { const i = document.querySelector('.lib-tools .filter-input'); i.value=''; i.dispatchEvent(new Event('input', { bubbles: true })); return true })()`);
await send("Page.navigate", { url: BASE + "/admin/library" });
await sleep(2200);
console.log("mobile:", JSON.stringify(await evaluate(measure)));
await shot("21-library-mobile");

ws.close();
chrome.kill();
process.exit(0);
