import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { redactText, clipRedacted, commandKind, commandLabel, stripPasteMarks } from './redact.mjs';

export function shorten(s, n) {
  const t = String(s ?? '').replace(/\r?\n/g, ' ');
  return clipRedacted(t, n, { ellipsis: '…' });
}

export const INSTRUCTION_MAX = 300;

// 内部の通知・配管(<task-notification> 等。伏せ字済みの「(タスク通知…」「(システム通知)」も含む)で始まる入力か
// 社長の指示ではないので、生の XML は画面にもログにも出さない
export const NOTICE_TEXT = '(タスク通知)';
export const isInternalPrompt = (v) => /^\s*(?:<(?:task-notification|system-reminder)\b|\(タスク通知|\(システム通知\))/i.test(String(v ?? ''));

// 指示本文は改行を残して300字まで(…は付けない)。サロゲートペアを割らないよう文字単位で切る
export function clipInstruction(v) {
  return typeof v === 'string' ? clipRedacted(v, INSTRUCTION_MAX) : '';
}

// 一覧用の指示本文。改行は空白にして100字まで
export const LIST_TEXT_MAX = 100;
export const clipListText = (v) => (typeof v === 'string' ? clipRedacted(v.replace(/\s*\n\s*/g, ' ').trim(), LIST_TEXT_MAX) : '');

// 部長の吹き出し・通知ログの文。hook経由と画面から取り出した指示で同じ文にする
export const promptText = (body) => `社長から『${shorten(body, 24)}』の指示を受けました`;
export const stopText = (instructionText) => `『${shorten(instructionText, 16)}』の作業が終わりました。社長に報告します`;

const str = (v, n) => (typeof v === 'string' ? shorten(v, n) : '');

// AskUserQuestion の入力を表示用に丸める。仕様外の入力でも例外を出さず、使える質問だけ残す
export function sanitizeQuestions(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const q of raw.slice(0, 4)) {
    if (!q || typeof q !== 'object' || typeof q.question !== 'string' || !q.question.trim()) continue;
    const options = (Array.isArray(q.options) ? q.options : [])
      .filter((o) => o && typeof o === 'object' && typeof o.label === 'string' && o.label.trim())
      .slice(0, 4)
      .map((o) => ({ label: str(o.label, 40), description: str(o.description, 120) }));
    out.push({ question: str(q.question, 200), header: str(q.header, 20), options, multiSelect: q.multiSelect === true });
  }
  return out;
}

// Windows とそれ以外のパスが混在するため両方の区切りで分ける
const baseName = (p) => String(p ?? '').split(/[\\/]/).pop();

function describeTool(name, input) {
  switch (name) {
    case 'Read': return `${baseName(input.file_path)}を読んでいます`;
    case 'Write':
    case 'Edit': return `${baseName(input.file_path)}を書いています`;
    case 'NotebookEdit': return `${baseName(input.notebook_path)}を書いています`;
    case 'Bash':
    case 'PowerShell': return `コマンド実行(${commandKind(input.command)})`; // 全文は、パスや秘密が混ざるので出さない
    case 'Grep':
    case 'Glob': return 'ファイルを探しています';
    case 'WebSearch':
    case 'WebFetch': return 'Webで調べています';
    default: return `${name}を使っています`;
  }
}

// 活動ログ用。Bash はコマンドの先頭、ファイル系はファイル名だけ(出力・本文は扱わない)
function toolArg(name, input) {
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit': return baseName(input.file_path);
    case 'NotebookEdit': return baseName(input.notebook_path);
    case 'Bash':
    case 'PowerShell': return commandLabel(input.command);
    default: return '';
  }
}

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed']);
const TODO_PARSE_MAX = 200;

