// 決まり書き(CLAUDE.md・スキル・手書きの評価/会議ファイル)が無くても、hook で届いた事実だけから
// 「★・部長の通信簿・会議・作業見積もり」の目安を作る部品。メモリだけで持ち、ファイルには書かない。
// 判断が要るもの(動画の採点・SNS の投稿文・週報)は作らない。手書きのファイルがあれば、呼び出し側がそちらを優先する。
import { isInternalPrompt } from './describe.mjs';

export const AUTO_LABEL = '自動(目安)';
export const MEET_OVERLAP_MS = 60_000; // この間に2人以上が出発したら「会議」とみなす
export const AUTO_MEET_MAX = 20;
const MEET_ATTENDEES_MAX = 10;
const OPINION_CLIP = 60;
const RATING_KEEP = 30;
const TYPES_MAX = 20;
const RUNS_MAX = 200;
const RUN_STALE_MS = 6 * 3600_000;
const CLUSTER_STALE_MS = 30 * 60_000;
const EST_MAX = 5;
const LOW = 6;
const SCORE_KEY = '正確さ'; // 公開側の許可ラベルのうち、手戻りの少なさに近いもの
const BOSS_KEYS = ['目的への貢献', '判断の質'];

const round1 = (n) => Math.round(n * 10) / 10;
const iso = (t) => new Date(t).toISOString();
const typeOf = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 40) : 'general-purpose');

// 役職名(画面の許可リストにある固定の名前)。当てはまらなければ「担当」
const ROLE_BY_TYPE = [
  [/^(explore|scout|research|survey)/i, '調査担当'], [/^(plan|architect|design)/i, '設計担当'], [/(impl|developer|coder|builder)/i, '実装担当'],
  [/(ui|front|design)/i, '画面担当'], [/(test|qa|verify|review)/i, 'テスト担当'], [/(inspect|lint|log)/i, '検査担当'],
  [/(audit)/i, '監査役'], [/(record|scribe|note)/i, '記録係'], [/(customer|user)/i, '顧客役'], [/(judge)/i, '判断役'],
];
export const roleOfType = (type) => ROLE_BY_TYPE.find(([re]) => re.test(String(type ?? '')))?.[1] ?? '担当';

// 手戻りの数から点を決める簡単な規則(完了して手戻り無し=8、1回=7、2回以上=5。10点満点・6点未満は ⚠)
export const scoreOfRework = (n) => (n <= 0 ? 8 : n === 1 ? 7 : 5);

