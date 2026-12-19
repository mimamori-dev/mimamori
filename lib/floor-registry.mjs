// フロアの決定と自動発見、フロアごとの設定(名前)、ビル全体の設定(社名)。
// 1フロア=1プロジェクト。hook から来たイベントの宣言(--project)・cwd・transcript から、1つのフロアを決める。決められなければ理由を返して捨てる。
// フロア名(nameOf)は、利用者が付けた名前 > 「第N開発部」。標準の表示・撮影モード・スマホ・シェア画像・日報・タイムラプスはこれだけを使う。
// 自分用の表示(ownNameOf。PC の画面だけ)は、付けた名前 > 開いたフォルダの名前(cwd の末尾だけ。安全な名前のときだけ) > 「第N開発部」。パス全体は使わない。設定はフロアごとに別のファイルに持つ。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DEFAULT_PROJECT, projectsFromOrigin, transcriptSegment, claudeDirName } from './projects.mjs';
import { normPath } from './platform.mjs';
import { rosterFromFolder } from './roster-from-folder.mjs';
import { NAME_MAX, COMPANY_MAX } from './building-view.mjs';

export const DEFAULT_COMPANY = 'ミマモリ・サンプル商事';
export const MAX_FLOORS = 32;
// フロアの色(固定の id だけ。色そのものは画面が決める)。空文字=おまかせ
export const FLOOR_COLORS = ['mint', 'sky', 'peach', 'lemon', 'lavender', 'sakura', 'melon', 'mikan'];
// 設定の入力欄に添える注意書き(画面はこの文をそのまま出す)
export { FLOOR_NAME_NOTICE as FLOOR_NAME_HINT, COMPANY_NOTICE as COMPANY_HINT } from './building-contract.mjs';
export const DEMO_MAX_FLOORS = 8; // 休みのフロアの畳み(7フロア以上)をデモで試せる数
export const DEMO_KEYS = Array.from({ length: DEMO_MAX_FLOORS }, (_, i) => `demo-${i + 1}`);
const DEMO_PREFIX = 'demo-';
const norm = (p) => normPath(String(p).normalize('NFC')); // projects.mjs と同じ(NFC/NFD の差で別の階にしない)

// 設定値として受ける文字列か(前後の空白を除き、制御文字なし・長さ内)。通れば整えた文字列、だめなら null
export function cleanLabel(v, max) {
  if (typeof v !== 'string') return null;
  const t = v.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const n = [...t].length;
  if (n < 1 || n > max) return null;
  if (/[\u0000-\u001f\u007f<>]/.test(t)) return null;
  return t;
}

// パス区切り・ホームの印を含む名前は、NFKC で全角が半角になっても通さない
const PATHY = /[/\\~]/;
// 親フォルダ名の見分けに使わない名前。同期サービスのフォルダ(「OneDrive - 会社名」のように後ろが続くものを含む)と、
// 標準のフォルダ(Documents・Desktop は完全一致だけ。「documents-archive」などの普通の名前は除かない)
const SYNC_OR_STD_FOLDER = /^(?:onedrive(?:\s+-\s+.+)?|dropbox(?:\s*\(.+\))?|google\s?drive|icloud(?:\s?drive)?|documents|desktop|my drive|ドキュメント|デスクトップ|マイドライブ)$/i;

// 保存するフロアの場所(絶対パス)。ファイルは dataDir の中だけに置き、画面・スマホ・外へは送らない
// 階が決まらないセッション用の階(保存しない)。名前はこの固定の文字だけ
export const UNKNOWN_ID = '_unknown';
export const UNKNOWN_NAME = 'フロア不明';
const rootOk = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 1024 && !v.includes('\0') && path.isAbsolute(v) && !/^[\\/]{2}/.test(v) ? v : null); // ネットワーク(UNC)の場所は保存から読んでも使わない(isNetworkPath と同じ判定。fs に渡さない)
const recOf = (s) => ({ no: s.no, name: s.name, color: s.color, ...(s.root ? { root: s.root } : {}), ...(Number.isFinite(s.lastActive) ? { lastActive: s.lastActive } : {}) });

const writeJsonAtomic = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
};
const readJson = (file) => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };

