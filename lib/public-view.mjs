// 標準の表示(撮影・シェアしても安全な表示)でブラウザへ送るデータを、許可リストで組み立てる。
// 伏せ字(拒否リスト)は新しい書き方が出るたびに漏れたため、送る項目を型で決めて作り直す方式にした。
// 出してよいもの: 名簿の表示名(利用者が元の名簿に入れた担当の名前・役割・愛称・部署・社名と、このツールが作る名前)、作業の状態、件数・時間・トークン量・利用枠・金額の目安、
// ファイルの種類(拡張子。決まった一覧のものだけ)、ツールの種類、決まった型の文。
// Claude が書いた文章・指示文・コマンド・ファイル名・フォルダ名・コミット文・ファイルの中身は、どの項目にも入れない。

import crypto from 'node:crypto';
import { NAME_POOL, BUCHO_POOL, THEME_IDS } from './roster-from-folder.mjs';
import { THEMES } from './themes.mjs';
import { JOBS_MAX as PC_JOBS_MAX } from './pc-jobs.mjs';
import { cleanSchedule } from './schedule.mjs';
import { toPublicView as meetingPublicRows, KINDS as MEETING_KINDS, DECISIONS as MEETING_DECISIONS } from './meetings.mjs';
import { toPublicView as evalPublicRows, BOSS_ITEMS, REVIEWER_LABELS, REVIEWER_OTHER } from './evaluations.mjs';

// ---- 決まった値の一覧 ----
export const TOOL_KINDS = ['read', 'write', 'run', 'search', 'other'];
const TOOL_SET = new Set(TOOL_KINDS);
// 画面の雰囲気(テーマ)。名簿の theme は利用者の自由な文字列なので、決まった一覧の値だけ送る
export const VIEW_THEMES = ['default', ...THEME_IDS];
export const viewTheme = (t) => (typeof t === 'string' && VIEW_THEMES.includes(t) ? t : 'default');
const TOOL_OF = {
  Read: 'read', NotebookRead: 'read',
  Write: 'write', Edit: 'write', MultiEdit: 'write', NotebookEdit: 'write',
  Bash: 'run', PowerShell: 'run', BashOutput: 'run',
  Grep: 'search', Glob: 'search', LS: 'search', WebSearch: 'search', WebFetch: 'search', ToolSearch: 'search',
};
export const toolKindOf = (name) => (typeof name === 'string' && Object.hasOwn(TOOL_OF, name) ? TOOL_OF[name] : 'other');
const TOOL_DOING = { read: 'ファイルを読み込み中', write: 'ファイルを編集中', run: 'コマンドを実行中', search: '検索中', other: '作業中' }; // 「…を読んでいます」の形は伏せ字の保険がファイル名とみなすので使わない
const TOOL_DONE = { read: 'ファイルを読みました', write: 'ファイルを書きました', run: 'コマンドを実行しました', search: '検索しました', other: '作業を進めました' };
const TOOL_PERMIT = { read: 'ファイルの読み取り', write: 'ファイルの書き込み', run: 'コマンドの実行', search: '検索', other: '操作' };

// 拡張子は、よくある種類の一覧にあるものだけ(任意の短い英数字を通すと、名前を拡張子に見せかけて出せるため)
export const KNOWN_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonl', 'md', 'mdx', 'txt', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'vue', 'svelte',
  'py', 'ipynb', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'dart', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'php', 'lua', 'r', 'scala', 'sql',
  'sh', 'bash', 'zsh', 'ps1', 'psm1', 'bat', 'cmd', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'csv', 'tsv', 'log', 'lock',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'bmp', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'rtf',
  'mp4', 'mov', 'webm', 'mp3', 'wav', 'ogg', 'zip', 'gz', 'tar', 'wasm', 'map', 'env', 'gitignore', 'dockerfile', 'tf', 'proto', 'graphql',
]);
// ファイル名・パス -> '.ts' など(一覧にない・取れないときは '')
export function extOf(v) {
  const base = String(v ?? '').trim().split(/[\\/]/).pop() ?? '';
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(base);
  const e = m ? m[1].toLowerCase() : '';
  return e && KNOWN_EXTS.has(e) ? `.${e}` : '';
}
const cleanExt = (e) => (typeof e === 'string' && /^\.[a-z0-9]{1,10}$/.test(e) && KNOWN_EXTS.has(e.slice(1)) ? e : '');
const extNote = (e) => (cleanExt(e) ? `${e} の` : '');

