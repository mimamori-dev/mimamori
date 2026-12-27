// やりとり履歴・評価の「表示用の形」を作る部品(DOM を使わない。import なし。テストはこの形を直接確かめる)。
// 自分用の表示(Cookie mimamori_view=own)のときだけ、要約文・良かった点・直す点・作業名を出す。
// 標準・撮影・スマホは、向き・時刻・点数・固定文だけ(サーバーの許可リストと同じ約束を、画面でも守る)。

export const FIXED_TEXT = { to: '依頼を送りました', back: '報告が届きました' };
export const LOW_LINE = 6; // 6点未満は「低い」
const BUBBLE_MAX = 40;

export const isOwnView = (cookie) => String(cookie ?? '').split(';').some((c) => c.trim() === 'mimamori_view=own');

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ms = (v) => { if (num(v) !== null) return v; const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

/** 点の表示。整数はそのまま、小数は1桁 */
export const fmtScore = (v) => { const n = num(v); return n === null ? '–' : Number.isInteger(n) ? String(n) : n.toFixed(1); };
/** 前回との差。色だけに頼らず、記号(▲▼)と符号で示す */
export function fmtDiff(d) {
  const n = num(d);
  if (n === null) return '';
  if (Math.abs(n) < 0.05) return '±0';
  return `${n > 0 ? '▲+' : '▼-'}${fmtScore(Math.abs(Math.round(n * 10) / 10))}`;
}
export const diffKind = (d) => { const n = num(d); return n === null || Math.abs(n) < 0.05 ? 'same' : n > 0 ? 'up' : 'down'; };

/** やりとりの1件を、画面に出す文にする。自分用だけ要約文、それ以外は向きで決まる固定文 */
export function exchangeText(h, own) {
  const dir = h?.dir === 'back' ? 'back' : 'to';
  if (own) { const t = clip(h?.text, BUBBLE_MAX); if (t) return t; }
  return FIXED_TEXT[dir];
}

/** 履歴の行(新しい順)。from/to は席の呼び名(呼び出し側が伏せ字を通して渡す) */
export function historyRows(history, { own = false, nick = '担当', boss = '部長' } = {}) {
  if (!Array.isArray(history)) return [];
  return history.filter((h) => h && typeof h === 'object').map((h) => {
    const dir = h.dir === 'back' ? 'back' : 'to';
    return { t: num(h.t), dir, who: dir === 'to' ? `${boss} → ${nick}` : `${nick} → ${boss}`, text: exchangeText(h, own), ...(own && typeof h.body === 'string' && h.body ? { body: h.body.slice(0, 600) } : {}) };
  }).reverse();
}

/** 吹き出しにする新しい履歴: baseline より新しく、max 秒以内のもの。席ごとに最新の1件。baseline は呼び出し側が持つ */
export function freshExchange(history, baseline, now, maxAgeMs = 15000) {
  if (!Array.isArray(history)) return null;
  let hit = null;
  for (const h of history) {
    const t = num(h?.t);
    if (t === null || t <= baseline || now - t > maxAgeMs) continue;
    hit = h;
  }
  return hit;
}
export const lastExchangeT = (history) => (Array.isArray(history) ? history.reduce((m, h) => Math.max(m, num(h?.t) ?? 0), 0) : 0);

/** 吹き出しの文。「相手の名前へ」を先に付ける。要約は自分用だけ */
export function bubbleText(h, { own = false, other = '' } = {}) {
  const dir = h?.dir === 'back' ? 'back' : 'to';
  const body = exchangeText(h, own);
  const head = other ? (dir === 'to' ? `${other}へ` : `${other}へ報告`) : '';
  return head ? `${head}: ${body}` : body;
}

// ---- 評価 ----
const isOwnShape = (ev) => !!ev && (Array.isArray(ev.staff) && ev.staff.some((s) => s && s.latest) || !!ev.bossReport);

/** 席の最新の点数。自分用の形と撮影・スマホの形のどちらでも、同じ形にそろえる。無ければ null(エラーにしない) */
export function staffScore(ev, seat) {
  if (!ev || typeof ev !== 'object' || !Array.isArray(ev.staff) || !seat) return null;
  const s = ev.staff.find((x) => x && x.seat === seat);
  if (!s) return null;
  if (s.latest) {
    const total = num(s.latest.total);
    if (total === null) return null;
    const diff = num(s.diff?.total);
    return {
      total, diff, low: s.low === true || total < LOW_LINE, prevTotal: num(s.previous?.total), count: num(s.count),
      items: Object.entries(s.latest.scores ?? {}).map(([label, score]) => ({ label, score: num(score), diff: num(s.diff?.scores?.[label]), low: num(score) !== null && score < LOW_LINE })),
      bonus: adjustModel(s.latest.bonus), penalty: adjustModel(s.latest.penalty), time: ms(s.latest.time), good: s.latest.good ?? '', improve: s.latest.improve ?? '', task: s.latest.task ?? '', own: true, auto: s.auto === true,
    };
  }
  const total = num(s.total);
  if (total === null) return null;
  const diff = num(s.diffTotal);
  return {
    total, diff, low: s.low === true || total < LOW_LINE, prevTotal: diff === null ? null : Math.round((total - diff) * 10) / 10, count: null,
    items: (Array.isArray(s.items) ? s.items : []).map((it) => ({ label: String(it?.label ?? ''), score: num(it?.score), diff: num(it?.diff), low: num(it?.score) !== null && it.score < LOW_LINE })),
    bonus: adjustModel(s.bonus), penalty: adjustModel(s.penalty), time: num(s.t), own: false, auto: s.auto === true,
  };
}

/** 加点・減点の表示用の形 { count, pts, items }。自分用は理由つきの items(why)、公開側は件数と点の合計だけ(items は空) */
export function adjustModel(v) {
  if (Array.isArray(v)) {
    const items = v.filter((x) => x && num(x.pts) !== null).slice(0, 20).map((x) => ({ pts: num(x.pts), why: typeof x.why === 'string' ? x.why : '' }));
    return { count: items.length, pts: Math.round(items.reduce((a, x) => a + x.pts, 0) * 100) / 100, items };
  }
  if (v && typeof v === 'object' && num(v.count) !== null) return { count: num(v.count), pts: num(v.pts) ?? 0, items: [] };
  return { count: 0, pts: 0, items: [] };
}

/** 部長の通信簿。評価が無い(null)なら null = 欄を出さない */
export function bossCard(ev) {
  if (!ev || typeof ev !== 'object') return null;
  if (isOwnShape(ev) && ev.bossReport && ev.bossReport.latest) {
    const b = ev.bossReport;
    const total = num(b.total ?? b.latest.total);
    if (total === null) return null;
    return {
      total, totalDiff: num(b.totalDiff), low: b.totalLow === true || total < LOW_LINE, own: true, auto: b.auto === true, bonus: adjustModel(b.latest.bonus), penalty: adjustModel(b.latest.penalty),
      items: (b.items ?? []).map((it) => ({ label: String(it.name ?? ''), score: num(it.score), previous: num(it.previous), diff: num(it.diff), low: it.low === true || (num(it.score) !== null && it.score < LOW_LINE) })),
      history: (b.history ?? []).map((h) => ({ t: ms(h.time), total: num(h.total), task: h.task ?? '', good: h.good ?? '', improve: h.improve ?? '' })).filter((h) => h.total !== null),
    };
  }
  const b = ev.boss;
  if (!b || typeof b !== 'object') return null;
  const total = num(b.total);
  if (total === null) return null;
  return {
    total, totalDiff: num(b.totalDiff), low: b.totalLow === true || total < LOW_LINE, own: false, auto: b.auto === true, bonus: adjustModel(b.bonus), penalty: adjustModel(b.penalty),
    items: (b.items ?? []).map((it) => ({ label: String(it?.label ?? ''), score: num(it?.score), previous: num(it?.previous), diff: num(it?.diff), low: it?.low === true || (num(it?.score) !== null && it.score < LOW_LINE) })),
    history: (b.history ?? []).map((h) => ({ t: num(h?.t), total: num(h?.total), task: '', good: '', improve: '' })).filter((h) => h.total !== null),
  };
}

/** 点数の動きの小さな棒グラフの形(0〜10 を高さに)。points は [{ total, low? }] 古い順 */
export function barModel(points, { w = 200, h = 44, max = 12 } = {}) {
  const ps = (Array.isArray(points) ? points : []).filter((p) => num(p?.total) !== null).slice(-max);
  if (!ps.length) return { bars: [], line: null };
  const gap = 3;
  const bw = Math.max(4, Math.min(22, Math.floor((w - gap * (ps.length - 1)) / ps.length)));
  const x0 = Math.round((w - (bw * ps.length + gap * (ps.length - 1))) / 2);
  const bars = ps.map((p, i) => {
    const bh = Math.max(2, Math.round((Math.max(0, Math.min(10, p.total)) / 10) * h));
    return { x: x0 + i * (bw + gap), y: h - bh, w: bw, h: bh, total: p.total, low: p.total < LOW_LINE };
  });
  return { bars, line: Math.round(h - (LOW_LINE / 10) * h) };
}

/** 待ち受けの状態の文(指示の入力欄) */
export function listenText(info) {
  if (!info || typeof info !== 'object') return '';
  if (info.listening) return '部長は待ち受け中';
  return Number(info.pending) > 0 ? `部長が戻ったら渡します(${Number(info.pending)}件待ち)` : '受け付けています(待ち受け再開で渡します)';
}

// ---- 動画の採点(review)。5人(脚本家・構成作家 / YouTuber / 視聴者A〜C)の最新点と平均、周ごとの動き ----
/** 短い呼び名(バッジ用)。固定ラベルだけ短くし、ほかはそのまま */
export const roleShort = (role) => String(role ?? '採点者').replace('脚本家・構成作家', '脚本家').replace('視聴者', '視聴');

/**
 * snapshot.evaluations.reviews を、自分用・撮影・スマホで同じ形にそろえる。無ければ []。
 * 文(reason・good・improve・task・target・by)は自分用の形にしか無い。標準の形には持たせない。
 */
export function reviewList(ev) {
  const rs = ev && typeof ev === 'object' && Array.isArray(ev.reviews) ? ev.reviews : [];
  return rs.filter((r) => r && typeof r === 'object').map((r, i) => {
    const own = Array.isArray(r.byReviewer);
    const src = own ? r.byReviewer : Array.isArray(r.reviewers) ? r.reviewers : [];
    const reviewers = src.filter((x) => x && typeof x === 'object').map((x) => ({
      role: String(x.role ?? '採点者'), total: num(x.total), diff: num(x.diff), round: num(x.round), t: ms(own ? x.time : x.t),
      low: num(x.total) !== null && x.total < LOW_LINE,
      items: own ? Object.entries(x.scores ?? {}).map(([label, score]) => ({ label, score: num(score) })) : (Array.isArray(x.items) ? x.items.map((it) => ({ label: String(it?.label ?? ''), score: num(it?.score) })) : []),
      ...(own ? { reason: x.reason ?? '', good: x.good ?? '', improve: x.improve ?? '' } : {}),
    })).filter((x) => x.total !== null);
    const rounds = (Array.isArray(r.rounds) ? r.rounds : []).map((rd) => ({
      round: num(rd?.round), average: num(rd?.average),
      reviewers: (Array.isArray(own ? rd?.byReviewer : rd?.reviewers) ? (own ? rd.byReviewer : rd.reviewers) : []).map((x) => ({ role: String(x?.role ?? '採点者'), total: num(x?.total) })),
    })).filter((rd) => rd.average !== null);
    const average = num(r.average);
    return {
      i, own, id: typeof r.deliverableId === 'string' || typeof r.deliverableId === 'number' ? r.deliverableId : null,
      title: own ? String(r.target ?? '') : '', average, averageDiff: num(r.averageDiff), latestRound: num(r.latestRound),
      low: average !== null && average < LOW_LINE, reviewers, rounds,
    };
  }).filter((r) => r.average !== null || r.reviewers.length);
}

/** 成果物の id に結べる採点 / 結べない採点(成果物の欄の下に「採点」として出す) */
export function splitReviews(list, deliverables) {
  const ids = new Set((Array.isArray(deliverables) ? deliverables : []).map((d) => d?.id).filter((x) => x !== undefined && x !== null));
  const byId = new Map(); const loose = [];
  for (const r of list) { if (r.id !== null && ids.has(r.id) && !byId.has(r.id)) byId.set(r.id, r); else loose.push(r); }
  return { byId, loose };
}

/** 周ごとに1人ずつの点の並び: [{ role, totals:[{round,total}] }](役の出る順) */
export function roundSeries(rv) {
  const roles = [];
  for (const rd of rv?.rounds ?? []) for (const x of rd.reviewers) if (!roles.includes(x.role)) roles.push(x.role);
  return roles.map((role) => ({ role, totals: rv.rounds.map((rd) => ({ round: rd.round, total: rd.reviewers.find((x) => x.role === role)?.total ?? null })).filter((p) => p.total !== null) }));
}
