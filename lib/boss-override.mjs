import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normPath } from './platform.mjs';

// フロアごとの「部長の上書き」。名簿(roster-from-folder / themes が毎回計算する)の部長の愛称・色・声・口調を差し替え、
// 引退した部長の一覧を残す。保存先は data/bucho-override.json(git に入れない)。形:
// { "version": 1, "floors": { "<フロアのキー>": { "current": { nickname, color, voice, tone }, "retired": [{ nickname, color?, retiredAt }] } } }
// キー = フォルダのある階はフォルダの絶対パスのハッシュ(パスにユーザー名が入るため、ファイルに生のパスを残さない)、フォルダが無い階は階の id。
// 昔の版が書いたパスそのもののキーは、読むときにハッシュへ読み替える(次の保存でハッシュだけになる)。

export const OVERRIDE_FILE_NAME = 'bucho-override.json';
export const RETIRED_LABEL = '前の部長(引退)';
let file = null; // startServer が dataDir から決める。null ならメモリだけ(テスト)
const mem = new Map();

export const configureBossOverride = (dataDir) => { file = dataDir ? path.join(dataDir, OVERRIDE_FILE_NAME) : null; mem.clear(); };
const hashKey = (p) => `p-${crypto.createHash('sha256').update(p).digest('hex').slice(0, 16)}`;
export const floorKeyOf = (rootOrId) => (typeof rootOrId === 'string' && rootOrId ? (path.isAbsolute(rootOrId) ? hashKey(normPath(path.resolve(rootOrId))) : rootOrId) : null);

const HEX = /^#[0-9a-fA-F]{6}$/;
const clean = (cur) => {
  if (!cur || typeof cur !== 'object') return null;
  const nickname = typeof cur.nickname === 'string' ? [...cur.nickname.trim()].slice(0, 20).join('') : '';
  if (!nickname || /[\\/:<>|"?*\r\n]/.test(nickname)) return null;
  return {
    nickname,
    ...(typeof cur.color === 'string' && HEX.test(cur.color) ? { color: cur.color } : {}),
    ...(Number.isInteger(cur.voice) && cur.voice >= 0 && cur.voice <= 999 ? { voice: cur.voice } : {}),
    ...(typeof cur.tone === 'string' && cur.tone.trim() ? { tone: [...cur.tone.trim()].slice(0, 20).join('') } : {}),
  };
};
const cleanRetired = (list) => (Array.isArray(list) ? list.slice(-200).flatMap((r) => { const c = clean(r); return c ? [{ ...c, retiredAt: Number.isFinite(r?.retiredAt) ? r.retiredAt : null }] : []; }) : []);

export function readOverrideFile(f) {
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, ''));
    if (!j || typeof j.floors !== 'object' || !j.floors) return { version: 1, floors: {} };
    const floors = {};
    for (const [k, v] of Object.entries(j.floors)) floors[path.isAbsolute(k) ? hashKey(k) : k] = v; // 昔のパスのキーをハッシュへ
    return { ...j, floors };
  } catch { return { version: 1, floors: {} }; }
}

export function bossEntry(key) {
  if (!key) return null;
  const raw = file ? readOverrideFile(file).floors?.[key] : mem.get(key);
  if (!raw) return null;
  return { current: clean(raw.current), retired: cleanRetired(raw.retired) };
}

// 名簿(どの形でも)に上書きを当てる。部長の愛称・色・声・口調を差し替え、引退した部長は retiredBosses に入れる(席には座らせない)。
// 上書きが無ければそのまま返す
export function applyBossOverride(roster, entry) {
  if (!entry || !Array.isArray(roster?.members)) return roster;
  const cur = entry.current;
  const members = cur ? roster.members.map((m) => (m.type === 'bucho' ? { ...m, nickname: cur.nickname, ...(cur.color ? { color: cur.color } : {}), ...(cur.voice !== undefined ? { voice: cur.voice } : {}), ...(cur.tone ? { tone: cur.tone } : {}) } : m)) : roster.members;
  const retiredBosses = entry.retired.map((r) => ({ type: 'bucho-retired', retired: true, nickname: r.nickname, name: RETIRED_LABEL, label: RETIRED_LABEL, ...(r.color ? { color: r.color } : {}), retiredAt: r.retiredAt }));
  return { ...roster, members, ...(retiredBosses.length ? { retiredBosses } : {}) };
}

// 書く。file が無い(テスト)ときはメモリだけ。手で替える tools/set-bucho.mjs は writeOverrideFile に backup:true を付ける
export function saveBossEntry(key, entry, { backup = false } = {}) {
  if (!key) return false;
  const value = { current: entry.current ?? null, retired: entry.retired ?? [] };
  if (!file) { mem.set(key, value); return true; }
  return writeOverrideFile(file, key, value, { backup });
}
export function writeOverrideFile(f, key, value, { backup = false } = {}) {
  try {
    const cur = readOverrideFile(f);
    cur.floors[key] = value;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    if (backup && fs.existsSync(f)) {
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      fs.copyFileSync(f, `${f}.bak-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`);
    }
    const tmp = `${f}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(cur, null, 2), 'utf8');
    fs.renameSync(tmp, f);
    return true;
  } catch { return false; } // 保存できなくても画面は止めない(次の起動で元の名前に戻るだけ)
}

// 交代のたびの保存: いまの部長と、引退した部長の一覧
export function recordRotation(key, rec) {
  const prev = bossEntry(key);
  const retired = [...(prev?.retired ?? []), { nickname: rec.from.nickname, ...(rec.from.color ? { color: rec.from.color } : {}), retiredAt: rec.ts }];
  return saveBossEntry(key, { current: { nickname: rec.nickname, color: rec.color, voice: rec.voice, tone: rec.tone }, retired });
}
