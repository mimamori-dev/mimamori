// 見本(building-*.json)の生成。一度だけ実行して JSON を作る(手で直してもよい)
import fs from 'node:fs';
const slots = (a) => { const s = Array(144).fill(0); for (const [i, j, v] of a) for (let k = i; k < j; k++) s[k] = v; return s; };
const w = (f, o) => fs.writeFileSync(new URL(`./${f}`, import.meta.url), `${JSON.stringify(o, null, 2)}\n`);
const company = 'ミマモリ・サンプル商事';
const tiles = [
  { key: 'demo-1', name: '第1開発部', staff: 4, status: 'working', alert: null, alertCount: 0, idleSec: 0 },
  { key: 'demo-2', name: '第2開発部', staff: 2, status: 'waiting', alert: 'waiting', alertCount: 1, idleSec: 20 },
  { key: 'demo-3', name: '第3開発部', staff: 0, status: 'idle', alert: null, alertCount: 0, idleSec: 7200 },
];
const bar = { tokensTotal: 182400, tokensIn: 150000, tokensOut: 32400, usd: 1.84, jpy: 276, quota: { fiveHour: { pct: 42, resetsAt: 1790000000 }, sevenDay: { pct: 17, resetsAt: 1790400000 } }, activeFloors: 2, floorCount: 3, waitingCount: 1, staffTotal: 6 };
w('building-summary.json', { v: 1, ts: 1789990000000, company, bar, floors: tiles });
w('building-summary-many.json', { v: 1, ts: 1789990000000, company, bar: { ...bar, activeFloors: 3, floorCount: 8, waitingCount: 2, staffTotal: 11 }, floors: [
  { key: 'demo-2', name: '第2開発部', staff: 2, status: 'error', alert: 'error', alertCount: 1, idleSec: 5 },
  { key: 'demo-1', name: '第1開発部', staff: 4, status: 'waiting', alert: 'approval', alertCount: 2, idleSec: 12 },
  { key: 'fl-0a1b2c3d4e', name: '第3開発部', staff: 5, status: 'working', alert: null, alertCount: 0, idleSec: 0 },
  ...[4, 5, 6, 7, 8].map((n, i) => ({ key: `fl-${String(i + 1).repeat(10)}`, name: `第${n}開発部`, staff: 0, status: 'idle', alert: null, alertCount: 0, idleSec: 3600 * n })),
] });
w('building-summary-empty.json', { v: 1, ts: 1789990000000, company, bar: { ...bar, tokensTotal: 0, tokensIn: 0, tokensOut: 0, usd: null, jpy: null, quota: null, activeFloors: 0, floorCount: 0, waitingCount: 0, staffTotal: 0 }, floors: [] });
w('building-daily.json', { date: '2026-12-01', company, activeFloors: 3, staffTotal: 11, toolRuns: 248, tools: { read: 90, write: 70, run: 60, search: 28 }, mvp: { key: 'demo-1', name: '第1開発部', toolRuns: 120 }, tokensTotal: 182400 });
w('building-timeline.json', { date: '2026-12-01', slotMin: 10, floors: [
  { key: 'demo-1', name: '第1開発部', slots: slots([[54, 66, 2], [66, 70, 3], [70, 100, 2]]) },
  { key: 'demo-2', name: '第2開発部', slots: slots([[60, 64, 1], [64, 80, 2], [80, 84, 3]]) },
  { key: 'demo-3', name: '第3開発部', slots: slots([[90, 96, 1]]) },
] });
