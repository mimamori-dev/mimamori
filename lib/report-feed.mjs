import fs from 'node:fs';
import path from 'node:path';
import { cleanAbsPath, cleanMatch } from './schedule.mjs';

// 定時の係の「前回の週報(題・日時)と数字の動き」。自分用の画面にだけ載せる(標準・撮影・スマホには public-view が出さない)。
// 読むのは週報フォルダの最新の .md の先頭の見出し(# …)1行と、数字の履歴 CSV(日時,項目,値)だけ。本文は読まない・送らない。
const TITLE_MAX = 60;
const MAX_ITEMS = 8;
const READ_HEAD = 4096;
const LABELS = [[/^github_stars$/, 'スター'], [/^zenn_liked_/, 'いいね'], [/^npm_downloads/, 'npmダウンロード']];

const labelOf = (key) => {
  for (const [re, l] of LABELS) if (re.test(key)) return key.startsWith('zenn_liked_') ? `いいね(${key.slice('zenn_liked_'.length).slice(0, 12)})` : l;
  return null; // 知らない項目は出さない(内部の項目名をそのまま出さない)
};

function latestReport(dir, match) {
  let files;
  try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md') && /^\d{8}-\d{4}_/.test(d.name) && (!match || d.name.includes(match))).map((d) => d.name).sort(); } catch { return null; }
  const name = files[files.length - 1];
  if (!name) return null;
  let title = '';
  try {
    const fd = fs.openSync(path.join(dir, name), 'r');
    try {
      const buf = Buffer.alloc(READ_HEAD);
      const n = fs.readSync(fd, buf, 0, READ_HEAD, 0);
      const m = /^\uFEFF?#\s+(.+)$/m.exec(buf.subarray(0, n).toString('utf8'));
      title = m ? m[1].trim() : '';
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  const d = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/.exec(name);
  const at = d ? new Date(+d[1], +d[2] - 1, +d[3], +d[4], +d[5]).getTime() : null;
  const t = [...title];
  return { title: t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).join('')}…` : title, at: Number.isFinite(at) ? at : null };
}

// 数字の履歴 CSV(日時,項目,値)から、項目ごとの最新の値と、その1つ前の取得時刻の値との差
export function numberMoves(csvText) {
  const rows = [];
  for (const line of String(csvText ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).slice(1)) {
    const [at, key, val] = line.split(',');
    const v = Number(val);
    if (at && key && val !== '' && Number.isFinite(v)) rows.push({ at, key, v });
  }
  const times = [...new Set(rows.map((r) => r.at))].sort();
  const last = times[times.length - 1];
  const prevAt = times[times.length - 2];
  const out = [];
  for (const key of [...new Set(rows.map((r) => r.key))]) {
    const label = labelOf(key);
    if (!label) continue;
    const now = rows.find((r) => r.key === key && r.at === last);
    if (!now) continue;
    const prev = prevAt ? rows.find((r) => r.key === key && r.at === prevAt) : null;
    out.push({ label, value: now.v, diff: prev ? now.v - prev.v : null });
  }
  return out.slice(0, MAX_ITEMS);
}

function readNumbers(file) {
  try {
    if (fs.statSync(file).size > 512 * 1024) return [];
    return numberMoves(fs.readFileSync(file, 'utf8'));
  } catch { return []; }
}

/** 名簿の担当のうち、週報の置き場(reportDir)か数字の履歴(numbersCsv)を持つものから { 席: { title, at, numbers } } を作る。読めなければ載せない */
export function readReportFeed(members) {
  const out = {};
  for (const m of Array.isArray(members) ? members : []) {
    const dir = cleanAbsPath(m?.reportDir);
    const csv = cleanAbsPath(m?.numbersCsv);
    if (!dir && !csv) continue;
    const rep = dir ? latestReport(dir, cleanMatch(m?.reportMatch)) : null;
    const numbers = csv ? readNumbers(csv) : [];
    if (!rep && !numbers.length) continue;
    out[m.seat ?? m.type] = { title: rep?.title ?? '', at: rep?.at ?? null, numbers };
  }
  return out;
}