const MEMBER_STATUS = new Set(['idle', 'working', 'waiting', 'done']);
const ACTIVITY_KINDS = new Set(['prompt', 'delegate', 'tool', 'done', 'stop']);
const COLUMNS = new Set(['working', 'waiting', 'reviewing', 'done']);
const WAIT_KINDS = new Set(['permission', 'question', 'idle', 'other']);
const WAIT_TEXT = { question: '質問への回答待ち', idle: '社長の次の指示待ち', other: '社長の確認待ち' };
const INSTR_STATUS = new Set(['queued', 'assigning', 'working', 'done']);
const SOURCES = new Set(['office', 'terminal', 'hook', 'remote']);
const DECISION_MODES = new Set(['choice', 'open', 'terminal']);
const DECISION_STATUS = new Set(['pending', 'answered', 'confirming', 'resolved']);
const ANSWER_STATUS = new Set(['new', 'read']);
const DELIVERABLE_STATUS = new Set(['new', 'opened', 'approving', 'rejecting', 'approved', 'rejected', 'dismissed']);
const DELIVERABLE_KINDS = new Set(['video', 'pdf', 'pptx', 'xlsx', 'html', 'doc', 'image', 'other']);
const EVENT_KINDS = new Set(['prompt', 'delegate', 'todo', 'subagent_start', 'tool', 'subagent_done', 'ask', 'waiting', 'stop', 'say', 'answer', 'quota', 'session_start', 'inbox', 'answer-read', 'decision', 'estimate', 'deliverable', 'project']);
const APPROVAL_TIERS = new Set(['heavy', 'critical']);
const APPROVAL_STEPS = new Set(['card', 'confirm', 'grace', 'approved', 'rejected', 'expired', 'mismatch']);
const CHECK_NAMES = new Set(['access-auditor', 'pc-impact-checker', 'privacy-checker']);
// 席・担当の種類の識別子(名簿の値。名簿に無い定義名は、このあとの別名の置き換えで agent-… になる)
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

// 決まった型の文(画面に出る本文はここで作るものだけ)
export const FIXED = {
  instruction: '社長の指示(内容は自分用の表示で確認できます)',
  question: '社長からの質問',
  answer: '部長が回答しました(内容は自分用の表示で確認できます)',
  talk: '部長が社長に報告しました',
  card: '作業',
  bossCard: '社長の指示',
  review: '担当の成果物',
  decisionChoice: '判断待ち',
  decisionOpen: '確認待ち',
  estimate: '作業の見積もり',
  approval: '重い操作の承認(内容は自分用の表示で確認できます)',
  amount: '(金額)',
  word: '(伏せ字)',
  postText: '(投稿文は自分用の表示で確認できます)',
  snsDraft: 'SNS投稿の下書き',
  output: '(結果は自分用の表示で確認できます)',
  snsError: '保存に失敗しました',
  failed: 'できませんでした',
};
// やりとり履歴の吹き出し(標準・撮影)。要約文の代わりに、向きだけで決まる文を出す
export const EXCHANGE_TEXT = { to: '依頼を送りました', back: '報告が届きました' };
const HISTORY_PUBLIC_MAX = 30;
// 評価の項目名のうち、そのまま出してよいもの。ほかは「項目N」(評価者が自由に書く語なので、名前などが紛れても出さない)
export const EVAL_LABELS = new Set([...BOSS_ITEMS, '正確さ', '速さ', '丁寧さ', '品質', '安全', '報告', '指示の理解', 'わかりやすさ']);
const EVAL_HISTORY_MAX = 30;
const REVIEW_MAX = 10;
const REVIEW_ROLES = new Set([...Object.values(REVIEWER_LABELS), REVIEWER_OTHER]);
const reviewRole = (v) => (typeof v === 'string' && REVIEW_ROLES.has(v) ? v : REVIEWER_OTHER);
// 部長の席の吹き出しのうち、元から決まった文のもの(そのまま出してよい)
const FIXED_BUBBLES = new Set(['タスクを振っています', 'ご判断をお待ちしています', '社長の次の指示待ち', '指示を受けました', 'できました', '作業中', '確認待ち']);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);
const bool = (v) => v === true;
const pick = (v, set, fallback) => (typeof v === 'string' && set.has(v) ? v : fallback);
const id = (v) => (typeof v === 'string' && SAFE_ID.test(v) ? v : null);
const numMap = (o, keyOk) => Object.fromEntries(Object.entries(o && typeof o === 'object' ? o : {}).filter(([k, v]) => keyOk(k) && num(v) !== null));
// 数値の集計を、キーを置き換えながら足し合わせる(別名が重なったら合計)
const numMapBy = (o, keyOf) => {
  const out = {};
  for (const [k, v] of Object.entries(o && typeof o === 'object' ? o : {})) { const nk = keyOf(k); if (nk && num(v) !== null) out[nk] = (out[nk] ?? 0) + v; }
  return out;
};

// ---- 名前と識別子の許可リスト ----
// 届いた snapshot から許可名を集めると、担当の定義ファイルの説明文(description)や定義名がそのまま「名簿の名前」として通ってしまう。
// そこで、利用者が表示用に入れた元の名簿(roster.json / project.json)と、このツールが作る名前・決まった語だけを許可する
const alt = (xs) => xs.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
const THEME_LIST = Object.values(THEMES);
const GEN_NAME = new RegExp(`^(?:(?:${alt([...NAME_POOL, ...THEME_LIST.flatMap((t) => [...t.nicknames, ...(t.extraNicknames ?? [])])])})\\d{0,3}(?:くん|さん)|(?:${alt([...BUCHO_POOL, ...THEME_LIST.flatMap((t) => t.nicknames)])})(?:${alt(['部長', ...THEME_LIST.map((t) => t.managerTitle)])})|応援\\d{1,3}|担当\\d{1,3})$`);
const FIXED_NAMES = ['部長', '社長', '担当', '応援スタッフ', '会議テーブル', 'dev', 'research', 'support', 'rest', '広報係',
  ...THEME_LIST.flatMap((t) => [t.company, ...Object.values(t.depts).flatMap((d) => [d, `開発・${d}`, `調査・${d}`])])];
