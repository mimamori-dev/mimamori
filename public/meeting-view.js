// 役員会議・株主総会・議事録の「表示用の形」を作る部品(DOM を使わない。import なし。テストはこの形を直接確かめる)。
// 文の出し分けはサーバー(snapshot)が済ませている: 自分用の行には opinion・minutes があり、標準・撮影・スマホの行には固定文(text)だけがある。
// ここでは「行に opinion があれば自分用」と読み、画面側で自由記述を足さない。

export const GATHER_MS = 5000; // 席へ歩いて集まる間
export const TURN_MS = 4000; // 1人の吹き出しを出す長さ
export const VERDICT_MS = 6000; // 結論の判子を出している長さ
export const ROOM_SEATS = 4; // 会議室の立ち位置の数(office.js の MR_SLOTS と同じ数)

export const DECISION_LABEL = { do: 'やる', reshape: '形を変えてやる', stop: 'やめる', approve: '承認' };
export const KIND_LABEL = { board: '役員会議', agm: '株主総会' };
export const AUTO_LABEL = '自動(目安)';
const AGM_VERDICT_TEXT = { approve: '承認します', do: '承認します', reshape: '形を変えることを条件に承認します', stop: '見送ります' };

const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const dateOk = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 自分用の行か(サーバーは自分用の行にだけ minutes と opinion を持たせる) */
export const isOwnRow = (row) => !!row && typeof row === 'object' && ('minutes' in row || (Array.isArray(row.attendees) && row.attendees.some((a) => a && 'opinion' in a)));

/** 吹き出しの文。自分用で意見があれば意見、それ以外は固定文 */
export function speechText(att, own) {
  const op = own ? str(att?.opinion).trim() : '';
  return op || str(att?.text);
}

/** 1回の会議の「話す順」。agm は、部長が成績を発表し、最後に社長(株主)が結論を述べる */
export function turnsOf(row) {
  if (!row || typeof row !== 'object') return [];
  const own = isOwnRow(row);
  const turns = [];
  if (row.kind === 'agm') turns.push({ who: 'bucho', role: '部長', stance: null, text: dateOk(row.week) ? `${row.week} からの週の成績を発表します` : '今週の成績を発表します' });
  (Array.isArray(row.attendees) ? row.attendees : []).forEach((a, i) => {
    if (!a || typeof a !== 'object') return;
    turns.push({ who: 'att', i, role: str(a.role) || '担当', stance: a.stance ?? null, text: speechText(a, own) });
  });
  if (row.kind === 'agm') turns.push({ who: 'president', role: '社長(株主)', stance: null, text: AGM_VERDICT_TEXT[row.decision] ?? '承認します' });
  return turns.filter((t) => t.text);
}

export const totalMs = (turns) => GATHER_MS + turns.length * TURN_MS + VERDICT_MS;

/** 開始からの経過 ms での場面。gather(歩いて集まる) -> speak(i 番目の吹き出し) -> verdict(判子) -> done */
export function frameAt(turns, elapsedMs) {
  const e = Math.max(0, Number(elapsedMs) || 0);
  if (e < GATHER_MS) return { phase: 'gather', i: -1, turn: null };
  const i = Math.floor((e - GATHER_MS) / TURN_MS);
  if (i < turns.length) return { phase: 'speak', i, turn: turns[i] };
  if (e < totalMs(turns)) return { phase: 'verdict', i: -1, turn: null };
  return { phase: 'done', i: -1, turn: null };
}

/**
 * 上演の進行を持つ小さな入れ物。同じ id は一度終わったら二度と流さない(snapshot が60秒ほど stage を載せ続けるため)。
 * frame(stage, row, nowMs) は、いまの場面(なければ null)。始まりは「この画面が最初に見た時刻」
 */
export function createStageTracker() {
  let cur = null;
  const finished = new Set();
  return {
    frame(stage, row, nowMs) {
      if (!stage || typeof stage.id !== 'string' || !row) { cur = null; return null; }
      if (finished.has(stage.id)) return null;
      if (!cur || cur.id !== stage.id) cur = { id: stage.id, at: nowMs, turns: turnsOf(row), kind: row.kind, decision: row.decision, week: row.week ?? null, auto: row.auto === true };
      const f = frameAt(cur.turns, nowMs - cur.at);
      if (f.phase === 'done') { finished.add(stage.id); return null; }
      return { ...f, id: cur.id, kind: cur.kind, decision: cur.decision, turns: cur.turns, at: cur.at, auto: cur.auto };
    },
  };
}

