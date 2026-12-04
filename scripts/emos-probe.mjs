// 探测参考站 emya.wwzb.de 的布局与样式
import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9243;
const BASE = "https://emya.wwzb.de";
const OUT = "tmp/emos";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--window-size=1440,900",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/chrome-emos-probe`,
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
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return r.result?.value;
};

await send("Page.navigate", { url: BASE + "/dashboard" });
await sleep(6000);
console.log("path:", await evaluate("location.pathname"));
console.log("htmlDataset:", JSON.stringify(await evaluate("JSON.stringify({...document.documentElement.dataset, class: document.documentElement.className})")));

const structure = await evaluate(`(() => {
  const pick = (el, depth) => {
    if (depth > 5 || !el) return null;
    return {
      tag: el.tagName.toLowerCase(),
      cls: (el.className && String(el.className).slice(0, 160)) || "",
      kids: depth < 5 ? [...el.children].slice(0, 12).map((k) => pick(k, depth + 1)) : [],
    };
  };
  return pick(document.body.firstElementChild, 0);
})()`);
fs.writeFileSync(OUT + "/structure.json", JSON.stringify(structure, null, 1));

const styles = await evaluate(`(() => {
  const cs = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x),
      bg: s.backgroundColor, color: s.color, border: s.border, radius: s.borderRadius,
      padding: s.padding, fontSize: s.fontSize, fontWeight: s.fontWeight, fontFamily: s.fontFamily.slice(0, 80),
      boxShadow: s.boxShadow.slice(0, 120), display: s.display, gap: s.gap };
  };
  return {
    sidebar: cs("aside") || cs('[class*="sidebar"]'),
    navItem: cs("aside nav a") || cs("aside nav button"),
    navActive: (() => { const a = [...document.querySelectorAll("aside a, aside button")].find((e) => /bg-|border/.test(String(e.className))); return a ? { cls: String(a.className).slice(0, 200) } : null; })(),
    topbar: cs("header"),
    main: cs("main"),
    page: cs("main > div"),
    card: cs('[class*="card"], [class*="rounded-xl"], [class*="rounded-2xl"]'),
    h1: cs("h1") || cs("h2"),
    btn: (() => { const b = [...document.querySelectorAll("button")].find((e) => e.getBoundingClientRect().width > 80 && e.getBoundingClientRect().width < 300); return b ? { cls: String(b.className).slice(0, 200) } : null; })(),
    fonts: [...new Set([...document.querySelectorAll("h1,h2,p,span,div,button")].slice(0, 300).map((e) => getComputedStyle(e).fontFamily.split(",")[0]))].slice(0, 8),
  };
})()`);
fs.writeFileSync(OUT + "/styles.json", JSON.stringify(styles, null, 1));
console.log(JSON.stringify(styles, null, 1).slice(0, 2200));

const shot = async (name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
  console.log("shot", name);
};
await shot("dash-1440");

await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(1200);
await shot("dash-390");

ws.close();
chrome.kill();
process.exit(0);