// Claude Code の組み込みの担当の種類と、画面の決まった席
const BUILTIN_IDS = ['bucho', 'president', 'general-purpose', 'researcher', 'Explore', 'Plan', 'statusline-setup', 'output-style-setup'];

// rosters: 元の名簿(利用者が入れたもの)の一覧。salt: 別名を作る鍵(サーバーの起動ごとに作り直す。別名から元の名前を逆算させない)
export function createViewPolicy({ rosters = [], salt = crypto.randomBytes(16) } = {}) {
  const names = new Set(FIXED_NAMES);
  const ids = new Set(BUILTIN_IDS);
  for (const r of rosters) {
    if (!r || typeof r !== 'object') continue;
    if (typeof r.company === 'string' && r.company) names.add(r.company.slice(0, 40));
    for (const m of Array.isArray(r.members) ? r.members : []) {
      for (const k of ['name', 'role', 'nickname', 'dept']) if (typeof m?.[k] === 'string' && m[k]) names.add(m[k]);
      for (const t of [m?.seat, m?.type, ...(Array.isArray(m?.types) ? m.types : [])]) if (typeof t === 'string' && SAFE_ID.test(t)) ids.add(t);
    }
    for (const h of Array.isArray(r.helperSeats) ? r.helperSeats : []) if (typeof h?.nickname === 'string' && h.nickname) names.add(h.nickname);
  }
  const alias = (prefix, v) => `${prefix}-${crypto.createHmac('sha256', salt).update(v).digest('hex').slice(0, 10)}`;
  return {
    nameOk: (v) => typeof v === 'string' && v !== '' && (names.has(v) || GEN_NAME.test(v)),
    // 席・担当の種類: 元の名簿・組み込みのものだけそのまま。ほかの定義名は同じ起動の間だけ一定の別名(画面は同じ値どうしで席を合わせる)
    seatId: (v) => (typeof v !== 'string' || !SAFE_ID.test(v) ? null : ids.has(v) || /^helper-\d{1,3}$/.test(v) ? v : alias('agent', v)),
    // 担当の実行ID: 形が何であれ常に別名(イベントどうしの対応だけ保つ)
    agentId: (v) => (typeof v === 'string' && SAFE_ID.test(v) ? alias('a', v) : null),
  };
}
const DEFAULT_POLICY = createViewPolicy();
const deptOf = (d, nameOk) => (nameOk(d) ? d : /^(dev|開発)/.test(String(d ?? '')) ? 'dev' : /^(research|調査)/.test(String(d ?? '')) ? 'research' : null);

// 活動ログ1行(状態の構造化した項目から、決まった型の文を作る)
function activityText(a) {
  const who = a.who;
  switch (a.kind) {
    case 'prompt': return a.notice ? '担当の報告を受け取りました' : '社長の指示を受けました';
    case 'delegate': return a.to ? `${a.to}に作業を依頼しました` : '担当に作業を依頼しました';
    case 'tool': return `${extNote(a.ext)}${TOOL_DONE[pick(a.tool, TOOL_SET, 'other')]}`;
    case 'done': return '作業が完了しました';
    case 'stop': return '作業を終えて社長に報告しました';
    default: return who ? '作業を進めました' : '';
  }
}
function doingText(a) {
  if (!a) return '';
  if (a.kind === 'tool') return `${extNote(a.ext)}${TOOL_DOING[pick(a.tool, TOOL_SET, 'other')]}`;
  if (a.kind === 'delegate') return a.to ? `${a.to}に依頼しています` : '担当に依頼しています';
  if (a.kind === 'prompt') return a.notice ? '報告を確認しています' : '指示を受けました';
  return '';
}

export function publicWaiting(w) {
  if (!w || typeof w !== 'object') return null;
  const kind = pick(w.kind, WAIT_KINDS, 'other');
  const text = kind === 'permission' ? `${TOOL_PERMIT[pick(w.tool, TOOL_SET, 'other')]}の許可待ち` : WAIT_TEXT[kind];
  return { kind, text, detail: '', since: num(w.since) };
}

export function publicUsage(u, policy = DEFAULT_POLICY) {
  if (!u || typeof u !== 'object') return u ?? null;
  const t = u.tokens && typeof u.tokens === 'object' ? u.tokens : {};
  return {
    tokens: numMap(t, (k) => ['input', 'output', 'cacheWrite', 'cacheRead', 'total'].includes(k)),
    usd: null, jpy: null, // 金額は自分用の表示だけ(標準・撮影・スマホには出さない)
    unpricedModels: Array.isArray(u.unpricedModels) ? u.unpricedModels.map(() => '(不明なモデル)') : [], // 件数だけ(画面は有無だけ見る)
    bySeat: numMapBy(u.bySeat, policy.seatId),
    skippedFiles: int(u.skippedFiles) ?? 0,
  };
}

