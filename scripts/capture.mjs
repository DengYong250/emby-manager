import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9223;
const BASE = "http://127.0.0.1:8989";
const USER_DIR = "C:/Users/Administrator/AppData/Local/Temp/chrome-cdp-prof";
const OUT = "shots";

const env = fs.readFileSync(".env", "utf8");
const pick = (k) => {
  const m = env.match(new RegExp("^" + k + "=(.*)$", "m"));
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : "";
};
const user = pick("ADMIN_USER");
const pass = pick("ADMIN_PASSWORD");
if (!user || !pass) throw new Error("missing admin creds in .env");

fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(USER_DIR, { recursive: true, force: true });

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--disable-breakpad",
    "--no-first-run",
    "--no-sandbox",
    "--hide-scrollbars",
    `--remote-debugging-port=${PORT}`,
    "--remote-allow-origins=*",
    `--user-data-dir=${USER_DIR}`,
    "about:blank",
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDevtools() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return r.json();
    } catch {}
    await sleep(250);
  }
  throw new Error("devtools never came up");
}

const ver = await waitDevtools();
console.log("browser:", ver.Browser);

const target = await (
  await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent("about:blank")}`, { method: "PUT" })
).json();

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error("ws error"));
});

let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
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
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + (r.result?.description ?? ""));
  return r.result?.value;
};

const shot = async (name) => {
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.data, "base64"));
  console.log("shot:", name);
};

const viewport = (width, height, mobile) =>
  send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });

await send("Page.enable");
await send("Runtime.enable");

await viewport(1440, 1000, false);
await send("Page.navigate", { url: BASE + "/login" });
await sleep(1200);
await shot("01-login-desktop");

const login = await evaluate(
  `fetch('/api/login',{method:'POST',headers:{'content-type':'application/json'},credentials:'include',body:JSON.stringify({username:${JSON.stringify(
    user,
  )},password:${JSON.stringify(pass)}})}).then(r=>r.text())`,
  true,
);
console.log("login:", login.slice(0, 120));

const measure = async (label) => {
  const m = await evaluate(`(() => {
    const side = document.querySelector('.side');
    const bar = document.querySelector('.topbar');
    const inner = document.querySelector('.content-inner');
    const cs = side && getComputedStyle(side);
    return {
      path: location.pathname,
      sideW: side ? Math.round(side.getBoundingClientRect().width) : null,
      sidePos: cs ? cs.position : null,
      bg: cs ? cs.backgroundColor : null,
      barH: bar ? Math.round(bar.getBoundingClientRect().height) : null,
      innerW: inner ? Math.round(inner.getBoundingClientRect().width) : null,
      docW: document.documentElement.scrollWidth,
      winW: innerWidth,
      navItems: document.querySelectorAll('.nav-item').length,
      statV: (() => { const v = document.querySelector('.stat-v'); return v ? Math.round(parseFloat(getComputedStyle(v).fontSize)) : null; })(),
      h1: (document.querySelector('.page-head h1') || {}).textContent || null,
    };
  })()`);
  console.log(label, JSON.stringify(m));
  return m;
};

const pages = [
  ["/admin", "02-admin-dashboard"],
  ["/admin/library", "03-admin-library"],
  ["/admin/plays", "04-admin-plays"],
  ["/admin/requests", "05-admin-requests"],
  ["/admin/invites", "06-admin-invites"],
  ["/admin/users", "07-admin-users"],
  ["/admin/settings", "08-admin-settings"],
  ["/overview", "09-member-overview"],
  ["/me", "10-member-me"],
];

for (const [path, name] of pages) {
  await send("Page.navigate", { url: BASE + path });
  await sleep(1600);
  await measure(path);
  await shot(name);
}

await viewport(390, 844, true);
await send("Page.navigate", { url: BASE + "/login" });
await sleep(1000);
await shot("11-login-mobile");
await send("Page.navigate", { url: BASE + "/admin" });
await sleep(1600);
await shot("12-mobile-closed");
await evaluate(`document.querySelector('.nav-toggle')?.click()`, false);
await sleep(500);
await shot("13-mobile-open");
const mobile = await measure("mobile");
const overflow = await evaluate(`document.documentElement.scrollWidth - innerWidth`);
console.log("mobile overflow px:", mobile.docW, "-", mobile.winW, "=", overflow);
await evaluate(`document.querySelector('.nav-scrim')?.click()`, false);

ws.close();
chrome.kill();
console.log("done");
process.exit(0);
