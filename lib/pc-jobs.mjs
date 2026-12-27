import fs from 'node:fs';
import path from 'node:path';

// 各階のフォルダの .ai_office/pc_jobs.json(PCの重い処理の進み具合)を、安全に読む。読むだけで、書かない・探して回らない。
// ファイルの形は { version: 1, jobs: [...] }(利用者が書く仕様。下の normalize が読む)
export const FILE_MAX = 64 * 1024;
export const JOBS_MAX = 12; // 安全のための上限。画面は先頭3行+全部の一覧で、12件まで1件ずつ出す
export const STALE_MS = 10 * 60 * 1000; // 10分(表示上の唯一の定義)。updated_at からこれ以上更新が無ければ「止まっているかも」
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const LIMITS = { title: 24, worker: 30, detail: 40 };
const same = (a, b) => (process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b);

// root の下の .ai_office/pc_jobs.json の中身(文字列)。リンク・ファイルでない・大きすぎる・root の外なら null
function safeRead(root) {
  const dirPath = path.join(root, '.ai_office');
  const filePath = path.join(dirPath, 'pc_jobs.json');
  const d = fs.lstatSync(dirPath);
  if (d.isSymbolicLink() || !d.isDirectory()) return null; // Windows の junction も isSymbolicLink になる
  const f = fs.lstatSync(filePath);
  if (f.isSymbolicLink() || !f.isFile() || f.size > FILE_MAX) return null;
  const realRoot = fs.realpathSync(root);
  const realFile = fs.realpathSync(filePath);
  const rel = path.relative(realRoot, realFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !same(path.resolve(realRoot, rel), realFile)) return null;
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(FILE_MAX + 1);
    const n = fs.readSync(fd, buf, 0, FILE_MAX + 1, 0);
    return n > FILE_MAX ? null : buf.toString('utf8', 0, n).replace(/^\uFEFF/, ''); // 読んでいる間に大きくなった場合も読まない
  } finally { fs.closeSync(fd); }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ms = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

const isStr = (v) => typeof v === 'string';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// 共通の名前が先、無い・型が違うときだけ別名を使う(両方あれば共通)
const pick = (j, names, ok) => { for (const n of names) if (ok(j[n])) return j[n]; return undefined; };
// 数値の時刻: 13桁以上はミリ秒、10桁以下は秒。ISO 文字列にして返す(使えなければ undefined)
const numTime = (v) => { if (!isNum(v) || v <= 0) return undefined; const t = v >= 1e12 ? v : v * 1000; return Number.isFinite(new Date(t).getTime()) ? new Date(t).toISOString() : undefined; };
// 同じ題なら同じ id(FNV-1a)。題も無ければ作れない
const idFromTitle = (t) => { let h = 0x811c9dc5; for (const ch of t) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return `job-${h.toString(16).padStart(8, '0')}`; };

// 古い・別の書き方(name/who/etaMin/startedAt/pct/progress/updatedAt など)を共通の形に直す。別名の値も、このあとの検査・字数制限・伏せ字を通る
function normalize(j, mtimeMs) {
  const title = pick(j, ['title', 'name'], isStr) ?? '';
  // id が書いてあるのに不正なら捨てる(従来どおり)。書いていないときだけ題から作る
  const id = j.id === undefined || j.id === null ? (title ? idFromTitle(title) : undefined) : j.id;
  let percent = pick(j, ['percent'], isNum);
  if (percent === undefined) { // 別名は 0〜1 未満の小数を割合とみなして×100(1 以上はそのまま)
    const v = pick(j, ['pct', 'progress'], isNum);
    if (v !== undefined) percent = v > 0 && v < 1 ? v * 100 : v;
  }
  const remaining_min = pick(j, ['remaining_min', 'etaMin'], isNum);
  const started_at = pick(j, ['started_at'], isStr) ?? pick(j, ['startedAt'], isStr) ?? numTime(j.started_at) ?? numTime(j.startedAt);
  let updated_at = pick(j, ['updated_at'], isStr) ?? pick(j, ['updatedAt'], isStr) ?? numTime(j.updated_at) ?? numTime(j.updatedAt);
  if (updated_at === undefined && j.updated_at === undefined && j.updatedAt === undefined && isNum(mtimeMs)) updated_at = new Date(mtimeMs).toISOString(); // どれも無ければファイルの更新時刻(古ければ止まっているかもになる)
  else if (updated_at === undefined) updated_at = 'invalid';
  return { id, title, worker: pick(j, ['worker', 'who'], isStr) ?? '', percent, remaining_min, detail: pick(j, ['detail', 'message', 'note', 'status'], isStr) ?? '', started_at, updated_at };
}