const quota = (q) => {
  if (!q || typeof q !== 'object') return null;
  const w = (x) => (x && typeof x === 'object' ? { pct: num(x.pct), resetsAt: num(x.resetsAt) } : null);
  return { fiveHour: w(q.fiveHour), sevenDay: w(q.sevenDay), updatedAt: num(q.updatedAt) };
};

// 社長の snapshot(PC 用・遠隔用のどちらでもよい) -> 標準の表示の snapshot。入力に無い項目は足さない
export function publicSnapshot(snap, policy = DEFAULT_POLICY) {
  if (!snap || typeof snap !== 'object') return snap;
  const seatId = policy.seatId;
  // 許可名でない愛称は「担当1」などの決まった名前に置き換え、活動ログ・看板の名前もそれに合わせる
  const alias = new Map();
  for (const m of Array.isArray(snap.members) ? snap.members : []) {
    const nick = m?.nickname;
    if (typeof nick === 'string' && nick && !policy.nameOk(nick) && !alias.has(nick)) alias.set(nick, `担当${alias.size + 1}`);
  }
  const nameOk = (v, fb = '担当') => (policy.nameOk(v) ? v : alias.get(v) ?? fb);
  const out = {};
  const has = (k) => Object.hasOwn(snap, k);
  const activity = Array.isArray(snap.activity) ? snap.activity.filter((a) => a && typeof a === 'object') : [];
  // activity は新しい順。依頼先の名前(to)も許可名に置き換えてから渡す(吹き出しに説明文の役名が出ないように)
  const lastBy = (nick) => { const a = activity.find((x) => x.who === nick); return a && { ...a, to: a.to ? nameOk(a.to) : '' }; };

  if (has('snsCounts')) out.snsCounts = { pending: int(snap.snsCounts?.pending) ?? 0, posted: int(snap.snsCounts?.posted) ?? 0 };
  if (has('snsError')) out.snsError = snap.snsError ? FIXED.snsError : null;
  if (has('deliverableCount')) out.deliverableCount = int(snap.deliverableCount) ?? 0;
  if (has('deliverables')) out.deliverables = (Array.isArray(snap.deliverables) ? snap.deliverables : []).map((d) => {
    const ext = extOf(d?.fileName);
    return {
      id: id(d?.id), title: d?.sns ? FIXED.snsDraft : `成果物${ext ? `(${ext})` : ''}`, kind: pick(d?.kind, DELIVERABLE_KINDS, 'other'),
      fileName: `(ファイル)${ext}`, note: '', createdAt: num(d?.createdAt), status: pick(d?.status, DELIVERABLE_STATUS, 'new'),
      openedAt: num(d?.openedAt), removeAt: num(d?.removeAt), confirmAt: num(d?.confirmAt), approvedAt: num(d?.approvedAt), rejectedAt: num(d?.rejectedAt),
      rejectedHasComment: bool(d?.rejectedHasComment), ...(d?.candidate === true ? { candidate: true } : {}), sns: bool(d?.sns), postText: d?.sns ? FIXED.postText : '', posted: bool(d?.posted), postedAt: num(d?.postedAt),
    };
  });
  if (has('delegation')) out.delegation = snap.delegation ? { seq: int(snap.delegation.seq), seat: seatId(snap.delegation.seat), ...(Object.hasOwn(snap.delegation, 'type') ? { type: seatId(snap.delegation.type) } : {}) } : null;
  if (has('pendingDecisions')) out.pendingDecisions = int(snap.pendingDecisions) ?? 0;
  if (has('waiting')) out.waiting = publicWaiting(snap.waiting);
  if (has('activity')) out.activity = activity.map((a) => {
    const kind = pick(a.kind, ACTIVITY_KINDS, 'tool');
    const who = nameOk(a.who);
    return { ts: num(a.ts), who, kind, text: activityText({ ...a, kind, who, to: a.to ? nameOk(a.to) : '' }) };
  });
  if (has('talk')) out.talk = (Array.isArray(snap.talk) ? snap.talk : []).map((t) => ({ ts: num(t?.ts), who: nameOk(t?.who, '部長'), seat: seatId(t?.seat), text: FIXED.talk }));
  if (has('reviewing')) {
    const r = snap.reviewing;
    out.reviewing = r && typeof r === 'object' ? { target: FIXED.review, by: r.by ? nameOk(r.by) : null, file: r.file ? `(ファイル)${extOf(r.file)}` : null, since: num(r.since) } : null;
  }
  if (has('answers')) out.answers = (Array.isArray(snap.answers) ? snap.answers : []).map((a) => ({ id: id(a?.id), askedAt: num(a?.askedAt), question: FIXED.question, answer: FIXED.answer, by: nameOk(a?.by, '部長'), seat: seatId(a?.seat), status: pick(a?.status, ANSWER_STATUS, 'new') }));
  if (has('quota')) out.quota = quota(snap.quota);
  if (has('members')) out.members = (Array.isArray(snap.members) ? snap.members : []).map((m) => {
    const status = pick(m?.status, MEMBER_STATUS, 'idle');
    const raw = typeof m?.bubble === 'string' ? m.bubble : '';
    let bubble = '';
    if (status === 'working') bubble = (m.seat === 'bucho' && FIXED_BUBBLES.has(raw) ? raw : doingText(lastBy(m.nickname))) || '作業中';
    else if (status === 'waiting') bubble = m.seat === 'bucho' && FIXED_BUBBLES.has(raw) ? raw : '確認待ち';
    else if (status === 'done') bubble = 'できました';
    else if (m?.seat === 'bucho' && raw) bubble = FIXED_BUBBLES.has(raw) ? raw : (lastBy(m.nickname)?.kind === 'stop' ? '作業が終わりました' : '');
    const p = m?.progress;
    return {
      seat: seatId(m?.seat), role: m?.role == null ? null : nameOk(m.role), ...(typeof m?.roleFull === 'string' && nameOk(m.roleFull) === m.roleFull ? { roleFull: m.roleFull } : {}), ...(typeof m?.extType === 'string' && policy.seatId(m.extType) === m.extType ? { extType: m.extType } : {}), nickname: m?.nickname == null ? null : nameOk(m.nickname), dept: deptOf(m?.dept, policy.nameOk), name: m?.name == null ? null : nameOk(m.name),
      // 休み席の目印と、定時の係の「次の出番」だけは、撮影・スマホにも出す(文言は安全な短い日本語だけ通す。週報の文・数字は出さない)
      ...(m?.rest === true ? { rest: true } : {}), ...(cleanSchedule(m?.schedule) ? { schedule: cleanSchedule(m.schedule) } : {}), status, bubble, count: int(m?.count) ?? 0,
      ...(m?.progressState === 'preparing' || m?.progressState === 'none' ? { progressState: m.progressState, ...(int(m?.workedMin) !== null ? { workedMin: int(m.workedMin) } : {}) } : {}),
      ...(m?.etaEstimate && typeof m.etaEstimate === 'object' && int(m.etaEstimate.min) !== null ? { etaEstimate: { min: Math.min(999, Math.max(0, int(m.etaEstimate.min))), basis: m.etaEstimate.basis === 'history' ? 'history' : 'default', ...(m.etaEstimate.re === true ? { re: true, ...(m.etaEstimate.guess === true ? { guess: true } : {}) } : {}) } } : {}),
      progress: p && typeof p === 'object' ? { pct: num(p.pct), percent: num(p.pct), ...(p.soon === true ? { soon: true } : {}), ...(p.basis === 'agents' ? { basis: 'agents' } : {}), ...(Object.hasOwn(p, 'done') ? { done: int(p.done), total: int(p.total), current: '', updatedAt: num(p.updatedAt), etaMin: int(p.etaMin) } : {}) } : null,
      // 履歴は向きと時刻だけ。要約文(text)・取れた元(source)は送らない
      ...(Array.isArray(m?.history) ? { history: m.history.filter((h) => h && typeof h === 'object').slice(-HISTORY_PUBLIC_MAX).map((h) => { const dir = h.dir === 'back' ? 'back' : 'to'; return { t: num(h.t), dir, text: EXCHANGE_TEXT[dir] }; }) } : {}),
    };
  });
  if (has('board')) out.board = (Array.isArray(snap.board) ? snap.board : []).map((c) => {
    const owner = nameOk(c?.owner);
    return {
      id: id(c?.id), title: owner === '部長' ? FIXED.bossCard : `${owner}の${FIXED.card}`, owner, column: pick(c?.column, COLUMNS, 'working'),
      ...(num(c?.pct) !== null ? { pct: num(c.pct) } : {}),
      ...(c?.reviewBy ? { reviewBy: nameOk(c.reviewBy) } : {}), ...(c?.reviewFile ? { reviewFile: `(ファイル)${extOf(c.reviewFile)}` } : {}),
      ...(c?.waitText ? { waitText: publicWaiting(snap.waiting)?.text ?? WAIT_TEXT.other } : {}),
    };
  });
  if (has('decisions')) out.decisions = (Array.isArray(snap.decisions) ? snap.decisions : []).map((d) => {
    const mode = pick(d?.mode, DECISION_MODES, 'choice');
    return {
      id: id(d?.id), source: pick(d?.source, SOURCES, 'hook'), mode, status: pick(d?.status, DECISION_STATUS, 'pending'), header: '',
      question: mode === 'choice' ? FIXED.decisionChoice : FIXED.decisionOpen,
      options: (Array.isArray(d?.options) ? d.options : []).map((_, i) => ({ label: `選択肢${i + 1}`, description: '' })),
      multiSelect: bool(d?.multiSelect), askedAt: num(d?.askedAt),
      ...(Object.hasOwn(d ?? {}, 'choice') ? { choice: int(d.choice) } : {}), ...(Object.hasOwn(d ?? {}, 'confirmAt') ? { confirmAt: num(d.confirmAt) } : {}),
      ...(Object.hasOwn(d ?? {}, 'allowOther') ? { allowOther: bool(d.allowOther) } : {}), ...(Object.hasOwn(d ?? {}, 'pickedOther') ? { pickedOther: bool(d.pickedOther) } : {}),
      ...(Object.hasOwn(d ?? {}, 'answeredOther') ? { answeredOther: bool(d.answeredOther) } : {}),
    };
  });
  const instr = (i) => ({ id: id(i?.id), text: FIXED.instruction, ts: num(i?.ts), source: pick(i?.source, SOURCES, 'terminal'), status: pick(i?.status, INSTR_STATUS, 'working') });
  if (has('instructions')) out.instructions = (Array.isArray(snap.instructions) ? snap.instructions : []).map(instr);
  if (has('instruction')) out.instruction = snap.instruction ? instr(snap.instruction) : null;
  if (has('counters')) out.counters = numMap(snap.counters, (k) => ['tools', 'delegates', 'startedAt'].includes(k));
  if (has('log')) out.log = [...(out.activity ?? [])].reverse().map((a) => ({ ts: a.ts, who: a.who, text: a.text })); // 本文は活動ログと同じ決まった型の文
  if (has('stats')) {
    const st = snap.stats ?? {};
    out.stats = { rush: st.rush === true, arrivals: int(st.arrivals) ?? 0, arrivedSeats: (Array.isArray(st.arrivedSeats) ? st.arrivedSeats : []).map(seatId).filter(Boolean), doneBySeat: numMapBy(st.doneBySeat, seatId) };
  }
  if (has('nicknames')) out.nicknames = Object.fromEntries(Object.entries(snap.nicknames ?? {}).filter(([k, v]) => policy.nameOk(k) && policy.nameOk(v)));
  if (has('company')) { const c = typeof snap.company === 'string' ? snap.company.slice(0, 40) : ''; out.company = policy.nameOk(c) ? c : ''; } // 利用者が表示用に入れた社名・テーマの社名だけ(フォルダ名は出さない)
  if (has('theme')) out.theme = viewTheme(snap.theme);
  if (has('snsGraceMs')) out.snsGraceMs = num(snap.snsGraceMs);
  if (has('usage')) out.usage = publicUsage(snap.usage, policy);
  if (has('estimates')) out.estimates = (Array.isArray(snap.estimates) ? snap.estimates : []).map(publicEstimate);
  if (has('approvals')) out.approvals = (Array.isArray(snap.approvals) ? snap.approvals : []).map((a) => ({
    id: id(a?.id), kind: 'approve', tier: pick(a?.tier, APPROVAL_TIERS, 'heavy'), commandText: FIXED.approval, target: '',
    ...(a?.amount ? { amount: FIXED.amount } : {}), reversible: bool(a?.reversible),
    checks: (Array.isArray(a?.checks) ? a.checks : []).map((c) => ({ name: pick(c?.name, CHECK_NAMES, 'privacy-checker'), ok: c?.ok === true ? true : c?.ok === false ? false : null })),
    note: '', ...(a?.confirmWord ? { confirmWord: a?.amount ? FIXED.amount : FIXED.word } : {}),
    expiresAt: num(a?.expiresAt), step: pick(a?.step, APPROVAL_STEPS, 'card'), graceUntil: num(a?.graceUntil),
  }));
  // 遠隔の状態は有効かどうかの真偽だけ。URL・QR・警告文・切り替えの可否は自分用の表示だけ(ここには入れない)
  if (has('remote')) out.remote = { enabled: bool(snap.remote?.enabled) };
  if (has('approvalOn')) out.approvalOn = bool(snap.approvalOn);
  if (has('showTodayLeft')) out.showTodayLeft = bool(snap.showTodayLeft);
  if (has('approvalPending')) out.approvalPending = int(snap.approvalPending) ?? 0;
  if (has('evaluations')) out.evaluations = publicEvaluations(snap.evaluations, policy);
  if (has('meetings')) out.meetings = publicMeetings(snap.meetings);
  // PC作業中: 許可リスト。detail は出さない。worker は、含まれる社員の愛称を別名の仕組み(許可名ならそのまま・それ以外は担当N)に通し、分からなければ「担当」
  if (has('pcJobs')) out.pcJobs = (Array.isArray(snap.pcJobs) ? snap.pcJobs : []).filter((j) => j && typeof j === 'object' && id(j.id)).slice(0, PC_JOBS_MAX).map((j) => {
    const w = typeof j.worker === 'string' ? j.worker : '';
    const nick = (Array.isArray(snap.members) ? snap.members : []).map((m) => m?.nickname).find((n) => typeof n === 'string' && n && (w.includes(n) || (n.replace(/(くん|さん|部長)$/, '').length >= 2 && w.includes(n.replace(/(くん|さん|部長)$/, '')))));
    return { id: j.id, title: '', worker: nick ? nameOk(nick) : '担当', seat: seatId(j.seat), percent: num(j.percent), remainingMin: num(j.remainingMin), startedAt: num(j.startedAt), updatedAt: num(j.updatedAt), stale: bool(j.stale) };
  });
  if (has('inbox')) out.inbox ={ pending: int(snap.inbox?.pending) ?? 0, listening: bool(snap.inbox?.listening), canSend: bool(snap.inbox?.canSend), ...(Object.hasOwn(snap.inbox ?? {}, 'canInstruct') ? { canInstruct: bool(snap.inbox.canInstruct) } : {}) };
  return out;
}

