const LOG_MAX = 500;
const BOARD_MAX = 50;
const DECISION_MAX = 20;
const BUCHO = 'bucho';
const INSTRUCTIONS_MAX = 10;
const ANSWERS_MAX = 10;
const ANSWER_A_MAX = 300;
const ASSIGNING_TEXT = 'タスクを振っています';
const HELPER_NAME = '応援スタッフ'; // 旧形式(helperSeats あり)の互換用。既定では席を作らない
const FALLBACK_SEAT = 'general-purpose'; // 名簿にない種類の担当を受ける席
const callName = (seat) => whoWithRole(seat.nickname, seat.extType || seat.name); // 吹き出し「名前（担当）に依頼」の相手
const ACTIVITY_MAX = 200;
const TALK_MAX = 100;
const TALK_TEXT_MAX = 1500;
const SUBJECT_MAX = 40;
const ACTIVITY_TEXT_MAX = 120;
const TOOL_ARG_MAX = 80;
// 検証・レビューを役目とする担当。動いている間は「レビュー中」(hook で判る事実だけ)
const REVIEWER_TYPES = new Set(['qa-tester', 'domain-reviewer', 'cost-auditor', 'numbers-checker', 'deliverable-reviewer', 'privacy-checker', 'compliance-checker', 'pc-impact-checker', 'access-auditor']);
// 担当の完了直後に部長がこれらを使っている間を、部長のレビューとみなす
const REVIEW_TOOLS = new Set(['Read', 'Grep', 'Glob', 'Bash', 'PowerShell']);

import { whoWithRole, extTypeOf } from '../public/role-label.js'; // 札・吹き出しの「名前（担当）」(画面と同じ実装)
import { clipRedacted } from './redact.mjs';
import { cleanSchedule } from './schedule.mjs';
import { bossRotateEnabled, rotateBoss, isDuplicateStart, ROTATE_SOURCES } from './boss-rotation.mjs';
import { openEtaStore, lenClassOf, median, priorMinutes, quantile } from './eta-history.mjs';
import { toolKindOf, extOf, viewTheme } from './public-view.mjs';
import { sanitizeQuestions, shorten, clipInstruction, clipListText, stopText, isInternalPrompt, NOTICE_TEXT, summarizeExchange, summarizeBody, DONE_FALLBACK_TEXT } from './describe.mjs';

const HISTORY_MAX = 30;
const REPLY_SOURCES = new Set(['message', 'transcript', 'fixed']);
// 担当ごとのやりとり履歴 { t, dir:'to'(部長→担当)|'back'(担当→部長。'from' は伏せ字の保険がコードの語とみなすため使わない), text(40字・伏せ字済み), source? }。PC の snapshot にだけ載せる(表示の可否は public-view 側)
// body: 自分用の詳細パネルだけに出す本文(先頭600字・伏せ字済み。history[].body)。標準・撮影・スマホには出さない(public-view の許可リストに無い)
function addHistory(seat, t, dir, text, source, body) {
  if (!seat || !text) return;
  seat.history ??= [];
  seat.history.push({ t: typeof t === 'number' ? t : null, dir, text, ...(source ? { source } : {}), ...(typeof body === 'string' && body ? { body: summarizeBody(body) } : {}) });
  while (seat.history.length > HISTORY_MAX) seat.history.shift();
}

const seatIdOf = (m) => m.seat ?? m.type;
const typesOf = (m) => (Array.isArray(m.types) && m.types.length ? m.types : [m.type]);
// helperSeats は数(旧形式)でも [{ nickname }] でもよい。無い・0 なら席を作らない
const helperList = (roster) => {
  const h = roster.helperSeats ?? 0;
  return Array.isArray(h) ? h.map((x, i) => ({ nickname: x?.nickname ?? `応援${i + 1}` })) : Array.from({ length: h }, (_, i) => ({ nickname: `応援${i + 1}` }));
};
const memberOf = (state, type) => (type ? [...state.roster.members, ...(Array.isArray(state.roster.restMembers) ? state.roster.restMembers : [])].find((m) => typesOf(m).includes(type)) : undefined);

// 出社の記録(画面の「出社ラッシュ」演出の元。時刻・回数だけで、本文は持たない)。arrivedAt: そのセッションで初めて待機以外になった時刻 / leftAt: 出社後に待機へ戻った時刻 / doneCount: その席の完了数
const ARRIVAL_INIT = { arrivedAt: null, leftAt: null, doneCount: 0 };

// 名簿から席の一覧を作る
function buildSeats(roster) {
  const seats = new Map();
  // restMembers: 3D の席に座りきれない担当(休み席)。動いていないときも「お休み中」で一覧に出す
  for (const m of [...roster.members, ...(Array.isArray(roster.restMembers) ? roster.restMembers : [])]) {
    const id = seatIdOf(m);
    // schedule: 定時の係の次の出番(安全な文言だけ通す)。休み席の目印(rest)とあわせて画面へ出す
    seats.set(id, { seat: id, type: m.type, name: m.name, role: m.name, ...(typeof m.roleFull === 'string' ? { roleFull: m.roleFull } : {}), nickname: m.nickname ?? m.name, dept: m.dept, ...(cleanSchedule(m.schedule) ? { schedule: cleanSchedule(m.schedule) } : {}), ...(m.rest ? { rest: true } : {}), ...(m.type === 'bucho' ? { ...(m.color ? { color: m.color } : {}), ...(m.voice !== undefined ? { voice: m.voice } : {}), ...(m.tone ? { tone: m.tone } : {}) } : {}), status: 'idle', bubble: '', busy: false, count: 0, cardId: null, progress: null, ...ARRIVAL_INIT });
  }
  for (const [i, h] of helperList(roster).entries()) {
    seats.set(`helper-${i + 1}`, { seat: `helper-${i + 1}`, type: null, name: HELPER_NAME, role: HELPER_NAME, nickname: h.nickname, dept: 'support', status: 'idle', bubble: '', busy: false, count: 0, cardId: null, progress: null, ...ARRIVAL_INIT });
  }
  return seats;
}

// 基準フォルダを変えたときなど、実行中に名簿(社員の構成)を入れ替える。席は全員待機に戻り、
// 席に結び付いた途中経過(担当との対応・未着の委任)は捨てる。看板・指示・判断カードなどはそのまま
export function replaceRoster(state, roster) {
  state.roster = roster;
  state.seats.clear();
  for (const [k, v] of buildSeats(roster)) state.seats.set(k, v);
  state.bindings.clear();
  state.pending.length = 0;
  state.orphans.length = 0;
  state.overflow.clear();
  state.lastDelegation = null;
  state.arrivals = 0; // 席が作り直されるので、出社の記録も最初から
}

// 基準フォルダを変えたとき、前のフォルダの作業の表示(看板・ログ・集計・活動・部長の発言・確認待ち)を空に戻す。
// 社長とのやり取りの記録(指示の一覧・回答掲示板)と成果物、答えを待っている質問は残す
export function resetWorkState(state) {
  state.board = [];
  for (const s of state.seats.values()) s.history = [];
  state.nextCardId = 1;
  state.decisions = state.decisions.filter((d) => d.status === 'pending');
  state.counters = { tools: 0, delegates: 0, startedAt: null };
  state.log = [];
  state.agentCards.clear();
  state.reviewerSince.clear();
  state.review = null;
  state.activity = [];
  state.talk = [];
  state.waiting = null;
  state.heldStop = false;
  state.lastEventTs = null;
  state.lastTool = null;
  state.promptBubble = null;
  state.promptCardId = null;
  state.staffRuns = [];
  state.lastDelegation = null; // delegateSeq は増え続ける値なので戻さない(画面が新しい委任を見分けるため)
}

export function createState(roster, { etaFile = null } = {}) {
  const seats = buildSeats(roster);
  return {
    roster,
    seats,
    board: [],
    decisions: [], // 社長への質問(メモリのみ。答えの中身は扱わない)
    nextDecisionId: 1,
    counters: { tools: 0, delegates: 0, startedAt: null },
    log: [],
    agentCards: new Map(), // agentId -> その担当のカードid
    staffRuns: [], // 部長が担当を呼んだ記録 { title(説明の先頭60字), type, at, doneAt }。名簿の社員との一致を snapshot 側で判定する(画面へは title を送らない)
    agentRun: { started: new Set(), finished: new Set(), startedAt: null, lastDoneAt: null }, // 部長が出した担当の数と終わった数(部長に一覧が無いときの進み具合の元)
    etaStore: openEtaStore(etaFile), // 終えた作業の実測と予想の当たり具合(予想の元。etaFile があれば dataDir に保存)
    pending: [], // delegate 済みで、担当自身のイベントがまだ届いていない席
    orphans: [], // 担当の SubagentStart が先に届き、対応する delegate がまだ来ていない席 { agentId, type, seat, cardId }
    delegateSeq: 0, // 委任の通し番号(画面が「委任があった」ことを到着順に依存せず知るため)
    lastDelegation: null, // 直近の委任 { seq, type, seat, ts }。本文は含めない
    bindings: new Map(), // agentId -> seat
    overflow: new Set(), // 席に座れなかった agentId(以後のイベントは無視)
    instruction: null, // 社長の直近の指示(メモリのみ。本文はログに出さない)
    instructions: [], // 指示の一覧(最新10件・古い順。メモリのみ)
    nextInstructionId: 1,
    promptBubble: null, // 直近の「指示を受けました」の吹き出し(まだ書き換わっていないかの判定用)
    promptCardId: null,
    nextCardId: 1,
    answers: [], // 回答掲示板(新しい順・最新10件。メモリのみ)
    lastAsk: null, // 直近の指示(質問)の要約と時刻。決まり書き無しで出す回答欄(Stop の最後の返答)の相手。メモリのみ
    nextAnswerId: 1,
    quota: null, // 利用枠(メモリのみ)。{ fiveHour, sevenDay, updatedAt }
    activity: [], // 活動ログ(新しい順・最新200件。メモリのみ。PC側の snapshot にだけ載せる)
    review: null, // 担当の完了後の部長レビュー { cardId, target, by, file, since }。since が null の間は未着手
    reviewerSince: new Map(), // agentId -> レビュー担当が動き出した ts
    deliverables: [], // 成果物ボード(確認用リンク。メモリのみ。パスは持たない=サーバー側の別表)
    nextDeliverableId: 1,
    talk: [], // ターミナルでの部長の発言(古い順・最新100件。メモリのみ。PC側の snapshot にだけ載せる)
    waiting: null, // Notification 由来の確認待ち { kind, text, detail, since }。質問(decisions)は snapshot 時に導く
    heldStop: false, // 部長が応答を終えたが担当がまだ動いている(完了を保留中)
    onBossRotate: null, // 交代したときの保存先(floor.mjs が data/bucho-override.json への書き込みを入れる)
    lastBossRotation: null, // 直近の部長交代 { key, source, ts }(重複した SessionStart を1回にする)
    lastEventTs: null, // 最後のイベントの ts(保険の時間切れ判定用)
    lastTool: null, // 直近の tool イベントの { toolName, toolArg }。許可確認の中身の推定用
    arrivals: 0, // このセッションの出社のべ人数(部長は数えない)
    dayKey: null, // 最後に動いた日(サーバーの地域時刻の年月日)。日が変わって最初の動きで出社ラッシュの窓を開く
    dayFirstAt: null, // その日に最初に動いた時刻
  };
}

