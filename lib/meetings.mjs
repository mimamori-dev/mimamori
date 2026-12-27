// 役員会議・株主総会の記録(<ルート>/.mimamori/meetings.jsonl)の読み書き・検証・公開用の変換。
// 画面に出す前の変換は許可リスト式: 撮影・スマホ用は、役職名と固定文(tag)だけを出す。自分用は伏せ字を通した意見も出す。
import fs from 'node:fs';
import path from 'node:path';

export const MEET_MAX_BYTES = 1024 * 1024;
export const MEET_MAX_LINES = 500;
export const OPINION_MAX = 200;
export const MINUTES_MAX = 600;
export const WHY_MAX = 120;
export const MAX_ATTENDEES = 10;

export const KINDS = ['board', 'agm'];
export const STANCES = ['do', 'reshape', 'stop']; // やる / 形を変えて / やめる
export const DECISIONS = [...STANCES, 'approve']; // 総会は承認も
export const STANCE_LABEL = { do: 'やる', reshape: '形を変えて', stop: 'やめる', approve: '承認' };

// 役職名の許可リスト。これ以外の role は公開用で「担当」にする
export const ROLE_NAMES = ['部長', '監査役', '設計担当', '実装担当', '画面担当', 'テスト担当', '検査担当', '調査担当', '記録係', '顧客役', '判断役'];
export const ROLE_FALLBACK = '担当';

// 固定文12個(各立場に4個)。撮影・スマホ・標準の意見はこの文だけ
export const TAG_TEXT = {
  'do-value': '利用者の役に立つので、やります',
  'do-ready': '準備ができているので、やります',
  'do-safe': '安全に進められるので、やります',
  'do-small': '小さく始められるので、やります',
  'reshape-scope': '範囲を絞れば、できます',
  'reshape-order': '順番を変えれば、できます',
  'reshape-look': '見せ方を変えれば、できます',
  'reshape-safe': '安全の確認を足せば、できます',
  'stop-cost': '手間に合わないので、やめます',
  'stop-risk': '危ないので、やめます',
  'stop-later': '今ではないので、見送ります',
  'stop-dup': 'ほかと重なるので、やめます',
};
export const TAGS = Object.keys(TAG_TEXT);

// why の固定文。キーでなければ、会議の種類ごとの既定文を出す
export const WHY_TEXT = {
  feature: '新しい機能について話した',
  bug: '不具合の直しについて話した',
  release: '公開の前に確かめた',
  weekly: '1週間をふり返った',
};
export const WHY_DEFAULT = { board: '役員会議を開いた', agm: '株主総会を開いた' };