// 評価(標準・撮影・スマホ): 点数・差・6点未満の印・時刻(数値)・席だけ。good・improve・task・by・target の文は出さない。
// 入力は自分用の形 { staff: [latestByTarget の1件 + seat], bossReport }。時刻は文字列で送らず、数値(ms)にする
const evalLabel = (k, i) => (typeof k === 'string' && EVAL_LABELS.has(k) ? k : `項目${i + 1}`);
const evalTime = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
// 加点・減点: 件数と +点・−点の合計の数字だけ。理由の文(why)は出さない。固定ラベルは画面側で付ける
const publicAdjust = (list) => {
  const a = (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object' && typeof x.pts === 'number' && Number.isFinite(x.pts)).slice(0, 20);
  return { count: a.length, pts: Math.round(a.reduce((s, x) => s + x.pts, 0) * 100) / 100 };
};
export function publicEvaluations(ev, policy = DEFAULT_POLICY) {
  const e = ev && typeof ev === 'object' ? ev : {};
  const list = (Array.isArray(e.staff) ? e.staff : []).filter((s) => s && typeof s === 'object' && s.latest && typeof s.latest === 'object' && s.latest.scores && typeof s.latest.scores === 'object');
  // 席との結びつけは、自分用の形で決めた seat を、標準の表示の席の別名に通したものだけ
  const rows = evalPublicRows(list, { labelOf: (_t, i) => (typeof list[i].seat === 'string' ? list[i].seat : null) });
  const staff = rows.map((r, i) => ({
    index: i, seat: r.ref ? policy.seatId(r.ref) : null, t: evalTime(r.time), total: num(r.total), diffTotal: num(r.diff?.total), low: bool(r.low),
    items: Object.entries(r.scores ?? {}).map(([k, v], j) => ({ label: evalLabel(k, j), score: num(v), diff: num(r.diff?.scores?.[k]) })),
    bonus: publicAdjust(list[i].latest.bonus), penalty: publicAdjust(list[i].latest.penalty),
    ...(list[i].auto === true ? { auto: true } : {}), // hook の事実だけから作った目安の印(画面に「自動(目安)」と出す)
  }));
  const b = e.bossReport && typeof e.bossReport === 'object' && e.bossReport.latest ? e.bossReport : null;
  const boss = b ? {
    seat: 'bucho', t: evalTime(b.latest.time), total: num(b.total), totalDiff: num(b.totalDiff), totalLow: bool(b.totalLow),
    items: (Array.isArray(b.items) ? b.items : []).map((it, j) => ({ label: evalLabel(it?.name, j), score: num(it?.score), previous: num(it?.previous), diff: num(it?.diff), low: bool(it?.low) })),
    bonus: publicAdjust(b.latest.bonus), penalty: publicAdjust(b.latest.penalty),
    history: (Array.isArray(b.history) ? b.history : []).slice(-EVAL_HISTORY_MAX).map((h) => ({ t: evalTime(h?.time), total: num(h?.total) })),
    ...(b.auto === true ? { auto: true } : {}),
  } : null;
  // 採点(動画など): 点数・周・時刻・役職名の固定ラベルだけ。target・理由・良かった点・直す点・担当名は出さない
  const reviews = (Array.isArray(e.reviews) ? e.reviews : []).filter((r) => r && typeof r === 'object').slice(0, REVIEW_MAX).map((r, i) => ({
    index: i, deliverableId: id(r.deliverableId), latestRound: int(r.latestRound), average: num(r.average), averageDiff: num(r.averageDiff),
    reviewers: (Array.isArray(r.byReviewer) ? r.byReviewer : []).slice(0, 10).map((x) => ({
      role: reviewRole(x?.role), total: num(x?.total), diff: num(x?.diff), round: int(x?.round), t: evalTime(x?.time),
      items: Object.entries(x?.scores && typeof x.scores === 'object' ? x.scores : {}).map(([k, v], j) => ({ label: evalLabel(k, j), score: num(v) })),
    })),
    rounds: (Array.isArray(r.rounds) ? r.rounds : []).slice(-EVAL_HISTORY_MAX).map((o) => ({
      round: int(o?.round), average: num(o?.average),
      reviewers: (Array.isArray(o?.byReviewer) ? o.byReviewer : []).slice(0, 10).map((x) => ({ role: reviewRole(x?.role), total: num(x?.total) })),
    })),
  }));
  return { staff, boss, reviews };
}

// 役員会議(標準・撮影・スマホ): 役職名・立場・決まった12個の文・決定・why の固定文だけ。意見・議事録の自由記述は出さない
// 入力は自分用の形 { list: [...], stage }。list の中身は lib/meetings.mjs の toPublicView(許可リスト)にだけ通す
const MEETING_LIST_MAX = 50;
export function publicMeetings(m) {
  const e = m && typeof m === 'object' ? m : {};
  const list = (Array.isArray(e.list) ? e.list : []).filter((x) => x && typeof x === 'object' && Array.isArray(x.attendees)).slice(0, MEETING_LIST_MAX);
  const s = e.stage && typeof e.stage === 'object' ? e.stage : null;
  const stage = s && MEETING_KINDS.includes(s.kind) ? { id: id(s.id), kind: s.kind, decision: s.auto === true ? null : pick(s.decision, new Set(MEETING_DECISIONS), 'do'), t: num(s.t), startedAt: num(s.startedAt), reviewDeferred: bool(s.reviewDeferred), ...(s.auto === true ? { auto: true } : {}) } : null;
  // id・時刻・週は、読み込んだ行の自由な文字列をそのまま出さず、形を確かめた値にする
  const rows = meetingPublicRows(list).map((r) => ({ ...r, id: id(r.id), t: evalTime(r.time), time: undefined, week: typeof r.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.week) ? r.week : null }));
  return { list: rows.filter((r) => r.id).map(({ time: _t, ...r }) => r), stage };
}

