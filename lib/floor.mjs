import fs from 'node:fs';
import path from 'node:path';
import { createState, replaceRoster, resetWorkState, applyEvent, snapshot, seatOfAgent, addLog, enqueueInstruction, markAssigningBubble, markAnswerRead, addDeliverable, markDeliverable, noteDeliverableOpened, beginDeliverableVerdict, confirmDeliverableVerdict, validOtherText, undoDeliverable, removeDeliverable, findDeliverable, restoreSnsDeliverable, setSnsPosted, resolveTerminalDecisions, POST_TEXT_MAX, addOfficeDecision, chooseDecision, chooseDecisionOther, cancelDecisionChoice, confirmDecision, resolveDecision, replyOpenDecisions } from './state.mjs';
import { looksLikeError } from './building.mjs';
import { createInbox, validText, BODY_MAX as INSTRUCTION_BODY_MAX } from './inbox.mjs';
import { shorten, clipInstruction, promptText, isInternalPrompt } from './describe.mjs';
import { createUsageMeter } from './usage-meter.mjs';
import { rosterFromFolder, sameFolder } from './roster-from-folder.mjs';
import { bossEntry, floorKeyOf, applyBossOverride, recordRotation } from './boss-override.mjs';
import { readReportFeed } from './report-feed.mjs';
import { readStaff } from './staff-roster.mjs';
import { staffView } from './staff-view.mjs';
import { createTalkReader } from './talk.mjs';
import { createEstimates } from './estimates.mjs';
import { checkDeliverablePath, KINDS, CANDIDATE_EXT, looksSecretName } from './deliverables.mjs';
import { STALE_MS } from './pc-jobs.mjs';
import { redactText, clipRedacted } from './redact.mjs';
import { createAutoDerive } from './auto-derive.mjs';
import { AUTO_MEETING_TEXT } from './meetings.mjs';
import { median } from './eta-history.mjs';
import { matchDeliverable } from './evaluations.mjs';
import { loadSns, saveSns } from './sns-store.mjs';
import { publicEstimate, publicMeetings } from './public-view.mjs';
import { DEFAULT_PROJECT, transcriptInProject, transcriptSegment } from './projects.mjs';
import { loadRecent, createRecentWriter, recentDirOf } from './recent-events.mjs';

const REMOTE_EVENT_FIELDS = ['ts', 'kind', 'agentId', 'agentType', 'targetType', 'delegation']; // 遠隔の SSE イベントに載せる項目(本文・題・コマンド・質問は載せない)
// デモの架空のトークン量(1イベントあたり)。金額の目安は単価表(DEMO_MODEL)で計算される
const DEMO_MODEL = 'claude-sonnet-5-5';
const DEMO_TOKENS = {
  tool: { input: 900, output: 350, cacheWrite: 400, cacheRead: 5200 },
  delegate: { input: 2400, output: 900, cacheWrite: 1200, cacheRead: 9000 },
  subagent_done: { input: 600, output: 700, cacheWrite: 0, cacheRead: 3000 },
  prompt: { input: 1500, output: 100, cacheWrite: 800, cacheRead: 4000 },
};
const DECISION_BODY_MAX = 8 * 1024;
const ESTIMATE_BODY_MAX = 4 * 1024;

// ---- 役員会議・株主総会の上演の判定 ----
export const STAGE_WINDOW_MS = 10 * 60 * 1000; // 会議の時刻から10分以内のものだけ上演する
export const STAGE_SHOW_MS = 60_000; // 上演中として snapshot に載せ続ける長さ
const SHOWN_KEEP = 100;

// list: 自分用の会議(新しい順。time は ISO 文字列)、shown: 上演済みの id の Set。まだ上演していない最新の1件か null
export function pickStage(list, shown, nowMs, windowMs = STAGE_WINDOW_MS) {
  for (const m of Array.isArray(list) ? list : []) {
    const t = Date.parse(m?.time);
    if (typeof m?.id !== 'string' || !Number.isFinite(t) || shown.has(m.id)) continue;
    if (nowMs - t >= 0 && nowMs - t <= windowMs) return m;
  }
  return null;
}

// 上演済みの印の保存先。再起動しても同じ会議を二度上演しない
const shownFileOf = (root) => (typeof root === 'string' && root ? path.join(root, '.mimamori', 'meetings-shown.json') : null);
function loadShown(root) {
  const f = shownFileOf(root);
  if (!f) return [];
  try { const a = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); return Array.isArray(a?.ids) ? a.ids.filter((x) => typeof x === 'string').slice(-SHOWN_KEEP) : []; } catch { return []; }
}
function saveShown(root, ids) {
  const f = shownFileOf(root);
  if (!f) return;
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ ids: ids.slice(-SHOWN_KEEP) }), 'utf8'); } catch { /* 保存できなくても表示は止めない */ }
}