const nickOf = (state, type) => (memberOf(state, type) ?? memberOf(state, FALLBACK_SEAT))?.nickname ?? HELPER_NAME;
const nameOf = (state, type) => (memberOf(state, type) ?? memberOf(state, FALLBACK_SEAT))?.name ?? HELPER_NAME;

const clipChars = (v, n) => clipRedacted(String(v ?? '').replace(/\s*\n\s*/g, ' ').trim(), n);
const fileOnly = (v) => String(v ?? '').split(/[\\/]/).pop();

// extra: 標準の表示で決まった型の文を組み立てるための項目(tool: ツールの種類、ext: 拡張子、to: 依頼先の愛称、notice: 報告の受け取り)
function addActivity(state, ts, who, kind, text, extra = {}) {
  if (typeof text === 'string' && [...text.trim()].length <= 1) return; // 意味のない通知(「x」など)は載せない
  state.activity.unshift({ ts, who, kind, text: clipChars(text, ACTIVITY_TEXT_MAX), ...extra });
  if (state.activity.length > ACTIVITY_MAX) state.activity.length = ACTIVITY_MAX;
}

// ツールの中身は「Bash: コマンドの先頭」「Read: ファイル名」だけ。出力・本文は載せない
function toolActivityText(ev) {
  const name = typeof ev.toolName === 'string' ? clipChars(ev.toolName, 30) : '';
  if (!name) return ev.text ?? '';
  // ツール名が名前の形でない・引数がファイル名らしくない(コードや文)ときは、中身を出さず名前だけ
  const plainName = /^[A-Za-z][\w.-]*$/.test(name);
  const file = fileOnly(ev.toolArg);
  const fileLike = /^[^\s()=;"'{}<>|]{1,80}$/.test(file);
  const arg = typeof ev.toolArg === 'string' ? (/^(Bash|PowerShell)$/.test(name) ? clipChars(ev.toolArg, TOOL_ARG_MAX) : plainName && fileLike ? clipChars(file, TOOL_ARG_MAX) : '') : '';
  return arg ? `${name}: ${arg}` : (plainName ? name : '');
}

const reviewLabel = (nickname, title) => (title ? `${nickname}『${shorten(title, 30)}』` : nickname);

// 意味のない通知(空・空白だけ・1文字以下の「x」など)は載せない。同じ人の同じ文が続いたら、1行にまとめて回数(n)を持つ
const isNoise = (text) => typeof text !== 'string' || [...text.trim()].length <= 1;
export function addLog(state, ts, who, text) {
  if (isNoise(text)) return;
  const last = state.log[state.log.length - 1];
  if (last && last.who === who && last.text === text) { last.n = (last.n ?? 1) + 1; last.ts = ts; return; }
  state.log.push({ ts, who, text });
  if (state.log.length > LOG_MAX) state.log.splice(0, state.log.length - LOG_MAX);
}

// 席を決めて同時に動く人数(count)を+1する。専属席が空いていればそこ。使用中なら(旧形式の)空き応援席、
// 無ければ名簿の別の空き席を一時的に借りて散らす(同じ席に重ねない)。空き席が全く無いときだけ同じ席に重ねて座る(count が増えるだけ)。
// 名簿にない種類は万能担当の席。席が無ければ null
function takeSeat(state, type) {
  const m = type && type !== BUCHO ? memberOf(state, type) : null;
  const own = state.seats.get(m ? seatIdOf(m) : FALLBACK_SEAT) ?? null;
  const helper = [...state.seats.values()].find((s) => s.seat.startsWith('helper-') && !s.busy);
  let seat = own && (!own.busy || !helper) ? own : helper;
  if (seat && seat === own && own.busy) seat = freeSeatNear(state, own) ?? own; // 席が埋まっていて応援席も無い: 空いている別の席を借りる
  if (!seat) return null;
  seat.busy = true;
  seat.count++;
  if (type && type !== BUCHO && !m) { const x = extTypeOf(type); if (x) seat.extType = x; else delete seat.extType; } else delete seat.extType; // 名簿に無い種類(Explore など)は、名札の担当に種類名を出す
  if (seat.seat.startsWith('helper-')) { seat.name = nameOf(state, type); seat.role = seat.name; }
  else if (seat !== own) { // 借りた席: 名札を借り手の名前にして、終わったら元に戻す
    seat.loan ??= { name: seat.name, role: seat.role, nickname: seat.nickname };
    seat.name = nameOf(state, type); seat.role = seat.name; seat.nickname = nickOf(state, type);
  }
  return seat;
}

// 空いている席(部長以外・動いていない・借りられていない)を、同じ部署→ほかの部署の順に探す。選ぶ順は席の並びで決まる(毎回同じ)
function freeSeatNear(state, own) {
  const free = [...state.seats.values()].filter((s) => s.seat !== BUCHO && !s.rest && !s.seat.startsWith('helper-') && !s.busy && s.count === 0 && s.status === 'idle');
  return free.find((s) => s.dept === own.dept) ?? free[0] ?? null;
}

// 席が空いたとき、応援席・借りた席の名札を元に戻す
function restoreSeatName(seat) {
  delete seat.extType;
  if (seat.seat.startsWith('helper-')) { seat.name = HELPER_NAME; seat.role = HELPER_NAME; }
  else if (seat.loan) { seat.name = seat.loan.name; seat.role = seat.loan.role; seat.nickname = seat.loan.nickname; seat.loan = null; }
}

// 件名: 最初の空でない1行を40字まで。取れなければ空文字
export function subject(v, n = SUBJECT_MAX) {
  const line = String(v ?? '').split(/\r?\n/).map((l) => l.trim()).find((l) => l);
  return line ? clipRedacted(line, n) : '';
}

// カードの件名。取れる順: 指定の件名 → 代わりの文(指示本文・依頼の中身) → 担当名+役割(本当に取れないときだけ)
function titleFor(title, alt, fallback) {
  // 明示の件名は(hook が付けた「…」を含め)そのまま使う。空白だけなら代わりの文へ
  return (typeof title === 'string' && title.trim()) || subject(alt) || fallback;
}

function addCard(state, title, owner) {
  const id = `c${state.nextCardId++}`;
  state.board.push({ id, title: title ?? '', owner, column: 'working' });
  while (state.board.length > BOARD_MAX) {
    const i = state.board.findIndex((c) => c.column === 'done');
    state.board.splice(i >= 0 ? i : 0, 1);
  }
  return id;
}

const card = (state, id) => state.board.find((c) => c.id === id);

// 進捗(TodoWrite 由来の実データだけ)。席と、その担当のカードに同じ % を持たせる
function setProgress(state, seat, cardId, p) {
  seat.progress = p;
  const c = card(state, cardId);
  if (c) { if (p) c.pct = p.pct; else delete c.pct; }
}
const PROGRESS_STALE_MS = 30 * 60 * 1000;
function progressOngoing(p, ts) {
  if (!p || !Number.isInteger(p.total) || p.done >= p.total) return false;
  const now = typeof ts === 'number' ? ts : Date.now();
  return !(Number.isFinite(p.updatedAt) && now - p.updatedAt >= PROGRESS_STALE_MS);
}
function clearProgress(state, seat) {
  seat.todoList = null;
  if (!seat.progress) return;
  const ids = seat.seat === BUCHO ? [state.promptCardId] : [seat.cardId, ...state.agentCards.values()];
  seat.progress = null;
  for (const id of ids) { const c = card(state, id); if (c) delete c.pct; }
}

// 一覧(TodoWrite=全置き換え / TaskCreate・TaskUpdate=差分)から % を出す。席ごとに一覧(自分用の文)と集計を持つ
const TODO_ITEMS_MAX = 50;
const TODO_SET = new Set(['pending', 'in_progress', 'completed']);
const cleanTodoItems = (v) => (Array.isArray(v) ? v : []).slice(0, TODO_ITEMS_MAX).filter((i) => i && typeof i === 'object' && TODO_SET.has(i.status)).map((i) => ({ content: clipChars(i.content, 40), activeForm: clipChars(i.activeForm, 40), status: i.status }));

// 集計に時刻を足す。startedAt=最初の一覧を見た時刻(前の一覧が終わっていたら新しく数え直す)、lastDoneAt=完了数が増えた最後の時刻
function withTiming(prev, next, ts) {
  const keep = prev && prev.done < prev.total;
  const startedAt = keep ? prev.startedAt : ts;
  const grew = next.done > (keep ? prev.done : 0);
  return { ...next, startedAt, lastDoneAt: grew ? ts : keep ? prev.lastDoneAt : null };
}

function applyTodoOp(state, seat, cardId, ev, ts) {
  let list = seat.todoList ?? { items: [], seq: 0, bad: false };
  if (ev.todoOp === 'create') {
    for (const it of cleanTodoItems(ev.todoItems)) if (list.items.length < TODO_ITEMS_MAX) list.items.push({ ...it, id: String(++list.seq) });
  } else if (ev.todoOp === 'update') {
    const i = list.items.findIndex((it) => it.id === String(ev.todoTaskId));
    if (i < 0) list.bad = true; // id が通し番号と合わない=数えられない。誤った % を出さない
    else if (ev.todoStatus === 'deleted') list.items.splice(i, 1);
    else if (TODO_SET.has(ev.todoStatus)) list.items[i].status = ev.todoStatus;
  } else {
    const items = cleanTodoItems(ev.todoItems).map((it, i) => ({ ...it, id: String(i + 1) }));
    list = { items, seq: items.length, bad: false };
  }
  seat.todoList = list;
  if (list.bad || !list.items.length) { setProgress(state, seat, cardId, null); return; }
  const total = list.items.length;
  const done = list.items.filter((it) => it.status === 'completed').length;
  const cur = list.items.find((it) => it.status === 'in_progress');
  const current = cur ? (cur.activeForm || cur.content) : '';
  setProgress(state, seat, cardId, withTiming(seat.progress, { pct: Math.round((done / total) * 100), done, total, current, updatedAt: ts }, ts));
}

// あと何分の目安(経過分 × 残り ÷ 完了数)。始めたて(1分未満)・完了0・完了済み・最後の完了から30分超・999分超は出さない(null)
const ETA_STALE_MS = 30 * 60 * 1000;
const ETA_MAX_MIN = 999;
export function etaMinOf(p, nowMs) {
  if (!p || !Number.isFinite(p.startedAt) || !Number.isFinite(nowMs) || !(p.done >= 1) || p.done >= p.total) return null;
  const elapsedMin = (nowMs - p.startedAt) / 60000;
  if (elapsedMin < 1) return null;
  if (!Number.isFinite(p.lastDoneAt) || nowMs - p.lastDoneAt > ETA_STALE_MS) return null;
  const eta = Math.round((elapsedMin * (p.total - p.done)) / p.done);
  return eta >= 1 && eta <= ETA_MAX_MIN ? eta : eta < 1 ? 1 : null;
}

// who(部長・担当の名札・呼び名・種類)→ 席に着いている担当の agentId。部長は null、見つからなければ undefined
function agentIdOfWho(state, who) {
  const w = who.trim().toLowerCase();
  const bucho = state.seats.get(BUCHO);
  if (w === 'bucho' || [bucho.name, bucho.nickname, bucho.role].some((n) => typeof n === 'string' && n.toLowerCase() === w)) return null;
  for (const [agentId, seat] of state.bindings) {
    if ([seat.name, seat.role, seat.nickname, seat.type].some((n) => typeof n === 'string' && n.toLowerCase() === w)) return agentId;
  }
  return undefined;
}

function seatFor(state, ev) {
  if (!ev.agentId) return state.seats.get(BUCHO);
  if (state.overflow.has(ev.agentId)) return null;
  const bound = state.bindings.get(ev.agentId);
  if (bound) return bound;
  const type = ev.agentType ?? 'general-purpose';
  const i = state.pending.findIndex((p) => p.type === type);
  let seat;
  let cardId = null;
  if (i >= 0) ({ seat, cardId } = state.pending.splice(i, 1)[0]);
  else {
    seat = takeSeat(state, type);
    if (seat) {
      seat.status = 'working';
      cardId = seat.cardId = addCard(state, titleFor(ev.title, ev.body, `${seat.name}の作業`), seat.name);
      state.orphans.push({ agentId: ev.agentId, type, seat, cardId }); // hook は非同期で順不同: 後から来る delegate がこの席を引き継ぐ
    }
  }
  if (!seat) {
    state.overflow.add(ev.agentId);
    addLog(state, ev.ts, nameOf(state, type), '席が足りず座れません');
    return null;
  }
  state.bindings.set(ev.agentId, seat);
  if (REVIEWER_TYPES.has(seat.type)) state.reviewerSince.set(ev.agentId, ev.ts);
  if (cardId) state.agentCards.set(ev.agentId, cardId);
  return seat;
}

// 担当を呼んだ記録(社員の席の「作業中」判定用)。終了は同じ席の種類のいちばん古い未完了を閉じる
const STAFF_RUNS_MAX = 200;
function noteStaffRun(state, ev, seatType) {
  const title = typeof ev.title === 'string' ? clipChars(ev.title.trim(), 60) : '';
  state.staffRuns.push({ title, type: seatType, seatType, at: typeof ev.ts === 'number' ? ev.ts : Date.now(), doneAt: null });
  while (state.staffRuns.length > STAFF_RUNS_MAX) { const i = state.staffRuns.findIndex((r) => r.doneAt != null); state.staffRuns.splice(i >= 0 ? i : 0, 1); }
}
function finishStaffRun(state, seatType, ts) {
  const r = state.staffRuns.find((x) => x.doneAt == null && x.seatType === seatType);
  if (r) r.doneAt = typeof ts === 'number' ? ts : Date.now();
}

// 委任の通し番号と委任先の席を、状態とイベント(ev.delegation)に残す。画面は到着順に関係なくこれで知る
function noteDelegation(state, ev, type, seatId) {
  const d = { seq: ++state.delegateSeq, type, seat: seatId, ts: typeof ev.ts === 'number' ? ev.ts : null };
  state.lastDelegation = d;
  ev.delegation = { seq: d.seq, type: d.type, seat: d.seat };
}

// 部長自身の次のイベントが来た = 質問はターミナルで答えられた、とみなす
// 画面から答える(source:'office')カードは、部長が裏で作業を続けても答えられたことにしない
function answerPending(state) {
  for (const d of state.decisions) if (d.status === 'pending' && d.source !== 'office') d.status = 'answered';
}

function addDecisions(state, questions, ts) {
  for (const q of questions) state.decisions.push({ id: `d${state.nextDecisionId++}`, ...q, source: 'hook', status: 'pending', askedAt: ts });
  while (state.decisions.length > DECISION_MAX) {
    const i = state.decisions.findIndex((d) => d.status === 'answered');
    state.decisions.splice(i >= 0 ? i : 0, 1);
  }
}

const OFFICE_DECISION_OPEN_MAX = 5;

export const DECISION_MODES = ['choice', 'open', 'terminal'];

// post-decision.mjs 由来のカード。質問1件だけ受ける。
// mode: choice(既定。選択肢2〜4個をクリックで答える)/ open(自由記入の依頼。選択肢0〜4個)/ terminal(ターミナルで答える承認事項。選択肢0〜4個)。
// 不正なら null、開いたままが多すぎれば 'full'
export function addOfficeDecision(state, raw, ts) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const mode = raw.mode === undefined ? 'choice' : raw.mode;
  if (!DECISION_MODES.includes(mode)) return null;
  if (raw.allowOther !== undefined && typeof raw.allowOther !== 'boolean') return null;
  const [q] = sanitizeQuestions([{ ...raw, multiSelect: false }]);
  if (!q || (mode === 'choice' && q.options.length < 2)) return null;
  const open = state.decisions.filter((d) => d.source === 'office' && d.status === 'pending').length;
  if (open >= OFFICE_DECISION_OPEN_MAX) return 'full';
  const id = `d${state.nextDecisionId++}`;
  // other: 「その他」の自由記入(メモリのみ。snapshot・ログには出さない)。allowOther は choice のカードだけ意味を持つ
  state.decisions.push({ id, ...q, source: 'office', mode, allowOther: mode === 'choice' && raw.allowOther !== false, choice: null, other: null, confirmAt: null, status: 'pending', askedAt: ts });
  while (state.decisions.length > DECISION_MAX) {
    const i = state.decisions.findIndex((d) => d.status === 'answered');
    state.decisions.splice(i >= 0 ? i : 0, 1);
  }
  const bucho = state.seats.get(BUCHO);
  bucho.status = 'waiting';
  bucho.bubble = 'ご判断をお待ちしています';
  const c = card(state, state.promptCardId);
  if (c) c.column = 'waiting';
  addLog(state, ts, '部長', '社長のご確認待ち(画面に表示)'); // 通知ログは遠隔にも載るので、質問の本文は入れない
  return id;
}

