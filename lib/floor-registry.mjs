// フロアの決定と自動発見、フロアごとの設定(名前)、ビル全体の設定(社名)。
// 1フロア=1プロジェクト。hook から来たイベントの宣言(--project)・cwd・transcript から、1つのフロアを決める。決められなければ理由を返して捨てる。
// フロア名(nameOf)は、利用者が付けた名前 > 「第N開発部」。標準の表示・撮影モード・スマホ・シェア画像・日報・タイムラプスはこれだけを使う。
// 自分用の表示(ownNameOf。PC の画面だけ)は、付けた名前 > 開いたフォルダの名前(cwd の末尾だけ。安全な名前のときだけ) > 「第N開発部」。パス全体は使わない。設定はフロアごとに別のファイルに持つ。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DEFAULT_PROJECT, projectsFromOrigin, transcriptInProject, claudeDirName } from './projects.mjs';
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
const norm = (p) => normPath(p);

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
const SYNC_OR_STD_FOLDER = /^(?:(?:onedrive|dropbox|google\s?drive|icloud(?:\s?drive)?)(?![a-z0-9])|(?:documents|desktop|my drive|ドキュメント|デスクトップ|マイドライブ)$)/i;

// 保存するフロアの場所(絶対パス)。ファイルは dataDir の中だけに置き、画面・スマホ・外へは送らない
const rootOk = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 1024 && !v.includes('\0') && path.isAbsolute(v) ? v : null);
const recOf = (s) => ({ no: s.no, name: s.name, color: s.color, ...(s.root ? { root: s.root } : {}) });

const writeJsonAtomic = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
};
const readJson = (file) => { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; } };

