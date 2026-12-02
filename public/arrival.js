// 出社ラッシュ演出の判定。DOM も three も使わない純関数(テストできるよう画面から切り離してある)。
// 入力は席の状態と時刻だけで、指示文・パス・コマンドなどの本文は一切扱わない。

/**
 * @typedef {{ id: string, state: string, meeting?: boolean, reviewing?: boolean, hold?: boolean, arrived?: boolean }} SeatIn
 *   state: 'idle' | 'working' | 'waiting' | 'done' など(idle 以外 = 出社)。
 *   meeting/reviewing/hold: その席が会議中・レビュー中・保留中(退勤させない)。arrived: サーバーが出社済みと記録している席(再読み込み時の復元用)
 */

// 出社の列(●)の並びなど、画面側が使う固定文言もここにまとめて、判定と一緒にテストできるようにする
export const ARRIVAL_TEXT = {
  idleHint: 'Claude Codeが担当を呼ぶと出社します',
  rush: '出社ラッシュ!',
  full: '満員御礼',
  flag: '出社!',
  absent: '未出社',
  left: '退勤',
};
export const counterText = (n, total) => `今日出社した人 ${n}/${total}人(今いる人数とは別)`;
export const closingText = (n) => `本日の業務終了 ― 出社のべ${n}人`;

const isActive = (s) => s.state !== 'idle' && s.state !== 'done';

/**
 * @param {{ rosterSize: number, rushWindowMs?: number, rushMin?: number, leaveAfterMs?: number }} opts
 */
export function createArrivalTracker({ rosterSize, rushWindowMs = 10000, rushMin = 3, leaveAfterMs = 20000 }) {
  const total = Math.max(0, Math.floor(rosterSize) || 0);
  const arrivedSet = new Set(); // そのセッションで一度でも出社した席
  const present = new Set(); // 今オフィスにいる席(出社済みで、退勤していない)
  const quietSince = new Map(); // 席 -> 仕事が途切れた時刻(退勤の判定用)
  let stamps = []; // 直近の出社の時刻(rush の判定用)
  let lastRushAt = -Infinity;
  let fullFired = false;
  let arrivalsTotal = 0;

  /**
   * @param {SeatIn[]} seats
   * @param {number} nowMs
   * @param {{ silent?: boolean }} [opts] silent: 画面を開いた時点で既に出社していた席を、演出なしで記録する
   */
  function onSnapshot(seats, nowMs, { silent = false } = {}) {
    const arrived = [];
    const left = [];
    const returned = [];
    for (const s of Array.isArray(seats) ? seats : []) {
      if (!s || typeof s.id !== 'string') continue;
      const working = s.state !== 'idle';
      if (!arrivedSet.has(s.id) && (working || (silent && s.arrived))) {
        arrivedSet.add(s.id);
        present.add(s.id);
        arrivalsTotal++;
        if (!silent) { arrived.push(s.id); stamps.push(nowMs); }
      } else if (arrivedSet.has(s.id) && !present.has(s.id) && isActive(s)) {
        present.add(s.id); // 退勤したあとまた呼ばれた(出社の数には足さない)
        returned.push(s.id);
      }
      if (!present.has(s.id)) continue;
      // 退勤: 仕事が途切れて leaveAfterMs たち、会議中・レビュー中・保留中でない席
      if (isActive(s) || s.meeting || s.reviewing || s.hold) quietSince.delete(s.id);
      else {
        if (!quietSince.has(s.id)) quietSince.set(s.id, nowMs);
        if (nowMs - quietSince.get(s.id) >= leaveAfterMs) { present.delete(s.id); quietSince.delete(s.id); left.push(s.id); }
      }
    }
    // rush: 直近 rushWindowMs の出社が rushMin 人以上。発火したら rushWindowMs のあいだ再発火しない
    stamps = stamps.filter((t) => nowMs - t <= rushWindowMs);
    let rush = false;
    if (arrived.length && stamps.length >= rushMin && nowMs - lastRushAt >= rushWindowMs) { rush = true; lastRushAt = nowMs; }
    // full: 名簿の全席が出社済み。セッション中1回だけ(演出なしの復元では鳴らさない)
    let full = false;
    if (!fullFired && total > 0 && arrivedSet.size >= total) { fullFired = true; full = !silent; }
    return { arrived, left, returned, rush, full, arrivedCount: arrivedSet.size, total, arrivalsTotal, present: present.size };
  }

  return {
    onSnapshot,
    isPresent: (id) => present.has(id),
    hasArrived: (id) => arrivedSet.has(id),
  };
}
