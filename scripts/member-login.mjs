import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9231;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-member-prof";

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
const viewport = (width, height, mobile = false) =>
  send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

await send("Page.enable");
await send("Runtime.enable");
await viewport(1440, 1000);
await send("Page.navigate", { url: BASE + "/login" });
await sleep(1000);
await shot("25-login");

await evaluate(
  `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(pick("ADMIN_USER"))},password:${JSON.stringify(pick("ADMIN_PASSWORD"))}})}).then(r=>r.text())`,
  true,
);

const measure = `(() => {
  const b = document.querySelector('.split-copy')?.getBoundingClientRect();
  const f = document.querySelector('.split-form')?.getBoundingClientRect();
  const wrap = document.querySelector('.table-wrap');
  return {
    docOverflow: document.documentElement.scrollWidth > window.innerWidth,
    docW: document.documentElement.scrollWidth,
    split: b && f ? [Math.round(b.width), Math.round(f.width)] : null,
    rows: document.querySelectorAll('tbody tr').length,
    wrapOverflow: wrap ? wrap.scrollWidth > wrap.clientWidth + 1 : null,
    lede: document.querySelector('.page-head .lede')?.textContent,
    empty: document.querySelector('.table-wrap .empty')?.textContent || null,
  };
})()`;

for (const [name, path] of [["me", "/me"], ["member-requests", "/requests"], ["overview", "/overview"]]) {
  await send("Page.navigate", { url: BASE + path });
  await sleep(2200);
  console.log(name + ":", JSON.stringify(await evaluate(measure)));
  await shot(`25-${name}`);
}

await viewport(390, 844, true);
await send("Page.navigate", { url: BASE + "/login" });
await sleep(900);
console.log("login mobile:", JSON.stringify(await evaluate(measure)));
await shot("26-login-mobile");
await send("Page.navigate", { url: BASE + "/me" });
await sleep(2000);
console.log("me mobile:", JSON.stringify(await evaluate(measure)));
await shot("26-me-mobile");

ws.close();
chrome.kill();
process.exit(0);