// 選択肢をクリックした。取り消し猶予の間は pending のまま choice と confirmAt を持つ。
// 戻り値: 'ok' | 'notfound' | 'invalid'(整数でない・範囲外) | 'conflict'(回答済み・選択中・画面で答えられないカード)
export function chooseDecision(state, id, choice, confirmAt) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d) return 'notfound';
  if (d.source !== 'office' || d.mode !== 'choice') return 'conflict'; // クリックで答えられるのは choice だけ
  if (!Number.isInteger(choice) || choice < 0 || choice >= d.options.length) return 'invalid';
  if (d.status !== 'pending' || d.choice !== null || d.other !== null) return 'conflict';
  d.choice = choice;
  d.confirmAt = confirmAt;
  return 'ok';
}

export const OTHER_MAX = 500;

// 「その他」の入力文を検査して返す。不正なら null。前後の空白を除き、1〜500文字(サロゲートペアは1文字)。
// 改行は許可(CRLF は LF にそろえる)。タブ・その他の制御文字、壊れたサロゲート、行/段落区切りは拒否
export function validOtherText(v, max = OTHER_MAX) {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n/g, '\n').trim();
  let n = 0;
  for (const ch of t) { // for-of はサロゲートペアを1文字にまとめる。壊れたサロゲートは単独の半端な文字として出てくる
    const c = ch.codePointAt(0);
    if (c >= 0xd800 && c <= 0xdfff) return null;
    if (c === 0x0a) { n++; continue; }
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || c === 0xfeff) return null;
    n++;
  }
  return n >= 1 && n <= max ? t : null;
}

// 「その他」で答えた。猶予・取り消し・確定は choice と同じ。戻り値は chooseDecision と同じ
// 'invalid': 入力文が不正、または allowOther:false のカード
export function chooseDecisionOther(state, id, other, confirmAt) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d) return 'notfound';
  if (d.source !== 'office' || d.mode !== 'choice') return 'conflict';
  const t = validOtherText(other);
  if (t === null || d.allowOther === false) return 'invalid';
  if (d.status !== 'pending' || d.choice !== null || d.other !== null) return 'conflict';
  d.other = t;
  d.confirmAt = confirmAt;
  return 'ok';
}

// 取り消し。選択中でなければ 'conflict'
export function cancelDecisionChoice(state, id) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d) return 'notfound';
  if (d.source !== 'office' || d.status !== 'pending' || (d.choice === null && d.other === null)) return 'conflict';
  d.choice = null;
  d.other = null;
  d.confirmAt = null;
  return 'ok';
}

// 猶予が過ぎたので確定する。受信箱に入れる文を返す(選択中でなければ null)
export function confirmDecision(state, id) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d || d.source !== 'office' || d.status !== 'pending' || (d.choice === null && d.other === null)) return null;
  d.status = 'answered';
  const head = d.header || shorten(d.question, 20);
  addLog(state, d.confirmAt ?? d.askedAt, '社長', 'ご判断を受け取りました'); // 入力文はログに入れない
  if (d.other !== null) {
    d.answeredOther = true;
    const text = `【判断への回答】${head}: その他: ${d.other}`;
    d.other = null; // 本文はここで受信箱用の文字列に渡したら、カードには残さない
    return text;
  }
  return `【判断への回答】${head}: ${d.options[d.choice].label}`;
}