// TodoWrite の tool_input.todos[]({ content, status: pending|in_progress|completed, activeForm })から、
// 件数・完了数・進行中の見出しだけを抜く(各項目の全文は送らない)。使える項目が無ければ null
export function summarizeTodos(todos) {
  if (!Array.isArray(todos)) return null;
  let total = 0;
  let done = 0;
  let current = '';
  const items = [];
  for (const t of todos.slice(0, TODO_PARSE_MAX)) {
    if (!t || typeof t !== 'object' || !TODO_STATUSES.has(t.status)) continue;
    total++;
    if (items.length < TODO_ITEMS_MAX) items.push(todoItem(t.content, t.activeForm, t.status));
    if (t.status === 'completed') done++;
    if (t.status === 'in_progress' && !current) {
      const label = typeof t.activeForm === 'string' && t.activeForm.trim() ? t.activeForm : typeof t.content === 'string' ? t.content : '';
      current = summarizeExchange(label);
    }
  }
  return total ? { total, done, current, items } : null;
}

// 自分用の一覧に出す1項目(各40字・伏せ字済み)。画面の標準・撮影・スマホには出さない
const TODO_ITEMS_MAX = 50;
const flat40 = (v) => summarizeExchange(v); // パス・タグ・メール等も伏せる共通関数。40字
const todoItem = (content, activeForm, status) => ({ content: flat40(content), activeForm: flat40(activeForm), status });

// タスクの道具(TaskCreate: { subject, description, activeForm } / TaskUpdate: { taskId, status: pending|in_progress|completed|deleted, subject?, activeForm? })の差分。
// 形は Claude Code の仕様の記憶による(公式 hooks 文書に TaskCreate/TaskUpdate の tool_input の記載が見つからず、実イベントでも未確認)。作成で付く id は結果(PostToolUse)でしか分からないため、状態側は通し番号と仮定し、合わなければ % を出さない
export function summarizeTaskTool(name, ti) {
  if (!ti || typeof ti !== 'object') return null;
  if (name === 'TaskCreate') {
    const content = typeof ti.subject === 'string' ? ti.subject : typeof ti.content === 'string' ? ti.content : '';
    return content.trim() ? { todoOp: 'create', todoItems: [todoItem(content, ti.activeForm, 'pending')] } : null;
  }
  if (name === 'TaskUpdate') {
    const rawId = ti.taskId ?? ti.task_id ?? ti.id; // 公式文書に形の記載が無く未確認のため、近い名前も受ける
    const id = typeof rawId === 'string' || typeof rawId === 'number' ? String(rawId).slice(0, 20) : '';
    const st = ti.status;
    if (!id || (st !== undefined && !TASK_UPDATE_STATUSES.has(st))) return null;
    return { todoOp: 'update', todoTaskId: id, ...(st ? { todoStatus: st } : {}) };
  }
  return null;
}
const TASK_UPDATE_STATUSES = new Set(['pending', 'in_progress', 'completed', 'deleted']);

// やりとり履歴の要約。伏せ字の共通関数を通してから40字に切る(切った後にもう一度伏せる)
export const HISTORY_TEXT_MAX = 40;
export const DONE_FALLBACK_TEXT = 'できました';
export const summarizeExchange = (v) => {
  if (typeof v !== 'string') return '';
  const flat = redactText(clipRedacted(v.replace(/\s+/g, ' ').trim(), 400));
  return clipRedacted(flat.trim(), HISTORY_TEXT_MAX);
};

// 自分用の詳細パネルだけに出す本文(先頭600字・伏せ字済み)。標準・撮影・スマホの許可リストには入れない
export const BODY_VIEW_MAX = 600;
export const summarizeBody = (v) => {
  if (typeof v !== 'string') return '';
  const flat = redactText(clipRedacted(v.replace(/\s+/g, ' ').trim(), BODY_VIEW_MAX));
  return clipRedacted(flat.trim(), BODY_VIEW_MAX);
};

const TRANSCRIPT_TAIL_BYTES = 64 * 1024;

