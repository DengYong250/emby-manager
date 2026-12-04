import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const SRC = "apps/server/data/panel.db";
const DIR = "shots/_demo";
fs.rmSync(DIR, { recursive: true, force: true });
fs.mkdirSync(DIR, { recursive: true });
fs.copyFileSync(SRC, DIR + "/panel.db");
const db = new DatabaseSync(DIR + "/panel.db");

const poster = (c1, c2, label) =>
  "data:image/svg+xml;charset=utf-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="342" height="513"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' +
      c1 +
      '"/><stop offset="1" stop-color="' +
      c2 +
      '"/></linearGradient></defs><rect width="342" height="513" fill="url(#g)"/><circle cx="292" cy="92" r="128" fill="rgba(255,255,255,.09)"/><circle cx="40" cy="430" r="96" fill="rgba(0,0,0,.10)"/><text x="24" y="472" font-size="30" font-family="sans-serif" fill="rgba(255,255,255,.92)">' +
      label +
      "</text></svg>",
  );

const member = db.prepare("SELECT id, name FROM panel_users WHERE emby_user_id IS NOT NULL ORDER BY id LIMIT 1").get();
const admin = db.prepare("SELECT id, name FROM panel_users WHERE role = 'admin' OR id = ? ORDER BY role LIMIT 1").get(member.id) || member;
console.log("member:", member.name, "admin:", admin.name);

const now = Date.now();
const day = 86400000;
const ago = (d) => new Date(now - d * day).toISOString();

const rows = [
  {
    title: "沙丘 2", original: "Dune: Part Two", year: "2024", kind: "movie", key: "movie:693134",
    status: "done", poster: poster("#8a5a2b", "#3f2a1c", "沙丘 2"), note: "影院看过两遍，想在家再刷一次。",
    adminNote: "已入库 4K 版本，音轨是 DTS-HD 的。", d: 12, updated: 3, by: "林小满", supports: 7, nudges: 0,
  },
  {
    title: "漫长的季节", original: "The Long Season", year: "2023", kind: "series", key: "tv:205715",
    status: "done", poster: poster("#2f5d55", "#16231f", "漫长的季节"), note: "",
    adminNote: "全集已入库，字幕是官方简中。", d: 9, updated: 5, by: "muse", supports: 4, nudges: 1,
  },
  {
    title: "熊家餐馆", original: "The Bear", year: "2022", kind: "series", key: "tv:136315",
    status: "pending", poster: poster("#5b3a52", "#20141b", "熊家餐馆"),
    note: "第三季出了，希望整季一起补上，别一集一集放。", adminNote: "", d: 6, updated: 1, by: "阿橘", supports: 5, nudges: 2,
  },
  {
    title: "三体", original: "3 Body Problem", year: "2024", kind: "series", key: "tv:108545",
    status: "dropped", poster: poster("#33465e", "#141b24", "三体"), note: "网飞版，想看看到底改成什么样。",
    adminNote: "版权方暂不授权，先搁置，有资源再开。", d: 15, updated: 8, by: "老陈", supports: 2, nudges: 0,
  },
  {
    title: "疯狂的麦克斯：狂暴女神", original: "Furiosa", year: "2024", kind: "movie", key: "movie:786892",
    status: "pending", poster: poster("#8d4a1f", "#2a1409", "狂暴女神"), note: "", adminNote: "", d: 3, updated: 3, by: "林小满", supports: 3, nudges: 0,
  },
  {
    title: "灌篮高手", original: "The First Slam Dunk", year: "2022", kind: "movie", key: "movie:338958",
    status: "done", poster: poster("#a8582c", "#2f1a10", "灌篮高手"), note: "想听日语原声。", adminNote: "已入库，国日双语。", d: 21, updated: 14, by: "muse", supports: 9, nudges: 1,
  },
  {
    title: "奥本海默", original: "Oppenheimer", year: "2023", kind: "movie", key: "movie:872585",
    status: "pending", poster: poster("#3b3b44", "#151519", "奥本海默"),
    note: "IMAX 画幅的那几段，希望能保留原始比例。", adminNote: "", d: 1, updated: 1, by: "阿橘", supports: 6, nudges: 0,
  },
  {
    title: "看不见的客人", original: "Contratiempo", year: "2016", kind: "movie", key: "movie:411088",
    status: "pending", poster: null, note: "老片，找不到片源也没关系。", adminNote: "", d: 4, updated: 4, by: "老陈", supports: 1, nudges: 0,
  },
  {
    title: "肖申克的救赎", original: "The Shawshank Redemption", year: "1994", kind: "movie", key: "movie:278",
    status: "done", poster: null, note: "", adminNote: "已入库，蓝光原盘。", d: 30, updated: 20, by: "小周", supports: 8, nudges: 0,
  },
  {
    title: "瞬息全宇宙", original: "Everything Everywhere All at Once", year: "2022", kind: "movie", key: "movie:545611",
    status: "pending", poster: poster("#4b3a6b", "#171225", "瞬息全宇宙"), note: "想看看中文字幕做得怎么样。", adminNote: "", d: 2, updated: 2, by: "Nora", supports: 4, nudges: 1,
  },
  {
    title: "繁花", original: "Blossoms Shanghai", year: "2023", kind: "series", key: "tv:119051",
    status: "done", poster: poster("#6b4a2f", "#241710", "繁花"), note: "沪语版优先。", adminNote: "沪语版已入库。", d: 18, updated: 11, by: "丁一", supports: 6, nudges: 0,
  },
  {
    title: "隐秘的角落", original: "The Bad Kids", year: "2020", kind: "series", key: "tv:91256",
    status: "dropped", poster: poster("#2b4a52", "#0f1b1e", "隐秘的角落"), note: "", adminNote: "片源不稳定，先撤下。", d: 25, updated: 16, by: "阿水", supports: 2, nudges: 0,
  },
];

