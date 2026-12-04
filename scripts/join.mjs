import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9241;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-join-prof";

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


await send('Page.enable'); await send('Runtime.enable'); await viewport(1440,1000);
const measure = `(() => ({ docOverflow: document.documentElement.scrollWidth > window.innerWidth, split: (() => { const b=document.querySelector('.split-copy')?.getBoundingClientRect(); const f=document.querySelector('.split-form')?.getBoundingClientRect(); return b&&f?[Math.round(b.width),Math.round(f.width)]:null })(), h1: document.querySelector('h1')?.textContent }))()`;
for (const [n,p] of [['29-join','/join']]) { await send('Page.navigate',{url:BASE+p}); await sleep(900); console.log(n, JSON.stringify(await evaluate(measure))); await shot(n); }
await viewport(390,844,true); await send('Page.navigate',{url:BASE+'/join'}); await sleep(900); console.log('join mobile', JSON.stringify(await evaluate(measure))); await shot('29-join-mobile');
ws.close(); chrome.kill(); process.exit(0);
