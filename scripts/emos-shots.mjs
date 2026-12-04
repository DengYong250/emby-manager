// EMOS 风格改版后的全站截图：浅色 + 深色，桌面与移动
import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9245;
const BASE = "http://127.0.0.1:8989";
const OUT = "shots/emos";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const dotenv = fs.readFileSync(".env", "utf8");
const env = Object.fromEntries(
  dotenv.split(/\r?\n/).filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
);
const USER = env.ADMIN_USER || "admin";
const PASS = env.ADMIN_PASSWORD || "";

const chrome = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/chrome-emos-shots`,
  "about:blank",
], { stdio: "ignore" });

let targets;
for (let i = 0; i < 40; i++) {
  await sleep(250);
  try {
    targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    if (targets.some((t) => t.type === "page")) break;
  } catch {}
}
const target = targets.find((t) => t.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0;
const pending = new Map();
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, { resolve, reject });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

await send("Page.enable");
await send("Runtime.enable");

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
};

const viewport = (w, h, mobile = false) =>
  send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });

const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
  console.log("shot", name);
};

const login = async () => {
  await send("Page.navigate", { url: BASE + "/login" });
  await sleep(1600);
  await evaluate(`(async () => {
    const i = document.querySelector('#user'); const p = document.querySelector('#pwd');
    const set = (el, v) => {
      const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set(i, ${JSON.stringify(USER)}); set(p, ${JSON.stringify(PASS)});
    document.querySelector('form button[type=submit]').click();
    await new Promise((r) => setTimeout(r, 1400));
    return location.pathname;
  })()`);
};

await viewport(1440, 960);
await login();

const pages = [
  ["overview", "/admin", 2400],
  ["library", "/admin/library", 2600],
  ["plays", "/admin/plays", 2000],
  ["requests", "/admin/requests", 2000],
  ["invites", "/admin/invites", 1800],
  ["users", "/admin/users", 1800],
  ["settings", "/admin/settings", 1800],
];

for (const theme of ["light", "dark"]) {
  await evaluate(`localStorage.setItem('panel_theme', '${theme}'); document.documentElement.classList.toggle('dark', ${theme === "dark"});`);
  for (const [name, path, wait] of pages) {
    await send("Page.navigate", { url: BASE + path });
    await sleep(wait);
    if (name === "invites") {
      const m = await evaluate(`(() => ({
        rows: document.querySelectorAll('tbody tr').length,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        first: (document.querySelector('tbody tr')?.innerText || '').replace(/\\n+/g, ' | '),
      }))()`);
      console.log("admin invites " + theme + ":", JSON.stringify(m));
    }
    if (name === "users") {
      const m = await evaluate(`(() => ({
        cards: document.querySelectorAll('.member-card').length,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        tabs: [...document.querySelectorAll('.status-tab')].map((e) => e.textContent),
        first: (document.querySelector('.member-card')?.innerText || '').replace(/\\n+/g, ' | '),
      }))()`);
      console.log("admin users " + theme + ":", JSON.stringify(m));
    }
    if (name === "requests") {
      const m = await evaluate(`(() => ({
        cards: document.querySelectorAll('.movie-card').length,
        docOverflow: document.documentElement.scrollWidth > window.innerWidth,
        tabs: [...document.querySelectorAll('.status-tab')].map((e) => e.textContent),
        active: document.querySelector('.status-tab.active')?.textContent || null,
        first: (document.querySelector('.movie-card')?.innerText || '').replace(/\\n+/g, ' | '),
      }))()`);
      console.log("admin requests " + theme + ":", JSON.stringify(m));
    }
    await shot(`${name}-${theme}`);
  }
  if (theme === "light") {
    await send("Page.navigate", { url: BASE + "/login" });
    await sleep(1400);
    await shot("login-light");
  } else {
    await viewport(390, 844, true);
    await send("Page.navigate", { url: BASE + "/admin" });
    await sleep(2200);
    await shot("overview-dark-mobile");
    await viewport(1440, 960);
  }
}

// 登录页深色
await send("Page.navigate", { url: BASE + "/logout" });
await sleep(600);
await viewport(1440, 960);
await send("Page.navigate", { url: BASE + "/login" });
await sleep(1500);
await shot("login-dark");

ws.close();
chrome.kill();
process.exit(0);
