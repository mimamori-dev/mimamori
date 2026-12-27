// ビル全体の集計(内部用)。まだ許可リストを通していない値で、ブラウザへは lib/building-view.mjs を通したものだけを送る。
// 全フロアの内部 snapshot から、合計・稼働フロア数・確認待ちの件数・フロアごとの状態を求める。

export const SLOT_MIN = 10;
export const SLOTS = 144;
const ERROR_RE = /error|failed|failure|エラー|失敗/i;
export const looksLikeError = (msg) => typeof msg === 'string' && ERROR_RE.test(msg);

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// 日付(ローカル時刻の YYYY-MM-DD)とスロット番号(10分刻み、0〜143)
export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function slotOf(ms) {
  const d = new Date(ms);
  return Math.min(SLOTS - 1, Math.floor((d.getHours() * 60 + d.getMinutes()) / SLOT_MIN));
}

// デモ専用の架空の1日(フロア番号 idx は0始まり)。朝8時台に点き始め、昼過ぎ(14時ごろ)がいちばん明るく、夜に消える。
// 乱数は使わず、枠番号とフロア番号だけから決める(動画が毎回同じになる)。フロアごとに 30 分ずつずらす
const mix = (t, idx) => { let h = (t * 2654435761 + idx * 40503) >>> 0; h ^= h >>> 15; h = Math.imul(h, 2246822519) >>> 0; h ^= h >>> 13; return (h >>> 0) / 4294967296; };
export function demoDaySlots(idx = 0) {
  const slots = new Array(SLOTS).fill(0);
  const shift = idx * 3;
  const start = 48 + shift; const peak = 84 + shift; const end = 126 + shift; // 8:00 / 14:00 / 21:00
  for (let t = start; t <= end && t < SLOTS; t++) {
    const w = t < peak ? (t - start) / (peak - start) : (end - t) / (end - peak); // 0(端)〜1(ピーク)
    const r = mix(t, idx);
    if (w < 0.5 && r > 0.3 + 1.4 * w) continue; // 端ほど途切れる(昼ごろは切れ目なし)
    let level = w > 0.7 ? 2 : 1;
    if (Math.abs(t - peak) <= 12 && mix(t + 500, idx) < 0.18) level = 3; // 昼過ぎに確認待ち・エラーが少し
    slots[t] = level;
  }
  return slots;
}

// ツールの種類(read/write/run/search/other)の日ごとの回数と、10分ごとの稼働の濃さ(0〜3)。整数144個×フロア数だけを持つ
// 濃さ: 1=動きあり 2=ツール実行が5回以上 3=確認待ち・エラーがあった
export function createDailyTracker({ now = Date.now } = {}) {
  let date = localDate(now());
  let floors = new Map(); // floorId -> { read, write, run, search, other, slots: Uint8Array(144), counts: Uint8Array(144) }
  let peakStaff = 0;
  const roll = () => {
    const d = localDate(now());
    if (d !== date) { date = d; floors = new Map(); peakStaff = 0; }
  };
  const of = (id) => {
    let f = floors.get(id);
    if (!f) { f = { read: 0, write: 0, run: 0, search: 0, other: 0, slots: new Uint8Array(SLOTS), counts: new Uint8Array(SLOTS) }; floors.set(id, f); }
    return f;
  };
  return {
    // kind: 'tool' など。toolKind は 'read'|'write'|'run'|'search'|'other'。mark: 'alert' なら濃さ3
    record(id, { tsMs = now(), toolKind = null, alert = false } = {}) {
      roll();
      const f = of(id);
      const s = slotOf(tsMs);
      if (toolKind) { f[toolKind] = (f[toolKind] ?? 0) + 1; if (f.counts[s] < 255) f.counts[s]++; }
      const level = alert ? 3 : f.counts[s] >= 5 ? 2 : 1;
      if (level > f.slots[s]) f.slots[s] = level;
    },
    noteStaff(n) { roll(); if (n > peakStaff) peakStaff = n; },
    forget(id) { floors.delete(id); },
    // 日報カード用の内部集計
    daily(entries) {
      roll();
      const tools = { read: 0, write: 0, run: 0, search: 0 };
      let toolRuns = 0;
      let mvp = null;
      let active = 0;
      for (const e of entries) {
        const f = floors.get(e.id);
        if (!f) continue;
        active++;
        const runs = f.read + f.write + f.run + f.search + f.other;
        tools.read += f.read; tools.write += f.write; tools.run += f.run; tools.search += f.search;
        toolRuns += runs;
        if (runs > 0 && (!mvp || runs > mvp.toolRuns)) mvp = { key: e.key, name: e.name, toolRuns: runs };
      }
      return { date, activeFloors: active, staffPeak: peakStaff, toolRuns, tools, mvp };
    },
    // demoFill: デモのときだけ、実際に埋まっていない枠へ架空の1日を足す(実際のイベントで埋まった枠が優先。状態は変えない)
    timeline(entries, { demoFill = false } = {}) {
      roll();
      return { date, slotMin: SLOT_MIN, floors: entries.map((e, i) => {
        const real = [...(floors.get(e.id)?.slots ?? new Uint8Array(SLOTS))];
        if (!demoFill) return { key: e.key, name: e.name, slots: real };
        const fake = demoDaySlots(i);
        return { key: e.key, name: e.name, slots: real.map((v, k) => v || fake[k]) };
      }) };
    },
  };
}