// セッションの cwd から、そのプロジェクトのルート(.git か .claude/agents があるいちばん近い親)。見つからなければ cwd 自身。
// ホームとその上の親は採用しない: ホームの .claude/agents は全体の担当の置き場で、プロジェクトの印ではない
export function projectRootOf(cwd, home = os.homedir()) {
  let dir = path.resolve(cwd);
  const start = dir;
  let homeN = null;
  try { homeN = home ? norm(path.resolve(home)) : null; } catch { /* 比べられなければ除外なし */ }
  const isHomeOrAbove = (d) => {
    if (homeN === null) return false;
    const n = norm(d);
    if (n === homeN) return true;
    const rel = path.relative(n, homeN);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  for (let i = 0; i < 12; i++) {
    if (isHomeOrAbove(dir)) break; // これより上は探さない
    try { if (fs.existsSync(path.join(dir, '.git')) || fs.existsSync(path.join(dir, '.claude', 'agents'))) return dir; } catch { /* 次へ */ }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return start;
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
export function createFloorRegistry({ registry, allowedRoot, dataDir = null, baseRoster, strict = false, makeFloor, isSafeFolderLabel = () => false, homeDir = os.homedir(), userAgentsDir = null, phoneFolderNames = () => false }) {
  const floors = new Map(); // 内部 id -> フロア
  const settingsDir = dataDir ? path.join(dataDir, 'floors') : null;
  const buildingFile = dataDir ? path.join(dataDir, 'building.json') : null;
  const building = (buildingFile && readJson(buildingFile)) || {};
  const keySalt = typeof building.salt === 'string' && building.salt.length >= 16 ? building.salt : crypto.randomBytes(16).toString('hex');
  let company = cleanLabel(building.company, COMPANY_MAX) ?? DEFAULT_COMPANY;
  const saveBuilding = () => { if (buildingFile) { try { writeJsonAtomic(buildingFile, { salt: keySalt, company }); } catch { /* 保存できなくても動かす */ } } };
  if (buildingFile && building.salt !== keySalt) saveBuilding();
  const settings = new Map(); // 内部 id -> { no, name|null }
  const aliases = new Map(); // transcript のフォルダ名 -> 内部 id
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
      recs.push({ n, file, t, no, rec: { no, name: cleanLabel(j.name, NAME_MAX), color: FLOOR_COLORS.includes(j.color) ? j.color : null, root: rootOk(j.root) }, changed: no === null });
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
    s = rec ? { no: rec.no, name: rec.name, color: rec.color, root: rec.root ?? null } : { no: nextNo(), name: null, color: null, root: null };
    settings.set(id, s);
    if (persist && f && !rec) {
      const r = recOf(s);
      try { writeJsonAtomic(f, r); loadSaved().set(path.basename(f), r); } catch { /* ignore */ }
    }
    return s;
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
  const nameOf = (id) => { const s = settingsOf(id, { persist: true }); return s.name ?? fictionalOf(s); };
  // スマホ(遠隔・合言葉つきの自分の端末)の名前。付けた名前 > (設定がオンのときだけ)安全なフォルダ名 > 第N開発部。撮影・標準・シェア画像は使わない。
  // 安全なフォルダ名: folderLabelOf を通った末尾名で、短く、: @ を含まず、ほかのフロアと同じ名前ではないもの(同名は区別に親フォルダ名が要るので出さず第N)
  const PHONE_LABEL_MAX = 16;
  const phoneFolderOf = (id) => {
    const label = folderLabelOf(id);
    if (label === null || [...label].length > PHONE_LABEL_MAX || /[:@]/.test(label) || label.startsWith('.')) return null;
    if ([...floors.keys()].some((k) => k !== id && folderLabelOf(k) === label)) return null;
    return label;
  };
  const phoneNameOf = (id) => { const s = settingsOf(id, { persist: true }); return s.name ?? (phoneFolderNames() === true ? phoneFolderOf(id) : null) ?? fictionalOf(s); };
  // 自分用の表示(PC の画面だけ)の名前
  const ownNameOf = (id) => { const s = settingsOf(id, { persist: true }); return s.name ?? ownFolderNameOf(id) ?? fictionalOf(s); };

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
  function restoreSaved() {
    if (!settingsDir) return;
    const recs = [...loadSaved().values()].filter((r) => r.root).sort((a, b) => a.no - b.no);
    for (const r of recs) {
      let homeSame = false;
      try { homeSame = norm(r.root) === norm(homeDir); } catch { /* 比べられなければ戻さない */ homeSame = true; }
      if (homeSame || !isDir(r.root)) continue;
      const have = [...floors.values()].find((f) => f.info.root && norm(f.info.root) === norm(r.root));
      if (have) { have.hidden = false; continue; }
      if (floors.size >= MAX_FLOORS) break;
      discover({ root: r.root, segment: null });
    }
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

  // 戻り値: { floor } か { status }(400・404・409・429 で捨てる)
  function resolveFloor({ project, cwd: cwdIn, transcriptPath }) {
    // 相対パスの cwd は、サーバーを起動した場所を基準に解かれて別のフロアに当たってしまうので受けない
    if (typeof cwdIn === 'string' && cwdIn !== '' && !path.isAbsolute(cwdIn)) return { status: 400 };
    // cwd が、transcript を作った起動フォルダの「中」(別リポジトリの worktree など)なら、起動フォルダからの合図として扱う。
    // 登録済みのフロア(中のリポジトリ自身のもの)に先に当たらないよう、フロアを決める前に cwd を起動フォルダに置き換える。transcript の場所・宣言との照合はそのまま行う
    let cwd = cwdIn;
    if (typeof cwd === 'string' && cwd !== '' && typeof transcriptPath === 'string' && transcriptPath) {
      const rel = path.relative(path.resolve(allowedRoot), path.resolve(transcriptPath));
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel) && !transcriptInProject(allowedRoot, projectRootOf(cwd, homeDir), transcriptPath)) {
        cwd = launchDirContaining(cwd, norm(rel.split(path.sep)[0])) ?? cwd;
      }
    }
    let origin = projectsFromOrigin(registry, allowedRoot, { cwd, transcriptPath });
    // ホームそのもの(またはその上)を根にした保存済みの階は、cwd が根と完全に一致するときだけ合流させる。
    // 配下の cwd まで吸うと、まだ見つかっていない別プロジェクトの階が出なくなる(配下は projectRootOf の根で別の階にする)
    if (origin.length > 0 && typeof cwd === 'string' && cwd !== '' && path.isAbsolute(cwd)) {
      const cwdN = norm(path.resolve(cwd));
      const homeN = homeDir ? norm(path.resolve(homeDir)) : null;
      const broad = (r) => {
        if (homeN === null || typeof r !== 'string' || !r) return false;
        const rn = norm(path.resolve(r));
        const rel = path.relative(rn, homeN);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      };
      origin = origin.filter((id) => { const r = registry.get(id)?.root; return !(broad(r) && norm(path.resolve(r)) !== cwdN); });
    }
    // 従来のサンプル(demo)の根が、本物のプロジェクトの親などと重なると、中の別プロジェクトが demo に合流して階が減る。
    // 本番(strict)では、cwd から決めた根が demo の根そのものでないなら demo に入れず、別のフロアとして見つける
    if (strict && origin.includes(DEFAULT_PROJECT) && typeof cwd === 'string' && cwd !== '' && path.isAbsolute(cwd)) {
      const demoRoot = registry.get(DEFAULT_PROJECT)?.root;
      let same = true;
      try { same = typeof demoRoot === 'string' && norm(projectRootOf(cwd, homeDir)) === norm(demoRoot); } catch { /* 比べられなければ従来どおり */ }
      if (!same) origin = origin.filter((id) => id !== DEFAULT_PROJECT);
    }
    // strict でない起動(従来・テスト)は、宣言が無ければ従来どおり demo 宛て。strict(本番)は宣言が無ければ cwd・transcript から決める
    if (project !== undefined && project !== null && typeof project !== 'string') return { status: 404 };
    const declared = typeof project === 'string' ? project : strict ? null : DEFAULT_PROJECT;
    if (declared !== null) {
      const f = floors.get(declared);
      if (!f || f.demo || (strict && declared === DEFAULT_PROJECT)) return { status: 404 };
      if (origin.some((id) => id !== declared)) return { status: 409 };
      return { floor: f };
    }
    if (origin.length > 1) return { status: 409 };
    if (origin.length === 1) { const f0 = floors.get(origin[0]); if (f0.hidden) { f0.hidden = false; rememberRoot(origin[0]); } return { floor: f0 }; }
    // 自動発見
    const hasCwd = typeof cwd === 'string' && cwd !== '' && path.isAbsolute(cwd);
    if (typeof cwd === 'string' && cwd !== '' && !hasCwd) return { status: 400 };
    let segment = null;
    if (typeof transcriptPath === 'string' && transcriptPath) {
      const rel = path.relative(path.resolve(allowedRoot), path.resolve(transcriptPath));
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return { status: 400 }; // 読んでよい場所の外
      segment = norm(rel.split(path.sep)[0]);
    }
    if (!hasCwd && segment === null) return { status: 400 };
    let root = null;
    if (hasCwd) {
      root = projectRootOf(cwd, homeDir);
      if (segment !== null && !transcriptInProject(allowedRoot, root, transcriptPath)) return { status: 409 }; // cwd と transcript が別のプロジェクトを指す
    } else if (aliases.has(segment)) return { floor: floors.get(aliases.get(segment)) };
    if (!floors.has(idFor(root, segment)) && floors.size >= MAX_FLOORS) return { status: 429 };
    const f = discover({ root, segment });
    rememberRoot(f.info.id);
    if (segment !== null) aliases.set(segment, f.info.id);
    return { floor: f };
  }

  return {
    floors,
    init,
    addDemo,
    resolveFloor,
    // 画面から来たキー(fl-…・demo-N)・内部 id・別名(project-…)のどれでも引ける
    byParam(v) {
      if (typeof v !== 'string') return undefined;
      return byKey.get(v) ?? floors.get(v) ?? byAlias.get(v);
    },
    aliasOf,
    byKey: (k) => byKey.get(k),
    nameOf,
    fictionalNameOf: (id) => fictionalOf(settingsOf(id, { persist: true })),
    ownNameOf,
    phoneNameOf,
    // スマホ用に出してよい安全なフォルダ名か(設定オンで、いまのどれかの階がその名前を出すとき)。出口の伏せ字の例外の判定に使う
    isPhoneFolderLabel: (v) => phoneFolderNames() === true && typeof v === 'string' && [...floors.keys()].some((id) => phoneFolderOf(id) === v && settingsOf(id).name === null),
    // ルートの末尾のフォルダ名だけ(パスは含めない)。ホーム・安全でない名前は null。/projects などの自分用の表示用
    folderNameOf: (id) => folderLabelOf(id),
    // 利用者が付けた名前(付けていなければ null)。設定欄に出す値
    customNameOf: (id) => settingsOf(id, { persist: true }).name,
    colorOf: (id) => settingsOf(id).color,
    setFloorColor(id, v) {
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
      const s = settingsOf(id);
      s.name = null;
      const f = settingsFile(id);
      if (f) { try { writeJsonAtomic(f, recOf(s)); } catch { /* ignore */ } }
      return '';
    },
    setFloorName(id, v) {
      const n = cleanLabel(v, NAME_MAX);
      if (n === null) return null;
      const s = settingsOf(id);
      s.name = n;
      const f = settingsFile(id);
      if (f) { try { writeJsonAtomic(f, recOf(s)); } catch { /* ignore */ } }
      return n;
    },
    visible: () => [...floors.values()].filter((f) => !f.hidden),
  };
}