// clip(text, n): 伏せ字を通して n 字に切る関数(呼び出し側が渡す)
export function createAutoDerive({ now = Date.now, clip = (s, n) => String(s ?? '').slice(0, n) } = {}) {
  const runs = new Map(); // key -> { type, seat, startedAt, cluster }
  const types = new Map(); // type -> { seat, turnDone, turnRework, ratings: [{ time, total, min, rework }] }
  const totals = { started: 0, done: 0, rework: 0 };
  const bossHist = []; // { time, scores, total }
  let clusters = []; // 開いている会議候補
  const meetings = []; // 新しい順
  let meetSeq = 0;
  const ests = [];
  let estSeq = 0;
  let openEst = null;

  const typeRec = (type, seat) => {
    let t = types.get(type);
    if (!t) {
      if (types.size >= TYPES_MAX) return null;
      t = { seat: null, turnDone: 0, turnRework: 0, ratings: [] };
      types.set(type, t);
    }
    if (seat && !t.seat) t.seat = seat;
    return t;
  };

  function closeStale(t) {
    for (const [k, r] of runs) if (t - r.startedAt > RUN_STALE_MS) runs.delete(k);
    while (runs.size > RUNS_MAX) runs.delete(runs.keys().next().value);
    clusters = clusters.filter((c) => t - c.lastStartAt <= CLUSTER_STALE_MS);
  }

  function finalize(c) {
    clusters = clusters.filter((x) => x !== c);
    if (c.members.length < 2) return;
    const m = { id: `auto-${c.firstAt.toString(36)}-${++meetSeq}`, t: c.firstAt, time: iso(c.firstAt), members: c.members.map((x) => ({ type: x.type, opinion: x.opinion })) };
    meetings.unshift(m);
    meetings.length = Math.min(meetings.length, AUTO_MEET_MAX);
  }

  function bossRating(ts) {
    if (totals.done < 1 || totals.started < 1) return;
    const contrib = round1(Math.min(10, (10 * totals.done) / totals.started));
    const judge = round1(Math.max(0, 10 - (10 * totals.rework) / totals.started));
    bossHist.push({ time: iso(ts), scores: { [BOSS_KEYS[0]]: contrib, [BOSS_KEYS[1]]: judge }, total: round1((contrib + judge) / 2) });
    if (bossHist.length > RATING_KEEP) bossHist.shift();
  }

  // ev: 画面の出来事(kind・agentType・ts・reply)。key: 会話の鍵つきの agent の識別子。seat: 席の id(分かれば)
  function note(ev, key = null, seat = null) {
    if (!ev || typeof ev !== 'object') return;
    const ts = Number.isFinite(ev.ts) ? ev.ts : now();
    if (ev.kind === 'prompt' && !ev.agentId && !isInternalPrompt(ev.body ?? ev.title)) {
      for (const t of types.values()) { t.turnDone = 0; t.turnRework = 0; } // 新しい指示=手戻りの数え直し
      return;
    }
    if (typeof key !== 'string' || !key) return;
    closeStale(ts);
    if (ev.kind === 'subagent_start') {
      if (runs.has(key)) return;
      const type = typeOf(ev.agentType);
      const t = typeRec(type, seat);
      if (!t) return;
      totals.started++;
      if (t.turnDone > 0) { t.turnRework++; totals.rework++; } // 完了したあとに同じ担当をもう一度出した=手戻り
      let c = clusters.find((x) => ts - x.lastStartAt <= MEET_OVERLAP_MS && x.members.length < MEET_ATTENDEES_MAX);
      if (!c) { c = { firstAt: ts, lastStartAt: ts, members: [] }; clusters.push(c); }
      c.lastStartAt = ts;
      const member = { key, type, done: false, opinion: '' };
      c.members.push(member);
      runs.set(key, { type, startedAt: ts, cluster: c, member });
    } else if (ev.kind === 'subagent_done') {
      const r = runs.get(key);
      if (!r) return;
      runs.delete(key);
      const t = typeRec(r.type, seat);
      totals.done++;
      if (t) {
        t.turnDone++;
        t.ratings.push({ time: iso(ts), total: scoreOfRework(t.turnRework), min: Math.max(0, Math.round((ts - r.startedAt) / 60_000)), rework: t.turnRework });
        if (t.ratings.length > RATING_KEEP) t.ratings.shift();
      }
      bossRating(ts);
      r.member.done = true;
      r.member.opinion = ev.replySource && ev.replySource !== 'fixed' ? clip(ev.reply, OPINION_CLIP) : '';
      if (r.cluster.members.every((m) => m.done)) finalize(r.cluster);
    }
  }

  // ---- ★・部長の通信簿(snapshot.evaluations と同じ形。auto: true の印つき) ----
  const entryOf = (r) => ({ time: r.time, scores: { [SCORE_KEY]: r.total }, total: r.total, bonus: [], penalty: [], good: `約${Math.max(1, r.min)}分で完了(${AUTO_LABEL})`, improve: r.rework > 0 ? `同じ担当をやり直した回数 ${r.rework}回` : '', by: AUTO_LABEL, task: '' });
  const bossEntry = (h) => ({ time: h.time, scores: { ...h.scores }, total: h.total, bonus: [], penalty: [], good: '', improve: '', by: AUTO_LABEL, task: '' });
  function evaluations() {
    const staff = [];
    for (const [type, t] of types) {
      if (!t.ratings.length) continue;
      const last = t.ratings[t.ratings.length - 1];
      const prev = t.ratings.length > 1 ? t.ratings[t.ratings.length - 2] : null;
      staff.push({ seat: t.seat, target: type, count: t.ratings.length, latest: entryOf(last), previous: prev ? entryOf(prev) : null, diff: prev ? { total: round1(last.total - prev.total), scores: { [SCORE_KEY]: round1(last.total - prev.total) } } : { total: null, scores: {} }, low: last.total < LOW, auto: true });
    }
    if (!staff.length && !bossHist.length) return null;
    let boss = { latest: null, previous: null, items: [], total: null, history: [] };
    if (bossHist.length) {
      const l = bossHist[bossHist.length - 1];
      const p = bossHist.length > 1 ? bossHist[bossHist.length - 2] : null;
      boss = {
        latest: bossEntry(l), previous: p ? bossEntry(p) : null,
        items: BOSS_KEYS.map((name) => ({ name, score: l.scores[name], previous: p ? p.scores[name] : null, diff: p ? round1(l.scores[name] - p.scores[name]) : null, low: l.scores[name] < LOW })),
        total: l.total, totalDiff: p ? round1(l.total - p.total) : null, totalLow: l.total < LOW,
        history: bossHist.map(bossEntry), auto: true,
      };
    }
    return { staff, bossReport: boss, reviews: [], auto: true }; // 動画などの採点(reviews)は判断が要るので自動では作らない
  }

  // ---- 会議(自分用の行。意見は clip 済み。stance・decision は付けない) ----
  const meetingRows = () => meetings.map((m) => ({
    id: m.id, time: m.time, kind: 'board', week: null, decision: null, why: '', minutes: '', auto: true,
    attendees: m.members.map((a) => ({ role: roleOfType(a.type), stance: null, tag: null, text: '', opinion: a.opinion })),
  }));

  // ---- 作業見積もり(予想は過去の実測の中央値。5時間枠は取れたときだけ) ----
  function beginTurn({ ts = now(), predictedMin = null, fiveHour = null } = {}) {
    if (openEst) openEst.done = true;
    const e = { id: `auto-e${++estSeq}`, ts, title: '直近の作業(自動の見積もり)', note: `過去の同じ種類の作業の中央値から。${AUTO_LABEL}`, tokens: null, fiveHourPct: null, weekPct: null, actualTokens: null, actualFiveHourPct: null, actualWeekPct: null, done: false, auto: true, predictedMin: Number.isFinite(predictedMin) ? predictedMin : null, actualMin: null, _five0: fiveHour };
    ests.push(e);
    while (ests.length > EST_MAX) ests.shift();
    openEst = e;
  }
  function endTurn({ ts = now(), fiveHour = null } = {}) {
    const e = openEst;
    if (!e || e.done) return;
    e.done = true;
    e.actualMin = Math.max(0, Math.round((ts - e.ts) / 60_000));
    const a = e._five0, b = fiveHour;
    if (a && b && Number.isFinite(a.pct) && Number.isFinite(b.pct) && Number.isFinite(a.resetsAt) && Number.isFinite(b.resetsAt) && Math.abs(a.resetsAt - b.resetsAt) <= 600) e.actualFiveHourPct = round1(Math.max(0, b.pct - a.pct));
    openEst = null;
  }
  const estimates = () => ests.map(({ _five0, ...e }) => ({ ...e }));

  return { note, evaluations, meetings: meetingRows, beginTurn, endTurn, estimates, _totals: totals };
}