export function publicEstimate(e) {
  const n = (k) => num(e?.[k]);
  return { id: id(e?.id), ts: n('ts'), title: FIXED.estimate, note: '', ...(e?.auto === true ? { auto: true, predictedMin: n('predictedMin'), actualMin: n('actualMin') } : {}), tokens: n('tokens'), fiveHourPct: n('fiveHourPct'), weekPct: n('weekPct'), actualTokens: n('actualTokens'), actualFiveHourPct: n('actualFiveHourPct'), actualWeekPct: n('actualWeekPct'), done: bool(e?.done) };
}

// SSE の通知1件。画面の動きに要る項目(種類・担当の識別子・委任番号)だけ。本文は空
export function publicEvent(ev, policy = DEFAULT_POLICY) {
  if (!ev || typeof ev !== 'object') return ev;
  const { seatId } = policy;
  const out = { ts: num(ev.ts), kind: pick(ev.kind, EVENT_KINDS, 'other'), agentId: policy.agentId(ev.agentId), agentType: seatId(ev.agentType), text: '', title: '', body: '' };
  if (Object.hasOwn(ev, 'targetType')) out.targetType = seatId(ev.targetType);
  if (ev.delegation && typeof ev.delegation === 'object') out.delegation = { seq: int(ev.delegation.seq), seat: seatId(ev.delegation.seat), ...(Object.hasOwn(ev.delegation, 'type') ? { type: seatId(ev.delegation.type) } : {}) };
  if (ev.kind === 'tool') out.toolKind = toolKindOf(ev.toolName);
  return out;
}