// 担当の transcript(jsonl、自分のPCのファイル)の末尾だけを読み、最後のアシスタントの文を返す。読めなければ ''(例外にしない)
function lastAssistantText(p) {
  let fd;
  try {
    if (typeof p !== 'string' || !/\.jsonl$/i.test(p)) return '';
    fd = fs.openSync(p, 'r');
    const { size } = fs.fstatSync(fd);
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    if (start > 0) lines.shift(); // 途中から読んだ先頭行は欠けている
    for (let i = lines.length - 1; i >= 0; i--) {
      const raw = lines[i];
      if (!raw || !raw.includes('"assistant"')) continue;
      let o;
      try { o = JSON.parse(raw); } catch { continue; }
      if (o?.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
      const parts = o.message.content.filter((b) => b?.type === 'text' && typeof b.text === 'string' && b.text.trim()).map((b) => b.text.trim());
      if (parts.length) return parts.join(' ');
    }
    return '';
  } catch { return ''; } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* 閉じられなくてよい */ }
  }
}

// 担当→部長の返事の要約と、取れた元(message: hook が渡した文 / transcript / fixed: 取れなかった固定文)
export function replyOf(input) {
  const fromMsg = summarizeExchange(input.last_assistant_message);
  if (fromMsg) return { reply: fromMsg, replyBody: summarizeBody(input.last_assistant_message), replySource: 'message' };
  const trText = lastAssistantText(input.agent_transcript_path);
  const fromTr = summarizeExchange(trText);
  if (fromTr) return { reply: fromTr, replyBody: summarizeBody(trText), replySource: 'transcript' };
  return { reply: DONE_FALLBACK_TEXT, replySource: 'fixed' };
}


// ---- 決まり書き無しで出す「長いコマンド・PC作業中」の印 ----
// 長いコマンド = Bash で run_in_background が真、または timeout が 120000ms 以上。開始(PreToolUse)と完了(PostToolUse)を同じ鍵で対にする。
// 鍵は tool_use_id(あれば)か、無いときは道具名+入力のハッシュ。生の id・コマンドは送らない。入力の形は Claude Code の版で変わりうるので、何が無くても落ちない
export const LONG_BASH_MS = 120_000;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export function longBash(input) {
  const ti = isObj(input?.tool_input) ? input.tool_input : null;
  if (!ti || input.tool_name !== 'Bash') return null;
  const bg = ti.run_in_background === true;
  const t = Number(ti.timeout);
  if (!bg && !(Number.isFinite(t) && t >= LONG_BASH_MS)) return null;
  let basis;
  try { basis = typeof input.tool_use_id === 'string' && input.tool_use_id ? `id:${input.tool_use_id.slice(0, 200)}` : `in:${JSON.stringify(ti)}`; } catch { return null; }
  return { key: createHash('sha256').update(`job:${basis}`).digest('hex').slice(0, 16), bg };
}

// 最後の返事(Stop)。hook が渡した最後の文があればそれ、無ければ transcript の末尾だけ読む。伏せ字して300字。無ければ ''
export const ANSWER_MAX = 300;
export function lastReplyOf(input) {
  const pick = (t) => { const flat = typeof t === 'string' ? redactText(clipRedacted(t.replace(/\s+/g, ' ').trim(), 600)) : ''; return clipRedacted(flat.trim(), ANSWER_MAX); };
  return pick(input.last_assistant_message) || pick(lastAssistantText(input.transcript_path));
}

// 成果物の候補(PostToolUse の Write/Edit)。対象のパスだけ送る(本文は扱わない)
const FILE_TOOLS = new Set(['Write', 'Edit']);