// プロジェクトの根(設計書 floor-design.md 1章 B)。起動場所(無ければ cwd)から上へたどり、境目の手前までで
//  ⒜ .claude/agents のあるいちばん外側のフォルダ(入れ子の別名フォルダが、順番に依らず1つの階になる)
//  ⒝ 無ければ .git(フォルダでもファイルでも。worktree を含む)のあるいちばん内側のフォルダ
//  ⒞ どちらも無ければ起動場所そのもの
// 境目: ホーム・その上・同期/標準のフォルダ(Desktop・OneDrive など)・ドライブの根。境目より上へは行かず、境目そのものも根にしない(印は見ない)。
// ホームの .claude/agents は全体の担当の置き場で、プロジェクトの印ではない
// OneDrive 配下の existsSync は混雑時に1回約1秒止まる(ST-1)。同じ(cwd, home)の答えを一定時間覚える。期限が切れたら聞き直すので、印の増減は最大この時間で反映
export const ROOT_CACHE_TTL_MS = 30_000;
const ROOT_CACHE_MAX = 512;
const rootCache = new Map();
export const clearRootCache = () => rootCache.clear();
// ネットワーク(UNC)・デバイスの場所。Windows では existsSync を呼ぶだけで相手へ接続し、NTLM ハッシュが送られうる(SR-1)。fs に渡す前にこれで断る
export const isNetworkPath = (p) => typeof p === 'string' && /^[\\/]{2}/.test(p);
export function projectRootOf(cwd, home = os.homedir(), { now = Date.now } = {}) {
  if (isNetworkPath(cwd)) throw new Error('network path'); // fs を呼ばない。呼び出し側は階が決められない扱いにする
  let key = null;
  const t = now();
  try {
    key = `${path.resolve(cwd)}\0${home ? path.resolve(home) : ''}`;
    const hit = rootCache.get(key);
    if (hit && t - hit.at < ROOT_CACHE_TTL_MS && t >= hit.at) return hit.root;
  } catch { key = null; }
  const root = computeProjectRoot(cwd, home);
  if (key !== null) {
    if (rootCache.size >= ROOT_CACHE_MAX) rootCache.delete(rootCache.keys().next().value);
    rootCache.set(key, { at: t, root });
  }
  return root;
}
function computeProjectRoot(cwd, home) {
  let dir = path.resolve(cwd);
  const start = dir;
  let homeN = null;
  try { homeN = home ? norm(path.resolve(home)) : null; } catch { /* 比べられなければ除外なし */ }
  const isBoundary = (d) => {
    if (path.dirname(d) === d) return true; // ドライブの根
    if (SYNC_OR_STD_FOLDER.test(path.basename(d))) return true; // 本物の同期・標準フォルダの形だけ(dropbox-clone などの普通の名前は境目にしない。本物の形なら印があっても境目)
    if (homeN === null) return false;
    const n = norm(d);
    if (n === homeN) return true;
    const rel = path.relative(n, homeN);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  let outerAgents = null;
  let innerGit = null;
  for (let i = 0; i < 64; i++) {
    if (isBoundary(dir)) break; // これより上は探さない
    try { if (fs.existsSync(path.join(dir, '.claude', 'agents'))) outerAgents = dir; } catch { /* 次へ */ }
    try { if (innerGit === null && fs.existsSync(path.join(dir, '.git'))) innerGit = dir; } catch { /* 次へ */ }
    dir = path.dirname(dir);
  }
  return outerAgents ?? innerGit ?? start;
}

// cwd の祖先(cwd 自身を含む。ファイルシステムの根は除く)のうち、フォルダ名の変換結果が transcript の最初のフォルダ名(segment)と完全に一致するもの。
// 実体のパス(リンク・8.3 短縮名を解決)で cwd がそのフォルダの中にあると確かめられたときだけ返す。解決できない・リンクで外へ出る・前方一致だけの隣のフォルダは null
function launchDirContaining(cwd, segment) {
  let real;
  try { real = fs.realpathSync.native(cwd); } catch { return null; }
  let dir = path.resolve(cwd);
  for (let i = 0; i < 64; i++) {
    const up = path.dirname(dir);
    if (up === dir) break; // 根は広すぎるので対象にしない
    if (norm(claudeDirName(dir)) === segment) {
      try {
        const realDir = fs.realpathSync.native(dir);
        const rel = path.relative(norm(realDir), norm(real));
        if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return dir;
      } catch { /* 解決できなければ次へ */ }
    }
    dir = up;
  }
  return null;
}

// registry: Map<id, info>(office-server と共有)。makeFloor(info): フロア本体を作る。dataDir: null ならメモリだけ
// 収納(表示だけ隠す)の目安の日数。環境変数 OFFICE_FLOOR_STOW_DAYS(0・未設定・不正=無効)
export const stowDaysFromEnv = (env = process.env) => { const n = Number(env.OFFICE_FLOOR_STOW_DAYS); return Number.isFinite(n) && n > 0 ? n : 0; };
export const STOW_RESET_FILE = 'floor-stow-reset.json'; // tools/floor-unstow.mjs が書く。{ at: ms } より前の動きは「いま動いた」とみなして収納を解く
const STOW_SAVE_MIN_MS = 60 * 60 * 1000; // 最後の動きの保存は1時間に1回まで

export function createFloorRegistry({ registry, allowedRoot, dataDir = null, baseRoster, strict = false, makeFloor, isSafeFolderLabel = () => false, homeDir = os.homedir(), userAgentsDir = null, phoneFolderNames = () => false, now = Date.now, stowDays = () => 0, keepVisible = () => [], log = () => {} }) {
  const floors = new Map(); // 内部 id -> フロア
  const settingsDir = dataDir ? path.join(dataDir, 'floors') : null;
  const buildingFile = dataDir ? path.join(dataDir, 'building.json') : null;
  const building = (buildingFile && readJson(buildingFile)) || {};
  const keySalt = typeof building.salt === 'string' && building.salt.length >= 16 ? building.salt : crypto.randomBytes(16).toString('hex');
  let company = cleanLabel(building.company, COMPANY_MAX) ?? DEFAULT_COMPANY;
  const saveBuilding = () => { if (buildingFile) { try { writeJsonAtomic(buildingFile, { salt: keySalt, company }); } catch { /* 保存できなくても動かす */ } } };
  if (buildingFile && building.salt !== keySalt) saveBuilding();
  const settings = new Map(); // 内部 id -> { no, name|null }
  const keyOf = (id) => (`fl-${crypto.createHmac('sha256', keySalt).update(id).digest('hex').slice(0, 10)}`);
  const byKey = new Map();
  // 標準の表示でプロジェクトIDの代わりに渡す別名。鍵なしのハッシュだと、パスや名前を推測して手元で計算・照合できてしまうので、フロアのキーと同じ鍵で作る(入力の頭を変えて、キーとは突き合わせられない)
  const aliasOf = (id) => (`project-${crypto.createHmac('sha256', keySalt).update(`project:${id}`).digest('hex').slice(0, 10)}`);
  const byAlias = new Map();

  const settingsFile = (id) => (settingsDir ? path.join(settingsDir, `${crypto.createHash('sha256').update(id).digest('hex').slice(0, 24)}.json`) : null);
  // 保存済みの全フロアを最初の1回で読み、重複・欠けた番号を決まった規則で一度に解消して保存し直す。
  // 読み込み済みの階だけで判定すると、イベントの到着順で番号が変わるため。規則: 登録の古い順(作成時刻、無ければ更新時刻、同じならファイル名)で先の階が番号を保ち、後の階は未使用の最小の番号へ
  let saved = null; // ファイル名 -> { no, name, color }
  function loadSaved() {
    if (saved) return saved;
    saved = new Map();
    if (!settingsDir) return saved;
    let names = [];
    try { names = fs.readdirSync(settingsDir).filter((n) => n.endsWith('.json')); } catch { return saved; }
    const recs = [];
    for (const n of names) {
      const file = path.join(settingsDir, n);
      const j = readJson(file);
      if (!j) continue;
      let t = 0;
      try { const st = fs.statSync(file); t = st.birthtimeMs > 0 ? st.birthtimeMs : st.mtimeMs; } catch { /* 時刻なし */ }
      const no = Number.isInteger(j.no) && j.no >= 1 && j.no <= 9999 ? j.no : null;
      recs.push({ n, file, t, no, rec: { no, name: cleanLabel(j.name, NAME_MAX), color: FLOOR_COLORS.includes(j.color) ? j.color : null, root: rootOk(j.root), ...(Number.isFinite(j.lastActive) ? { lastActive: j.lastActive } : {}) }, changed: no === null });
    }
    recs.sort((a, b) => a.t - b.t || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));
    const used = new Set();
    for (const r of recs) { if (r.no !== null && used.has(r.no)) { r.no = null; r.changed = true; } else if (r.no !== null) used.add(r.no); }
    for (const r of recs) {
      if (r.no === null) { let k = 1; while (used.has(k)) k++; r.no = k; used.add(k); }
      r.rec.no = r.no;
      if (r.changed) { try { writeJsonAtomic(r.file, r.rec); } catch { /* 保存できなくても動かす */ } }
      saved.set(r.n, r.rec);
    }
    return saved;
  }
  const usedNumbers = () => new Set([...settings.values(), ...loadSaved().values()].map((s) => s.no));
  const nextNo = () => { const used = usedNumbers(); let n = 1; while (used.has(n)) n++; return n; };
  function settingsOf(id, { persist = false } = {}) {
    let s = settings.get(id);
    if (s) return s;
    const f = settingsFile(id);
    const rec = f ? loadSaved().get(path.basename(f)) : null;
    s = rec ? { no: rec.no, name: rec.name, color: rec.color, root: rec.root ?? null, lastActive: rec.lastActive ?? null } : { no: nextNo(), name: null, color: null, root: null, lastActive: null };
    settings.set(id, s);
    if (persist && f && !rec) {
      const r = recOf(s);
      try { writeJsonAtomic(f, r); loadSaved().set(path.basename(f), r); } catch { /* ignore */ }
    }
    return s;
  }
  // 階が決まらないセッションの受け皿。保存せず(再起動で消える)、名前は固定。オフィス本体など実在の階の名前では出さない
  let unknownHint = null;
  function unknownFloor(cwd) {
    let f = floors.get(UNKNOWN_ID);
    if (!f) {
      f = add({ id: UNKNOWN_ID, name: '', color: '', root: null, roster: structuredClone(baseRoster), baseRoster: structuredClone(baseRoster), baseRoot: null });
    }
    f.hidden = false;
    unknownHint = null;
    if (typeof cwd === 'string' && cwd !== '') {
      const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
      const label = cleanLabel(base, NAME_MAX);
      if (label !== null && !PATHY.test(base) && !PATHY.test(label) && isSafeFolderLabel(label)) unknownHint = label;
    }
    return { floor: f, unknown: true };
  }
  // 番号は、ビルに出る(名前を求められる)ときに順に振る。動かない従来のサンプルなどが番号を使わない
  const fictionalOf = (s) => `第${s.no}開発部`;
  // 開いたフォルダの名前(末尾だけ)。ホームそのもの・空・長すぎる・伏せ字に当たる(ユーザー名・キー等)ものは使わず null
  const folderLabelOf = (id) => {
    const root = registry.get(id)?.root;
    if (typeof root !== 'string' || !root) return null;
    try { if (norm(root) === norm(homeDir)) return null; } catch { /* 比べられなければ続ける */ }
    const base = path.basename(root);
    const label = cleanLabel(base, NAME_MAX);
    return label !== null && !PATHY.test(base) && !PATHY.test(label) && isSafeFolderLabel(label) ? label : null; // 全角英数などは NFKC 後の名前を採る
  };
  // 親フォルダ名(同名フロアの見分け用)。ホーム・安全でない名前は null
  const parentLabelOf = (id) => {
    const root = registry.get(id)?.root;
    if (typeof root !== 'string' || !root) return null;
    const parent = path.dirname(root);
    try { if (norm(parent) === norm(homeDir) || norm(parent) === norm(path.dirname(parent))) return null; } catch { return null; }
    const label = cleanLabel(path.basename(parent), NAME_MAX);
    return label !== null && !PATHY.test(path.basename(parent)) && !PATHY.test(label) && !SYNC_OR_STD_FOLDER.test(label) && isSafeFolderLabel(label) ? label : null;
  };
  // 同じ表示名のフロアが2つ以上あるとき、親フォルダ名を添える(だめなら番号)。1つだけなら名前そのまま
  const ownFolderNameOf = (id) => {
    const label = folderLabelOf(id);
    if (label === null) return null;
    const same = [...floors.keys()].filter((k) => folderLabelOf(k) === label);
    if (same.length < 2 || !same.includes(id)) return label;
    const withParent = same.map((k) => { const p = parentLabelOf(k); return p === null ? null : cleanLabel(`${label} · ${p}`, NAME_MAX); });
    if (withParent.every((v) => v !== null) && new Set(withParent).size === withParent.length) return withParent[same.indexOf(id)];
    const idx = same.indexOf(id);
    return idx === 0 ? label : (cleanLabel(`${label} (${idx + 1})`, NAME_MAX) ?? label);
  };
  // 標準の表示・撮影モード・スマホ・外へ出す画像と動画の名前。フォルダ名は使わない
  const nameOf = (id) => { if (id === UNKNOWN_ID) return UNKNOWN_NAME; const s = settingsOf(id, { persist: true }); return s.name ?? fictionalOf(s); };
  // スマホ(遠隔・合言葉つきの自分の端末)の名前。付けた名前 > (設定がオンのときだけ)安全なフォルダ名 > 第N開発部。撮影・標準・シェア画像は使わない。
  // 安全なフォルダ名: folderLabelOf を通った末尾名で、短く、: @ を含まず、ほかのフロアと同じ名前ではないもの(同名は区別に親フォルダ名が要るので出さず第N)
  const PHONE_LABEL_MAX = 16;
  const phoneFolderOf = (id) => {
    const label = folderLabelOf(id);
    if (label === null || [...label].length > PHONE_LABEL_MAX || /[:@]/.test(label) || label.startsWith('.')) return null;
    if ([...floors.keys()].some((k) => k !== id && folderLabelOf(k) === label)) return null;
    return label;
  };
  const phoneNameOf = (id) => { if (id === UNKNOWN_ID) return UNKNOWN_NAME; const s = settingsOf(id, { persist: true }); return s.name ?? (phoneFolderNames() === true ? phoneFolderOf(id) : null) ?? fictionalOf(s); };
  // 自分用の表示(PC の画面だけ)の名前
  // フロア不明は、届いた cwd の末尾だけ(安全な名前のときだけ)を添える。自分用の表示だけ
  const ownNameOf = (id) => { if (id === UNKNOWN_ID) return unknownHint ? (cleanLabel(`${UNKNOWN_NAME}(${unknownHint})`, NAME_MAX) ?? UNKNOWN_NAME) : UNKNOWN_NAME; const s = settingsOf(id, { persist: true }); return s.name ?? ownFolderNameOf(id) ?? fictionalOf(s); };

  function add(info, { demo = false, persist = false } = {}) {
    const f = makeFloor(info);
    f.key = keyOf(info.id);
    f.demo = demo;
    f.hidden = !demo && !persist && (!info.root || info.id === DEFAULT_PROJECT); // 場所の無いもの・従来のサンプル(demo)は、動くまでビルに出さない
    registry.set(info.id, info);
    floors.set(info.id, f);
    byKey.set(f.key, f);
    byAlias.set(aliasOf(info.id), f);
    if (persist) settingsOf(info.id, { persist });
    return f;
  }

  // フロアの場所を設定のファイルに残す(動いて見えるようになったとき)。再起動のあとも、イベントが来る前から階を出すため
  function rememberRoot(id) {
    const root = registry.get(id)?.root;
    if (typeof root !== 'string' || !root || !settingsDir) return;
    const s = settingsOf(id, { persist: true });
    if (s.root === root) return;
    s.root = root;
    const f = settingsFile(id);
    if (f) { try { writeJsonAtomic(f, recOf(s)); loadSaved().set(path.basename(f), recOf(s)); } catch { /* 保存できなくても動かす */ } }
  }
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  // 保存したフロアの場所を、再起動のあとに階として戻す。空席の階(担当は名簿どおり・動きなし)として出す: イベントが来るまで階が消えて見えると、出ない不具合と見分けがつかないため。
  // 場所がもう無い・ホーム・読めないものは戻さない。登録済みの階(demo など)と同じ場所なら、その階を出す(新しい階は作らない)
  // 読み込み時の移行(設計書 9章)。戻さない保存階: ①根が1の決まりで別の根の中に入る(入れ子の階) ②floors-config.json のまとめ元・隠す一覧(振り分けには使わない)
  // ③根の無い保存階 ④場所が無くなった・ホーム。ファイルは消さず(名前・番号もそのまま)、ログに1回だけ一覧を出す。番号は欠番で残す
  function readFloorsConfig() {
    const j = dataDir ? readJson(path.join(dataDir, 'floors-config.json')) : null;
    const set = new Set();
    const add = (v) => { if (typeof v === 'string' && path.isAbsolute(v)) { try { set.add(norm(path.resolve(v))); } catch { /* 無視 */ } } };
    if (j && Array.isArray(j.hidden)) j.hidden.forEach(add);
    if (j && j.merge && typeof j.merge === 'object' && !Array.isArray(j.merge)) Object.keys(j.merge).forEach(add);
    return set;
  }
  function restoreSaved() {
    if (!settingsDir) return;
    const all = [...loadSaved().values()].sort((a, b) => a.no - b.no);
    const cfgSkip = readFloorsConfig();
    const log1 = { nested: [], config: [], noRoot: [] };
    for (const r of all) {
      if (!r.root) { log1.noRoot.push(r.no); continue; }
      let homeSame = false;
      try { homeSame = norm(r.root) === norm(homeDir); } catch { /* 比べられなければ戻さない */ homeSame = true; }
      if (homeSame || isNetworkPath(r.root) || !isDir(r.root)) continue;
      let rn = null;
      try { rn = norm(path.resolve(r.root)); } catch { continue; }
      if (cfgSkip.has(rn)) { log1.config.push(r.no); continue; }
      let outer;
      try { outer = projectRootOf(r.root, homeDir); } catch { continue; }
      if (norm(outer) !== rn) { const to = all.find((x) => x.root && norm(x.root) === norm(outer)); log1.nested.push(to ? `第${r.no}開発部 → 第${to.no}開発部` : `第${r.no}開発部`); continue; }
      const have = [...floors.values()].find((f) => f.info.root && norm(f.info.root) === norm(r.root));
      if (have) { have.hidden = false; continue; }
      if (floors.size >= MAX_FLOORS) break;
      const f = discover({ root: r.root, segment: null });
      autoIds.add(f.info.id);
    }
    if (log1.nested.length) log(`階をまとめました(${log1.nested.join('、')})`);
    if (log1.config.length) log(`階をまとめる設定の保存階は出しません(第${log1.config.join('・')}開発部)`);
    if (log1.noRoot.length) log(`根の無い保存階は出しません(第${log1.noRoot.join('・')}開発部)`);
  }

  // 起動時に登録済みのプロジェクト(projects/ 以下)をフロアにする。restore: 保存したフロアの場所も戻す(デモ・場所を使わない起動は false)
  function init({ restore = false } = {}) { for (const info of registry.values()) add(info); if (restore) restoreSaved(); }

  // 架空のフロア(デモ。既定は3、最大8)。実際の events は流さない
  function addDemo(makeInfo, count = 3) {
    for (const k of DEMO_KEYS.slice(0, Math.max(1, Math.min(DEMO_MAX_FLOORS, count | 0)))) {
      const info = makeInfo(k);
      const s = { no: Number(k.slice(DEMO_PREFIX.length)), name: null, color: null };
      settings.set(info.id, s);
      info.baseRoster = structuredClone(info.roster);
      const f = makeFloor(info);
      f.key = k; f.demo = true; f.hidden = false;
      registry.set(info.id, info);
      floors.set(info.id, f);
      byKey.set(k, f);
      byAlias.set(aliasOf(info.id), f);
    }
  }

  const idFor = (root, segment) => `f${crypto.createHash('sha256').update(root ? norm(root) : `tp:${segment}`).digest('hex').slice(0, 12)}`;
  function discover({ root, segment }) {
    const id = idFor(root, segment);
    if (floors.has(id)) return floors.get(id);
    // 名簿は選んだフォルダの .claude/agents から。名前の許可は、元の名簿(baseRoster)を基準にする(フォルダの定義名・説明文は許可しない)
    const roster = root ? rosterFromFolder(root, baseRoster, { keepNames: false, userAgentsDir }) : structuredClone(baseRoster);
    const info = { id, name: root ? path.basename(root) : '', color: '', root: root ?? null, roster, baseRoster: structuredClone(baseRoster), baseRoot: root ?? null };
    return add(info, { persist: true });
  }

  // 収納: 設定の日数(stowDays)を超えて動きの無い階を、表示だけ隠す。階のデータ・名簿・成果物は消さない。既定は無効。
  // 外すもの: 画面を開いて見ている階(keepVisible)・従来のサンプルと「フロア不明」。動きが記録されていない階は、見た時刻から数える(再起動で一斉に収納しない)
  const stowLogged = new Set();
  let resetStamp = null;
  let resetAt = 0;
  function stowResetAt() {
    if (!dataDir) return 0;
    const file = path.join(dataDir, STOW_RESET_FILE);
    let stamp = 'none';
    try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { /* 無い */ }
    if (stamp !== resetStamp) { resetStamp = stamp; const j = stamp === 'none' ? null : readJson(file); resetAt = j && Number.isFinite(j.at) ? j.at : 0; }
    return resetAt;
  }
  function saveActive(id, s) {
    const f = settingsFile(id);
    if (!f) return;
    s.savedAt = now();
    try { writeJsonAtomic(f, recOf(s)); loadSaved().set(path.basename(f), recOf(s)); } catch { /* 保存できなくても動かす */ }
  }
  function touch(id) {
    if (!(stowDays() > 0)) return; // 無効のときは何も書かない
    const s = settingsOf(id, { persist: true });
    s.lastActive = now();
    stowLogged.delete(id);
    if (s.savedAt === undefined || s.lastActive - s.savedAt >= STOW_SAVE_MIN_MS) saveActive(id, s);
  }
  function isStowed(f) {
    const days = stowDays();
    if (!(days > 0) || f.demo || f.info.id === UNKNOWN_ID) return false;
    const id = f.info.id;
    if (keepVisible().includes(id)) return false;
    const s = settingsOf(id);
    if (!Number.isFinite(s.lastActive)) { s.lastActive = now(); saveActive(id, s); return false; }
    const last = Math.max(s.lastActive, stowResetAt());
    if (now() - last <= days * 86_400_000) return false;
    if (!stowLogged.has(id)) { stowLogged.add(id); log(`階を収納しました(${days}日動きなし): ${fictionalOf(s)}`); }
    return true;
  }

  // ---- 階の決め方(設計書 floor-design.md 1・2章) ----
  // 手がかりの強さ: ①宣言 > ②会話の鍵(sid) > ③起動場所(launchDir) > ④cwd > ⑤transcript の置き場の名前(完全一致・候補1つだけ)。
  // 推測で別の階に入れない。決められなければ捨てる(400)。transcript の名前だけで階を作らない
  const binds = new Map(); // sid -> { id, at }(メモリだけ。7日で忘れる)
  const BIND_TTL_MS = 7 * 86_400_000;
  const BIND_MAX = 5000;
  const bindOf = (sid) => {
    const b = binds.get(sid);
    if (!b) return null;
    if (now() - b.at > BIND_TTL_MS) { binds.delete(sid); return null; }
    return floors.get(b.id) ?? null;
  };
  const bind = (sid, id) => {
    if (binds.has(sid)) return;
    if (binds.size >= BIND_MAX) { for (const [k, v] of binds) if (now() - v.at > BIND_TTL_MS) binds.delete(k); if (binds.size >= BIND_MAX) binds.delete(binds.keys().next().value); }
    binds.set(sid, { id, at: now() });
  };
  const autoIds = new Set(); // 見つけて作った階(projects/ に明示した階ではないもの)
  const isAbs = (v) => typeof v === 'string' && v !== '' && path.isAbsolute(v) && !isNetworkPath(v); // ネットワークの場所は「絶対パスではない」扱い(fs に渡さない)

  // 根に当たる階(あれば)。無ければ作る。階の数の上限は呼び出し側で見る
  const floorOfRoot = (root) => [...floors.values()].find((f) => !f.demo && f.info.root && norm(f.info.root) === norm(root)) ?? null;
  function floorForRoot(root) {
    const have = floorOfRoot(root);
    if (have) { if (have.hidden) { have.hidden = false; rememberRoot(have.info.id); } return { floor: have }; }
    if (floors.size >= MAX_FLOORS) return { status: 429 };
    const f = discover({ root, segment: null });
    autoIds.add(f.info.id);
    rememberRoot(f.info.id);
    return { floor: f };
  }
  // projects/ に根を明示した階(demo を含む)だけを、場所の内側かどうかで引く。見つけて作った階は、根の決まり(projectRootOf)だけで決める(入れ子の登録の順番で変わらないように)
  function explicitFloorOf(place) {
    const reg = new Map([...registry].filter(([id]) => !autoIds.has(id) && !floors.get(id)?.demo));
    const ids = projectsFromOrigin(reg, allowedRoot, { cwd: place });
    if (ids.length !== 1) return null;
    const id = ids[0];
    const root = registry.get(id)?.root;
    // ホームそのもの(またはその上)を根にした階は、場所が根と完全に一致するときだけ。配下まで吸うと別プロジェクトの階が出なくなる
    try {
      const homeN = homeDir ? norm(path.resolve(homeDir)) : null;
      if (homeN !== null && typeof root === 'string') {
        const rel = path.relative(norm(path.resolve(root)), homeN);
        if ((rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) && norm(path.resolve(root)) !== norm(path.resolve(place))) return null;
      }
      // 従来のサンプル(demo)は、場所の根が demo の根そのものでないなら入れない(合わないものを受け皿にしない)
      if (strict && id === DEFAULT_PROJECT && !(typeof root === 'string' && norm(projectRootOf(place, homeDir)) === norm(root))) return null;
    } catch { return null; }
    return floors.get(id) ?? null;
  }
  // 場所が指す階の内部 id(既にある階だけ。作らない)。無ければ null
  function peekPlace(place) {
    const ex = explicitFloorOf(place);
    if (ex) return ex.info.id;
    let root;
    try { root = projectRootOf(place, homeDir); } catch { return null; }
    return floorOfRoot(root)?.info.id ?? null;
  }
  // 場所(起動場所か cwd)から階を決める。{ floor } | { status }
  function floorOfPlace(place) {
    const ex = explicitFloorOf(place);
    if (ex) { if (ex.hidden) { ex.hidden = false; rememberRoot(ex.info.id); } return { floor: ex }; }
    return floorForRoot(projectRootOf(place, homeDir));
  }
  // ⑤ 場所の無い合図: transcript の置き場の名前が、既にある階の根の変換名と完全一致し、候補が1つのときだけ
  function floorOfSegment(segment) {
    const hits = [...floors.values()].filter((f) => !f.demo && f.info.id !== UNKNOWN_ID && f.info.root && norm(claudeDirName(f.info.root)) === segment);
    return hits.length === 1 ? { floor: hits[0] } : { status: 400 };
  }

  // 戻り値: { floor } か { status }(400・404・409・429 で捨てる)。動いた階は「最後の動き」を記録する(収納の判定用)
  function resolveFloor(args) {
    const r = resolveFloorInner(args);
    if (r.floor && !r.floor.demo && r.floor.info.id !== UNKNOWN_ID) {
      touch(r.floor.info.id);
      // 起動場所が入れ子のフォルダのとき、その起動場所の transcript の置き場(完全一致)の使用量の読み取りを許す印。起動場所と食い違う置き場は覚えない
      if (r.launchSeg) (r.floor.info.transcriptSegs ??= new Set()).add(r.launchSeg);
      if (typeof args.sid === 'string' && args.sid) bind(args.sid, r.floor.info.id);
    }
    return r;
  }
  function resolveFloorInner({ project, cwd, launchDir: launchIn, sid, agentId, transcriptPath }) {
    // 相対パスの cwd は、サーバーを起動した場所を基準に解かれて別のフロアに当たってしまうので受けない
    if (typeof cwd === 'string' && cwd !== '' && !path.isAbsolute(cwd)) return strict && (project === undefined || project === null) ? unknownFloor(cwd) : { status: 400 }; // 相対の cwd は階の判定に使わず、「フロア不明」に出す(末尾の名前だけ自分用の表示に添える)
    const launchDir = isAbs(launchIn) ? launchIn : null;
    if (project !== undefined && project !== null && typeof project !== 'string') return { status: 404 };
    const bound = typeof sid === 'string' && sid ? bindOf(sid) : null;
    // strict でない起動(従来・テスト)は、宣言が無ければ従来どおり demo 宛て。strict(本番)は宣言が無ければ鍵・起動場所・cwd から決める
    const declared = typeof project === 'string' ? project : strict ? null : DEFAULT_PROJECT;
    if (declared !== null) {
      const f = floors.get(declared);
      if (!f || f.demo || (strict && declared === DEFAULT_PROJECT)) return { status: 404 };
      // 宣言と、鍵・起動場所・cwd・transcript が指す階が食い違えば捨てる(別プロジェクトの作業を奪わない)。指す階を調べるだけで、階は作らない
      const implied = bound?.info.id ?? (launchDir !== null ? peekPlace(launchDir) : isAbs(cwd) && !agentId ? peekPlace(cwd) : null);
      if (implied !== null && implied !== declared) return { status: 409 };
      if (projectsFromOrigin(registry, allowedRoot, { transcriptPath }).some((id) => id !== declared)) return { status: 409 }; // transcript の置き場(完全一致)が別のプロジェクトのものでも捨てる
      return { floor: f };
    }
    if (bound) { if (bound.hidden) { bound.hidden = false; rememberRoot(bound.info.id); } return { floor: bound }; } // ② 同じ会話は、cwd が何でも最初に決まった階
    // ③ 起動場所 > ④ cwd(親の合図だけ。社員の合図の cwd は作業先なので階の決めには使わない)
    if (launchDir !== null) {
      const seg0 = transcriptSegment(allowedRoot, transcriptPath);
      const res = floorOfPlace(launchDir);
      return res.floor && seg0 !== null && seg0 === norm(claudeDirName(launchDir)) ? { ...res, launchSeg: seg0 } : res;
    }
    const segment = transcriptSegment(allowedRoot, transcriptPath);
    if (typeof transcriptPath === 'string' && transcriptPath !== '' && segment === null) return { status: 400 }; // 読んでよい場所の外
    if (isAbs(cwd)) {
      // 親の合図、または transcript の無い合図(道具・デモ): cwd の根
      if (!agentId || segment === null) return floorOfPlace(cwd);
      // 古い hook(起動場所なし)の社員の合図: ⑤ cwd の祖先のうち、transcript の置き場の名前と完全一致するフォルダ(=起動したフォルダ)。無ければ既にある階の完全一致
      const launched = launchDirContaining(cwd, segment);
      if (launched !== null) { const res = floorOfPlace(launched); return res.floor ? { ...res, launchSeg: segment } : res; }
      return floorOfSegment(segment);
    }
    return segment !== null ? floorOfSegment(segment) : { status: 400 }; // 手がかりが何も無い(利用枠だけの送信など)は階を作らず捨てる
  }

  return {
    floors,
    init,
    addDemo,
    resolveFloor,
    // 道具(tools/*.mjs)が送ってきた場所から、既にある階を引く(階は作らない)。決められなければ { reason }
    floorOfToolPlace(place) {
      if (typeof place !== 'string' || place === '' || place.includes('\0') || !path.isAbsolute(place)) return { reason: '作業フォルダ(cwd)が絶対パスで渡されていません' };
      if (isNetworkPath(place)) return { reason: '作業フォルダ(cwd)にネットワークの場所は使えません' };
      const id = peekPlace(place);
      if (id === null) return { reason: 'この作業フォルダの階がまだありません(このプロジェクトで会話を始めた場所から呼んでください)' };
      const f = floors.get(id);
      if (!f || f.demo || f.info.id === UNKNOWN_ID) return { reason: 'この作業フォルダは、どの階にも結び付いていません' };
      return { floor: f }; // 読み取り専用の引き当て。隠れた階を出す・動いた印(touch)は、本当の動き(合図・カード・成果物の登録)のときにサーバーが付ける
    },
    // 会話(sid)が最初に結び付いた階。/event と /approval-check が引くのと同じ鍵の束縛(階は作らない・読み取りだけ)
    floorOfSid(sid) { const f = typeof sid === 'string' && sid ? bindOf(sid) : null; return f && !f.demo && f.info.id !== UNKNOWN_ID ? f : null; },
    // 道具が本当に何かを登録したとき(カード・成果物・判断・見積・回答)に、階を動いたことにして出す
    markActive(f) { if (f && !f.demo && f.info.id !== UNKNOWN_ID) { if (f.hidden) { f.hidden = false; rememberRoot(f.info.id); } touch(f.info.id); } },
    // 画面から来たキー(fl-…・demo-N)・内部 id・別名(project-…)のどれでも引ける
    byParam(v) {
      if (typeof v !== 'string') return undefined;
      return byKey.get(v) ?? floors.get(v) ?? byAlias.get(v);
    },
    aliasOf,
    byKey: (k) => byKey.get(k),
    nameOf,
    fictionalNameOf: (id) => (id === UNKNOWN_ID ? UNKNOWN_NAME : fictionalOf(settingsOf(id, { persist: true }))),
    ownNameOf,
    phoneNameOf,
    // スマホ用に出してよい安全なフォルダ名か(設定オンで、いまのどれかの階がその名前を出すとき)。出口の伏せ字の例外の判定に使う
    isPhoneFolderLabel: (v) => phoneFolderNames() === true && typeof v === 'string' && [...floors.keys()].some((id) => phoneFolderOf(id) === v && settingsOf(id).name === null),
    // ルートの末尾のフォルダ名だけ(パスは含めない)。ホーム・安全でない名前は null。/projects などの自分用の表示用
    folderNameOf: (id) => folderLabelOf(id),
    // 利用者が付けた名前(付けていなければ null)。設定欄に出す値
    customNameOf: (id) => id === UNKNOWN_ID ? null : settingsOf(id, { persist: true }).name,
    colorOf: (id) => settingsOf(id).color,
    setFloorColor(id, v) {
      if (id === UNKNOWN_ID) return null;
      if (v !== '' && !FLOOR_COLORS.includes(v)) return null;
      const s = settingsOf(id, { persist: true });
      s.color = v === '' ? null : v;
      const f = settingsFile(id);
      if (f) { try { writeJsonAtomic(f, recOf(s)); } catch { /* ignore */ } }
      return s.color ?? '';
    },
    company: () => company,
    setCompany(v) {
      // 空欄で保存したら、架空の既定の社名に戻す(CM-07)
      const c = typeof v === 'string' && v.trim() === '' ? DEFAULT_COMPANY : cleanLabel(v, COMPANY_MAX);
      if (c === null) return null;
      company = c; saveBuilding();
      return c;
    },
    // 付けた名前を外す(設定欄で空欄にして保存したとき)。自分用の表示ではフォルダ名、撮影モードなどでは「第N開発部」に戻る
    clearFloorName(id) {
      if (id === UNKNOWN_ID) return '';
      const s = settingsOf(id);
      s.name = null;
      const f = settingsFile(id);
      if (f) { try { writeJsonAtomic(f, recOf(s)); } catch { /* ignore */ } }
      return '';
    },
    setFloorName(id, v) {
      if (id === UNKNOWN_ID) return null;
      const n = cleanLabel(v, NAME_MAX);
      if (n === null) return null;
      const s = settingsOf(id);
      s.name = n;
      const f = settingsFile(id);
      if (f) { try { writeJsonAtomic(f, recOf(s)); } catch { /* ignore */ } }
      return n;
    },
    // 並びは保存した番号(no)の昇順。番号のある階どうしだけ入れ替え、デモ・不明の階の位置は動かさない(番号を新しく取らない)
    visible: () => {
      const list = [...floors.values()].filter((f) => !f.hidden && !isStowed(f));
      const slots = list.map((f, i) => ({ i, no: settings.get(f.info.id)?.no })).filter((x) => Number.isInteger(x.no));
      const sorted = slots.map((x) => list[x.i]).sort((a, b) => settings.get(a.info.id).no - settings.get(b.info.id).no);
      slots.forEach((x, k) => { list[x.i] = sorted[k]; });
      return list;
    },
  };
}
