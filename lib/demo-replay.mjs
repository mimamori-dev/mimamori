// デモ用の台本(架空のイベント列)を読み、時刻どおりに send へ渡す。
// send / sleep / now は差し替えられる(テストでは偽の時計で、待たずに順序と間隔だけ確かめる)。
import fs from 'node:fs';
import { createRedactor } from './redact.mjs';

export const LOOP_GAP_MS = 3000;
export const ASK_HOLD_MS = 90000;

export function loadScenario(file) {
  const sc = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(sc?.steps) || !sc.steps.length) throw new Error('台本に steps がありません');
  const steps = sc.steps.map((s, i) => {
    if (!Number.isFinite(s?.atMs) || s.atMs < 0 || typeof s?.event?.kind !== 'string') throw new Error(`台本の ${i + 1} 番目が {atMs, event} の形ではありません`);
    return { atMs: s.atMs, event: s.event };
  });
  steps.sort((a, b) => a.atMs - b.atMs); // 同じ時刻は元の順を保つ(安定ソート)
  // loopFromMs: 2周目からは、この時刻より前の場面(出社・最初の依頼)を飛ばす。担当と部長が働いたまま続け、フロアが「休み」に落ちないようにするため
  const loopFromMs = Number.isFinite(sc.loopFromMs) && sc.loopFromMs >= 0 ? sc.loopFromMs : 0;
  return { name: String(sc.name ?? ''), steps, loopFromMs };
}

