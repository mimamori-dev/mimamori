// ビル(複数フロア)の画面とサーバーの間の約束(データの型)。画面の担当は tests/fixtures/building-*.json だけを見て作る。
// 値は、標準の表示でブラウザへ送ってよい許可リストの項目だけ。フロア名・社名は設定値(初期値は架空)で、フォルダ名・パス・ファイル名・文章は入らない。
//
// BuildingSummary (GET /building と SSE の event 'building'。最大1回/秒)
//   { v:1, ts, company, bar:{ tokensTotal, tokensIn, tokensOut, usd|null, jpy|null,
//       quota:{ fiveHour:{pct,resetsAt}|null, sevenDay:{pct,resetsAt}|null }|null, activeFloors, floorCount, waitingCount, staffTotal }, floors:FloorTile[] }
// FloorTile  { key:'fl-<10桁16進>'|'demo-1..8', name, staff, status:'working'|'waiting'|'error'|'idle', alert:null|'waiting'|'approval'|'error', alertCount, idleSec, pc?:'run'|'stale' }
//            自分用の表示(ローカルかつ #view-own)のときだけ folderName?:string が付く
// BuildingDaily (GET /building/share-snapshot) { date:'YYYY-MM-DD', company, activeFloors, staffTotal, toolRuns, tools:{read,write,run,search}, mvp:{key,name,toolRuns}|null, tokensTotal }
// Timeline (GET /building/timeline) { date, slotMin:10, floors:[{ key, name, slots:int[144](各 0〜3) }] }

export const FLOOR_STATUSES = ['working', 'waiting', 'error', 'idle'];
export const FLOOR_ALERTS = ['waiting', 'approval', 'error'];
export const SLOTS_PER_DAY = 144;
export const FLOOR_KEY_RE = /^(?:fl-[0-9a-f]{10}|demo-[1-8])$/;
export const TOOL_NAMES = ['read', 'write', 'run', 'search'];

// 設定欄(社名・フロア名)に必ず添える注意書き。サーバーの設定 API の hint と画面の入力欄で同じ文を使う
export const COMPANY_NOTICE = 'スクショやシェア画像に表示されます。実在の会社名は入れないでください';
export const FLOOR_NAME_NOTICE = 'スクショやシェア画像に表示されます。実在の名前は入れないでください';
// 画面の入力欄で先に確かめる形: 1〜20文字、前後の空白なし、制御文字と / \ : なし(パスの切れ端を入れにくくするため)。
// サーバーはさらに、フォルダ名・プロジェクト名・ユーザー名に当たる値を断る
export const SETTING_NAME_MAX = 20;
// eslint-disable-next-line no-control-regex
const BAD_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f/\\:]/;
export function settingNameShapeOk(v) {
  return typeof v === 'string' && v.trim() === v && [...v].length >= 1 && [...v].length <= SETTING_NAME_MAX && !BAD_NAME_CHARS.test(v);
}

const isInt = (v) => Number.isInteger(v) && v >= 0;
const isNumOrNull = (v) => v === null || (typeof v === 'number' && Number.isFinite(v));
const isStr = (v, max = 60) => typeof v === 'string' && [...v].length <= max;
const exact = (o, keys, errs, at) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) { errs.push(`${at}: オブジェクトではありません`); return false; }
  for (const k of Object.keys(o)) if (!keys.includes(k)) errs.push(`${at}: 想定外の項目 ${k}`);
  for (const k of keys) if (!(k in o)) errs.push(`${at}: 項目 ${k} がありません`);
  return true;
};
const win = (w, errs, at) => {
  if (w === null) return;
  if (exact(w, ['pct', 'resetsAt'], errs, at)) {
    if (!isNumOrNull(w.pct)) errs.push(`${at}.pct`);
    if (!isNumOrNull(w.resetsAt)) errs.push(`${at}.resetsAt`);
  }
};

