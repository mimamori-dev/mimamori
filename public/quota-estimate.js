// 利用枠の目安(残りトークン・戻る日時まで持つか・今日の残り)の計算。画面に依存しない純関数。
// 計算のしかたは docs/quota-estimate.md。%が取れないときは数字を作らず ok:false を返す。
export const WEIGHTS = { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 };
export const WINDOW_SEC = { five: 5 * 3600, week: 7 * 86400 };
const MIN_ELAPSED = 0.03; // 窓の長さの3%に満たない間は、ペースを決めつけない

const fin = (n) => typeof n === 'number' && Number.isFinite(n);
export const okWin = (w) => !!w && fin(w.pct) && fin(w.resetsAt);

export function weightedTokens(t) {
  if (!t || typeof t !== 'object') return 0;
  let s = 0;
  for (const k of Object.keys(WEIGHTS)) if (fin(t[k]) && t[k] > 0) s += t[k] * WEIGHTS[k];
  return s;
}

// 画面を開いてから見えた「重み付きトークン」と「進んだ%」を窓ごとに数える。
// 使ったトークンは、数え始めた時点より前の分を持たない(基準にして増分だけ足す)。
export function createCalibration(saved) {
  const data = {};
  if (saved && typeof saved === 'object') {
    for (const kind of ['five', 'week']) {
      const s = saved[kind];
      if (s && fin(s.resetsAt) && fin(s.pct0) && fin(s.w) && fin(s.last) && s.w >= 0) data[kind] = { resetsAt: s.resetsAt, pct0: s.pct0, w: s.w, last: s.last };
    }
  }
  const same = (a, b) => Math.abs(a - b) <= 600;
  return {
    update(kind, win, tokens) {
      if (!okWin(win)) return;
      const cur = weightedTokens(tokens);
      const d = data[kind];
      if (!d || !same(d.resetsAt, win.resetsAt)) { data[kind] = { resetsAt: win.resetsAt, pct0: win.pct, w: 0, last: cur }; return; }
      d.w += cur >= d.last ? cur - d.last : cur; // ターンが変わって 0 に戻ったら、戻った後の分だけ足す
      d.last = cur;
    },
    get(kind, win) {
      const d = data[kind];
      return d && okWin(win) && same(d.resetsAt, win.resetsAt) ? { ...d } : null;
    },
    dump() { return JSON.parse(JSON.stringify(data)); },
  };
}

export function paceOf(win, kind, nowMs) {
  const total = WINDOW_SEC[kind];
  const startMs = (win.resetsAt - total) * 1000;
  const elapsed = (nowMs - startMs) / 1000;
  if (!(elapsed >= total * MIN_ELAPSED)) return null;
  if (win.pct <= 0) return { willReach: false, reachAtMs: null };
  const reachAtMs = startMs + (elapsed / win.pct) * 100 * 1000;
  return { willReach: reachAtMs < win.resetsAt * 1000, reachAtMs };
}

// 今日の残り(%)。戻る日時から1日ずつ数え、1日あたり 100÷7 の累計を「今日の終わりまでの目安」にする
export function todayLeftPct({ pct, resetsAt, nowMs }) {
  if (!fin(pct) || !fin(resetsAt)) return null;
  const left = resetsAt * 1000 - nowMs;
  if (!(left > 0)) return null;
  const daysLeft = Math.min(7, Math.max(1, Math.ceil(left / 86400_000)));
  const allowed = (100 * (7 - daysLeft + 1)) / 7;
  return Math.max(0, allowed - pct);
}

export function estimateWindow({ win, kind, nowMs, calib }) {
  if (!okWin(win)) return { ok: false };
  const pct = Math.max(0, Math.min(100, win.pct));
  let remainingTokens = null;
  if (calib && fin(calib.w) && calib.w > 0 && pct - calib.pct0 >= 1) remainingTokens = (calib.w / (pct - calib.pct0)) * (100 - pct);
  const out = { ok: true, remainingTokens, pace: paceOf({ pct, resetsAt: win.resetsAt }, kind, nowMs) };
  if (kind === 'week') out.todayLeftPct = todayLeftPct({ pct, resetsAt: win.resetsAt, nowMs });
  return out;
}

// 「今日の残り」は設定でオンにしたときだけ出す(既定はオフ)。保存先はこのブラウザの localStorage
export const TODAY_LEFT_KEY = 'mimamori.showTodayLeft';
// このブラウザの設定('1' オン・'0' オフ)が優先。設定が無い・読めないときは、サーバーの起動設定(serverDefault)に従う
export function todayLeftEnabled(storage = globalThis.localStorage, serverDefault = false) {
  try {
    const v = storage?.getItem(TODAY_LEFT_KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch { /* 読めなければ既定に従う */ }
  return serverDefault === true;
}
/** @returns {string|null} 出す文。オフ・週間枠以外・計算できないときは null */
export function todayLeftLine(est, enabled) {
  if (!enabled || !est || est.todayLeftPct == null) return null;
  return est.todayLeftPct > 0 ? `今日の残り 約${Math.round(est.todayLeftPct)}%分` : '今日の目安はすでに使い切りました';
}

export function fmtMan(n) {
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}億`;
  const m = n / 1e4;
  return `${m >= 10 ? Math.round(m) : m.toFixed(1)}万`;
}