// 1行の中に入れてはいけないもの: パス・URL・鍵らしい文字列
const FORBIDDEN = [
  /[A-Za-z]:[\\/]/, // ドライブのパス
  /\\\\[^\s\\]/, // UNC
  /(^|[\s"'`(=])~?\/[\w.-]+\/[\w./-]*/, // /home/x/ ~/x/ 型
  /(^|[\s"'`(])\.{1,2}[\\/]/, // ./ ../
  /[\w.-]+\\[\w.-]+\\/, // a\b\ 型
  /(?:https?|ftp|file|ssh|git):\/\//i,
  /\bwww\./i,
  /[\w-]+@[\w-]+\.[\w.]+/, // メール
  /\b(?:sk|ghp|gho|xox[bap]|AKIA)[-_A-Za-z0-9]{12,}/,
  /<\/?[A-Za-z][^>]*>/, // タグ(task-notification など)
];
export const hasForbidden = (s) => typeof s === 'string' && FORBIDDEN.some((re) => re.test(s));

const str = (v) => (typeof v === 'string' ? v : '');
const isTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

// 週の始まり(金曜18:00)の日付 'YYYY-MM-DD'。ローカル時刻で数える
export function weekOf(date = new Date()) {
  const d = new Date(date);
  const back = ((d.getDay() - 5 + 7) % 7); // 金曜からの日数
  const fri = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 18, 0, 0, 0);
  if (d < fri) fri.setDate(fri.getDate() - 7);
  const p = (n) => String(n).padStart(2, '0');
  return `${fri.getFullYear()}-${p(fri.getMonth() + 1)}-${p(fri.getDate())}`;
}

// 入力(まだ検証していない)から保存する1件を作る。{ ok:true, entry } か { ok:false, error }
// error は固定の短い文(入力の中身は入れない)
export function buildMeeting(input, { now = new Date(), id } = {}) {
  const fail = (error) => ({ ok: false, error });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('入力が JSON のオブジェクトではありません');
  if (!KINDS.includes(input.kind)) return fail('kind は board か agm にしてください');
  const why = str(input.why).trim();
  if (why.length > WHY_MAX) return fail('why が長すぎます');
  const minutes = str(input.minutes).trim();
  if (minutes.length > MINUTES_MAX) return fail('minutes が長すぎます');
  if (!DECISIONS.includes(input.decision)) return fail('decision は do / reshape / stop / approve のどれかにしてください');
  if (input.decision === 'approve' && input.kind !== 'agm') return fail('approve は agm だけで使えます');
  if (!Array.isArray(input.attendees) || input.attendees.length === 0 || input.attendees.length > MAX_ATTENDEES) return fail(`attendees は1〜${MAX_ATTENDEES}人にしてください`);
  const attendees = [];
  for (const a of input.attendees) {
    if (!a || typeof a !== 'object' || Array.isArray(a)) return fail('attendees の中身が正しくありません');
    const role = str(a.role).trim();
    if (!role || role.length > 20) return fail('role が空か長すぎます');
    if (!TAGS.includes(a.tag)) return fail('tag は決まった12個から選んでください');
    if (!STANCES.includes(a.stance)) return fail('stance は do / reshape / stop のどれかにしてください');
    if (!a.tag.startsWith(`${a.stance}-`)) return fail('tag と stance が合っていません');
    const opinion = str(a.opinion).trim();
    if (opinion.length > OPINION_MAX) return fail(`opinion は${OPINION_MAX}字までです`);
    attendees.push({ role, tag: a.tag, stance: a.stance, opinion });
  }
  const texts = [why, minutes, ...attendees.flatMap((a) => [a.role, a.opinion])];
  if (texts.some(hasForbidden)) return fail('パス・URL・鍵・タグらしい文字列は書けません');
  const entry = { time: now.toISOString(), id: id ?? `m${now.getTime().toString(36)}`, kind: input.kind, why, attendees, decision: input.decision, minutes };
  if (input.kind === 'agm') entry.week = typeof input.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.week) ? input.week : weekOf(now);
  return { ok: true, entry };
}

// 読むときの検査。保存済みの行でも、使えなければ null
export function parseEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (!isTime(obj.time) || typeof obj.id !== 'string' || !obj.id) return null;
  if (!KINDS.includes(obj.kind) || !DECISIONS.includes(obj.decision) || !Array.isArray(obj.attendees)) return null;
  const attendees = [];
  for (const a of obj.attendees.slice(0, MAX_ATTENDEES)) {
    if (!a || typeof a !== 'object' || !TAGS.includes(a.tag) || !STANCES.includes(a.stance)) continue;
    attendees.push({ role: str(a.role).slice(0, 20), tag: a.tag, stance: a.stance, opinion: str(a.opinion).slice(0, OPINION_MAX) });
  }
  const out = { time: obj.time, t: Date.parse(obj.time), id: obj.id, kind: obj.kind, why: str(obj.why).slice(0, WHY_MAX), attendees, decision: obj.decision, minutes: str(obj.minutes).slice(0, MINUTES_MAX) };
  if (obj.kind === 'agm' && typeof obj.week === 'string') out.week = obj.week;
  return out;
}

const fileOf = (root) => path.join(String(root), '.mimamori', 'meetings.jsonl');

// 無ければ空。BOM を除く。壊れた行は飛ばす。新しい順
export function readMeetings(rootDir, { maxBytes = MEET_MAX_BYTES, maxLines = MEET_MAX_LINES } = {}) {
  let text;
  try {
    const fd = fs.openSync(fileOf(rootDir), 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8').replace(/^﻿/, '');
      if (size > len) text = text.slice(text.indexOf('\n') + 1);
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  const out = [];
  for (const line of text.split(/\r?\n/).filter((l) => l.trim()).slice(-maxLines)) {
    try { const e = parseEntry(JSON.parse(line)); if (e) out.push(e); } catch { /* 壊れた行は飛ばす */ }
  }
  return out.sort((a, b) => b.t - a.t);
}

export function appendMeeting(rootDir, entry) {
  const file = fileOf(rootDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let lead = '';
  try { const s = fs.statSync(file); if (s.size > 0) { const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(1); fs.readSync(fd, b, 0, 1, s.size - 1); fs.closeSync(fd); if (b[0] !== 10) lead = '\n'; } } catch { /* 新規 */ }
  fs.appendFileSync(file, `${lead}${JSON.stringify(entry)}\n`, 'utf8');
}

const roleLabel = (r) => (ROLE_NAMES.includes(r) ? r : ROLE_FALLBACK);

// 自分用(標準): 意見は redact(伏せ字の共通関数)を通した200字。議事録も同様。呼び出し側が redact を渡す
export function toOwnView(list, { redact }) {
  if (typeof redact !== 'function') throw new TypeError('redact が要ります');
  return (Array.isArray(list) ? list : []).map((m) => ({
    id: m.id, time: m.time, kind: m.kind, week: m.week ?? null, decision: m.decision,
    why: redact(m.why), minutes: redact(m.minutes),
    attendees: m.attendees.map((a) => ({ role: roleLabel(a.role), stance: a.stance, tag: a.tag, text: TAG_TEXT[a.tag], opinion: redact(a.opinion).slice(0, OPINION_MAX) })),
  }));
}

// 撮影・スマホ用(許可リスト): 入れるのは id・時刻・種類・週・決定・why の固定文・役職名と固定文だけ。
// opinion / minutes / 自由記述の why は入れない
// 自動(目安)の会議: hook の事実だけから作った行。決定・立場・決まった文が無いので、固定の一文だけを出す(意見の文は出さない)
export const AUTO_MEETING_TEXT = '意見を述べました(自動の目安)';
export const AUTO_MEETING_WHY = '同時に動いた担当を会議とみなしました(自動の目安)';
export function toPublicView(list) {
  return (Array.isArray(list) ? list : []).map((m) => m && m.auto === true ? ({
    id: m.id, time: m.time, kind: 'board', week: null, decision: null, auto: true, why: AUTO_MEETING_WHY,
    attendees: (Array.isArray(m.attendees) ? m.attendees : []).map((a) => ({ role: roleLabel(a?.role), stance: null, text: AUTO_MEETING_TEXT })),
  }) : ({
    id: m.id, time: m.time, kind: m.kind, week: m.week ?? null, decision: m.decision,
    why: WHY_TEXT[m.why] ?? WHY_DEFAULT[m.kind],
    attendees: m.attendees.map((a) => ({ role: roleLabel(a.role), stance: a.stance, text: TAG_TEXT[a.tag] })),
  }));
}