// 部長が「ターミナルで答えてもらった」「答えを受け取った」と、open / terminal のカードを回答済みにする
export function resolveDecision(state, id) {
  const d = state.decisions.find((x) => x.id === id);
  if (!d) return 'notfound';
  if (d.source !== 'office' || d.mode === 'choice' || d.status !== 'pending') return 'conflict';
  d.status = 'answered';
  return 'ok';
}

// ターミナルでの社長の入力(UserPromptSubmit)があった = terminal モードの未解決カードへの回答とみなして閉じる。
// 対象は office 由来の terminal だけ(choice / open は画面で答える)。変えた件数を返す
export function resolveTerminalDecisions(state) {
  let n = 0;
  for (const d of state.decisions) if (d.source === 'office' && d.mode === 'terminal' && d.status === 'pending') { d.status = 'answered'; d.closedByTerminal = true; n++; }
  return n;
}

// 画面の入力欄から指示が届いた = 未回答の open カードへの回答とみなす(どの質問への返事かは分からないので全部)。変えた件数を返す
export function replyOpenDecisions(state) {
  let n = 0;
  for (const d of state.decisions) if (d.source === 'office' && d.mode === 'open' && d.status === 'pending') { d.status = 'answered'; n++; }
  return n;
}

const DELIVERABLE_MAX = 30;
const DELIVERABLE_TITLE_MAX = 60;
const DELIVERABLE_NOTE_MAX = 80;

// 成果物を登録する。item: { title, kind, fileName, note }(検証済み)。直近30件を超えたら、確認済みの古いものから削る。
// 戻り値: { item, evicted: 追い出した id の配列 }
export function addDeliverable(state, item, ts) {
  const d = {
    id: `v${state.nextDeliverableId++}`,
    title: clipChars(item.title, DELIVERABLE_TITLE_MAX),
    kind: item.kind,
    fileName: clipChars(item.fileName, 120),
    note: clipChars(item.note ?? '', DELIVERABLE_NOTE_MAX),
    createdAt: ts,
    status: 'new',
    openedAt: null,
    removeAt: null,
    confirmAt: null, // approving / rejecting(取り消し猶予中)のときだけ
    approvedAt: null,
    rejectedAt: null,
    rejectedHasComment: false, // 差し戻しコメントの本文は持たない(サーバー側の別表。メモリのみ)
    prev: null, // 猶予中に取り消したとき戻る状態(snapshot には出さない)
    ...(item.candidate === true ? { candidate: true } : {}), // hook の Write/Edit から自動で入れた「候補」(手動の登録があればそちらが優先)
    sns: item.sns === true, // SNS用(Xなどに社長が自分で投稿するもの)
    postText: item.sns === true ? String(item.postText ?? '') : '', // 投稿文の下書き(検査済み)
    posted: false, // 社長が投稿した記録(AIは投稿しない)
    postedAt: null,
  };
  state.deliverables.push(d);
  const evicted = [];
  while (state.deliverables.length > DELIVERABLE_MAX) {
    // 候補(自動)は、手動の登録を押し出す前に先に削る(自分自身は削らない)
    const ci = state.deliverables.findIndex((x) => x.candidate && x.id !== d.id && x.status === 'new');
    if (ci >= 0) { evicted.push(state.deliverables.splice(ci, 1)[0].id); continue; }
    // 登録は拒まない。履歴(承認済み・差し戻し済み・消したもの)の古い順 → 開いただけのもの → やむなく最も古いもの
    // SNS用は投稿の記録なので、通常の成果物を先に削る(SNS用は最後の手段で、投稿済み → 古い順)
    const plain = (x) => !x.sns;
    let i = state.deliverables.findIndex((x) => plain(x) && (x.status === 'approved' || x.status === 'rejected' || x.status === 'dismissed'));
    if (i < 0) i = state.deliverables.findIndex((x) => plain(x) && x.status === 'opened');
    if (i < 0) i = state.deliverables.findIndex((x) => plain(x) && x.status === 'new');
    if (i < 0) i = state.deliverables.findIndex((x) => x.sns && x.posted);
    if (i < 0) i = 0;
    evicted.push(state.deliverables.splice(i, 1)[0].id);
  }
  return { item: d, evicted };
}

export const POST_TEXT_MAX = 300;
const KINDS_OK = new Set(['video', 'pdf', 'pptx', 'xlsx', 'html', 'doc', 'image', 'other']);
const clipPost = (v) => clipRedacted(String(v ?? ''), POST_TEXT_MAX);

// 保存済みの SNS 用カードを読み込む(確定済みの承認・差し戻しは status で戻す。古い保存や一時状態は new)。id の重複は無視
export function restoreSnsDeliverable(state, saved) {
  if (findDeliverable(state, saved.id)) return null;
  const n = Number(String(saved.id).replace(/^v/, ''));
  if (Number.isInteger(n) && n >= state.nextDeliverableId) state.nextDeliverableId = n + 1;
  const d = {
    id: String(saved.id), title: clipChars(saved.title, DELIVERABLE_TITLE_MAX), kind: KINDS_OK.has(saved.kind) ? saved.kind : 'other', fileName: clipChars(saved.fileName, 120), note: clipChars(saved.note ?? '', DELIVERABLE_NOTE_MAX),
    createdAt: Number.isFinite(saved.createdAt) ? saved.createdAt : 0, status: saved.status === 'approved' || saved.status === 'rejected' ? saved.status : 'new', openedAt: null, removeAt: null, confirmAt: null, approvedAt: null, rejectedAt: null, rejectedHasComment: false, prev: null,
    sns: true, postText: clipPost(saved.postText), posted: saved.posted === true, postedAt: saved.posted === true && Number.isFinite(saved.postedAt) ? saved.postedAt : null,
  };
  state.deliverables.push(d);
  return d;
}

// 投稿済みにする・未投稿に戻す(SNS用だけ)。戻り値: 変えたカード | null
export function setSnsPosted(state, id, posted, ts) {
  const d = findDeliverable(state, id);
  if (!d || !d.sns) return null;
  d.posted = posted === true;
  d.postedAt = d.posted ? ts : null;
  return d;
}

export const findDeliverable = (state, id) => state.deliverables.find((d) => d.id === id) ?? null;

// 開いた・見た(消す)。removeAt まで「元に戻す」ができる。new のものだけ
export function markDeliverable(state, id, status, ts, removeAt) {
  const d = findDeliverable(state, id);
  if (!d) return false;
  // 差し戻し済みは「消す」だけ受け付ける(元に戻すときは prev へ)
  if (d.status === 'rejected' && status === 'dismissed') d.prev = 'rejected';
  else if (d.status !== 'new') return false;
  d.status = status;
  d.openedAt = status === 'opened' ? ts : null;
  d.removeAt = removeAt;
  return true;
}

// 開いた時刻を記録する(開くたびに呼んでよい。確定済みのカードの状態は変えない)。new のものだけ opened にする
export function noteDeliverableOpened(state, id, ts) {
  const d = findDeliverable(state, id);
  if (!d || d.status !== 'new') return false;
  d.status = 'opened';
  d.openedAt = ts;
  return true;
}

// 承認・差し戻しの押下。new / opened のものだけ approving / rejecting にし、confirmAt まで取り消せる
// 戻り値: 'ok' | 'notfound' | 'conflict'
export function beginDeliverableVerdict(state, id, verdict, hasComment, confirmAt) {
  const d = findDeliverable(state, id);
  if (!d) return 'notfound';
  if (d.status !== 'new' && d.status !== 'opened') return 'conflict';
  d.prev = d.status;
  d.status = verdict === 'approve' ? 'approving' : 'rejecting';
  d.confirmAt = confirmAt;
  d.rejectedHasComment = verdict === 'reject' && hasComment === true;
  return 'ok';
}

// 猶予が過ぎたので確定する。{ title, approved } を返す(猶予中でなければ null)。ログには題を入れない(通知ログは遠隔にも載る)
export function confirmDeliverableVerdict(state, id, ts) {
  const d = findDeliverable(state, id);
  if (!d || (d.status !== 'approving' && d.status !== 'rejecting')) return null;
  const approved = d.status === 'approving';
  d.status = approved ? 'approved' : 'rejected';
  if (approved) d.approvedAt = ts; else d.rejectedAt = ts;
  d.confirmAt = null;
  d.prev = null;
  addLog(state, ts, '社長', approved ? '成果物の承認を受け取りました' : '成果物の差し戻しを受け取りました');
  return { title: d.title, approved, hasComment: d.rejectedHasComment };
}

// 元に戻す。opened / dismissed、および猶予中の approving / rejecting のもの(後者は押す前の状態へ)
export function undoDeliverable(state, id) {
  const d = findDeliverable(state, id);
  if (!d) return false;
  if (d.status === 'approving' || d.status === 'rejecting') {
    d.status = d.prev === 'opened' ? 'opened' : 'new';
    d.prev = null;
    d.confirmAt = null;
    d.rejectedHasComment = false;
    return true;
  }
  if (d.status !== 'opened' && d.status !== 'dismissed') return false;
  if (d.status === 'dismissed' && d.prev === 'rejected') { d.status = 'rejected'; d.prev = null; d.removeAt = null; return true; }
  d.status = 'new';
  d.openedAt = null;
  d.removeAt = null;
  return true;
}

export function removeDeliverable(state, id) {
  const i = state.deliverables.findIndex((d) => d.id === id);
  if (i >= 0) state.deliverables.splice(i, 1);
}

const isOpen = (i) => i.status === 'assigning' || i.status === 'working';

function trimInstructions(state) {
  const list = state.instructions;
  while (list.length > INSTRUCTIONS_MAX) {
    // 受け取り待ちは画面のキューと対応するので、古い完了 → 進行中の順に捨てる
    let i = list.findIndex((x) => x.status === 'done');
    if (i < 0) i = list.findIndex((x) => x.status !== 'queued');
    list.splice(i >= 0 ? i : 0, 1);
  }
}

// 画面からの送信を受け取り待ちとして一覧に足す。返す id は取り出し時に prompt へ渡す
export function enqueueInstruction(state, text, ts) {
  const id = `i${state.nextInstructionId++}`;
  state.instructions.push({ id, text: clipListText(text), ts, source: 'office', status: 'queued' });
  trimInstructions(state);
  return id;
}

// 受け取り後もまだ最初の依頼・作業が出ていない間だけ、部長の吹き出しを「タスクを振っています」にする
export function markAssigningBubble(state) {
  const bucho = state.seats.get(BUCHO);
  if (bucho.status !== 'working' || bucho.bubble !== state.promptBubble) return false;
  if (!state.instructions.some((i) => i.status === 'assigning')) return false;
  bucho.bubble = ASSIGNING_TEXT;
  return true;
}