// 1件を検査して自分用の形にする。使えなければ null。clean(文字列, 最大字数) は伏せ字の共通関数
function oneJob(raw, clean, mtimeMs) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const j = normalize(raw, mtimeMs);
  if (typeof j.id !== 'string' || !ID.test(j.id)) return null;
  if (typeof j.percent !== 'number' || !Number.isFinite(j.percent)) return null;
  const rm = typeof j.remaining_min === 'number' && Number.isFinite(j.remaining_min) ? Math.round(clamp(j.remaining_min, 0, 999)) : null;
  return {
    id: j.id,
    title: clean(j.title, LIMITS.title),
    worker: clean(j.worker, LIMITS.worker),
    percent: Math.round(clamp(j.percent, 0, 100)),
    remainingMin: rm,
    detail: clean(j.detail, LIMITS.detail),
    startedAt: ms(j.started_at),
    updatedAt: ms(j.updated_at),
  };
}

// root の作業の一覧(時計に依らない部分)。何があっても例外は投げず、読めなければ空
// nowMs: 読んだ時刻。未来の updated_at・started_at は、読んだ時点の時刻に切り詰めて持つ(ファイルが変わらない限り、未来の日付で「止まっているかも」を隠し続けられない)
export function readPcJobs(root, { clean, nowMs = Date.now() } = {}) {
  if (typeof root !== 'string' || !root) return [];
  const cl = typeof clean === 'function' ? clean : (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');
  try {
    const text = safeRead(root);
    if (text === null) return [];
    let mtimeMs = null;
    try { mtimeMs = fs.lstatSync(path.join(root, '.ai_office', 'pc_jobs.json')).mtimeMs; } catch { /* 無くても読める */ }
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1 || !Array.isArray(data.jobs)) return [];
    const byId = new Map(); // 同じ id は後の行が勝つ(順番は最初の出現のまま)
    for (const raw of data.jobs) {
      const j = oneJob(raw, cl, mtimeMs);
      if (j) byId.set(j.id, { ...j, startedAt: j.startedAt === null ? null : Math.min(j.startedAt, nowMs), updatedAt: j.updatedAt === null ? null : Math.min(j.updatedAt, nowMs) });
    }
    return [...byId.values()].slice(0, JOBS_MAX);
  } catch { return []; }
}

// 時計に依る部分。未来の時刻は現在時刻に切り詰め、stale(5分以上更新なし。時刻が不明なら true)を付ける
export function withStale(jobs, nowMs) {
  return jobs.map((j) => {
    const updatedAt = j.updatedAt === null ? null : Math.min(j.updatedAt, nowMs);
    const startedAt = j.startedAt === null ? null : Math.min(j.startedAt, nowMs);
    return { ...j, startedAt, updatedAt, stale: updatedAt === null || nowMs - updatedAt >= STALE_MS };
  });
}

// 階ごとの読み直しの間引き。checkMs ごとに1回だけ更新時刻・大きさを見て、変わったときだけ読み直す(同期フォルダ配下で毎回読まない)
const sigOf = (root) => { try { const st = fs.lstatSync(path.join(root, '.ai_office', 'pc_jobs.json')); return `${st.mtimeMs}:${st.size}:${st.isFile()}`; } catch { return '-'; } };
export function createPcJobsReader({ now, clean, checkMs = 15_000 } = {}) {
  const cache = new Map(); // 階の id -> { root, at, jobs }
  const read = (info) => {
    const root = info?.root;
    if (typeof root !== 'string' || !root) return [];
    const t = now();
    const c = cache.get(info.id);
    if (c && c.root === root && t - c.at < checkMs && t >= c.at) return withStale(c.jobs, t);
    const sig = sigOf(root);
    if (c && c.root === root && c.sig === sig) { c.at = t; return withStale(c.jobs, t); }
    const jobs = readPcJobs(root, { clean, nowMs: t });
    cache.set(info.id, { root, at: t, sig, jobs });
    return withStale(jobs, t);
  };
  read.forget = (floorId) => cache.delete(floorId);
  return read;
}