const insert = db.prepare(
  "INSERT INTO media_requests (user_id, user_name, title, original, year, link, note, status, admin_note, created_at, updated_at, catalog_key, kind, poster, version) VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 1)",
);
const supportIns = db.prepare("INSERT INTO media_request_supporters (request_id, actor, created_at) VALUES (?, ?, ?)");
const nudgeIns = db.prepare("INSERT INTO media_request_nudges (request_id, actor, created_at) VALUES (?, ?, ?)");
const evIns = db.prepare("INSERT INTO media_request_events (request_id, kind, status, message, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)");

const names = ["林小满", "阿橘", "老陈", "小周", "Nora", "阿水", "丁一"];

for (const r of rows) {
  const uid = r.by === member.name ? member.id : admin.id;
  const info = insert.run(uid, r.by, r.title, r.original, r.year, r.note, r.status, r.adminNote, ago(r.d), ago(r.updated), r.key, r.kind, r.poster);
  const id = Number(info.lastInsertRowid);
  evIns.run(id, "create", null, null, r.by, ago(r.d));
  for (let i = 0; i < r.supports; i++) {
    const actor = names[i % names.length] + (i >= names.length ? " " + (Math.floor(i / names.length) + 1) : "");
    supportIns.run(id, actor, ago(Math.max(0.1, r.d - i * 0.2)));
  }
  for (let i = 0; i < r.nudges; i++) nudgeIns.run(id, names[(i + 2) % names.length], ago(Math.max(0.2, r.updated - i)));
  if (r.status !== "pending") evIns.run(id, "status", r.status, r.adminNote || null, "管理员", ago(r.updated));
  if (r.nudges > 0) evIns.run(id, "nudge", null, "催了一下", names[2], ago(Math.max(0.2, r.updated)));
}

db.prepare("UPDATE media_requests SET status = 'done', admin_note = '已入库，1080p 简中。', updated_at = ? WHERE id = 3").run(ago(2));
console.log("seeded", rows.length, "requests into", DIR);
db.close();