// AbortSignal で中断できる待ち。中断されたら false
const defaultSleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(false);
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(true); }, ms);
  const onAbort = () => { clearTimeout(t); resolve(false); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

// quota の resetsInSec(台本は絶対時刻を持てない)を、送る時点の resetsAt(秒)にする
function materialize(event, now) {
  const e = { agentId: null, agentType: null, transcriptPath: null, agentTranscriptPath: null, ...event, ts: now() };
  for (const k of ['fiveHour', 'sevenDay']) {
    const w = e[k];
    if (w && Number.isFinite(w.resetsInSec)) {
      const { resetsInSec, ...rest } = w;
      e[k] = { ...rest, resetsAt: Math.floor(now() / 1000) + resetsInSec };
    }
  }
  return e;
}

export async function replay(scenario, { send, speed = 1, loop = false, signal, sleep = defaultSleep, now = Date.now, loopGapMs = LOOP_GAP_MS } = {}) {
  if (typeof send !== 'function') throw new TypeError('send が必要です');
  if (!(speed > 0)) throw new RangeError('speed は 0 より大きい数にしてください');
  const redactor = createRedactor(); // 出力はすべて伏せ字を通す
  const quotaMax = { fiveHour: 0, sevenDay: 0 }; // 周回をまたいで、利用率は減らさず少しずつ増える見せ方にする(台本の周回の頭で下がらない)
  const from = Number(scenario.loopFromMs) > 0 ? Number(scenario.loopFromMs) : 0;
  let lap = 0;
  do {
    const skip = lap++ > 0 ? from : 0;
    let prev = skip;
    for (const { atMs, event } of scenario.steps) {
      if (atMs < skip) continue;
      const wait = (atMs - prev) / speed;
      prev = atMs;
      if (wait > 0 && !(await sleep(wait, signal))) return;
      if (signal?.aborted) return;
      const ev = materialize(event, now);
      for (const k of ['fiveHour', 'sevenDay']) if (Number.isFinite(ev[k]?.pct)) { quotaMax[k] = Math.max(quotaMax[k], ev[k].pct); ev[k] = { ...ev[k], pct: quotaMax[k] }; }
      try { await send(redactor.deep(ev)); } catch { /* 1件の失敗で止めない(次の周回で戻る) */ }
    }
    if (loop && !(await sleep(loopGapMs, signal))) return;
  } while (loop && !signal?.aborted);
}

// ---- 3フロア同時のデモ ----
// 1つの台本を、フロアごとに開始をずらし・速さを変え・担当を絞って、同時に流す。
// 各イベントに project(フロアの宣言)と cwd(架空の C:/Users/example/... 形式)を付けて、サーバーのフロア判定に渡す。
// 付けるのは replay の伏せ字を通した後(伏せ字は cwd を ~/ に直してしまい、フロア判定に使えなくなるため)。
export function loadFloors(file, count) {
  let fl = JSON.parse(fs.readFileSync(file, 'utf8'))?.floors;
  if (!Array.isArray(fl) || !fl.length || fl.length > 3) throw new Error('floors は 1〜3 件にしてください');
  if (count != null) {
    if (!Number.isInteger(count) || count < 1 || count > 8) throw new Error('--floors は 1〜8 の整数にしてください');
    // 4フロア目からは、先頭3つの動き(速さ・担当)を使い回し、開始を少しずつずらす。名前は「第N開発部」(架空のみ)
    fl = Array.from({ length: count }, (_, i) => (i < fl.length ? fl[i] : { ...fl[i % fl.length], id: `demo-${i + 1}`, name: `第${i + 1}開発部`, cwd: `C:/Users/example/work/demo-${i + 1}`, offsetMs: 2500 * i, quota: false, askAtMs: null }));
  }
  return fl.map((f, i) => {
    if (!/^demo-[1-8]$/.test(f?.id) || typeof f.name !== 'string' || typeof f.cwd !== 'string') throw new Error(`floors の ${i + 1} 番目が正しくありません`);
    if (!/^C:\/Users\/example\/[A-Za-z0-9_\/.-]+$/.test(f.cwd)) throw new Error('cwd は C:/Users/example/ 以下の架空のパスにしてください');
    return { id: f.id, name: f.name, cwd: f.cwd, offsetMs: Math.max(0, Number(f.offsetMs) || 0), speed: f.speed > 0 ? Number(f.speed) : 1, quota: f.quota !== false, agents: Array.isArray(f.agents) ? f.agents.map(String) : null, askAtMs: Number.isFinite(f.askAtMs) && f.askAtMs >= 0 ? Number(f.askAtMs) : null };
  });
}

/** フロア用の台本(project・cwd は replayFloors が送る時に付ける)。agents を指定したら、ほかの担当の依頼・動きを外す。quota が false なら利用枠は送らない(アカウント共通なので1フロアだけ) */
export function floorScenario(scenario, floor) {
  const keep = (e) => {
    if (e.kind === 'quota') return floor.quota;
    if (!floor.agents) return true;
    if (e.agentId) return floor.agents.includes(e.agentId);
    return !e.targetType || floor.agents.some((a) => ({ 'a-imp': 'implementer', 'a-ui': 'ui-builder', 'a-qa': 'qa-tester', 'a-rep': 'report-writer', 'a-num': 'numbers-checker', 'a-dom': 'domain-reviewer' })[a] === e.targetType);
  };
  let steps = scenario.steps.filter((s) => keep(s.event)).map((s) => ({ atMs: s.atMs, event: s.event }));
  // askAtMs: このフロアだけ、質問(確認待ち)を台本の早い時刻へ前倒しして ASK_HOLD_MS のあいだ保つ。
  // 台本の本来の質問は3分半あとで、デモを開いてもすぐには確認待ちのフロアに入れないため。保つ間、後ろの場面は同じだけ後ろへずらす
  if (Number.isFinite(floor.askAtMs)) {
    const ask = scenario.steps.find((s) => s.event.kind === 'ask');
    const wait = scenario.steps.find((s) => s.event.kind === 'waiting');
    if (ask) {
      const orig = ask.atMs;
      const rest = steps.filter((s) => s.event.kind !== 'ask' && s.event.kind !== 'waiting');
      steps = [
        ...rest.filter((s) => s.atMs <= floor.askAtMs),
        { atMs: floor.askAtMs, event: ask.event },
        ...(wait ? [{ atMs: floor.askAtMs + Math.max(0, wait.atMs - orig), event: wait.event }] : []),
        ...rest.filter((s) => s.atMs > floor.askAtMs).map((s) => ({ atMs: s.atMs + ASK_HOLD_MS, event: s.event })),
      ];
    }
  }
  return { name: scenario.name, steps, loopFromMs: scenario.loopFromMs ?? 0 };
}

/** 全フロアを同時に流す。send(floor, event)。止めるのは signal */
export async function replayFloors(scenario, floors, { send, loop = true, signal, sleep = defaultSleep, now = Date.now, loopGapMs = LOOP_GAP_MS } = {}) {
  if (typeof send !== 'function') throw new TypeError('send が必要です');
  await Promise.all(floors.map(async (f) => {
    if (f.offsetMs > 0 && !(await sleep(f.offsetMs, signal))) return;
    await replay(floorScenario(scenario, f), { send: (ev) => send(f, { ...ev, project: f.id, cwd: f.cwd }), speed: f.speed, loop, signal, sleep, now, loopGapMs });
  }));
}