// 1フロアの状態。entry: { snap(内部の snapshot), errorSince, lastEventAt, approvalsHere(このフロアに割り当てた承認待ちの数) }
export function floorStatus(entry, nowMs) {
  const snap = entry.snap ?? {};
  const members = Array.isArray(snap.members) ? snap.members : [];
  const staff = members.filter((m) => m?.status === 'working' || m?.status === 'waiting').length;
  const decisions = (Array.isArray(snap.decisions) ? snap.decisions : []).filter((d) => d?.status === 'pending').length;
  // 「社長の次の指示待ち」(idle)は、作業が終わっただけなので確認待ちには数えない
  const error = entry.errorSince != null;
  // エラーの通知は、確認待ちとしては数えない(エラーとして出す)
  // 質問(decisions)があると snapshot.waiting にも同じ質問が出る(kind: question)ので、二重に数えない。
  // フロアの中の確認の欄は質問1つにつき1枚なので、ビルの件数もそれに揃える
  const waitCount = decisions > 0 ? decisions : (snap.waiting && snap.waiting.kind !== 'idle' && !error ? 1 : 0);
  const approvals = entry.approvalsHere ?? 0;
  const alert = error ? 'error' : approvals > 0 ? 'approval' : waitCount > 0 ? 'waiting' : null;
  const working = members.some((m) => m?.status === 'working');
  const status = error ? 'error' : alert ? 'waiting' : working ? 'working' : 'idle';
  const idleSec = entry.lastEventAt == null ? 86400 : Math.max(0, Math.floor((nowMs - entry.lastEventAt) / 1000));
  // PC作業中(snapshot.pcJobs。作業があれば 'run'、全部が止まっているかもなら 'stale')。窓の印だけに使い、題・担当・パスは持ち出さない
  const pcJobs = Array.isArray(snap.pcJobs) ? snap.pcJobs.filter((j) => j && typeof j === 'object') : [];
  const pc = pcJobs.length ? (pcJobs.every((j) => j.stale === true) ? 'stale' : 'run') : null;
  return { staff: status === 'idle' ? 0 : staff, status, alert, alertCount: (error ? 1 : 0) + approvals + waitCount, idleSec, waitCount, ...(pc ? { pc } : {}) };
}

// entries: [{ id, key, name, ownName, folderName, snap, errorSince, lastEventAt, approvalsHere }]。
// 承認待ちは階ごと(approvalsHere = その階のカードの数)。ビル全体の件数は階ごとの件数の和(設計書 floor-design.md 11章)
export function summarize(entries, nowMs, { company = '' } = {}) {
  const floors = entries.map((e) => {
    const st = floorStatus(e, nowMs);
    return { id: e.id, key: e.key, name: e.name, ownName: e.ownName ?? null, phoneName: e.phoneName ?? null, folderName: e.folderName ?? null, color: e.color ?? null, ...st };
  });
  let input = 0; let output = 0; let total = 0; let usd = null; let jpy = null;
  let quota = null; let quotaAt = -Infinity;
  for (const e of entries) {
    const u = e.snap?.usage;
    const t = u?.tokens ?? {};
    input += num(t.input); output += num(t.output); total += num(t.total);
    if (typeof u?.usd === 'number') usd = (usd ?? 0) + u.usd;
    if (typeof u?.jpy === 'number') jpy = (jpy ?? 0) + u.jpy;
    const q = e.snap?.quota;
    // 利用枠はアカウント全体で共有なので足さず、更新がいちばん新しい1件を採る
    if (q && num(q.updatedAt) >= quotaAt) { quota = q; quotaAt = num(q.updatedAt); }
  }
  const waitingCount = floors.reduce((a, f) => a + f.waitCount, 0) + entries.reduce((a, e) => a + (e.approvalsHere ?? 0), 0);
  return {
    ts: nowMs,
    company,
    tokensIn: input, tokensOut: output, tokensTotal: total, usd, jpy, quota,
    activeFloors: floors.filter((f) => f.status !== 'idle').length,
    floorCount: floors.length,
    waitingCount,
    staffTotal: floors.reduce((a, f) => a + f.staff, 0),
    floors,
  };
}

// 並び順: 確認待ち・承認待ち・エラーのフロア、作業中、休みの順(同じなら元の順)
const RANK = { error: 0, waiting: 1, working: 2, idle: 3 };
export function orderFloors(floors) {
  return floors.map((f, i) => [f, i]).sort(([a, i], [b, j]) => (RANK[a.status] - RANK[b.status]) || (i - j)).map(([f]) => f);
}