function startInstruction(state, ev) {
  for (const i of state.instructions) if (isOpen(i)) i.status = 'done';
  const queued = ev.instrId ? state.instructions.find((i) => i.id === ev.instrId && i.status === 'queued') : null;
  if (queued) queued.status = 'assigning';
  else {
    state.instructions.push({ id: `i${state.nextInstructionId++}`, text: clipListText(typeof ev.body === 'string' ? ev.body : ev.title), ts: ev.ts, source: ev.source === 'office' ? 'office' : 'terminal', status: 'assigning' });
  }
  trimInstructions(state);
}

const clipText = (v, n) => (typeof v === 'string' ? clipRedacted(v.trim(), n) : '');

// 画面の「既読」。見つかれば true
export function markAnswerRead(state, id) {
  const a = state.answers.find((x) => x.id === id);
  if (!a) return false;
  a.status = 'read';
  return true;
}

// statusline 由来の1枠分。使用率が数値でなければ捨てる。resetsAt は秒のepoch(数値以外は null)
function cleanWindow(w) {
  const pct = w?.pct;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return null;
  const r = w.resetsAt;
  return { pct: Math.min(100, Math.max(0, Math.round(pct))), resetsAt: typeof r === 'number' && Number.isFinite(r) && r > 0 ? Math.floor(r) : null };
}

const WAIT_MAX = 120;
const PATH_TOOLS = { Write: '書き込み', Edit: '書き込み', NotebookEdit: '書き込み', Read: '読み取り' };

// Notification の本文から種類を決める。判別できなければ other(推測しない)
function classifyNotification(ev) {
  const msg = typeof ev.message === 'string' ? ev.message : '';
  const type = typeof ev.notifType === 'string' ? ev.notifType : '';
  if (type === 'permission_prompt' || /needs your permission|permission to use/i.test(msg)) return 'permission';
  if (type === 'idle_prompt' || /waiting for your input/i.test(msg)) return 'idle';
  return 'other';
}

function permissionWaiting(state, msg) {
  const named = /permission to use\s+([A-Za-z_][\w.-]*)/i.exec(msg)?.[1] ?? null;
  const last = state.lastTool;
  // 本文のツール名と直前のツールが食い違うなら、直前の中身は使わない
  const tool = last && (!named || named === last.toolName) ? last : null;
  const name = named ?? tool?.toolName ?? '';
  const arg = tool ? clipChars(tool.toolArg, TOOL_ARG_MAX) : '';
  const kind = toolKindOf(name); // 標準の表示は、この種類から決まった文を作る
  if (/^(Bash|PowerShell)$/.test(name) && arg) return { text: `${name}コマンド『${arg}』の実行許可`, detail: '', tool: kind };
  if (PATH_TOOLS[name] && arg) return { text: `『${arg}』の${PATH_TOOLS[name]}許可(${name})`, detail: '', tool: kind };
  if (name) return { text: `${name}の使用許可`, detail: '', tool: kind };
  return { text: '操作の許可確認', detail: '' };
}

function waitingFromNotification(state, ev) {
  const msg = typeof ev.message === 'string' && [...ev.message.trim()].length > 1 ? ev.message : ''; // 1文字以下(「x」など)は無いものとして扱う
  const kind = classifyNotification(ev);
  let w;
  if (kind === 'permission') w = permissionWaiting(state, msg);
  else if (kind === 'idle') w = { text: '社長の次の指示待ち', detail: '' };
  else w = { text: msg || '社長の確認待ち', detail: '' };
  return { kind, text: clipChars(w.text, WAIT_MAX), detail: clipChars(w.detail, WAIT_MAX), since: typeof ev.ts === 'number' ? ev.ts : null, ...(w.tool ? { tool: w.tool } : {}) };
}

// 質問(decisions の pending)があれば最優先。無ければ Notification 由来
function currentWaiting(state) {
  const d = state.decisions.find((x) => x.status === 'pending');
  if (d) {
    const text = d.header ? `${d.header}: ${d.question}` : d.question;
    return { kind: 'question', text: clipChars(text, WAIT_MAX), detail: clipChars((d.options ?? []).map((o) => o.label).join('/'), WAIT_MAX), since: d.askedAt ?? null };
  }
  return state.waiting ? { ...state.waiting } : null;
}

const REMOTE_BUBBLE = { working: '作業中', waiting: '確認待ち', done: 'できました' };
const REMOTE_CARD_TITLE = '作業';
const REMOTE_INSTR_TEXT = '指示';
const remoteReviewing = (r) => (r ? { ...r, target: '', file: null } : null);
const REMOTE_WAIT_TEXT = { permission: '許可確認待ち', question: '質問への回答待ち', idle: '社長の次の指示待ち', other: '社長の確認待ち' };

const HOLD_TIMEOUT_MS = 30 * 60 * 1000; // 担当の終了合図が来ないまま止まったときの保険(最後のイベントから)
// 内部の通知(<task-notification> 等)で始まる入力。社長の指示ではないので、本文は画面に出さず、新しい指示にもしない
const isNotification = (ev) => isInternalPrompt(ev.body ?? ev.title);

// SubagentStart が来て、まだ終了合図の来ていない担当がいるか
function hasActiveAgents(state) {
  return state.bindings.size > 0; // 席に着いた担当(順序Bの orphans も bindings に含まれる)。未着席の pending は数えない(開始が来ない場合に居座らないため)
}

// 指示と案件ボードを完了にする(stop の完了時・保険の時間切れで共通)。指示は部長のstopのときだけ
function finishWork(state, instr = true) {
  state.heldStop = false;
  if (instr) {
    if (state.instruction) state.instruction.status = 'done';
    for (const i of state.instructions) if (isOpen(i)) i.status = 'done';
  }
  for (const c of state.board) if (c.column !== 'done') c.column = 'done';
  state.review = null;
}

// 保険: 完了を保留したまま、最後のイベントから30分動きがなければ完了扱いにする(nowMs は差し替え可)
export function expireStaleHold(state, nowMs = Date.now(), timeoutMs = HOLD_TIMEOUT_MS) {
  if (!state.heldStop || state.lastEventTs === null || nowMs - state.lastEventTs < timeoutMs) return false;
  for (const s of state.seats.values()) { clearProgress(state, s); s.status = 'idle'; s.busy = false; s.count = 0; s.bubble = s.seat === BUCHO ? s.bubble : ''; restoreSeatName(s); }
  finishWork(state);
  state.pending = []; state.orphans = []; state.bindings.clear(); state.agentCards.clear(); state.overflow.clear(); state.reviewerSince.clear();
  return true;
}

// 部長は常に席にいるので出社に数えない。席が待機以外になった最初の1回だけ出社(席に重なって座る2人目は数えない)
function noteArrivals(state, ev) {
  const ts = typeof ev.ts === 'number' ? ev.ts : Date.now();
  for (const s of state.seats.values()) {
    if (s.seat === BUCHO) continue;
    if (s.status !== 'idle') {
      if (s.arrivedAt === null) { s.arrivedAt = ts; state.arrivals++; }
      s.leftAt = null;
    } else if (s.arrivedAt !== null && s.leftAt === null) s.leftAt = ts;
  }
}

// 出社ラッシュの演出は「その日に最初に Claude Code が動いたとき」だけ。その時刻から RUSH_WINDOW_MS の間だけ stats.rush を立てる
export const RUSH_WINDOW_MS = 3 * 60 * 1000;
const dayKeyOf = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
function noteDay(state, ev) {
  const ts = typeof ev.ts === 'number' ? ev.ts : Date.now();
  const k = dayKeyOf(ts);
  if (k !== state.dayKey) { state.dayKey = k; state.dayFirstAt = ts; }
}

export function applyEvent(state, ev) {
  noteDay(state, ev);
  if (ev.kind === 'session_start') {
    for (const s of state.seats.values()) Object.assign(s, ARRIVAL_INIT);
    state.arrivals = 0;
    maybeRotateBoss(state, ev); // 名札・色は上のリセットで触らないので、交代は消えない
  }
  applyEventInner(state, ev);
  noteArrivals(state, ev);
  trackAgentRun(state, ev);
  const at = typeof ev.ts === 'number' ? ev.ts : Date.now();
  for (const s of state.seats.values()) {
    if (s.status !== 'working') { noteWorkEnd(state, s, at); s.workSince = null; s.predictedMin = null; s.reN = 0; s.reLast = null; s.reEndMin = null; } else if (!Number.isFinite(s.workSince)) { s.workSince = at; const plan = planOf(state, s); s.predictedMin = plan.total; s.predictedBasis = plan.basis; }
  }
}

// 部長の自動交代(startup / clear のときだけ。lib/boss-rotation.mjs)。同じセッションの重複・設定オフ・source 不明は替えない
function maybeRotateBoss(state, ev) {
  if (!ROTATE_SOURCES.has(ev.startSource) || !bossRotateEnabled()) return;
  const at = typeof ev.ts === 'number' ? ev.ts : Date.now();
  const mark = { key: typeof ev.sessionKey === 'string' ? ev.sessionKey : null, source: ev.startSource, ts: at };
  if (isDuplicateStart(state.lastBossRotation, mark)) return;
  const r = rotateBoss(state.roster, { ts: at });
  if (!r) return;
  state.lastBossRotation = mark;
  state.roster = r.roster;
  const seat = state.seats.get(BUCHO);
  if (seat) { seat.nickname = r.nickname; seat.color = r.color; seat.voice = r.voice; seat.tone = r.tone; }
  addLog(state, at, '部長', `部長交代: ${r.from.nickname}が引退し、${r.nickname}が着任しました`);
  try { state.onBossRotate?.(r); } catch { /* 保存に失敗しても画面は止めない */ }
}

