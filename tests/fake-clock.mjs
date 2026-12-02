// 偽の時計。実時間を待たず、時間を進める操作(advance)だけで時刻と期限を動かす。新しい依存は使わず node:test の mock.timers を使う。
// 1) installFakeDate(): プロセス内の Date.now()/new Date() を固定の始点から動かす(ソケットを使わない純粋なテスト向け)
// 2) createFakeTimers(): startServer({ now, timers }) に渡す、setTimeout 等の偽物(サーバー側の差し込み口を使うテスト向け)
import { mock } from 'node:test';

// 実在の日時に依らない固定の始点(2030-01-01 00:00:00 UTC)
export const FAKE_START = Date.UTC(2030, 0, 1, 0, 0, 0);

// Date だけを偽にする。ソケットの入出力は実時間のまま動くので、setTimeout は偽にしない。戻り値の advance(ms) で時刻を進める
export function installFakeDate(start = FAKE_START) {
  mock.timers.enable({ apis: ['Date'], now: start });
  return {
    now: () => Date.now(),
    advance: (ms) => mock.timers.tick(ms),
    restore: () => mock.timers.reset(),
  };
}

// 差し込み用の偽の時計。now() と、setTimeout/setInterval 互換の関数。advance(ms) で期限の来たものを順に実行する
export function createFakeTimers(start = FAKE_START) {
  let t = start;
  let seq = 0;
  const q = new Map();
  const add = (fn, ms, every) => { const id = ++seq; q.set(id, { at: t + Math.max(0, Number(ms) || 0), fn, every: every ? Math.max(1, Number(ms) || 1) : 0 }); return id; };
  const timers = {
    setTimeout: (fn, ms) => add(fn, ms, false),
    setInterval: (fn, ms) => add(fn, ms, true),
    clearTimeout: (id) => { q.delete(id); },
    clearInterval: (id) => { q.delete(id); },
  };
  function advance(ms) {
    const end = t + ms;
    for (;;) {
      let nextId = null;
      for (const [id, x] of q) if (x.at <= end && (nextId === null || x.at < q.get(nextId).at)) nextId = id;
      if (nextId === null) break;
      const x = q.get(nextId);
      t = x.at;
      if (x.every) x.at += x.every; else q.delete(nextId);
      x.fn();
    }
    t = end;
  }
  return { now: () => t, timers, advance, pending: () => q.size };
}
