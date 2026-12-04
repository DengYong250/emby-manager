// 生成三张视觉方向板：白幕排片 / 暗房放映 / 工具台
import fs from "node:fs";
import { spawn } from "node:child_process";

const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9241;
const OUT = "tmp/styleboards";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

const base = `
*{box-sizing:border-box;margin:0;padding:0}
html,body{width:1180px;height:760px;overflow:hidden}
body{font-family:"Inter","PingFang SC","Microsoft YaHei UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.app{display:grid;grid-template-columns:210px 1fr;height:760px}
aside{display:flex;flex-direction:column;padding:22px 14px 16px}
.brand{display:flex;align-items:center;gap:10px;padding:0 8px 26px;font-weight:700;font-size:15px;letter-spacing:.01em}
.mark{width:30px;height:30px;border-radius:8px;display:grid;place-items:center;font-size:11px;font-weight:700;letter-spacing:.04em}
nav{display:flex;flex-direction:column;gap:2px}
nav a{display:flex;align-items:center;gap:10px;height:36px;padding:0 10px;border-radius:8px;font-size:13.5px;text-decoration:none}
nav a.on{font-weight:600}
nav a svg{width:16px;height:16px;flex:none}
.foot{margin-top:auto;font-size:11.5px;padding:0 10px;display:flex;align-items:center;gap:6px}
.dot{width:6px;height:6px;border-radius:50%}
.main{display:flex;flex-direction:column;padding:0 34px 30px;overflow:hidden}
header{height:58px;display:flex;align-items:center;justify-content:space-between;font-size:12.5px}
header .right{display:flex;gap:8px;align-items:center}
.hero{margin-top:8px;border-radius:14px;display:grid;grid-template-columns:150px 1fr;gap:26px;padding:24px;align-items:center}
.poster{width:150px;height:210px;border-radius:10px;display:grid;place-items:end center;padding:12px;font-size:10px;letter-spacing:.18em;color:rgba(255,255,255,.75)}
.hero h1{font-size:38px;font-weight:700;letter-spacing:-.01em;line-height:1.12;margin:8px 0 10px}
.hero p{font-size:13px;margin-bottom:18px}
.hero .kicker{font-size:12px;font-weight:600}
.btn{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 18px;border-radius:9px;border:0;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);margin-top:24px}
.kpi{padding:4px 24px 4px 0}
.kpi .n{font-size:36px;font-weight:700;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.1}
.kpi .l{font-size:12px;margin-top:6px}
.kpi .s{font-size:11.5px;margin-top:2px}
.row2{display:grid;grid-template-columns:1.4fr 1fr;gap:26px;margin-top:28px}
.list{display:flex;flex-direction:column}
.item{display:flex;align-items:center;gap:12px;padding:11px 0;font-size:13px}
.item .t{font-weight:600}
.item .m{font-size:11.5px;margin-left:auto}
.item .tag{font-size:11px;padding:2px 8px;border-radius:99px}
h3{font-size:12px;font-weight:600;margin-bottom:6px}
.facts{display:grid;grid-template-columns:1fr 1fr;gap:6px 18px;font-size:12.5px}
.facts div span{display:block;font-size:11px;margin-bottom:2px}
`;

const icons = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
const lib = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="3" y="3" width="7" height="18" rx="1.5"/><rect x="14" y="3" width="7" height="18" rx="1.5"/></svg>`;
const play = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 5l11 7-11 7z"/></svg>`;

const layout = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>${base}${body.css}</style></head>
<body><div class="app"><aside>
<div class="brand"><span class="mark">DY</span><span>放映室</span></div>
<nav>
<a class="on">${icons}<span>概览</span></a>
<a>${lib}<span>片库</span></a>
<a>${play}<span>播放记录</span></a>
<a>${icons}<span>求片</span></a>
<a>${icons}<span>邀请码</span></a>
<a>${icons}<span>成员</span></a>
<a>${icons}<span>设置</span></a>
</nav>
<div class="foot"><span class="dot"></span><span>Emby 在线 · dy</span></div>
</aside>
<div class="main">
<header><span>概览</span><span class="right"><span>快捷邀请</span><span>退出</span></span></header>
${body.main}
</div></div></body></html>`;

const heroMain = (posterText) => `<section class="hero">
<div class="poster" style="${posterText}">POSTER</div>
<div><div class="kicker">正在播放 · dy 的客厅电视</div>
<h1>沙丘：第二部</h1>
<p>2024 · 2 小时 46 分 · 第 37 分钟 · HEVC 4K 直通</p>
<button class="btn">继续播放</button></div></section>`;

const kpis = `<div class="kpis">
<div class="kpi"><div class="n">20</div><div class="l">会话</div><div class="s">3 个正在播放</div></div>
<div class="kpi"><div class="n">2906</div><div class="l">剧集</div><div class="s">76 部电影 · 126 部全库</div></div>
<div class="kpi"><div class="n">7</div><div class="l">成员</div><div class="s">本周新增 1 人</div></div>
<div class="kpi"><div class="n">1</div><div class="l">待处理</div><div class="s">阿凡达 · 3 天前</div></div>
</div>`;

const rows = `<div class="row2"><div><h3>待处理求片</h3><div class="list">
<div class="item"><span class="t">阿凡达</span><span class="m">muse · 3 天前</span><span class="tag">待处理</span></div>
<div class="item"><span class="t">沙丘：第二部</span><span class="m">dy · 5 天前</span><span class="tag">已入库</span></div>
<div class="item"><span class="t">奥本海默</span><span class="m">chen · 1 周前</span><span class="tag">已入库</span></div>
</div></div>
<div><h3>片库</h3><div class="facts">
<div><span>电影</span><b>76</b></div><div><span>剧集</span><b>50</b></div>
<div><span>集数</span><b>2906</b></div><div><span>文件夹</span><b>3</b></div>
</div></div></div>`;

const a = {
  css: `