// 一覧が無い席の「あと約N分(予想)」の元: 実際に見た『作業中→終わり』の所要分を、担当の種類+依頼の長さの区分ごとに残す(lib/eta-history.mjs)
const WORK_MIN_MS = 30_000;
const WORK_MAX_MS = 6 * 3600_000;
const ESTIMATE_DEFAULT_MIN = 15;
const ESTIMATE_OWN_MIN = 3;
const REESTIMATE_AT_MIN = 3; // 残りがこの分以下になったら再予想する(「もうすぐ」を出す前)
const REESTIMATE_QUANTILES = [0.75, 0.9, 1]; // 再予想は履歴の上位から順に、経過より長いものを探す
const REESTIMATE_GUESS_MIN = 3; // 履歴にも無いほど長引いたときの残りの下限(分)
const typeKeyOf = (seat) => seat.type ?? seat.seat;
const fineKeyOf = (seat) => { const c = lenClassOf(seat.reqLen); return c ? `${typeKeyOf(seat)}|${c}` : null; };
function noteWorkEnd(state, seat, at) {
  if (state.replaying) return;
  if (!Number.isFinite(seat.workSince)) return;
  const ms = at - seat.workSince;
  if (!(ms >= WORK_MIN_MS && ms <= WORK_MAX_MS)) return;
  const actualMin = ms / 60000;
  // 再予想があったときは、最後の再予想が示した終了までの総分と実際のずれ、再予想の回数も残す
  const re = seat.reN > 0 && Number.isFinite(seat.reEndMin) ? { n: seat.reN, errMin: Math.abs(seat.reEndMin - actualMin) } : null;
  state.etaStore.record({ coarse: typeKeyOf(seat), fine: fineKeyOf(seat), actualMin, predictedMin: seat.predictedMin, basis: seat.predictedBasis, re });
}
/** 見積もりの元の履歴を選ぶ: 細かいキー(種類+長さ)が3件以上 → 粗いキー(種類)が3件以上 → 全体 → 無ければ既定15分 */
function planOf(state, seat) {
  const st = state.etaStore;
  const fine = fineKeyOf(seat);
  const own = [fine, typeKeyOf(seat)].map((k) => (k ? st.samples(k) : [])).find((l) => l.length >= ESTIMATE_OWN_MIN);
  // 実測が足りない種類は、その種類の初期値(2026-12-12 の実測。lib/eta-history.mjs)→ 全体の実測 → 既定15分の順
  const pool = own ?? (priorMinutes(typeKeyOf(seat)).length ? priorMinutes(typeKeyOf(seat)) : st.samples('*'));
  return { pool, total: pool.length ? median(pool) : ESTIMATE_DEFAULT_MIN, basis: pool.length ? 'history' : 'default' };
}
/** 一覧が無い作業中の席の予想。min=あと何分(1以上)、basis=history(過去の実測)/default(既定15分)。
 *  残り<=3分になったら再予想(re:true): 履歴の75→90パーセンタイル→最大のうち、経過より長い最初の値−経過。
 *  履歴にも無いほど長引いたら、経過の半分(最低3分)を残りにして guess:true(目安)。「もうすぐ」は一覧がある席だけ(progress.soon)。% は作らない */
export function estimateOf(state, seat, workSince, nowMs) {
  if (!Number.isFinite(workSince) || !Number.isFinite(nowMs)) return null;
  const { pool, total, basis } = planOf(state, seat);
  const elapsed = Math.max(0, (nowMs - workSince) / 60000);
  const remain = total - elapsed;
  const clamp = (v) => Math.max(1, Math.min(999, Math.ceil(v)));
  if (remain > REESTIMATE_AT_MIN) return { min: clamp(remain), basis };
  let next = null;
  for (const q of REESTIMATE_QUANTILES) { const v = quantile(pool, q); if (v !== null && v > elapsed) { next = v - elapsed; break; } }
  const guess = next === null;
  const min = clamp(guess ? Math.max(REESTIMATE_GUESS_MIN, elapsed / 2) : next);
  noteReestimate(seat, elapsed, min);
  return { min, basis, re: true, ...(guess ? { guess: true } : {}) };
}
// 再予想の回数(分が変わるたびに1回)と、最後の再予想が示した終了までの総分を席に覚える(終了時に誤差を記録する)
function noteReestimate(seat, elapsed, min) {
  if (!seat || typeof seat !== 'object') return;
  if (seat.reLast !== min) { seat.reN = (seat.reN ?? 0) + 1; seat.reLast = min; }
  seat.reEndMin = elapsed + min;
}
/** 一覧がある席の「もうすぐ」: 完了数が全体−1のときだけ */
const soonOf = (p) => Number.isInteger(p?.done) && Number.isInteger(p?.total) && p.total >= 2 && p.done === p.total - 1;
/** 一覧(done/total)がある席のあと何分: 完了数の増える速さを優先。done=0 などで出せないときだけ履歴の見積もり(1分以上) */
function etaFor(state, seat, progress, workSince, nowMs) {
  const own = etaMinOf(progress, nowMs);
  if (own !== null || !(progress?.done === 0) || !Number.isInteger(progress.total)) return own;
  const e = estimateOf(state, seat, workSince, nowMs);
  return e && !e.re && e.min >= 1 ? e.min : null;
}

// 部長に一覧(TodoWrite・post-progress)が無いとき用: 出した担当の数と、終わった数(実際のイベントの数え直しだけ。推定はしない)
function trackAgentRun(state, ev) {
  const r = state.agentRun;
  const at = typeof ev.ts === 'number' ? ev.ts : null;
  if ((ev.kind === 'prompt' && !ev.agentId && !isNotification(ev)) || (ev.kind === 'stop' && !ev.agentId && !hasActiveAgents(state))) { r.started.clear(); r.finished.clear(); r.startedAt = null; r.lastDoneAt = null; return; }
  if (ev.kind === 'subagent_start' && ev.agentId && !r.started.has(ev.agentId)) { r.started.add(ev.agentId); r.startedAt ??= at; }
  if (ev.kind === 'subagent_done' && ev.agentId && r.started.has(ev.agentId) && !r.finished.has(ev.agentId)) { r.finished.add(ev.agentId); r.lastDoneAt = at; }
}