export function toOfficeEvent(input, now) {
  if (!input || typeof input !== 'object') return null;
  const common = {
    ts: now,
    agentId: input.agent_id ?? null,
    agentType: input.agent_type ?? null,
    transcriptPath: input.transcript_path ?? null,
    agentTranscriptPath: input.agent_transcript_path ?? null,
  };
  const make = (kind, text, extra = {}) => ({ ts: common.ts, kind, agentId: common.agentId, agentType: common.agentType, text, ...extra, transcriptPath: common.transcriptPath, agentTranscriptPath: common.agentTranscriptPath });

  switch (input.hook_event_name) {
    case 'UserPromptSubmit': {
      if (isInternalPrompt(input.prompt)) return make('prompt', NOTICE_TEXT, { title: NOTICE_TEXT, body: NOTICE_TEXT });
      const prompt = stripPasteMarks(input.prompt); // 貼り付けの印は、伏せ字で中身ごと消される前に外す
      return make('prompt', promptText(prompt), { title: shorten(prompt, 40), body: clipInstruction(prompt) });
    }
    case 'PreToolUse': {
      const name = input.tool_name;
      const ti = input.tool_input ?? {};
      // 担当が結果を返すための内部配管で、画面に出す仕事ではない
      if (name === 'SubagentHandback') return null;
      if (name === 'Agent' || name === 'Task') {
        const targetType = ti.subagent_type ?? 'general-purpose';
        return make('delegate', `${targetType}に依頼します`, { title: typeof ti.description === 'string' ? redactText(ti.description) : ti.description, ...(typeof ti.prompt === 'string' ? { body: redactText(clipRedacted(ti.prompt, BODY_VIEW_MAX)) } : {}), targetType });
      }
      if (name === 'TodoWrite') {
        const sum = summarizeTodos(ti.todos);
        // 使える項目が無い(0件・形が違う)ときは、ふつうのツール呼び出しとして扱う
        if (sum) return make('todo', 'やることを更新しています', { toolName: 'TodoWrite', toolArg: '', todoTotal: sum.total, todoDone: sum.done, todoCurrent: sum.current, todoOp: 'replace', todoItems: sum.items });
      }
      if (name === 'TaskCreate' || name === 'TaskUpdate') {
        const d = summarizeTaskTool(name, ti);
        // TaskUpdate が内容(件名)だけの更新なら % に関係しないが、ふつうの作業として数える
        if (d) return make('todo', 'やることを更新しています', { toolName: name, toolArg: '', ...d });
      }
      if (name === 'AskUserQuestion') {
        const questions = sanitizeQuestions(ti.questions);
        // 表示できる質問が無ければ何も送らない(質問内容はログ・保存に出さない)
        return questions.length ? make('ask', '社長のご判断待ち', { questions }) : null;
      }
      const lb = longBash(input);
      return make('tool', describeTool(name, ti), { toolName: String(name ?? ''), toolArg: toolArg(name, ti), ...(lb ? { jobKey: lb.key, ...(lb.bg ? { jobBg: true } : {}) } : {}) });
    }
    case 'PostToolUse': {
      // 長い Bash の完了(裏で動かすものは、起動の直後にここへ来るので終わりの印にしない)。Write/Edit は成果物の候補のパス
      if (input.tool_name === 'Bash') { const lb = longBash(input); return lb && !lb.bg ? make('job_end', '', { jobKey: lb.key }) : null; }
      if (FILE_TOOLS.has(input.tool_name) && typeof input.tool_input?.file_path === 'string' && input.tool_input.file_path) return make('file', '', { filePath: input.tool_input.file_path.slice(0, 1024) });
      return null;
    }
    case 'SubagentStart': return make('subagent_start', '作業を始めます');
    case 'SubagentStop': return make('subagent_done', DONE_FALLBACK_TEXT, replyOf(input));
    case 'Stop': { const answer = lastReplyOf(input); return make('stop', '社長に報告', answer ? { answer } : {}); }
    case 'Notification': return make('waiting', '社長の確認待ち', {
      message: typeof input.message === 'string' ? redactText(clipRedacted(input.message.replace(/\s*\n\s*/g, ' ').trim(), 200)) : '',
      notifType: typeof input.notification_type === 'string' ? clipRedacted(input.notification_type, 40) : '',
    });
    case 'SessionStart': {
      // 部長の自動交代の元。source は startup / clear / resume / compact のどれか(--continue は resume)。それ以外・無しは付けない=替えない
      const src = typeof input.source === 'string' && ['startup', 'clear', 'resume', 'compact'].includes(input.source) ? input.source : null;
      const key = typeof input.session_id === 'string' && input.session_id ? createHash('sha256').update(input.session_id.slice(0, 200)).digest('hex').slice(0, 16) : null; // 生の ID は送らない(同じ ID なら同じ印)
      return make('session_start', '出社しました', { ...(src ? { startSource: src } : {}), ...(key ? { sessionKey: key } : {}) });
    }
    default: return null;
  }
}
