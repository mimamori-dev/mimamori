// ビル全体の許可リスト。内部の集計(lib/building.mjs の summarize など)から、型どおりのオブジェクトを新しく組み立てる(コピーはしない)。
// 送ってよいのは、フロア名・社名(設定値)、社員数、状態、件数、トークン量、金額の目安、利用枠、ツールの種類ごとの回数だけ。
// フォルダ名は、自分用の表示(own)のときだけ FloorTile に足す。ファイル名・パス・文章・セッションIDは、どの項目にも入れない。

import { FLOOR_STATUSES, FLOOR_ALERTS, SLOTS_PER_DAY, TOOL_NAMES } from './building-contract.mjs';

const int = (v) => (Number.isInteger(v) && v >= 0 ? v : Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v, max) => (typeof v === 'string' ? [...v].slice(0, max).join('') : '');
const KEY_RE = /^(?:fl-[0-9a-f]{10}|demo-[1-8])$/;
const key = (v) => (typeof v === 'string' && KEY_RE.test(v) ? v : null);
const win = (w) => (w && typeof w === 'object' ? { pct: numOrNull(w.pct), resetsAt: numOrNull(w.resetsAt) } : null);

const COLORS = ['mint', 'sky', 'peach', 'lemon', 'lavender', 'sakura', 'melon', 'mikan'];
export const NAME_MAX = 20;
export const COMPANY_MAX = 30;

export function publicTile(f, { own = false, phone = false } = {}) {
  const t = {
    key: key(f?.key) ?? 'demo-1',
    // 自分用の表示だけ、フォルダ名由来の名前(ownName)を使う。標準の表示・遠隔は付けた名前か架空名
    name: str(own && typeof f?.ownName === 'string' && f.ownName ? f.ownName : phone && typeof f?.phoneName === 'string' && f.phoneName ? f.phoneName : f?.name, 40),
    staff: int(f?.staff),
    status: FLOOR_STATUSES.includes(f?.status) ? f.status : 'idle',
    alert: FLOOR_ALERTS.includes(f?.alert) ? f.alert : null,
    alertCount: int(f?.alertCount),
    idleSec: int(f?.idleSec),
  };
  if (f?.pc === 'run' || f?.pc === 'stale') t.pc = f.pc; // PC作業中の窓の印(固定の2語だけ。題・担当は含めない)
  if (typeof f?.color === 'string' && COLORS.includes(f.color)) t.color = f.color; // 固定の id だけ(遠隔・標準の表示にも出してよい)
  if (own && typeof f?.folderName === 'string' && f.folderName) t.folderName = str(f.folderName, 120);
  return t;
}

export function publicBuilding(b, { own = false, phone = false } = {}) {
  const q = b?.quota && typeof b.quota === 'object' ? { fiveHour: win(b.quota.fiveHour), sevenDay: win(b.quota.sevenDay) } : null;
  // 並び順は登録順のまま変えない(状態で入れ替えると、クリックした瞬間に別のフロアが来て違うフロアに入ってしまう)
  const floors = (Array.isArray(b?.floors) ? b.floors : []).filter((f) => key(f?.key));
  return {
    v: 1,
    ts: int(b?.ts),
    company: str(b?.company, 40),
    bar: {
      tokensTotal: int(b?.tokensTotal), tokensIn: int(b?.tokensIn), tokensOut: int(b?.tokensOut),
      // 金額は自分用の表示だけ。撮影モード・スマホは使用率のみ(QT-05)
      usd: own ? numOrNull(b?.usd) : null, jpy: own ? numOrNull(b?.jpy) : null,
      quota: q,
      activeFloors: int(b?.activeFloors), floorCount: int(b?.floorCount), waitingCount: int(b?.waitingCount), staffTotal: int(b?.staffTotal),
    },
    floors: floors.map((f) => publicTile(f, { own, phone })),
  };
}

// d: { date, company, activeFloors, staffPeak, toolRuns, tools, mvp } と、合計トークン(tokensTotal)
export function publicDaily(d, { company = '', staffTotal = 0, tokensTotal = 0 } = {}) {
  const tools = Object.fromEntries(TOOL_NAMES.map((k) => [k, int(d?.tools?.[k])]));
  const m = d?.mvp;
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(d?.date ?? '') ? d.date : '1970-01-01',
    company: str(company, 40),
    activeFloors: int(d?.activeFloors),
    staffTotal: int(Math.max(int(staffTotal), int(d?.staffPeak))),
    toolRuns: int(d?.toolRuns),
    tools,
    mvp: m && key(m.key) ? { key: m.key, name: str(m.name, 40), toolRuns: int(m.toolRuns) } : null,
    tokensTotal: int(tokensTotal),
  };
}

export function publicTimeline(t) {
  return {
    date: /^\d{4}-\d{2}-\d{2}$/.test(t?.date ?? '') ? t.date : '1970-01-01',
    slotMin: 10,
    floors: (Array.isArray(t?.floors) ? t.floors : []).filter((f) => key(f?.key)).map((f) => ({
      key: f.key,
      name: str(f.name, 40),
      slots: Array.from({ length: SLOTS_PER_DAY }, (_, i) => { const v = Array.isArray(f.slots) ? f.slots[i] : 0; return Number.isInteger(v) && v >= 0 && v <= 3 ? v : 0; }),
    })),
  };
}

// 撮影モード(標準の表示。遠隔は含まない)用。許可リスト版のビル・日報・タイムラプスから、設定した社名・フロア名を取り除く。
// fictionName(key): フロアの架空名(第N開発部)。company: 架空の社名。送る前にサーバー側で行う(画面側の差し替えに頼らない)
export function shootMaskBuilding(v, { company, fictionName }) {
  return { ...v, company, floors: v.floors.map((f) => ({ ...f, name: str(fictionName(f.key), 40) })) };
}
export function shootMaskDaily(v, { company, fictionName }) {
  return { ...v, company, mvp: v.mvp ? { ...v.mvp, name: str(fictionName(v.mvp.key), 40) } : null };
}
export function shootMaskTimeline(v, { fictionName }) {
  return { ...v, floors: v.floors.map((f) => ({ ...f, name: str(fictionName(f.key), 40) })) };
}