body{background:#F5F5F4;color:#141517}
aside{background:#fff;border-right:1px solid #E6E6E3}
.mark{background:#17181A;color:#fff}
nav a{color:#5C5F63}nav a.on{background:#17181A;color:#fff}
.foot{color:#5C5F63}.dot{background:#2E8B57}
header{color:#5C5F63;border-bottom:1px solid #E6E6E3}
.hero{background:#17181A;color:#fff}
.poster{background:linear-gradient(150deg,#C4562E,#7A2E1B 55%,#2A1710)}
.kicker{color:#E9A13B}
.hero p{color:rgba(255,255,255,.62)}
.btn{background:#C8452C;color:#fff}
.kpis{border-top:1px solid #E6E6E3;border-bottom:1px solid #E6E6E3;padding:20px 0}
.kpi + .kpi{border-left:1px solid #E6E6E3}
.kpi .n{color:#141517}.kpi .l{color:#5C5F63}.kpi .s{color:#8A8C90}
.item{border-bottom:1px solid #EBEBE8}.item .m{color:#7C7F83}
.tag{background:#F1EDE9;color:#8A5A3B}.tag:last-child{background:#EDF2EE;color:#3C6B4F}
h3{color:#5C5F63}.facts span{color:#8A8C90}`,
  main: heroMain("background:linear-gradient(150deg,#C4562E,#7A2E1B 55%,#2A1710)") + kpis + rows,
};

const b = {
  css: `
body{background:#0B0E12;color:#ECE9E2}
aside{background:#0E1218;border-right:1px solid #1D242C}
.mark{background:#E3A24A;color:#0B0E12}
nav a{color:#8C9299}nav a.on{background:#171D24;color:#fff}
.foot{color:#8C9299}.dot{background:#E3A24A}
header{color:#8C9299;border-bottom:1px solid #1D242C}
.hero{background:#11161C;color:#fff}
.poster{background:linear-gradient(150deg,#3C5A6B,#1E2A33 60%,#0F1418)}
.kicker{color:#E3A24A}
.hero p{color:#9AA1A8}
.btn{background:#E3A24A;color:#12161B}
.kpis{border-top:1px solid #1D242C;border-bottom:1px solid #1D242C;padding:20px 0}
.kpi + .kpi{border-left:1px solid #1D242C}
.kpi .n{color:#F4F1EA}.kpi .l{color:#9AA1A8}.kpi .s{color:#6E757C}
.item{border-bottom:1px solid #1A2027}.item .m{color:#7E858C}
.tag{background:#2A2118;color:#E3A24A}.tag:last-child{background:#182420;color:#6FA88A}
h3{color:#9AA1A8}.facts span{color:#6E757C}`,
  main: heroMain("background:linear-gradient(150deg,#4A6B7C,#22303A 60%,#10161C)") + kpis + rows,
};

const c = {
  css: `
body{background:#F3F4F6;color:#0F1115}
aside{background:#fff;border-right:1px solid #E2E5EA}
.mark{background:#2B4FE0;color:#fff;border-radius:7px}
nav a{color:#5B6270;border-radius:7px}nav a.on{background:#EDF0FE;color:#2B4FE0}
.foot{color:#5B6270}.dot{background:#2B4FE0}
header{color:#5B6270;border-bottom:1px solid #E2E5EA}
.hero{background:#fff;color:#0F1115;border:1px solid #E2E5EA;border-radius:10px;grid-template-columns:1fr 130px}
.poster{order:2;width:130px;height:186px;background:linear-gradient(160deg,#C7D0F5,#4255B8 60%,#131A3D)}
.kicker{color:#2B4FE0}
.hero p{color:#5B6270}
.btn{background:#2B4FE0;color:#fff;border-radius:7px}
.kpis{border-top:1px solid #E2E5EA;border-bottom:1px solid #E2E5EA;padding:18px 0;margin-top:22px}
.kpi + .kpi{border-left:1px solid #E2E5EA}
.kpi .n{color:#0F1115}.kpi .l{color:#5B6270}.kpi .s{color:#8A9099}
.item{border-bottom:1px solid #E8EBF0}.item .m{color:#7B8290}
.tag{background:#F0F2F6;color:#5B6270}.tag:last-child{background:#EAF0FF;color:#2B4FE0}
h3{color:#8A9099;font-weight:600;font-size:11.5px;letter-spacing:.02em}.facts span{color:#8A9099}
h3,.kpi .l{font-weight:600}`,
  main: heroMain("background:linear-gradient(160deg,#C7D0F5,#4255B8 60%,#131A3D)") + kpis + rows,
};

const page = (d) => layout(d);
fs.writeFileSync(`${OUT}/a.html`, page(a));
fs.writeFileSync(`${OUT}/b.html`, page(b));
fs.writeFileSync(`${OUT}/c.html`, page(c));

const chrome = spawn(CHROME, [
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${process.env.TEMP}/chrome-style-prof`,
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
await send("Emulation.setDeviceMetricsOverride", { width: 1180, height: 760, deviceScaleFactor: 1, mobile: false });
for (const name of ["a", "b", "c"]) {
  await send("Page.navigate", { url: "file:///" + process.cwd().replace(/\\/g, "/") + "/" + OUT + "/" + name + ".html" });
  await sleep(700);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from(data, "base64"));
  console.log("board", name, "ok");
}

ws.close();
chrome.kill();
process.exit(0);