function applyEventInner(state, ev) {
  if (typeof ev.ts === 'number') state.lastEventTs = ev.ts;
  const bucho = state.seats.get(BUCHO);
  if (['tool', 'stop', 'prompt', 'subagent_start', 'session_start'].includes(ev.kind)) state.waiting = null;
  if (ev.kind === 'tool') state.lastTool = { toolName: typeof ev.toolName === 'string' ? ev.toolName : '', toolArg: typeof ev.toolArg === 'string' ? ev.toolArg : '' };
  if (ev.kind === 'stop' || ev.kind === 'prompt') state.lastTool = null;
  if (!ev.agentId && ['tool', 'stop', 'prompt', 'session_start'].includes(ev.kind)) answerPending(state);
  switch (ev.kind) {
    case 'prompt': {
      state.counters = { tools: 0, delegates: 0, startedAt: ev.ts };
      // 担当の完了通知で部長が再開しただけなら、新しい指示は作らず、保留中の指示を作業中に戻す
      const notice = !ev.agentId && isNotification(ev);
      if (notice) ev = { ...ev, text: NOTICE_TEXT, title: NOTICE_TEXT, body: NOTICE_TEXT };
      const resume = notice;
      if (!ev.agentId) state.heldStop = false;
      if (!ev.agentId && !resume) {
        const text = clipInstruction(typeof ev.body === 'string' ? ev.body : ev.title);
        startInstruction(state, ev);
        state.promptBubble = ev.text;
        state.instruction = { text, ts: ev.ts, source: ev.source === 'office' ? 'office' : 'terminal', status: 'working' };
      }
      if (resume) for (const i of state.instructions) if (i.status === 'assigning') i.status = 'working';
      if (!ev.agentId && !resume) state.lastAsk = { text: clipListText(typeof ev.body === 'string' ? ev.body : ev.title), ts: ev.ts };
      if (!ev.agentId && !resume) clearProgress(state, bucho); // 新しい指示 = 前の ToDo の進捗は終わり
      bucho.status = 'working';
      bucho.bubble = ev.text;
      if (!ev.agentId && !resume) bucho.reqLen = typeof ev.body === 'string' ? ev.body.length : null;
      if (!resume) {
        const prev = card(state, state.promptCardId);
        if (prev && prev.column !== 'done') prev.column = 'done';
      }
      if (!ev.agentId && !resume) {
        // 次の指示が来た = レビューは済んだ
        state.review = null;
        for (const c of state.board) if (c.column === 'reviewing') c.column = 'done';
      }
      if (resume) { const pc = card(state, state.promptCardId); if (pc && pc.column !== 'done') pc.column = 'working'; }
      else state.promptCardId = addCard(state, titleFor(ev.title, ev.body, '社長の指示'), '部長');
      addLog(state, ev.ts, '部長', ev.text);
      addActivity(state, ev.ts, ev.agentId ? nickOf(state, ev.agentType) : bucho.nickname, 'prompt', ev.text, notice ? { notice: true } : {});
      break;
    }
    case 'delegate': {
      if (!ev.agentId) for (const i of state.instructions) if (i.status === 'assigning') i.status = 'working';
      const type = ev.targetType ?? ev.agentType ?? 'general-purpose';
      if (!ev.agentId) state.review = null; // 新しい依頼が出た = 部長のレビューは終わり
      state.counters.delegates++;
      // 担当の SubagentStart が先に届いていた(順序B): その席を引き継ぎ、人数(count)も pending も増やさない
      const oi = state.orphans.findIndex((o) => o.type === type);
      if (oi >= 0) {
        const [o] = state.orphans.splice(oi, 1);
        o.seat.reqLen = typeof ev.body === 'string' ? ev.body.length : null;
        const c = card(state, o.cardId);
        if (c) c.title = titleFor(ev.title, ev.body, c.title);
        bucho.status = 'working';
        bucho.bubble = `「${callName(o.seat)}に依頼」`;
        noteDelegation(state, ev, type, o.seat.seat);
        noteStaffRun(state, ev, o.seat.type);
        addHistory(o.seat, ev.ts, 'to', summarizeExchange(ev.title || ev.body), undefined, ev.body);
        addLog(state, ev.ts, '部長', `${o.seat.name}に依頼`);
        addActivity(state, ev.ts, bucho.nickname, 'delegate', `${o.seat.nickname}に依頼${ev.title ? `: ${ev.title}` : ''}`, { to: o.seat.nickname });
        break;
      }
      const seat = takeSeat(state, type);
      if (!seat) {
        noteDelegation(state, ev, type, null);
        bucho.bubble = `「${whoWithRole(nickOf(state, type), nameOf(state, type))}に依頼」`;
        addLog(state, ev.ts, '部長', `${nameOf(state, type)}に依頼(席が足りず座れません)`);
        addActivity(state, ev.ts, bucho.nickname, 'delegate', `${nickOf(state, type)}に依頼(席が足りず座れません)`, { to: nickOf(state, type) });
        break;
      }
      bucho.status = 'working';
      bucho.bubble = `「${callName(seat)}に依頼」`;
      seat.status = 'working';
      seat.bubble = ev.title ?? ev.text;
      seat.reqLen = typeof ev.body === 'string' ? ev.body.length : null;
      seat.cardId = addCard(state, titleFor(ev.title, ev.body, `${seat.name}への依頼`), seat.name);
      state.pending.push({ type, seat, cardId: seat.cardId });
      noteDelegation(state, ev, type, seat.seat);
      noteStaffRun(state, ev, seat.type);
      addHistory(seat, ev.ts, 'to', summarizeExchange(ev.title || ev.body), undefined, ev.body);
      addLog(state, ev.ts, '部長', `${seat.name}に依頼`);
      addActivity(state, ev.ts, bucho.nickname, 'delegate', `${seat.nickname}に依頼${ev.title ? `: ${ev.title}` : ''}`, { to: seat.nickname });
      break;
    }
    case 'todo': {
      // Bash から一覧を送る道具(post-progress)は自分の agent_id を知らないので、名前(who)で席に着いている担当を探す。見つからなければ捨てる
      if (!ev.agentId && typeof ev.who === 'string' && ev.who.trim()) {
        const aid = agentIdOfWho(state, ev.who);
        if (aid === undefined) break;
        if (aid) ev = { ...ev, agentId: aid };
      }
      applyEvent(state, { ...ev, kind: 'tool', toolName: ev.toolName === 'TaskCreate' || ev.toolName === 'TaskUpdate' ? ev.toolName : 'TodoWrite', toolArg: '' }); // ふつうの作業としても数える
      const seat = ev.agentId ? state.bindings.get(ev.agentId) : bucho;
      if (!seat) break;
      const cardId = ev.agentId ? (state.agentCards.get(ev.agentId) ?? seat.cardId) : state.promptCardId;
      const ts = typeof ev.ts === 'number' ? ev.ts : null;
      if (ev.todoOp === 'create' || ev.todoOp === 'update' || Array.isArray(ev.todoItems)) {
        applyTodoOp(state, seat, cardId, ev, ts);
        break;
      }
      // 旧形式(件数だけのイベント)
      if (!Number.isInteger(ev.todoTotal) || ev.todoTotal < 1 || !Number.isInteger(ev.todoDone)) break;
      const total = ev.todoTotal;
      const done = Math.min(Math.max(ev.todoDone, 0), total);
      const current = typeof ev.todoCurrent === 'string' ? clipChars(ev.todoCurrent, 40) : '';
      setProgress(state, seat, cardId, withTiming(seat.progress, { pct: Math.round((done / total) * 100), done, total, current, updatedAt: ts }, ts));
      break;
    }
    case 'subagent_start':
    case 'tool': {
      const seat = seatFor(state, ev);
      if (ev.kind === 'subagent_start') state.review = null;
      if (ev.kind === 'tool') {
        if (!ev.agentId) for (const i of state.instructions) if (i.status === 'assigning') i.status = 'working';
        state.counters.tools++;
        const prompt = card(state, state.promptCardId);
        if (prompt?.column === 'waiting') prompt.column = 'working';
        if (seat) { seat.status = 'working'; seat.bubble = ev.text; }
        addLog(state, ev.ts, seat?.name ?? nameOf(state, ev.agentType), ev.text);
        {
          const tool = toolKindOf(ev.toolName);
          addActivity(state, ev.ts, seat?.nickname ?? nickOf(state, ev.agentType), 'tool', toolActivityText(ev), { tool, ext: tool === 'read' || tool === 'write' ? extOf(ev.toolArg) : '' });
        }
        const r = state.review;
        if (!ev.agentId && r && REVIEW_TOOLS.has(ev.toolName)) {
          r.by = bucho.nickname;
          r.since ??= ev.ts;
          if (ev.toolName === 'Read' && typeof ev.toolArg === 'string' && ev.toolArg) r.file = clipChars(fileOnly(ev.toolArg), TOOL_ARG_MAX);
          const rc = card(state, r.cardId);
          if (rc) { rc.reviewBy = r.by; rc.reviewFile = r.file; }
        }
      } else if (seat) {
        seat.status = 'working';
        seat.bubble = ev.text;
      }
      break;
    }
    case 'subagent_done': {
      const seat = ev.agentId ? state.bindings.get(ev.agentId) : null;
      state.overflow.delete(ev.agentId);
      if (!seat) break;
      state.bindings.delete(ev.agentId);
      {
        const reply = summarizeExchange(ev.reply);
        addHistory(seat, ev.ts, 'back', reply || DONE_FALLBACK_TEXT, reply && REPLY_SOURCES.has(ev.replySource) ? ev.replySource : 'fixed', reply ? ev.replyBody : undefined);
      }
      state.orphans = state.orphans.filter((o) => o.agentId !== ev.agentId);
      finishStaffRun(state, seat.type, ev.ts);
      seat.count = Math.max(0, seat.count - 1);
      seat.doneCount++;
      const c = card(state, state.agentCards.get(ev.agentId) ?? seat.cardId);
      state.agentCards.delete(ev.agentId);
      state.reviewerSince.delete(ev.agentId);
      if (c) c.column = 'done';
      // 検証・レビュー担当以外の完了は、部長が確認する「レビュー中」へ。済んだかは次の指示・停止で決まる
      if (c && !REVIEWER_TYPES.has(seat.type)) {
        c.column = 'reviewing';
        state.review = { cardId: c.id, target: reviewLabel(seat.nickname, c.title), by: null, file: null, since: null };
      }
      addLog(state, ev.ts, seat.name, ev.text);
      addActivity(state, ev.ts, seat.nickname, 'done', c?.title ? `『${c.title}』が完了` : ev.text);
      if (seat.count > 0) break; // 同じ席の別の担当がまだ動いている間は working のまま
      clearProgress(state, seat);
      seat.status = 'done';
      seat.bubble = ev.text;
      seat.busy = false;
      restoreSeatName(seat);
      break;
    }
    case 'ask': {
      if (ev.agentId) break; // 質問の対象は部長だけ
      const questions = sanitizeQuestions(ev.questions);
      if (!questions.length) break;
      addDecisions(state, questions, ev.ts);
      bucho.status = 'waiting';
      bucho.bubble = 'ご判断をお待ちしています';
      const c = card(state, state.promptCardId);
      if (c) c.column = 'waiting';
      addLog(state, ev.ts, '部長', `社長のご判断待ち: ${shorten(questions[0].question, 30)}`);
      break;
    }
    case 'waiting': {
      state.waiting = waitingFromNotification(state, ev);
      bucho.status = 'waiting';
      bucho.bubble = ev.text;
      const c = card(state, state.promptCardId);
      if (c) c.column = 'waiting';
      addLog(state, ev.ts, '部長', ev.text);
      break;
    }
    case 'stop': {
      // 作業の区切り(Stop)では、一覧が未完のあいだは消さない(担当の完了待ちでターンが切れるたびに「進行中」へ戻るため)。全部完了か30分更新なしで消す
      for (const s of state.seats.values()) if (!progressOngoing(s.progress, ev.ts)) clearProgress(state, s);
      // 部長のstopでも動いている担当が残っていれば、完了を保留して担当の席・案件は維持する
      const hold = !ev.agentId && hasActiveAgents(state);
      const keep = (s) => hold && s !== bucho && s.count > 0;
      for (const s of state.seats.values()) {
        if (keep(s)) continue;
        s.status = 'idle'; s.busy = false; s.count = 0; if (s !== bucho) s.bubble = ''; restoreSeatName(s);
      }
      const said = state.instruction?.text && !ev.agentId ? stopText(state.instruction.text) : ev.text;
      bucho.bubble = said;
      if (hold) {
        state.heldStop = true;
        state.review = null;
      } else {
        finishWork(state, !ev.agentId);
        state.pending = [];
        state.orphans = [];
        state.bindings.clear();
        state.agentCards.clear();
        state.overflow.clear();
        state.reviewerSince.clear();
      }
      addLog(state, ev.ts, '部長', said);
      addActivity(state, ev.ts, bucho.nickname, 'stop', said);
      // 決まり書き無しの回答欄: 直近の指示を質問、最後の返事を回答にする。手動の回答(post-answer)がその指示のあとにあれば、そちらを優先
      if (!ev.agentId && !hold && state.lastAsk?.text && typeof ev.answer === 'string' && ev.answer.trim() && !state.answers.some((a) => !a.auto && a.askedAt >= state.lastAsk.ts)) {
        state.answers = state.answers.filter((a) => !(a.auto && a.askedAt === state.lastAsk.ts));
        state.answers.unshift({ id: `r${state.nextAnswerId++}`, askedAt: state.lastAsk.ts, question: state.lastAsk.text, answer: clipText(ev.answer, ANSWER_A_MAX), by: bucho.nickname, seat: bucho.seat, status: 'new', auto: true });
        state.answers.length = Math.min(state.answers.length, ANSWERS_MAX);
      }
      break;
    }
    case 'say': {
      if (ev.agentId) break; // 部長(本体)の発言だけ
      const text = typeof ev.text === 'string' ? clipRedacted(ev.text.trim(), TALK_TEXT_MAX) : '';
      if (!text) break;
      state.talk.push({ ts: typeof ev.ts === 'number' ? ev.ts : null, who: bucho.nickname, seat: bucho.seat, text });
      if (state.talk.length > TALK_MAX) state.talk.splice(0, state.talk.length - TALK_MAX);
      break;
    }
    case 'answer': {
      if (ev.agentId) break;
      const question = clipListText(ev.question);
      const answer = clipText(ev.answer, ANSWER_A_MAX);
      if (!question || !answer) break;
      if (state.lastAsk) state.answers = state.answers.filter((a) => !(a.auto && a.askedAt === state.lastAsk.ts)); // 手動の回答が来たら、同じ指示への自動の回答は引っ込める
      state.answers.unshift({ id: `r${state.nextAnswerId++}`, askedAt: ev.ts, question, answer, by: bucho.nickname, seat: bucho.seat, status: 'new' });
      state.answers.length = Math.min(state.answers.length, ANSWERS_MAX);
      break;
    }
    case 'quota': {
      const fiveHour = cleanWindow(ev.fiveHour);
      const sevenDay = cleanWindow(ev.sevenDay);
      state.quota = fiveHour || sevenDay ? { fiveHour, sevenDay, updatedAt: typeof ev.ts === 'number' ? ev.ts : null } : null;
      break;
    }
    case 'session_start':
      addLog(state, ev.ts, '部長', ev.text);
      break;
    default:
      break;
  }
}

// 役割名 -> 愛称。画面の名札・ボード・通知で「ミナトくん」と呼ぶための対応表
function nicknames(roster) {
  const map = {};
  for (const m of roster.members) if (m.nickname) map[m.name] = m.nickname;
  return map;
}

export function seatOfAgent(state, agentId) {
  return (agentId && state.bindings.get(agentId)?.seat) || null;
}

