// イベントの許可リストと、認証情報の伏せ字(サーバー側の最後の防衛線。hook 側でも同じ関数を使う)。
import { redactDeep as redactAll, stripPasteMarks, fixGarble, isGarbageOnly } from './redact.mjs';

export const REDACTED = '(伏せ字)';

// state.applyEvent が扱う種類。これ以外は受けない
export const EVENT_KINDS = new Set(['prompt', 'delegate', 'todo', 'subagent_start', 'subagent_done', 'tool', 'ask', 'waiting', 'stop', 'say', 'answer', 'quota', 'session_start', 'job_end', 'file']);

const NOTICE_KINDS = new Set(['say', 'ask', 'waiting']);

// 受けてよい項目(未知の項目は落とす)。source / instrId はサーバー内部だけが付けるので入れない。
// cwd は発信元の確認にだけ使い、state には渡さない
export const EVENT_FIELDS = new Set(['ts', 'kind', 'project', 'cwd', 'agentId', 'agentType', 'text', 'title', 'body', 'toolName', 'toolArg', 'questions', 'message', 'notifType', 'transcriptPath', 'agentTranscriptPath', 'targetType', 'startSource', 'sessionKey', 'reply', 'replyBody', 'replySource', 'todoTotal', 'todoDone', 'todoCurrent', 'todoOp', 'todoItems', 'todoTaskId', 'todoStatus', 'who', 'question', 'answer', 'fiveHour', 'sevenDay', 'sid', 'launchDir', 'dk', 'jobKey', 'jobBg', 'filePath']);

// .env / .env.local など(前後が区切りのもの)、.dev.vars 系、KEY=・TOKEN=・SECRET= 形式、Bearer、秘密鍵、主要なトークンの接頭辞
const SECRET_PATTERNS = [
  /(?:^|[^A-Za-z0-9_])\.env(?:\.[A-Za-z0-9_.-]+)?(?![A-Za-z0-9_])/i,
  /\.dev\.vars/i,
  /[A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD)[A-Za-z0-9_]*\s*=\s*\S/i,
  /["'](?:api[_-]?key|token|secret|password|access[_-]?key)["']\s*:\s*["']\S/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk|ghp|gho|github_pat|xox[bp])[-_][A-Za-z0-9_-]{20,}/,
];

// filePath(PostToolUse の Write/Edit の対象)は成果物の候補の検査にだけ使い、画面へは出さない
const PATH_FIELDS = new Set(['cwd', 'launchDir', 'transcriptPath', 'agentTranscriptPath', 'filePath']);
// 会話の鍵・重複の見分けは16桁の16進だけを通す(中身は持たない)
const HEX16 = /^[0-9a-f]{16}$/;

export const hasSecret = (s) => typeof s === 'string' && SECRET_PATTERNS.some((re) => re.test(s));
const redact = (s) => (hasSecret(s) ? REDACTED : s);

function redactDeep(v, depth = 0) {
  if (typeof v === 'string') return redact(v);
  if (depth > 4) return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactDeep(x, depth + 1)]));
  return v;
}

// 許可リストの項目だけを残し、文字列は認証情報らしければ丸ごと伏せ字にし、さらに共通の伏せ字(パス・内部タグ・メール・コマンド全文)をかける。kind が許可外なら null
// cwd・transcriptPath・agentTranscriptPath は、サーバーが読む場所の照合に使うので値は変えない(画面へは出口で落とす)
// 受け口の掃除: 貼り付けの印(中身は残す)と文字化け(U+FFFD の連続→「…」)。伏せ字より前にかける
const tidy = (v, depth = 0) => {
  if (typeof v === 'string') return fixGarble(stripPasteMarks(v));
  if (depth > 4) return v;
  if (Array.isArray(v)) return v.map((x) => tidy(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tidy(x, depth + 1)]));
  return v;
};

export function sanitizeEvent(ev) {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev) || !EVENT_KINDS.has(ev.kind)) return null;
  // 通知の本文が化けだけ(読める文字が無い)なら、出さない。ただし状態を動かす合図(stop など)まで捨てると席が working のまま残るので、本文だけ空にして受ける
  if (isGarbageOnly(ev.text) || isGarbageOnly(ev.message)) {
    if (NOTICE_KINDS.has(ev.kind)) return null;
    ev = { ...ev, ...(isGarbageOnly(ev.text) ? { text: '' } : {}), ...(isGarbageOnly(ev.message) ? { message: '' } : {}) };
  }
  const keep = {};
  const rest = {};
  for (const [k, v] of Object.entries(ev)) {
    if (!EVENT_FIELDS.has(k)) continue;
    if (k === 'sid' || k === 'dk' || k === 'jobKey') { if (typeof v === 'string' && HEX16.test(v)) keep[k] = v; continue; }
    if (k === 'kind' || k === 'project' || PATH_FIELDS.has(k)) keep[k] = v;
    else rest[k] = redactDeep(tidy(v));
  }
  return { ...redactAll(rest), ...keep };
}