// 戻り値: 問題の一覧(空なら合格)
export function checkFloorTile(t, { own = false } = {}, at = 'tile') {
  const errs = [];
  const keys = ['key', 'name', 'staff', 'status', 'alert', 'alertCount', 'idleSec', ...(t && 'color' in t ? ['color'] : []), ...(t && 'pc' in t ? ['pc'] : []), ...(own && t && 'folderName' in t ? ['folderName'] : [])];
  if (!exact(t, keys, errs, at)) return errs;
  if (!FLOOR_KEY_RE.test(t.key)) errs.push(`${at}.key`);
  if (!isStr(t.name, 40) || t.name === '') errs.push(`${at}.name`);
  if (!isInt(t.staff)) errs.push(`${at}.staff`);
  if (!FLOOR_STATUSES.includes(t.status)) errs.push(`${at}.status`);
  if (!(t.alert === null || FLOOR_ALERTS.includes(t.alert))) errs.push(`${at}.alert`);
  if (!isInt(t.alertCount)) errs.push(`${at}.alertCount`);
  if (!isInt(t.idleSec)) errs.push(`${at}.idleSec`);
  if ('color' in t && !['mint', 'sky', 'peach', 'lemon', 'lavender', 'sakura', 'melon', 'mikan'].includes(t.color)) errs.push(`${at}.color`);
  if ('pc' in t && !['run', 'stale'].includes(t.pc)) errs.push(`${at}.pc`);
  if ('folderName' in t && !(own && isStr(t.folderName, 120))) errs.push(`${at}.folderName`);
  return errs;
}

export function checkBuildingSummary(s, { own = false } = {}) {
  const errs = [];
  if (!exact(s, ['v', 'ts', 'company', 'bar', 'floors'], errs, 'summary')) return errs;
  if (s.v !== 1) errs.push('summary.v');
  if (!Number.isFinite(s.ts)) errs.push('summary.ts');
  if (!isStr(s.company, 40)) errs.push('summary.company');
  const bar = s.bar;
  if (exact(bar, ['tokensTotal', 'tokensIn', 'tokensOut', 'usd', 'jpy', 'quota', 'activeFloors', 'floorCount', 'waitingCount', 'staffTotal'], errs, 'bar')) {
    for (const k of ['tokensTotal', 'tokensIn', 'tokensOut', 'activeFloors', 'floorCount', 'waitingCount', 'staffTotal']) if (!isInt(bar[k])) errs.push(`bar.${k}`);
    for (const k of ['usd', 'jpy']) if (!isNumOrNull(bar[k])) errs.push(`bar.${k}`);
    if (bar.quota !== null && exact(bar.quota, ['fiveHour', 'sevenDay'], errs, 'bar.quota')) { win(bar.quota.fiveHour, errs, 'bar.quota.fiveHour'); win(bar.quota.sevenDay, errs, 'bar.quota.sevenDay'); }
  }
  if (!Array.isArray(s.floors)) errs.push('summary.floors'); else s.floors.forEach((t, i) => errs.push(...checkFloorTile(t, { own }, `floors[${i}]`)));
  return errs;
}

export function checkBuildingDaily(d) {
  const errs = [];
  if (!exact(d, ['date', 'company', 'activeFloors', 'staffTotal', 'toolRuns', 'tools', 'mvp', 'tokensTotal'], errs, 'daily')) return errs;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) errs.push('daily.date');
  if (!isStr(d.company, 40)) errs.push('daily.company');
  for (const k of ['activeFloors', 'staffTotal', 'toolRuns', 'tokensTotal']) if (!isInt(d[k])) errs.push(`daily.${k}`);
  if (exact(d.tools, TOOL_NAMES, errs, 'daily.tools')) for (const k of TOOL_NAMES) if (!isInt(d.tools[k])) errs.push(`daily.tools.${k}`);
  if (d.mvp !== null && exact(d.mvp, ['key', 'name', 'toolRuns'], errs, 'daily.mvp')) {
    if (!FLOOR_KEY_RE.test(d.mvp.key)) errs.push('daily.mvp.key');
    if (!isStr(d.mvp.name, 40)) errs.push('daily.mvp.name');
    if (!isInt(d.mvp.toolRuns)) errs.push('daily.mvp.toolRuns');
  }
  return errs;
}

export function checkTimeline(t) {
  const errs = [];
  if (!exact(t, ['date', 'slotMin', 'floors'], errs, 'timeline')) return errs;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t.date)) errs.push('timeline.date');
  if (t.slotMin !== 10) errs.push('timeline.slotMin');
  if (!Array.isArray(t.floors)) { errs.push('timeline.floors'); return errs; }
  t.floors.forEach((f, i) => {
    if (!exact(f, ['key', 'name', 'slots'], errs, `floors[${i}]`)) return;
    if (!FLOOR_KEY_RE.test(f.key)) errs.push(`floors[${i}].key`);
    if (!isStr(f.name, 40)) errs.push(`floors[${i}].name`);
    if (!Array.isArray(f.slots) || f.slots.length !== SLOTS_PER_DAY || f.slots.some((v) => !Number.isInteger(v) || v < 0 || v > 3)) errs.push(`floors[${i}].slots`);
  });
  return errs;
}
