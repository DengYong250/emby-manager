// 管理端播放记录卡片：度量 DOM 并截图
import fs from 'node:fs'
import { spawn } from 'node:child_process'

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const PORT = 9246
const BASE = 'http://127.0.0.1:8989'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dotenv = fs.readFileSync('.env', 'utf8')
const env = Object.fromEntries(dotenv.split(/\r?\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]))

const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--remote-debugging-port=${PORT}`, `--user-data-dir=${process.env.TEMP}/chrome-plays-check`, 'about:blank'], { stdio: 'ignore' })
let targets
for (let i = 0; i < 40; i++) { await sleep(250); try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); if (targets.some((t) => t.type === 'page')) break } catch {} }
const target = targets.find((t) => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { const { resolve, reject } = pending.get(m.id); pending.delete(m.id); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result) } })
const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; pending.set(i, { resolve, reject }); ws.send(JSON.stringify({ id: i, method, params })) })
await send('Page.enable'); await send('Runtime.enable')
const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result?.value }
const shot = async (name) => { const { data } = await send('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('shots', { recursive: true }); fs.writeFileSync(`shots/${name}.png`, Buffer.from(data, 'base64')); console.log('shot', name) }

await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: BASE + '/login' })
await sleep(1400)
await evaluate(`(async () => {
  const i = document.querySelector('#user'); const p = document.querySelector('#pwd');
  const set = (el, v) => { const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set; s.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })) };
  set(i, ${JSON.stringify(env.ADMIN_USER)}); set(p, ${JSON.stringify(env.ADMIN_PASSWORD)});
  document.querySelector('form').requestSubmit();
  await new Promise((r) => setTimeout(r, 1800));
})()`)
await send('Page.navigate', { url: BASE + '/admin/plays' })
await sleep(2200)
const measure = await evaluate(`(() => {
  const cards = [...document.querySelectorAll('.history-card')]
  return {
    title: document.querySelector('.plaza-title')?.textContent,
    cards: cards.length,
    bars: document.querySelectorAll('.history-card .watch-bar').length,
    first: cards[0]?.innerText.replace(/\\n+/g, ' | ').slice(0, 160),
    tabs: [...document.querySelectorAll('.status-tab')].map((e) => e.innerText.replace(/\\n+/g, ' ')),
    docW: document.documentElement.scrollWidth, winW: window.innerWidth,
  }
})()`)
console.log(JSON.stringify(measure, null, 1))
await shot('30-plays-cards')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
await sleep(600)
const mobile = await evaluate(`({ docW: document.documentElement.scrollWidth, winW: window.innerWidth, cards: document.querySelectorAll('.history-card').length })`)
console.log('mobile', JSON.stringify(mobile))
await shot('31-plays-mobile')
ws.close(); chrome.kill()