// 回復時刻(resetsAt、秒)を過ぎた枠は落とす。両方なければ null
export function liveQuota(q, nowMs) {
  if (!q) return null;
  const alive = (w) => (w && (w.resetsAt === null || w.resetsAt * 1000 > nowMs) ? { ...w } : null);
  const fiveHour = alive(q.fiveHour);
  const sevenDay = alive(q.sevenDay);
  return fiveHour || sevenDay ? { fiveHour, sevenDay, updatedAt: q.updatedAt } : null;
}

// 今の「レビュー中」。hook で判った事実だけ(検証担当が動いている間、または担当の完了直後の部長の確認)
function reviewingNow(state) {
  for (const [agentId, seat] of state.bindings) {
    if (!REVIEWER_TYPES.has(seat.type)) continue;
    const c = card(state, state.agentCards.get(agentId));
    return { target: reviewLabel(seat.nickname, c?.title), by: seat.nickname, file: null, since: state.reviewerSince.get(agentId) ?? null };
  }
  const r = state.review;
  return r && r.since !== null ? { target: r.target, by: r.by, file: r.file, since: r.since } : null;
}

function arrivalStats(state, nowMs) {
  const seats = [...state.seats.values()].filter((s) => s.seat !== BUCHO);
  return {
    rush: state.dayFirstAt !== null && nowMs >= state.dayFirstAt && nowMs - state.dayFirstAt < RUSH_WINDOW_MS,
    arrivals: state.arrivals,
    arrivedSeats: seats.filter((s) => s.arrivedAt !== null).map((s) => s.seat),
    doneBySeat: Object.fromEntries(seats.filter((s) => s.doneCount > 0).map((s) => [s.seat, s.doneCount])),
  };
}

// local=true(PC の画面)のときだけ活動ログを載せる。遠隔(スマホ)には載せない
// 部長に一覧が無くても、担当の出した数・終わった数は実際のイベントから数えられる(basis:'agents')
function agentRunProgress(state) {
  const r = state.agentRun;
  const total = r.started.size;
  if (total < 1) return null;
  const done = r.finished.size;
  return { pct: Math.round((done / total) * 100), done, total, current: '', updatedAt: r.lastDoneAt, startedAt: r.startedAt, lastDoneAt: r.lastDoneAt, basis: 'agents' };
}
// 一覧が無い席: 作業を始めて約60秒は「準備中」、それ以上は「一覧なし」(経過時間から%は推定しない)
const PREPARING_MS = 60_000;
// 自分用の画面だけ: 作業中の席がいま何をしているかの1行(一覧の進行中の項目 → 無ければ最後の依頼の要約)。伏せ字を通して40字まで
function doingOf(state, seat, bubble, progress) {
  const raw = progress?.current || (seat === BUCHO ? state.instruction?.text : '') || bubble || '';
  return clipRedacted(String(raw).replace(/\s+/g, ' ').trim(), 40);
}
// 部長が応答を終えても担当が動いている間(heldStop)は、案件カードは「作業中」の欄に残る。部長の席だけ待機に見えると札と欄が食い違うので、
// 画面には「作業中」で出し、経過は指示を受けた時刻から数える(内部の状態は変えない)
function heldView(state) {
  return (s) => (state.heldStop && s.seat === BUCHO && s.status === 'idle' ? { ...s, status: 'working', workSince: Number.isFinite(s.workSince) ? s.workSince : state.instruction?.ts } : s);
}
function progressStateOf(status, workSince, nowMs) {
  if (status !== 'working' || !Number.isFinite(workSince)) return null;
  return nowMs - workSince < PREPARING_MS ? 'preparing' : 'none';
}

export function snapshot(state, nowMs = Date.now(), { local = false } = {}) {
  expireStaleHold(state, nowMs); // 完了を保留したまま止まった指示の保険
  const waiting = currentWaiting(state);
  const remoteWaiting = waiting && { kind: waiting.kind, text: REMOTE_WAIT_TEXT[waiting.kind] ?? REMOTE_WAIT_TEXT.other, since: waiting.since };
  const waitText = waiting ? (local ? waiting.text : remoteWaiting.text) : '';
  // 未承認の成果物の件数(承認・差し戻し・消したものは数えない)
  const deliverableCount = state.deliverables.filter((d) => d.status === 'new' || d.status === 'opened' || d.status === 'approving' || d.status === 'rejecting').length;
  const sns = state.deliverables.filter((d) => d.sns);
  return {
    ...(local ? { accuracy: state.etaStore.accuracyStats() } : {}), // 予想の当たり具合(自分用だけ。計算のしかたは docs/ETA.md)
    snsCounts: { pending: sns.filter((d) => !d.posted && d.status !== 'rejected' && d.status !== 'dismissed').length, posted: sns.filter((d) => d.posted).length }, // 件数だけ(遠隔にも出す)
    ...(local ? { snsError: state.snsError ?? null } : {}),
    deliverableCount, // 未確認の成果物の件数(遠隔にも出す。題・パスは出さない)
    ...(local ? { deliverables: state.deliverables.map(({ prev, ...d }) => ({ ...d })) } : {}),
    retiredBosses: (state.roster.retiredBosses ?? []).map((r) => ({ nickname: r.nickname, label: r.label, retired: true, retiredAt: r.retiredAt })), // 引退した部長(席なし。名簿に残す)
    delegation: state.lastDelegation ? { ...state.lastDelegation } : null, // 直近の委任(通し番号・種類・席)。本文なし
    pendingDecisions: state.decisions.filter((d) => d.status === 'pending').length, // 未回答の確認事項の件数
    waiting: waiting ? (local ? waiting : remoteWaiting) : null,
    ...(local ? { activity: state.activity.map((a) => ({ ...a })), talk: state.talk.map((t) => ({ ...t })) } : {}),
    reviewing: local ? reviewingNow(state) : remoteReviewing(reviewingNow(state)),
    // 遠隔(スマホ)には、指示・回答・ログ・題などの本文を出さない(件数と状態だけ)。スクリーンショットや画面共有に実際の文面が写らないように
    answers: local ? state.answers.map((a) => ({ ...a })) : [],
    quota: liveQuota(state.quota, nowMs),
    // 進捗: PC は全部、遠隔(スマホ)は % だけ(進行中の見出しは本文にあたるので出さない)
    members: [...state.seats.values()].map(heldView(state)).map(({ seat, name, role, roleFull, extType, nickname, dept, status, bubble, count, progress: ownProgress, history, todoList, schedule, rest, workSince, color, voice, tone }) => { const progress = (ownProgress && status !== 'working' && Number.isFinite(ownProgress.updatedAt) && nowMs - ownProgress.updatedAt >= PROGRESS_STALE_MS ? null : ownProgress) ?? (seat === BUCHO ? agentRunProgress(state) : null); const progressState = progress ? null : progressStateOf(status, workSince, nowMs); const etaEstimate = progressState ? estimateOf(state, state.seats.get(seat) ?? { seat }, workSince, nowMs) : null; return ({ seat, role, ...(roleFull ? { roleFull } : {}), ...(extType ? { extType } : {}), ...(seat === BUCHO && color ? { color } : {}), ...(seat === BUCHO && voice !== undefined ? { voice } : {}), ...(seat === BUCHO && tone ? { tone } : {}), nickname, dept, name, ...(schedule ? { schedule } : {}), ...(rest ? { rest: true } : {}), status, bubble: local ? bubble : REMOTE_BUBBLE[status] ?? '', count, ...(progressState ? { progressState, ...(etaEstimate ? { etaEstimate } : {}) } : {}), ...(Number.isFinite(workSince) && (progressState || status === 'working') ? { workedMin: Math.max(0, Math.floor((nowMs - workSince) / 60000)) } : {}), // 経過分は ToDo 付きの席にも付ける(札の新しい順の元)
       progress: progress ? (local ? { ...progress, percent: progress.pct, ...(soonOf(progress) ? { soon: true } : {}), etaMin: etaFor(state, state.seats.get(seat) ?? { seat }, progress, workSince, nowMs), todos: (todoList?.items ?? []).map(({ content, activeForm, status: st }) => ({ content, activeForm, status: st })) } : { pct: progress.pct, percent: progress.pct, ...(soonOf(progress) ? { soon: true } : {}), ...(progress.basis === 'agents' ? { basis: 'agents' } : {}), ...(Number.isInteger(progress.total) ? { done: progress.done, total: progress.total, etaMin: etaFor(state, state.seats.get(seat) ?? { seat }, progress, workSince, nowMs) } : {}) }) : null, ...(local && status === 'working' ? { doing: doingOf(state, seat, bubble, progress) } : {}), ...(local ? { history: (history ?? []).map((h) => ({ ...h })) } : {}) }); }),
    board: state.board.map((c) => ({ ...c, ...(local ? {} : { title: REMOTE_CARD_TITLE }), ...(waitText && c.column === 'waiting' && c.id === state.promptCardId ? { waitText } : {}) })),
    // 遠隔(スマホ)には質問・選択肢の本文を出さず、「判断待ち」だけ
    // 「その他」の入力文(other)は PC にも出さない。選択中は pickedOther、回答済みは answeredOther(真偽のみ)
    decisions: state.decisions.map((d) => (local
      ? { ...d, other: undefined, allowOther: d.source === 'office' && d.mode === 'choice' ? d.allowOther !== false : false, pickedOther: d.other != null, answeredOther: d.answeredOther === true, options: d.options.map((o) => ({ ...o })) }
      : { id: d.id, source: d.source ?? 'hook', mode: d.mode ?? 'choice', status: d.status, header: '', question: d.mode === 'open' || d.mode === 'terminal' ? '確認待ち' : '判断待ち', options: [], multiSelect: false, askedAt: d.askedAt })),
    instructions: state.instructions.map((i) => ({ ...i, ...(local ? {} : { text: REMOTE_INSTR_TEXT }) })),
    instruction: state.instruction ? { ...state.instruction, ...(local ? {} : { text: REMOTE_INSTR_TEXT }) } : null,
    counters: { ...state.counters },
    log: local ? state.log.map((l) => ({ ...l })) : [],
    stats: arrivalStats(state, nowMs), // 数値と席IDだけ(本文は入れない。遠隔にも出す)
    nicknames: nicknames(state.roster),
    company: local && typeof state.roster.company === 'string' ? state.roster.company.slice(0, 40) : '', // 会社名の看板(フォルダ名)。テーマと一緒に画面へ
    theme: viewTheme(state.roster.theme), // 自分用の表示でも画面が使うのは決まった一覧の値だけ
  };
}