/**
 * 出席者の役職名を、名簿の席に割り当てる(席が無い人は null。その人は画面の吹き出し欄だけで話す)。
 * members: [{ seat, role, nickname, name, status }]。部長は 'bucho'、同じ席は2回使わない。
 * 合わない役職の出席者は、まだ使っていない席(待機の席を先に)に座らせる。
 */
export function assignSeats(roles, members) {
  const ms = (Array.isArray(members) ? members : []).filter((m) => m && typeof m.seat === 'string' && m.seat !== 'bucho' && m.seat !== 'president');
  const used = new Set();
  const out = (Array.isArray(roles) ? roles : []).map(() => undefined);
  const names = (m) => [m.role, m.nickname, m.name].map(str).filter((s) => s.length >= 2);
  (Array.isArray(roles) ? roles : []).forEach((r, i) => {
    const role = str(r);
    if (role === '部長') { out[i] = 'bucho'; return; }
    const hit = ms.find((m) => !used.has(m.seat) && names(m).some((n) => n === role || (role.length >= 3 && (n.includes(role) || role.includes(n)))));
    if (hit) { used.add(hit.seat); out[i] = hit.seat; }
  });
  const rest = [...ms.filter((m) => m.status === 'idle'), ...ms.filter((m) => m.status !== 'idle')].filter((m) => !used.has(m.seat));
  out.forEach((v, i) => { if (v === undefined) { const m = rest.shift(); if (m) { used.add(m.seat); out[i] = m.seat; } else out[i] = null; } });
  return out;
}

/** 話す順(turns)ごとの席と、会議室に立つ席。部長・社長は固定の席、出席者は assignSeats */
export function seatPlan(turns, members) {
  const ts = Array.isArray(turns) ? turns : [];
  const attIdx = ts.map((t, k) => (t.who === 'att' ? k : -1)).filter((k) => k >= 0);
  const assigned = assignSeats(attIdx.map((k) => ts[k].role), members);
  const byTurn = ts.map((t) => (t.who === 'bucho' ? 'bucho' : t.who === 'president' ? 'president' : null));
  attIdx.forEach((k, j) => { byTurn[k] = assigned[j]; });
  return { byTurn, room: roomSeats(byTurn) };
}

/** 会議室に立つ席(部長以外・重複なし・最大 ROOM_SEATS) */
export const roomSeats = (seats) => [...new Set((Array.isArray(seats) ? seats : []).filter((s) => typeof s === 'string' && s !== 'bucho' && s !== 'president'))].slice(0, ROOM_SEATS);

// ---------------- 右の欄: 議事録 ----------------
const pad = (n) => String(n).padStart(2, '0');
export function fmtMeetTime(v) {
  const t = typeof v === 'number' ? v : Date.parse(v);
  const d = new Date(t);
  return Number.isFinite(t) ? `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '';
}

/** 議事録の一覧(新しい順)と、開いたときの詳細。自分用だけ意見・議事録の文がある */
export function minutesRows(list) {
  const rows = (Array.isArray(list) ? list : []).filter((m) => m && typeof m === 'object' && typeof m.id === 'string' && Array.isArray(m.attendees));
  const stamp = (m) => num(m.t) ?? (Number.isFinite(Date.parse(m.time)) ? Date.parse(m.time) : 0);
  return rows.slice().sort((a, b) => stamp(b) - stamp(a)).map((m) => {
    const own = isOwnRow(m);
    return {
      id: m.id, own, auto: m.auto === true, kind: m.kind, kindLabel: m.auto === true ? `会議(${AUTO_LABEL})` : KIND_LABEL[m.kind] ?? '会議', time: fmtMeetTime(m.time ?? m.t),
      decision: m.decision, decisionLabel: DECISION_LABEL[m.decision] ?? '', week: dateOk(m.week) ? m.week : null,
      why: str(m.why), minutes: own ? str(m.minutes) : '',
      attendees: m.attendees.map((a) => ({ role: str(a?.role) || '担当', stance: a?.stance ?? null, stanceLabel: DECISION_LABEL[a?.stance] ?? '', text: speechText(a, own), fixed: str(a?.text) })),
    };
  });
}