// 1フロア(1プロジェクト)の状態・使用量・指示キュー・判断カード・成果物。フロア同士は混ぜない。
// ctx: サーバーが持つ共通の道具(出口の send・json、接続の clients、設定値)。ここは office-server.mjs の makeProject を挙動を変えずに切り出したもの
export function createFloor(ctx, info) {
  const { pricing, allowedRoot, estimatesFile, etaFile = null, now, waitMaxSec, narrowTranscripts, clients, send, outRedactor, exportRedact, exportSecrets, snsFile, snsPostedGraceMs, openMinIntervalMs, decisionGraceMs, deliverableGraceMs, assignBubbleMs, opener, revealer, approvalOn, approvals, getRemote, remoteView = () => null, accountQuota = () => null, evaluationsOf = () => null, meetingsOf = () => null, pcJobsOf = () => [], readSmallJson, json, crossSite, isOwn, showFolderName, showTodayLeft = false, userAgentsDir = null, timers = { setTimeout, clearTimeout }, onChange = () => {}, onActivity = () => {} } = ctx;
    const baseRoster = info.baseRoster ?? info.roster; // フォルダを選び直したときの元の名簿(project.json 側)
    info.baseRoster = baseRoster; // 別名にする担当名(元の名簿に無いもの)の判定にも使う
    const baseRoot = info.baseRoot ?? info.root; // 元から設定されていた基準フォルダ。ここへ戻したときは、元の名前に戻す
    const bossKey = () => floorKeyOf(info.root ?? info.id); // 部長の上書きのキー(フォルダのある階はそのパス、無い階は階の id)
    info.roster = applyBossOverride(info.roster, bossEntry(bossKey())); // フォルダから名簿を組まない階にも、保存した部長の上書きを当てる
    const state = createState(info.roster, { etaFile });
    state.onBossRotate = (rec) => recordRotation(bossKey(), rec);
    // 立ち上げ直し前の10分以内の合図を再生し、作業中の席を戻す(lib/recent-events.mjs)。失敗しても起動は止めない
    const recent = createRecentWriter({ dir: recentDirOf(etaFile), id: info.id, now }); // 書き込みの間引きは本物のタイマー(試験の偽タイマーの予約に混ぜない)
    // 再生中は ETA 履歴に書かない(同じ実測が再起動のたびに重なり、中央値と当たり具合が歪むため)
    state.replaying = true;
    if (recent.file) for (const rev of loadRecent(recent.file, now())) { try { const { sid: rsid, ...ev } = rev; applyEvent(state, rsid && typeof ev.agentId === 'string' && ev.agentId ? { ...ev, agentId: `${rsid}:${ev.agentId}` } : ev); } catch { /* 1件の不良で全体を捨てない */ } }
    state.replaying = false;
    let meter = createUsageMeter({ pricing, allowedRoot }); // フォルダを切り替えたら作り直す(使用量を前のフォルダと混ぜない)
    const talk = createTalkReader({ allowedRoot });
    // 指示のキューはデータ置き場(sns の保存先と同じフォルダ)の下に保存し、サーバーが落ちても残す。フロアごとに別ファイル
    const inboxFile = snsFile ? path.join(path.dirname(snsFile), 'inbox', `${String(info.id).replace(/[^A-Za-z0-9_-]/g, '_')}.json`) : null;
    const inbox = createInbox({ now, waitMaxSec, timers, file: inboxFile });
    const estimates = createEstimates({ file: estimatesFile, project: info.id, now, redact: exportRedact });
    // 決まり書き無しで出す目安(★・通信簿・会議・作業見積もり)。hook の事実だけから作り、メモリだけで持つ。手書きのファイルがあればそちらを優先する(lib/auto-derive.mjs)
    const auto = createAutoDerive({ now, clip: (t, n) => (typeof t === 'string' && t ? clipRedacted(redactText(clipRedacted(t.replace(/\s+/g, ' ').trim(), n * 4)).trim(), n) : '') });
    // transcript は、このプロジェクトのフォルダのものだけを読む(他プロジェクトの会話・使用量を読ませない)。
    // demo は従来どおり allowedRoot 全体(既存の動作を保つ)。本番の起動では narrowTranscripts で demo も絞る
    const narrow = info.id !== DEFAULT_PROJECT || narrowTranscripts;
    // 根の変換名と完全一致するか、この階に届いた合図で記録された置き場(起動場所が入れ子のフォルダのとき)だけ読む
    const transcriptOk = (p) => !narrow || transcriptInProject(allowedRoot, info.root, p) || (info.transcriptSegs?.has(transcriptSegment(allowedRoot, p)) ?? false);
    const mineOnly = (fn) => { for (const [c, v] of clients) if (v.project === info.id) fn(c, v); };
    const broadcast = (name, data) => { onChange(info.id); mineOnly((c) => send(c, name, data, info.id)); };
    // 遠隔には、担当の定義名(delegation.type。フォルダ固有の名前が入りうる)を送らない。画面は seq と seat だけで動く
    const noType = (d) => { const { type, ...rest } = d; return rest; };
    // 看板(company)が選択中のフォルダ名そのままのときは、既定では出さない(スクリーンショットにフォルダ名が写らないように)。OFFICE_SHOW_FOLDER=1 で出す
    const hideFolderCompany = (b) => (!showFolderName && b.company && info.root && b.company.toLowerCase() === (path.basename(info.root) || '').toLowerCase() ? { ...b, company: '' } : b);
    const snapBase = (isRemote) => { const b = hideFolderCompany(snapshot(state, now(), { local: !isRemote })); return isRemote && b.delegation ? { ...b, delegation: noType(b.delegation) } : b; };
    // 評価は、ファイルがあるときだけ載せる(標準・撮影・スマホは public-view が点数だけにする)
    // 採点(reviews)は、名前の合う成果物の id を deliverableId として結ぶ(合わなければ null=画面は成果物の欄の下に「採点」として出す)
    const evalPart = () => {
      const v = evaluationsOf(info);
      if (!v) { const a = auto.evaluations(); return a ? { evaluations: a } : {}; }
      return Array.isArray(v.reviews) ? { evaluations: { ...v, reviews: v.reviews.map((r) => ({ ...r, deliverableId: matchDeliverable(state.deliverables, r.target) })) } } : { evaluations: v };
    };
    // 役員会議(<ルート>/.mimamori/meetings.jsonl)。ファイルが無ければ snapshot に何も載せない。
    // 上演(stage)は、新しい会議を見て10分以内に1回だけ。会議はレビューより優先する(reviewDeferred: 同時にレビュー中ならレビューは後回し)
    const shownIds = loadShown(info.root);
    const shown = new Set(shownIds);
    const staged = new Map(); // id -> 上演を始めた時刻(メモリのみ)
    const stageOf = (list) => {
      const t = now();
      const mk = (m) => ({ id: m.id, kind: m.kind, decision: m.decision, t: Date.parse(m.time), startedAt: staged.get(m.id), reviewDeferred: !!state.reviewing, ...(m.auto === true ? { auto: true } : {}) });
      for (const [id, at] of staged) {
        const m = list.find((x) => x.id === id);
        if (m && t - at < STAGE_SHOW_MS) return mk(m);
      }
      const c = pickStage(list, shown, t);
      if (!c) return null;
      shown.add(c.id);
      if (c.auto !== true) { shownIds.push(c.id); saveShown(info.root, shownIds); } // 自動の会議の印はメモリだけ(利用者のフォルダに何も書かない)
      staged.set(c.id, t);
      return mk(c);
    };
    const autoMeetingRows = () => auto.meetings().map((m) => ({ ...m, attendees: m.attendees.map((a) => ({ ...a, opinion: a.opinion || AUTO_MEETING_TEXT })) }));
    const meetPart = () => {
      const out = {};
      const list = meetingsOf(info);
      if (list) out.meetings = { list, stage: stageOf(list) };
      else {
        // 手書きの会議が無いときだけ、同時に動いた担当から作った「自動(目安)」の会議を出す(意見は伏せ字済みの先頭だけ)
        const al = autoMeetingRows();
        if (al.length) out.meetings = { list: al, stage: stageOf(al) };
      }
      return out;
    };
    // GET /meetings 用。見るだけで、上演の印は付けない
    const meetingsBody = (own) => { const list = meetingsOf(info) ?? autoMeetingRows(); return own ? { own: true, list } : { own: false, ...publicMeetings({ list, stage: null }) }; };
    // PC作業中(<ルート>/.ai_office/pc_jobs.json)。作業が無ければキーごと載せない(画面は無ければ表示を消す)。seat は worker に含まれる社員の愛称が名簿にあるときだけ
    const pcPart = (isRemote = false) => {
      // 手書きの pc_jobs.json に作業があれば、そちらだけを出す(同じ作業を二重に出さない)。無いときだけ、hook から作った分を出す
      const manual = pcJobsOf(info);
      const jobs = manual.length ? manual : autoJobList();
      if (!jobs.length) return {};
      const people = [...state.seats.values()].filter((m) => typeof m.nickname === 'string' && m.nickname);
      const seatFor = (w) => people.find((m) => w.includes(m.nickname) || (m.nickname.replace(/(くん|さん|部長)$/, '').length >= 2 && w.includes(m.nickname.replace(/(くん|さん|部長)$/, ''))))?.seat ?? null;
      // 遠隔(スマホ)には率・残り分・状態だけ。題・担当・一言・席は載せない
      if (isRemote) return { pcJobs: jobs.map((j) => ({ id: j.id, percent: j.percent, remainingMin: j.remainingMin, startedAt: j.startedAt, updatedAt: j.updatedAt, stale: j.stale })) };
      return { pcJobs: jobs.map((j) => ({ ...j, seat: seatFor(j.worker) })) };
    };
    // 定時の係の前回の週報(題・日時)と数字の動き。自分用の画面(PC)の snapshot にだけ載せる。遠隔(スマホ)には載せず、標準・撮影の表示は public-view が落とす。30秒ごとにだけ読み直す
    let feedCache = { at: -Infinity, value: {} };
    const reportPart = () => {
      const t = now();
      if (t - feedCache.at >= 30_000) { feedCache = { at: t, value: readReportFeed([...(info.roster?.members ?? []), ...(info.roster?.restMembers ?? [])]) }; }
      return Object.keys(feedCache.value).length ? { reportFeed: feedCache.value } : {};
    };
    // 社員の名簿(.mimamori/staff.json)の席。自分用の画面(PC)の snapshot にだけ載せる(標準・撮影・スマホには出ない)。読み込みの失敗は名簿なしとして扱い、画面は止めない。30秒ごとにだけ読み直す
    let staffCache = { at: -Infinity, root: null, list: null };
    const staffPart = () => {
      try {
        const t = now();
        if (t - staffCache.at >= 30_000 || staffCache.root !== info.root) staffCache = { at: t, root: info.root, list: readStaff(info.root) };
        const v = staffView(staffCache.list, state.staffRuns, t);
        return v ? { staff: v } : {};
      } catch { return {}; }
    };
    const snap = (isRemote = false) => ({ ...snapBase(isRemote), ...evalPart(), ...meetPart(), ...pcPart(isRemote), ...(isRemote ? {} : reportPart()), ...(isRemote ? {} : staffPart()), quota: accountQuota(now()) ?? snapBase(isRemote).quota, snsGraceMs: snsPostedGraceMs, usage: meter.totals(), ...((rv) => (rv ? { remote: rv } : {}))(remoteView(isRemote)), ...(isRemote ? { approvalPending: approvalOn() ? approvals.pendingCount(info.id) : 0 } : { estimates: [...estimates.list(), ...auto.estimates()], approvals: approvals.list(info.id), approvalOn: approvalOn(), showTodayLeft }), inbox: { pending: inbox.pending(), listening: inbox.listening(), canSend: !isRemote, ...(isRemote && getRemote() ? { canInstruct: true } : {}) } }); // canInstruct: 遠隔でも指示の送信だけは可(canSend は判断カード等の PC 専用操作の目印のまま)
    // 部長の発言(say)の本文は SSE のイベントにも載せない(画面は PC の snapshot.talk から読む)
    const broadcastOffice = (event) => {
      // 発言の本文・ToDo の進行中の見出しは、SSE のイベントには載せない(画面は PC の snapshot から読む)
      const e = event?.kind === 'say' ? { ...event, text: '' } : event?.kind === 'stop' && event.answer !== undefined ? { ...event, answer: undefined } : event?.kind === 'todo' ? { ...event, todoCurrent: '', todoItems: undefined } : event;
      // transcript のパスは(ユーザー名・フォルダ名が入るので)どの画面にも送らない。遠隔(スマホ)には、画面の動きに要る項目だけ
      const { transcriptPath, agentTranscriptPath, ...pc } = e ?? {};
      const phone = Object.fromEntries(REMOTE_EVENT_FIELDS.filter((k) => k in pc).map((k) => [k, pc[k]]));
      if (phone.delegation) phone.delegation = noType(phone.delegation);
      onChange(info.id);
      mineOnly((c, v) => send(c, 'office', { event: v.remote ? phone : pc, snapshot: snap(v.remote) }, info.id));
    };
    // 「指示を受けました」を少し見せてから、最初の依頼・作業が出るまでは「タスクを振っています」にする
    const assignTimers = new Set();
    function scheduleAssignBubble() {
      const t = timers.setTimeout(() => {
        assignTimers.delete(t);
        if (markAssigningBubble(state)) broadcastOffice({ ts: now(), kind: 'inbox', agentId: null, agentType: null, text: '', title: '' });
      }, assignBubbleMs);
      t.unref?.();
      assignTimers.add(t);
    }
  
    // 表示は壊さない: 追跡の失敗は握りつぶす
    const SAFE_ID = /^[A-Za-z0-9_-]+$/;
    let chain = Promise.resolve(); // 直列化: 前ターンの遅れた集計が次ターンと重ならないように
    function trackUsage(ev, subSeat) {
      chain = chain.then(async () => {
        try {
          if (ev.transcriptPath && transcriptOk(ev.transcriptPath)) await meter.track(ev.transcriptPath, 'bucho');
          // ターミナルでの部長の発言を、前回の読み位置より後だけ取り出す(失敗しても表示は止めない)
          if (typeof ev.transcriptPath === 'string' && ev.kind !== 'say' && transcriptOk(ev.transcriptPath)) {
            for (const text of await talk.read(ev.transcriptPath)) {
              const say = { ts: now(), kind: 'say', agentId: null, agentType: null, text: outRedactor().text(text), title: '' };
              applyEvent(state, say);
              broadcastOffice(say);
            }
          }
          if (typeof ev.agentId === 'string' && SAFE_ID.test(ev.agentId) && transcriptOk(ev.agentTranscriptPath ?? ev.transcriptPath)) {
            const sub = ev.agentTranscriptPath
              ?? (ev.transcriptPath ? `${String(ev.transcriptPath).replace(/\.jsonl$/, '')}/subagents/agent-${ev.agentId}.jsonl` : null);
            // 席に座れなかった担当も合計には数える
            if (sub) await meter.track(sub, subSeat ?? 'overflow');
          }
          broadcast('usage', meter.totals());
        } catch { /* ignore */ }
      });
    }
    // ビルの集計に使う印(メモリのみ)。最後に動いた時刻と、エラーの通知を受けた時刻。本文は持たない
    let lastEventAt = null;
    let errorSince = null;
    const ACTIVE_KINDS = new Set(['prompt', 'delegate', 'todo', 'subagent_start', 'subagent_done', 'tool', 'ask', 'waiting', 'stop', 'session_start']);
    function noteActivity(ev) {
      if (!ACTIVE_KINDS.has(ev.kind)) return;
      lastEventAt = now();
      const isError = ev.kind === 'waiting' && looksLikeError(ev.message);
      if (isError) errorSince = lastEventAt;
      else if (['tool', 'prompt', 'stop', 'session_start'].includes(ev.kind)) errorSince = null; // 次の作業が始まればエラーは解ける
      onActivity(info.id, { kind: ev.kind, toolName: ev.toolName, alert: ev.kind === 'ask' || ev.kind === 'waiting' || isError });
    }
    // イベントの受け入れ(許可リスト・伏せ字・プロジェクトの照合は handleEventPost で済んでいる)。res が無いとき(デモの流し込み)は応答しない
    // sid: 会話の鍵。担当は (sid, agent_id) で区別する(同じ階の2つの窓の同じ agent_id・同じ担当名の終了が、相手の担当に及ばないように。設計書 2章)。内部の鍵だけ変え、画面へ出す ev と使用量の読み先は元の agentId のまま
    // ---- 決まり書き無しで出すもの(hook の入力だけから作る。メモリのみ) ----
    // 長い Bash(PreToolUse の tool イベントに jobKey が付く)を「PC作業中」にし、同じ鍵の job_end で外す。% は出さず、経過時間だけ。コマンドの中身は持たない
    const AUTO_FG_MAX_MS = 12 * 60_000; // 前面の長いコマンド(timeout は最長10分)。完了の合図が来ない(失敗・中断)ときの後始末
    const AUTO_BG_MAX_MS = 120 * 60_000; // 裏で動かすものは、終わりの合図が無いので、この時間で外す
    const AUTO_JOBS_MAX = 12;
    const autoJobs = new Map(); // jobKey -> { startedAt, bg }
    const pruneAutoJobs = () => {
      const t = now();
      for (const [k, j] of autoJobs) if (t - j.startedAt >= (j.bg ? AUTO_BG_MAX_MS : AUTO_FG_MAX_MS)) autoJobs.delete(k);
    };
    const autoJobList = () => {
      pruneAutoJobs();
      const t = now();
      return [...autoJobs].map(([k, j]) => {
        const updatedAt = Math.max(j.startedAt, lastEventAt ?? 0);
        return { id: `auto-${k.slice(0, 12)}`, title: j.bg ? 'Bash(バックグラウンド)が実行中' : 'Bash が実行中', worker: '', percent: null, remainingMin: null, detail: '', startedAt: j.startedAt, updatedAt, stale: t - updatedAt >= STALE_MS, elapsedMin: Math.max(0, Math.floor((t - j.startedAt) / 60_000)), auto: true };
      });
    };
    // 成果物の候補: 1会話(sid)で最大20件・同じパスは1件
    const NOT_DELIVERABLE_RE = /^(readme|changelog|claude|agents|license|contributing)\.[^.]+$/i;
    const NOT_DELIVERABLE_DIR_RE = /\/(docs|\.claude)\//i;
    const CANDIDATE_PER_CONV = 20;
    const CONV_MAX = 40;
    const candSeen = new Map(); // sid -> Set(実パス)
    function addCandidate(filePath, sid) {
      if (typeof filePath !== 'string' || !filePath || !info.root) return false;
      if (looksSecretName(path.basename(filePath))) return false;
      if (NOT_DELIVERABLE_RE.test(path.basename(filePath)) || NOT_DELIVERABLE_DIR_RE.test(filePath.replace(/\\/g, '/'))) return false; // 説明書・設定・内部資料は成果物ではない
      const chk = checkDeliverablePath(info.root, filePath, { onlyExt: CANDIDATE_EXT }); // プロジェクトの外・.git・node_modules・.env/.pem/.key・許可外の拡張子はここで断られる
      if (!chk.ok) return false;
      const key = sid ?? '_';
      let seen = candSeen.get(key);
      if (!seen) { seen = new Set(); candSeen.set(key, seen); if (candSeen.size > CONV_MAX) candSeen.delete(candSeen.keys().next().value); }
      if (seen.has(chk.real) || seen.size >= CANDIDATE_PER_CONV) return false;
      seen.add(chk.real);
      for (const p of deliverablePaths.values()) if (p === chk.real) return false; // 手動の登録など、すでに板にある
      if (state.deliverables.length >= 30 && !state.deliverables.some((x) => x.candidate)) return false; // 板がいっぱいなら、手動の登録を押し出さない
      const { item, evicted } = addDeliverable(state, { title: redactText(chk.fileName), kind: chk.kind, fileName: redactText(chk.fileName), note: '', candidate: true }, now());
      deliverablePaths.set(item.id, chk.real);
      for (const id of evicted) { deliverablePaths.delete(id); timers.clearTimeout(removeTimers.get(id)); removeTimers.delete(id); dropVerdict(id); }
      return true;
    }
    const refreshEvent = () => ({ ts: now(), kind: 'inbox', agentId: null, agentType: null, text: '', title: '' });
    // job_end / file は画面の出来事ではないので、状態には入れず(パスを持たない)、ここで受けて終わる。true なら処理済み
    function ingestAuto(ev, res, sid) {
      if (ev.kind !== 'job_end' && ev.kind !== 'file') {
        if (ev.kind === 'tool' && typeof ev.jobKey === 'string' && (pruneAutoJobs(), autoJobs.size < AUTO_JOBS_MAX)) autoJobs.set(ev.jobKey, { startedAt: now(), bg: ev.jobBg === true });
        else if (ev.kind === 'stop' && !ev.agentId || ev.kind === 'prompt' && !ev.agentId) for (const [k, j] of autoJobs) if (!j.bg) autoJobs.delete(k); // 前面の長いコマンドは、次の指示・報告までには終わっている
        return false;
      }
      if (res) { res.writeHead(204); res.end(); }
      if (ev.kind === 'job_end') { if (typeof ev.jobKey === 'string' && autoJobs.delete(ev.jobKey)) broadcastOffice(refreshEvent()); return true; }
      try { if (addCandidate(ev.filePath, sid)) broadcastOffice(deliverableEvent()); } catch { /* 候補にできなくても作業は続ける */ }
      return true;
    }
    // 目安の元(会議・★・見積もり)に、届いた合図を数える。失敗しても表示は止めない
    const quotaFive = () => { const q = accountQuota(now()); return q?.fiveHour && Number.isFinite(q.fiveHour.pct) ? { pct: q.fiveHour.pct, resetsAt: q.fiveHour.resetsAt } : null; };
    const predictedMinOf = () => {
      const st = state.etaStore;
      const pool = [st.samples('bucho'), st.samples('*')].find((l) => l.length >= 3);
      return pool ? Math.max(1, Math.round(median(pool))) : null; // 履歴が足りなければ予想は出さない(作り話をしない)
    };
    function noteAuto(ev, sev, before) {
      try {
        const subSeat = before ?? (typeof sev.agentId === 'string' && sev.agentId ? seatOfAgent(state, sev.agentId) : null);
        auto.note(ev, typeof sev.agentId === 'string' ? sev.agentId : null, typeof subSeat === 'string' ? subSeat : null);
        if (!ev.agentId && ev.kind === 'prompt' && !isInternalPrompt(ev.body ?? ev.title)) auto.beginTurn({ ts: now(), predictedMin: predictedMinOf(), fiveHour: quotaFive() });
        else if (!ev.agentId && ev.kind === 'stop') auto.endTurn({ ts: now(), fiveHour: quotaFive() });
      } catch { /* 目安が作れなくても作業の表示は止めない */ }
    }
    function ingest(ev, res = null, sid = null) {
      if (ingestAuto(ev, res, sid)) return;
      if (ev.kind === 'prompt') meter.resetTurn(); // snapshot より前に新しいターンへ
      const sev = sid && typeof ev.agentId === 'string' && ev.agentId ? { ...ev, agentId: `${sid}:${ev.agentId}` } : ev;
      // 解除(subagent_done)の前後どちらかで席が分かれば、最後の使用量も正しい席に数える
      const before = seatOfAgent(state, sev.agentId);
      applyEvent(state, sev);
      noteAuto(ev, sev, before);
      noteActivity(ev);
      recent.push(sid ? { ...ev, sid } : ev); // 復元データにも会話の鍵を残し、再生で同じ (sid, agent_id) の鍵に戻す
      const subSeat = seatOfAgent(state, sev.agentId) ?? before;
      if (res) { res.writeHead(204); res.end(); }
      broadcastOffice(ev);
      if (ev.kind === 'prompt' && !ev.agentId) scheduleAssignBubble();
      // ターミナルでの社長の入力(UserPromptSubmit は kind=prompt で届く。画面経由の指示は /event を通らない)で、terminal カードを閉じる。
      // 担当(agentId あり)や、通知・内部配管(<task-notification 等)の文は本物の入力ではないので対象外
      if (ev.kind === 'prompt' && !ev.agentId && !isInternalPrompt(ev.body ?? ev.title) && resolveTerminalDecisions(state)) broadcastOffice(decisionEvent());
      trackUsage(ev, subSeat);
    }
    // fromRemote: 遠隔(スマホ)経由。同一オリジン・合言葉・回数の検査は remoteGate 側で済んでいる
    function handleInstructionPost(req, res, fromRemote = false) {
      const h = req.headers;
      if (!fromRemote && crossSite(req)) { res.writeHead(403); res.end(); return; }
      if (!/^application\/json\s*(;|$)/i.test(String(h['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
      const reject413 = () => { res.writeHead(413, { Connection: 'close' }); res.end(() => setTimeout(() => req.destroy(), 100).unref()); };
      if (Number(h['content-length']) > INSTRUCTION_BODY_MAX) return reject413();
      const chunks = [];
      let size = 0;
      let rejected = false;
      req.on('data', (c) => {
        if (rejected) return;
        size += c.length;
        if (size > INSTRUCTION_BODY_MAX) { rejected = true; reject413(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (rejected) return;
        try {
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
          const text = body && typeof body === 'object' && !Array.isArray(body) ? validText(body.text) : null;
          if (text === null) { res.writeHead(400); res.end(); return; }
          const id = inbox.enqueue(text, enqueueInstruction(state, text, now()), null, fromRemote ? 'remote' : null);
          const replied = replyOpenDecisions(state); // 自由記入の確認事項への回答とみなす
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id }));
          if (replied) broadcastOffice(decisionEvent());
          broadcastOffice({ ts: now(), kind: 'inbox', agentId: null, agentType: null, text: '', title: '' }); // 受け取り待ちの件数を画面へ(本文は含めない)
        } catch {
          if (!res.headersSent) res.writeHead(400);
          res.end();
        }
      });
    }
  
    // 画面の「既読」ボタン。指示の入口と同じく同一オリジンだけ
    function handleAnswerRead(req, res) {
      const h = req.headers;
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      if (!/^application\/json\s*(;|$)/i.test(String(h['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
      if (Number(h['content-length']) > 1024) { res.writeHead(413); res.end(); return; }
      const chunks = [];
      let size = 0;
      req.on('data', (c) => { size += c.length; if (size <= 1024) chunks.push(c); });
      req.on('end', () => {
        try {
          if (size > 1024) { res.writeHead(413); res.end(); return; }
          let body;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
          if (!body || typeof body !== 'object' || typeof body.id !== 'string') { res.writeHead(400); res.end(); return; }
          if (!markAnswerRead(state, body.id)) { res.writeHead(404); res.end(); return; }
          res.writeHead(204); res.end();
          broadcastOffice({ ts: now(), kind: 'answer-read', agentId: null, agentType: null, text: '', title: '' });
        } catch {
          if (!res.headersSent) res.writeHead(400);
          res.end();
        }
      });
    }
    const decisionEvent = () => ({ ts: now(), kind: 'decision', agentId: null, agentType: null, text: '', title: '' });
    // 部長(post-estimate.mjs)が作業見積もりを出す・実績を足す。PC の画面・ツール(127.0.0.1)だけ
    const estimateEvent = () => ({ ts: now(), kind: 'estimate', agentId: null, agentType: null, text: '', title: '' });
    function handleEstimatePost(req, res, isUpdate) {
      readSmallJson(req, res, ESTIMATE_BODY_MAX, (body) => {
        if (isUpdate) {
          const r = estimates.update(body);
          if (r === 'bad') { res.writeHead(400); res.end(); return; }
          if (r === 'missing') { res.writeHead(404); res.end(); return; }
          res.writeHead(204); res.end();
        } else {
          const r = estimates.add(body);
          if (!r) { res.writeHead(400); res.end(); return; }
          json(res, 201, isOwn(res) ? r : publicEstimate(r));
        }
        broadcastOffice(estimateEvent());
      });
    }
    // 部長(post-decision.mjs)が判断カードを出す
    function handleDecisionPost(req, res) {
      readSmallJson(req, res, DECISION_BODY_MAX, (body) => {
        const id = addOfficeDecision(state, body, now());
        if (id === null) { res.writeHead(400); res.end(); return; }
        if (id === 'full') { res.writeHead(429); res.end(); return; }
        json(res, 201, { id });
        broadcastOffice(decisionEvent());
      });
    }
  
    // 社長が選択肢をクリック。すぐには確定せず、猶予のあと受信箱へ入れる
    const confirmTimers = new Map(); // decisionId -> timer
    function handleAnswerPost(req, res) {
      // other は500文字(日本語で約1.5KB、エスケープ込みでさらに増える)まで受けるので、上限は4KB
      readSmallJson(req, res, 4096, (body) => {
        if (typeof body.id !== 'string') { res.writeHead(400); res.end(); return; }
        const hasOther = Object.hasOwn(body, 'other');
        if (hasOther && Object.hasOwn(body, 'choice')) { res.writeHead(400); res.end(); return; } // どちらか一方だけ
        const confirmAt = now() + decisionGraceMs;
        const r = hasOther ? chooseDecisionOther(state, body.id, body.other, confirmAt) : chooseDecision(state, body.id, body.choice, confirmAt);
        if (r === 'notfound') { res.writeHead(404); res.end(); return; }
        if (r === 'invalid') { res.writeHead(400); res.end(); return; }
        if (r === 'conflict') { res.writeHead(409); res.end(); return; }
        const t = timers.setTimeout(() => {
          confirmTimers.delete(body.id);
          const text = confirmDecision(state, body.id);
          if (text === null) return;
          // 受信箱(部長だけが読む)には全文、PC の一覧(state.instructions)には入力文を伏せた見出しだけ入れる
          const view = hasOther ? text.slice(0, text.indexOf('その他: ') + 'その他'.length) : null;
          inbox.enqueue(text, enqueueInstruction(state, view ?? text, now()), view);
          broadcastOffice(decisionEvent());
        }, decisionGraceMs);
        t.unref?.();
        confirmTimers.set(body.id, t);
        json(res, 200, hasOther ? { id: body.id, other: true, confirmAt } : { id: body.id, choice: body.choice, confirmAt });
        broadcastOffice(decisionEvent());
      });
    }
    // ---- 成果物ボード ----
    // 画面・遠隔には出さないパス(id -> 検証済みの実パス)。メモリのみ
    const deliverablePaths = new Map();
    // SNS用のカードだけをファイルに残す(プロジェクトごと)。失敗は握りつぶさず state.snsError に入れて画面に出す(サーバーは落ちない)
    const persistSns = () => {
      try {
        saveSns(snsFile, info.id, state.deliverables.filter((d) => d.sns).map((d) => ({ ...d, path: deliverablePaths.get(d.id) ?? null })).filter((d) => d.path), exportRedact, exportSecrets);
        state.snsError = null;
      } catch { state.snsError = 'SNS用の記録を保存できませんでした(再起動すると投稿済みの印が消えます)'; }
    };
    const checkPath = (p, d = null) => (info.root ? checkDeliverablePath(info.root, p, d?.candidate ? { onlyExt: CANDIDATE_EXT } : {}) : { ok: false, reason: 'このプロジェクトの成果物の場所は未設定です' });
    const removeTimers = new Map();
    let lastOpenAt = -Infinity;
    let lastRevealAt = -Infinity; // 「フォルダを開く」の連打制限(「開く」とは別に数える)
    // 拡張用: 本体の「開く」と同じ最小間隔(時刻も共有)。通れば true で時刻を更新、間隔内なら false
    const openGate = () => { const t = now(); if (t - lastOpenAt < openMinIntervalMs) return false; lastOpenAt = t; return true; };
    const deliverableEvent = () => ({ ts: now(), kind: 'deliverable', agentId: null, agentType: null, text: '', title: '' });
    // SNS用の「投稿済み」は postedAt から snsPostedGraceMs 後に掲示板から消す(未投稿に戻せば予約は取り消し)
    const snsTimers = new Map();
    const dropSnsTimer = (id) => { timers.clearTimeout(snsTimers.get(id)); snsTimers.delete(id); };
    const expireSns = (id) => {
      snsTimers.delete(id);
      const d = findDeliverable(state, id);
      if (!d || !d.sns || !d.posted) return;
      removeDeliverable(state, id);
      deliverablePaths.delete(id);
      persistSns();
      broadcastOffice(deliverableEvent());
    };
    const scheduleSnsExpiry = (d) => {
      dropSnsTimer(d.id);
      if (!d.sns || !d.posted || !Number.isFinite(d.postedAt)) return;
      const t = timers.setTimeout(() => expireSns(d.id), Math.max(0, d.postedAt + snsPostedGraceMs - now()));
      t.unref?.();
      snsTimers.set(d.id, t);
    };
    const scheduleRemove = (id) => {
      timers.clearTimeout(removeTimers.get(id));
      const t = timers.setTimeout(() => {
        removeTimers.delete(id);
        const d = findDeliverable(state, id);
        if (!d || d.status === 'new' || d.status === 'rejected') return;
        const wasSns = d.sns;
        removeDeliverable(state, id);
        deliverablePaths.delete(id);
        if (wasSns) persistSns();
        broadcastOffice(deliverableEvent());
      }, deliverableGraceMs);
      t.unref?.();
      removeTimers.set(id, t);
    };
  
    // 起動時に、前回までの SNS 用カードを読み込む(パスが今は無効でも残す。開くときに検査し直す)
    try {
      for (const saved of loadSns(snsFile, info.id)) { const d = restoreSnsDeliverable(state, saved); if (d) deliverablePaths.set(d.id, saved.path); }
    } catch { state.snsError = 'SNS用の記録を読み込めませんでした(保存ファイルを確認してください)'; }
    // 猶予を過ぎた投稿済みは起動時に消し、残りは残り時間で予約し直す
    {
      const t0 = now();
      let dropped = false;
      for (const d of [...state.deliverables]) {
        if (!d.sns || !d.posted) continue;
        if (!Number.isFinite(d.postedAt) || t0 - d.postedAt >= snsPostedGraceMs) { removeDeliverable(state, d.id); deliverablePaths.delete(d.id); dropped = true; }
        else scheduleSnsExpiry(d);
      }
      if (dropped) persistSns();
    }

    // 部長(post-deliverable.mjs)が成果物を登録する
    function handleDeliverablePost(req, res) {
      readSmallJson(req, res, DECISION_BODY_MAX, (body) => {
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title) { res.writeHead(400); res.end(); return; }
        const chk = checkPath(body.path);
        if (!chk.ok) { json(res, 400, { reason: chk.reason }); return; }
        const kind = typeof body.kind === 'string' && KINDS.has(body.kind) ? body.kind : chk.kind;
        const note = typeof body.note === 'string' ? body.note : '';
        const sns = body.sns === true || body.category === 'sns';
        if (body.sns !== undefined && typeof body.sns !== 'boolean') { json(res, 400, { reason: 'sns は true / false で指定してください' }); return; }
        if (body.category !== undefined && typeof body.category !== 'string') { json(res, 400, { reason: 'category が不正です' }); return; }
        let postText = '';
        if (body.postText !== undefined && body.postText !== null) {
          if (typeof body.postText !== 'string') { json(res, 400, { reason: '投稿文が不正です' }); return; }
          postText = body.postText.replace(/\r\n/g, '\n').trim();
          if (Array.from(postText).length > POST_TEXT_MAX) { json(res, 400, { reason: `投稿文は${POST_TEXT_MAX}文字までです` }); return; }
          if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(postText)) { json(res, 400, { reason: '投稿文に使えない文字があります' }); return; }
        }
        if (postText && !sns) { json(res, 400, { reason: '投稿文はSNS用(sns: true)のときだけ付けられます' }); return; }
        // 同じファイルの自動の候補があれば、手動の登録を優先して候補を外す
        for (const [cid, cp] of [...deliverablePaths]) {
          const c = findDeliverable(state, cid);
          if (c?.candidate && cp === chk.real) { removeDeliverable(state, cid); deliverablePaths.delete(cid); timers.clearTimeout(removeTimers.get(cid)); removeTimers.delete(cid); dropVerdict(cid); }
        }
        const { item, evicted } = addDeliverable(state, { title, kind, fileName: chk.fileName, note, sns, postText }, now());
        deliverablePaths.set(item.id, chk.real);
        for (const id of evicted) { deliverablePaths.delete(id); timers.clearTimeout(removeTimers.get(id)); removeTimers.delete(id); dropVerdict(id); }
        if (sns || evicted.length) persistSns();
        json(res, 201, { id: item.id });
        broadcastOffice(deliverableEvent());
      });
    }
  
    // 承認・差し戻しの猶予タイマーと、差し戻しコメント(メモリのみ。ここ以外に本文を置かない)
    const verdictTimers = new Map(); // deliverableId -> timer
    const rejectComments = new Map(); // deliverableId -> comment
    const dropVerdict = (id) => { timers.clearTimeout(verdictTimers.get(id)); verdictTimers.delete(id); rejectComments.delete(id); };
    const COMMENT_MAX = 300;
  
    // 承認・差し戻しを押した。すぐには確定せず、猶予のあと受信箱へ入れる(取り消せる)
    function beginVerdict(res, d, verdict, comment) {
      const confirmAt = now() + deliverableGraceMs;
      const r = beginDeliverableVerdict(state, d.id, verdict, comment !== null, confirmAt);
      if (r === 'notfound') { res.writeHead(404); res.end(); return; }
      if (r === 'conflict') { res.writeHead(409); res.end(); return; }
      if (comment !== null) rejectComments.set(d.id, comment); else rejectComments.delete(d.id);
      const id = d.id;
      const t = timers.setTimeout(() => {
        verdictTimers.delete(id);
        const c = rejectComments.get(id) ?? null;
        rejectComments.delete(id);
        const v = confirmDeliverableVerdict(state, id, now());
        if (!v) return;
        const d = findDeliverable(state, id);
        // 受信箱(部長だけが読む)には全文。画面・ログ・指示一覧に出す文(view)には差し戻しコメントを伏せる
        const head = v.approved ? '【成果物の承認】' + v.title : '【成果物の差し戻し】' + v.title;
        const text = c !== null ? head + ': ' + c : head;
        const view = c !== null ? head + ': (コメントあり)' : null;
        inbox.enqueue(text, enqueueInstruction(state, view ?? text, now()), view);
        if (d.sns) persistSns(); // 確定した承認・差し戻しを再起動で失わない
        broadcastOffice(deliverableEvent());
      }, deliverableGraceMs);
      t.unref?.();
      verdictTimers.set(id, t);
      json(res, 200, { id, confirmAt });
      broadcastOffice(deliverableEvent());
    }
  
    // 開く・見た(消す)・元に戻す・承認・差し戻し。id だけを受け、パスはクライアントから受け取らない
    function handleDeliverableAct(req, res, p) {
      // 差し戻しコメントは300文字(日本語で約0.9KB、エスケープ込みでさらに増える)まで受けるので、上限は4KB
      readSmallJson(req, res, 4096, async (body) => {
        try {
          if (typeof body.id !== 'string') { res.writeHead(400); res.end(); return; }
          // 入力の検査は状態の検査より先(不正な入力は 404/409 より 400)
          let comment = null;
          if (p === '/deliverable-reject' && body.comment !== undefined && body.comment !== null) {
            if (typeof body.comment !== 'string') { res.writeHead(400); res.end(); return; }
            if (body.comment.trim() !== '') { // 空白だけ・空文字は「コメントなし」
              comment = validOtherText(body.comment, COMMENT_MAX);
              if (comment === null) { res.writeHead(400); res.end(); return; }
            }
          }
          const d = findDeliverable(state, body.id);
          if (!d) { res.writeHead(404); res.end(); return; }
          if (p === '/deliverable-approve') { beginVerdict(res, d, 'approve', null); return; }
          if (p === '/deliverable-reject') { beginVerdict(res, d, 'reject', comment); return; }
          if (p === '/deliverable-undo') {
            const was = d.status;
            if (!undoDeliverable(state, d.id)) { res.writeHead(409); res.end(); return; }
            if (was === 'approving' || was === 'rejecting') dropVerdict(d.id);
            timers.clearTimeout(removeTimers.get(d.id));
            removeTimers.delete(d.id);
            res.writeHead(204); res.end();
            broadcastOffice(deliverableEvent());
            return;
          }
          if (p === '/deliverable-posted' || p === '/deliverable-unposted') {
            // 社長が自分で投稿した記録。AI は投稿しない。状態(承認など)とは独立
            if (!d.sns) { res.writeHead(409); res.end(); return; }
            setSnsPosted(state, d.id, p === '/deliverable-posted', now());
            if (d.posted) scheduleSnsExpiry(d); else dropSnsTimer(d.id);
            persistSns();
            res.writeHead(204); res.end();
            broadcastOffice(deliverableEvent());
            return;
          }
          if (p === '/deliverable-dismiss' && d.status !== 'new' && d.status !== 'rejected' || p === '/deliverable-dismiss' && d.sns && d.status !== 'rejected') { res.writeHead(409); res.end(); return; }
          // 開けるのは new / opened と、確定済み(承認済み・差し戻し済み)の履歴。猶予中・消したものは 409
          if ((p === '/deliverable-open' || p === '/deliverable-reveal') && !['new', 'opened', 'approved', 'rejected'].includes(d.status)) { res.writeHead(409); res.end(); return; }
          if (p === '/deliverable-reveal') {
            // フォルダを開いてファイルを選択するだけ。状態(確認中など)は変えない。パスはサーバー保持分を開く直前に検証し直す
            const tr = now();
            if (tr - lastRevealAt < openMinIntervalMs) { res.writeHead(429); res.end(); return; }
            const st = deliverablePaths.get(d.id);
            const c = st ? checkPath(st, d) : { ok: false };
            if (!c.ok || c.real !== st) { json(res, 409, { reason: 'ファイルを開けません(移動・変更された可能性があります)' }); return; }
            lastRevealAt = tr;
            if (!(await revealer(c.real))) { res.writeHead(502); res.end(); return; }
            res.writeHead(204); res.end();
            return;
          }
          if (p === '/deliverable-dismiss') {
            markDeliverable(state, d.id, 'dismissed', now(), now() + deliverableGraceMs);
            scheduleRemove(d.id);
            res.writeHead(204); res.end();
            broadcastOffice(deliverableEvent());
            return;
          }
          // open: 開く直前に、登録時と同じ検証をもう一度(差し替え・リンク化への備え)
          const t = now();
          if (t - lastOpenAt < openMinIntervalMs) { res.writeHead(429); res.end(); return; }
          const stored = deliverablePaths.get(d.id);
          const chk = stored ? checkPath(stored, d) : { ok: false };
          if (!chk.ok || chk.real !== stored) { json(res, 409, { reason: 'ファイルを開けません(移動・変更された可能性があります)' }); return; }
          lastOpenAt = t;
          if (!(await opener(chk.real))) { res.writeHead(502); res.end(); return; }
          noteDeliverableOpened(state, d.id, now()); // 消さずに残す(承認・差し戻しを待つ)
          res.writeHead(204); res.end();
          broadcastOffice(deliverableEvent());
        } catch {
          if (!res.headersSent) res.writeHead(400);
          res.end();
        }
      });
    }
    // 部長が open / terminal のカードを回答済みにする(choice は画面のクリックで答える)
    function handleDecisionResolve(req, res) {
      readSmallJson(req, res, 1024, (body) => {
        if (typeof body.id !== 'string') { res.writeHead(400); res.end(); return; }
        const r = resolveDecision(state, body.id);
        if (r === 'notfound') { res.writeHead(404); res.end(); return; }
        if (r === 'conflict') { res.writeHead(409); res.end(); return; }
        res.writeHead(204); res.end();
        broadcastOffice(decisionEvent());
      });
    }
  
    function handleAnswerCancel(req, res) {
      readSmallJson(req, res, 1024, (body) => {
        if (typeof body.id !== 'string') { res.writeHead(400); res.end(); return; }
        const r = cancelDecisionChoice(state, body.id);
        if (r === 'notfound') { res.writeHead(404); res.end(); return; }
        if (r === 'conflict') { res.writeHead(409); res.end(); return; }
        timers.clearTimeout(confirmTimers.get(body.id));
        confirmTimers.delete(body.id);
        res.writeHead(204); res.end();
        broadcastOffice(decisionEvent());
      });
    }
    // 読み取り専用。待ち受けが生きているかだけを返す(指示の中身は返さない。遠隔は route 側で 403)
    function handleInstructionStatus(req, res) {
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ listening: inbox.listening() }));
    }
    function handleInstructionNext(req, res, url) {
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      const wasListening = inbox.listening();
      // 前回受け取った指示の確認(ack=id,id)。待ち受けが受け取れたと分かった印で、これが来るまでファイルから消さない
      // ack= を付ける待ち受け(空でも可)は、渡し終えても確認が来るまで消さない。付けない古い待ち受けは従来どおり書き終えたら消す
      const ackAware = url.searchParams.has('ack');
      const acks = String(url.searchParams.get('ack') ?? '').split(',').slice(0, 20).filter(Boolean);
      for (const a of acks) inbox.confirm(a);
      if (ackAware) inbox.releaseUnacked(acks);
      const waitSec = url.searchParams.has('wait') ? Number(url.searchParams.get('wait')) : 25;
      inbox.listen(res, waitSec, {
        timeout: () => { res.writeHead(204); res.end(); },
        deliver: (item) => {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          // ack を付けない待ち受けは、書き終えたら渡せたとみなす。付ける待ち受けは次の ack まで残す(受け取った直後に落ちても失われない)。途中で切れたら先頭に戻す
          res.once('finish', () => (ackAware ? inbox.awaitAck(item.id) : inbox.confirm(item.id)));
          res.once('close', () => { if (!res.writableFinished) inbox.release(item.id); });
          res.end(JSON.stringify({ id: item.id, text: item.text, ts: item.ts, ...(item.source ? { source: item.source } : {}) }));
          const shown = item.view ?? item.text; // 画面・ログに出す文(「その他」の入力文は伏せてある)
          // hook の UserPromptSubmit が動かない通知起動の作業でも、通常の依頼と同じ動きにする
          const ev = { ts: now(), kind: 'prompt', agentId: null, agentType: null, text: promptText(shown), title: shorten(shown, 40), body: clipInstruction(shown), source: 'office', instrId: item.ref, transcriptPath: null, agentTranscriptPath: null };
          meter.resetTurn();
          applyEvent(state, ev);
          scheduleAssignBubble();
          addLog(state, ev.ts, '社長', `社長の指示: ${shorten(shown, 30)}`);
          broadcastOffice(ev);
        },
      });
      if (!wasListening) broadcastOffice({ ts: now(), kind: 'inbox', agentId: null, agentType: null, text: '', title: '' });
    }
    return {
      id: info.id,
      info,
      state,
      // ビルの集計の入力(内部の値。ブラウザへは lib/building-view.mjs を通したものだけ送る)
      glance: () => ({ snap: { ...snapshot(state, now(), { local: true }), quota: accountQuota(now()) ?? snapshot(state, now(), { local: true }).quota, usage: meter.totals(), ...pcPart() }, errorSince, lastEventAt }),
      // 基準フォルダを変えたとき、そのフォルダの .claude/agents から社員の構成を作り直し、見ている画面へ送る
      setRosterFromFolder(root) {
        info.roster = rosterFromFolder(root, baseRoster, { keepNames: sameFolder(root, baseRoot), userAgentsDir });
        replaceRoster(state, info.roster);
        resetWorkState(state);
        meter = createUsageMeter({ pricing, allowedRoot });
        mineOnly((c, v) => send(c, 'snapshot', snap(v.remote), info.id));
      },
      // デモ専用: 動き(道具の使用・委任・完了)に応じて、架空のトークン量を足す。実際の文字起こしは読まない
      addDemoUsage(ev) {
        const add = DEMO_TOKENS[ev?.kind];
        if (!add) return;
        meter.addSynthetic(add, DEMO_MODEL);
        broadcast('usage', meter.totals());
      },
      pcSig: () => JSON.stringify(pcPart()),
      pushSnapshot: () => mineOnly((c, v) => send(c, 'snapshot', snap(v.remote), info.id)),
      inbox,
      openGate,
      snap,
      meetingsBody,
      ingest,
      pushDecision: () => broadcastOffice(decisionEvent()),
      handleInstructionPost, handleAnswerRead, handleDecisionPost, handleEstimatePost, handleAnswerPost, handleAnswerCancel, handleDecisionResolve, handleDeliverablePost, handleDeliverableAct, handleInstructionNext, handleInstructionStatus,
      close() {
        recent.flush();
        inbox.closeAll();
        for (const t of assignTimers) timers.clearTimeout(t);
        assignTimers.clear();
        for (const t of removeTimers.values()) timers.clearTimeout(t);
        removeTimers.clear();
        for (const t of snsTimers.values()) timers.clearTimeout(t);
        snsTimers.clear();
        for (const t of confirmTimers.values()) timers.clearTimeout(t);
        confirmTimers.clear();
      },
    };
  }