// SSE の1通(名前ごとに形を決める)。policy は createViewPolicy で作ったもの(元の名簿に合わせた許可名・席の別名)
export function publicMessage(name, data, policy = DEFAULT_POLICY) {
  if (name === 'snapshot') return publicSnapshot(data, policy);
  if (name === 'office') return { event: publicEvent(data?.event, policy), snapshot: publicSnapshot(data?.snapshot, policy) };
  if (name === 'usage') return publicUsage(data, policy);
  return {};
}

// サーバーの決まった文(理由)。一覧に無いものは「できませんでした」
const FIXED_REASONS = new Set([
  'パスが不正です', 'ファイルが見つかりません', 'プロジェクトの外のファイルは開けません', 'この場所のファイルは開けません', '通常のファイルではありません', 'この種類のファイルは開けません',
  '絶対パスで指定してください', 'フォルダではありません', '開けないフォルダです', 'ドライブ直下は選べません。その中のフォルダを選んでください',
  'sns は true / false で指定してください', 'category が不正です', '投稿文が不正です', '投稿文に使えない文字があります', '投稿文はSNS用(sns: true)のときだけ付けられます',
  'ファイルを開けません(移動・変更された可能性があります)', 'テストの中からは実行しません', '実行できませんでした',
]);
const reasonOk = (s) => FIXED_REASONS.has(s) || /^投稿文は\d{1,5}文字までです$/.test(s) || /^\d{1,4}秒で打ち切りました$/.test(s);
// 値が識別子・状態などの短い記号であってよい項目
const TOKEN_KEYS = new Set(['id', 'error', 'state', 'step', 'kind', 'tier', 'status', 'result', 'source', 'mode', 'seat']);

// JSON 応答(小さな API)。数値・真偽はそのまま、文字列は項目ごとに決めた形のものだけ残す
export function publicJson(v, key = '') {
  if (v === null || typeof v === 'number' || typeof v === 'boolean') return typeof v === 'number' && !Number.isFinite(v) ? null : v;
  if (Array.isArray(v)) return v.map((x) => publicJson(x, key));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, publicJson(x, k)]));
  if (typeof v !== 'string') return null;
  if (key === 'theme') return viewTheme(v);
  if (TOKEN_KEYS.has(key)) return /^[A-Za-z0-9_.:-]{1,40}$/.test(v) ? v : '';
  if (key === 'reason') return reasonOk(v) ? v : FIXED.failed;
  if (key === 'output') return FIXED.output;
  return '';
}

