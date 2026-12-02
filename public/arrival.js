// 席の「今働いている人」と出社ラッシュ演出の判定。DOM も three も使わない純関数(テストできるよう画面から切り離してある)。
// 入力は席の状態と時刻だけで、指示文・パス・コマンドなどの本文は一切扱わない。
// 名簿の社員は最初から全員が自分の席にいる(未出社・退勤で席を空けない)。ここでは「待機→作業」に変わった席と、今働いている人数を数える。

/**
 * @typedef {{ id: string, state: string, meeting?: boolean, reviewing?: boolean, hold?: boolean, arrived?: boolean }} SeatIn
 *   state: 'idle' | 'working' | 'waiting' | 'done' など(idle・done 以外 = 今働いている)。
 *   meeting/reviewing/hold: 会議中・レビュー中・保留中(業務終了の表示を出さない)。arrived: サーバーがこのセッションで働いたと記録している席(再読み込み時の復元用)
 */

export const ARRIVAL_TEXT = {
  idleHint: 'Claude Codeが担当を呼ぶと、席で働き始めます',
  rush: '出社ラッシュ!',
  full: '満員御礼',
  flag: '作業開始!',
  rushFlag: '出社!',
};
export const counterText = (n, total) => `今働いている人 ${n}/${total}人`;
export const closingText = (n) => `本日の業務終了 ― のべ${n}人が働きました`;

const isActive = (s) => s.state !== 'idle' && s.state !== 'done';

/**
 * @param {{ rosterSize: number, quietMs?: number }} opts
 */
export function createArrivalTracker({ rosterSize, quietMs = 20000 }) {
  const total = Math.max(0, Math.floor(rosterSize) || 0);
  const active = new Set(); // 今働いている席
  const everWorked = new Set(); // そのセッションで一度でも働いた席
  let quietSince = null; // 全員の手が止まった時刻(業務終了の表示用)
  let rushFired = false;
  let fullFired = false;

  /**
   * @param {SeatIn[]} seats
   * @param {number} nowMs
   * @param {{ silent?: boolean, rushDay?: boolean }} [opts]
   *   silent: 画面を開いた時点の状態を、演出なしで記録する。rushDay: その日に最初に Claude Code が動いた直後(サーバーの stats.rush)
   */
  function onSnapshot(seats, nowMs, { silent = false, rushDay = false } = {}) {
    const started = [];
    let busy = false;
    for (const s of Array.isArray(seats) ? seats : []) {
      if (!s || typeof s.id !== 'string') continue;
      const on = isActive(s);
      if (on && !active.has(s.id) && !silent) started.push(s.id);
      if (on) { active.add(s.id); everWorked.add(s.id); } else active.delete(s.id);
      if (silent && s.arrived) everWorked.add(s.id);
      if (on || s.meeting || s.reviewing || s.hold) busy = true;
    }
    // 出社ラッシュ: その日の最初の動きの直後に、最初に誰かが働き始めた1回だけ(同じ日の2回目以降の作業では鳴らさない)
    let rush = false;
    if (!silent && rushDay && started.length && !rushFired) { rush = true; rushFired = true; }
    // 満員御礼: 名簿の全員が同時に働いている(2人以上の名簿で、セッション中1回だけ)
    let full = false;
    if (!fullFired && total > 1 && active.size >= total) { fullFired = true; full = !silent; }
    // 業務終了: 一度でも誰かが働いたあと、全員の手が quietMs のあいだ止まっている
    if (busy) quietSince = null;
    else if (quietSince === null) quietSince = nowMs;
    const closing = everWorked.size > 0 && !busy && nowMs - quietSince >= quietMs;
    return { started, working: active.size, total, workedTotal: everWorked.size, rush, full, closing };
  }

  return {
    onSnapshot,
    isWorking: (id) => active.has(id),
  };
}
