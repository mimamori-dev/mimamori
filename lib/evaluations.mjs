// 評価(<プロジェクトのルート>/.mimamori/evaluations.jsonl)を読む部品。読むだけで、書かない。
// 1行1件。壊れた行は飛ばす。パス名・ファイルの中身はエラーにも出さない。
import fs from 'node:fs';
import path from 'node:path';

export const EVAL_MAX_BYTES = 1024 * 1024;
export const EVAL_MAX_LINES = 2000;
export const LOW_SCORE = 6;
export const BOSS_ITEMS = ['目的への貢献', '判断の質', '報告の正確さ', '利用枠の使い方'];
const SCORE_MAX = 10;
export const BASE_SCORE = 7; // 加点・減点の計算の基準点
export const ADJUST_MAX = 20; // 1件の記録に持てる加点・減点の項目数の上限

const isScore = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= SCORE_MAX;
const str = (v) => (typeof v === 'string' ? v : '');
const round = (n) => Math.round(n * 100) / 100;

// 加点・減点の項目 [{pts, why}]。pts が数でない項目は捨てる。加点は +、減点は − に直す(+1 と 1、-2 と 2 のどちらで書いても同じ)
function parseAdjust(v, sign) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v.slice(0, ADJUST_MAX)) {
    if (!x || typeof x !== 'object' || typeof x.pts !== 'number' || !Number.isFinite(x.pts) || x.pts === 0) continue;
    out.push({ pts: sign * Math.min(SCORE_MAX, Math.abs(x.pts)), why: str(x.why) });
  }
  return out;
}
export const sumPts = (list) => round((Array.isArray(list) ? list : []).reduce((a, x) => a + (Number.isFinite(x?.pts) ? x.pts : 0), 0));
// 総合点 = 基準点(7) + 加点の合計 − 減点の合計 を 0〜10 に収めた値
export const scoreFromAdjust = (bonus, penalty) => round(Math.min(SCORE_MAX, Math.max(0, BASE_SCORE + sumPts(bonus) - Math.abs(sumPts(penalty)))));

// 1行を検証して正規化。使えなければ null
export function parseEntry(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const t = Date.parse(obj.time);
  if (!Number.isFinite(t)) return null;
  if (obj.kind !== 'staff' && obj.kind !== 'boss' && obj.kind !== 'review') return null;
  if (typeof obj.target !== 'string' || !obj.target) return null;
  // review は総合点(total)だけでもよい(項目の点は任意)。staff / boss は項目が要る
  const s = obj.kind === 'review' && (obj.scores === undefined || obj.scores === null) ? {} : obj.scores;
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const keys = Object.keys(s);
  if (!keys.every((k) => isScore(s[k]))) return null;
  if (keys.length === 0 && obj.kind !== 'review') return null;
  const bonus = parseAdjust(obj.bonus, 1), penalty = parseAdjust(obj.penalty, -1);
  // total(総合点)があればそれを優先。無くて加点・減点があるときだけ、基準点から計算する
  const hasAdjust = bonus.length > 0 || penalty.length > 0;
  if (!isScore(obj.total) && !(hasAdjust && (obj.total === undefined || obj.total === null))) return null;
  const total = isScore(obj.total) ? obj.total : scoreFromAdjust(bonus, penalty);
  const out = {
    time: obj.time, t, kind: obj.kind, target: obj.target,
    scores: Object.fromEntries(keys.map((k) => [k, s[k]])), total, bonus, penalty,
    good: str(obj.good), improve: str(obj.improve), by: str(obj.by), task: str(obj.task),
  };
  if (obj.kind === 'review') { out.reason = str(obj.reason); out.round = Number.isInteger(obj.round) && obj.round >= 0 ? obj.round : 0; }
  return out;
}

// 無ければ空。大きすぎれば末尾の MAX_BYTES だけ読み、最新 MAX_LINES 行に絞る。時刻の古い順で返す
export function readEvaluations(rootDir, { maxBytes = EVAL_MAX_BYTES, maxLines = EVAL_MAX_LINES } = {}) {
  let text;
  try {
    const file = path.join(String(rootDir), '.mimamori', 'evaluations.jsonl');
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8').replace(/^\uFEFF/, ''); // 先頭の BOM(Windows の保存で付く)があると1行目が読めず捨てられる
      if (size > len) text = text.slice(text.indexOf('\n') + 1); // 途中から始まる最初の行は捨てる
    } finally { fs.closeSync(fd); }
  } catch { return []; }
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(-maxLines);
  const out = [];
  for (const line of lines) {
    try { const e = parseEntry(JSON.parse(line)); if (e) out.push(e); } catch { /* 壊れた行は飛ばす */ }
  }
  return out.sort((a, b) => a.t - b.t); // 同時刻は元の順を保つ(安定)
}

const diffOf = (cur, prev) => {
  if (!prev) return { total: null, scores: {} };
  const scores = {};
  for (const k of Object.keys(cur.scores)) if (k in prev.scores) scores[k] = round(cur.scores[k] - prev.scores[k]);
  return { total: round(cur.total - prev.total), scores };
};
const lowOf = (e) => e.total < LOW_SCORE || Object.values(e.scores).some((v) => v < LOW_SCORE);
const byTarget = (entries) => {
  const m = new Map();
  for (const e of entries) { const k = `${e.kind}\u0000${e.target}`; (m.get(k) ?? m.set(k, []).get(k)).push(e); }
  return m;
};

// 担当ごとの最新と前回(差分つき)。kind と target の組で分ける。target の順
export function latestByTarget(entries) {
  const out = [];
  for (const list of byTarget(entries).values()) {
    const latest = list[list.length - 1];
    const previous = list.length > 1 ? list[list.length - 2] : null;
    out.push({ kind: latest.kind, target: latest.target, count: list.length, latest, previous, diff: diffOf(latest, previous), low: lowOf(latest) });
  }
  return out.sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
}

// 部長の通信簿: 4項目の最新点・前回との差・6点未満の印・履歴
export function bossReport(entries) {
  const list = entries.filter((e) => e.kind === 'boss');
  if (list.length === 0) return { latest: null, previous: null, items: [], total: null, history: [] };
  const latest = list[list.length - 1];
  const previous = list.length > 1 ? list[list.length - 2] : null;
  const names = [...BOSS_ITEMS.filter((k) => k in latest.scores), ...Object.keys(latest.scores).filter((k) => !BOSS_ITEMS.includes(k))];
  const items = names.map((name) => {
    const score = latest.scores[name];
    const prev = previous && name in previous.scores ? previous.scores[name] : null;
    return { name, score, previous: prev, diff: prev === null ? null : round(score - prev), low: score < LOW_SCORE };
  });
  return {
    latest, previous, items, total: latest.total,
    totalDiff: previous ? round(latest.total - previous.total) : null, totalLow: latest.total < LOW_SCORE,
    history: list.map(historyRow),
  };
}

const historyRow = (e) => ({ time: e.time, task: e.task, scores: e.scores, total: e.total, good: e.good, improve: e.improve, bonus: e.bonus ?? [], penalty: e.penalty ?? [] });

// 1人(または部長)の履歴(古い順)と total の列
export function historyOf(entries, target) {
  const rows = entries.filter((e) => e.target === target).map(historyRow);
  return { target, rows, totals: rows.map((r) => r.total) };
}

// 項目名は短い語だけ通す(パス・長文が紛れても出さない)
const safeKey = (k, i) => (k.length <= 20 && !/[\\/:@<>]/.test(k) ? k : `項目${i + 1}`);

// 撮影モード・スマホ用。点数・差・low・時刻だけ。good/improve/task/by/target は入れない。
// 席との結びつけは index。名前は opts.labelOf(target, index) が返す値を ref に入れる(未指定なら ref なし)
export function toPublicView(summary, { labelOf = null } = {}) {
  const list = Array.isArray(summary) ? summary : [];
  return list.map((s, index) => {
    const keys = Object.keys(s.latest.scores);
    const scores = {}; const diff = {};
    keys.forEach((k, i) => {
      const name = safeKey(k, i);
      scores[name] = s.latest.scores[k];
      if (s.diff?.scores && k in s.diff.scores) diff[name] = s.diff.scores[k];
    });
    const row = { index, kind: s.kind, time: s.latest.time, scores, total: s.latest.total, diff: { total: s.diff?.total ?? null, scores: diff }, low: !!s.low };
    if (typeof labelOf === 'function') { const ref = labelOf(s.target, index); if (typeof ref === 'string') row.ref = ref; }
    return row;
  });
}

// ---- 動画などの採点(kind: 'review')。5人の視聴・確認役の点を、周ごとにまとめる ----
// 担当名(by)は公開側へ出さない。役職名の固定ラベルに置き換えて使う
export const REVIEWER_LABELS = {
  'video-scriptwriter': '脚本家・構成作家', 'video-youtuber': 'YouTuber',
  'video-viewer-a': '視聴者A', 'video-viewer-b': '視聴者B', 'video-viewer-c': '視聴者C',
};
export const REVIEWER_OTHER = '採点者';
export const reviewerLabel = (by) => (typeof by === 'string' && Object.hasOwn(REVIEWER_LABELS, by) ? REVIEWER_LABELS[by] : REVIEWER_OTHER);
const mean = (xs) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

// target の採点だけを取り出し、{ latestRound, byReviewer, average, averageDiff, rounds } にする。無ければ null
// byReviewer: 採点者ごとの最新(diff は同じ採点者の1つ前との差)。average: その最新点の平均
// rounds: 周ごと(同じ周に同じ採点者が複数回あれば最後の1件)の平均と1人ずつの点。周の昇順
export function reviewSummary(entries, target) {
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e.kind === 'review' && (target === undefined || target === null || e.target === target));
  if (list.length === 0) return null;
  const byWho = new Map();
  for (const e of list) (byWho.get(e.by) ?? byWho.set(e.by, []).get(e.by)).push(e);
  const byReviewer = [...byWho.entries()].map(([by, es]) => {
    const sorted = [...es].sort((a, b) => a.round - b.round || a.t - b.t);
    const cur = sorted[sorted.length - 1]; const prev = sorted.length > 1 ? sorted[sorted.length - 2] : null;
    return { by, total: cur.total, diff: prev ? round(cur.total - prev.total) : null, round: cur.round, time: cur.time, scores: cur.scores, good: cur.good, improve: cur.improve, reason: cur.reason, task: cur.task };
  }).sort((a, b) => Object.keys(REVIEWER_LABELS).indexOf(a.by) - Object.keys(REVIEWER_LABELS).indexOf(b.by) || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
  const roundMap = new Map();
  for (const e of [...list].sort((a, b) => a.t - b.t)) {
    const m = roundMap.get(e.round) ?? roundMap.set(e.round, new Map()).get(e.round);
    m.set(e.by, e.total);
  }
  const rounds = [...roundMap.entries()].sort((a, b) => a[0] - b[0]).map(([r, m]) => {
    const rows = [...m.entries()].map(([by, total]) => ({ by, total }));
    return { round: r, average: mean(rows.map((x) => x.total)), byReviewer: rows };
  });
  const average = mean(byReviewer.map((x) => x.total));
  const prevRound = rounds.length > 1 ? rounds[rounds.length - 2] : null;
  const latestRound = rounds[rounds.length - 1];
  return { target, latestRound: latestRound.round, byReviewer, average, averageDiff: prevRound ? round(latestRound.average - prevRound.average) : null, rounds };
}

// 採点の対象名の一覧(新しく採点された順)
export function reviewTargets(entries) {
  // 同時刻(まとめて登録した行)は周(round)の大きい順、それも同じなら後に書かれた行を新しいとみなす
  const last = new Map();
  let seq = 0;
  for (const e of Array.isArray(entries) ? entries : []) {
    if (!e || e.kind !== 'review') continue;
    seq += 1;
    const p = last.get(e.target) ?? { t: 0, r: 0, seq: 0 };
    last.set(e.target, { t: Math.max(p.t, e.t), r: Math.max(p.r, e.round ?? 0), seq });
  }
  return [...last.entries()].sort((a, b) => b[1].t - a[1].t || b[1].r - a[1].r || b[1].seq - a[1].seq).map(([t]) => t);
}

// 成果物(deliverables)と採点の対象名を結ぶ。ファイル名(拡張子なし)か note が、対象名と一致(なければ部分一致)するもののうち最新の1件の id。無ければ null
const norm = (v) => String(v ?? '').toLowerCase().replace(/\.[a-z0-9]{1,5}$/, '').replace(/[\s_\-・()（）「」]/g, '');
export function matchDeliverable(deliverables, target) {
  const t = norm(target);
  if (!t || !Array.isArray(deliverables)) return null;
  const cands = deliverables.filter((d) => d && typeof d.id === 'string').map((d) => ({ d, names: [norm(d.fileName), norm(d.note)].filter(Boolean) }));
  const newest = (xs) => (xs.length ? xs.reduce((a, b) => ((b.d.createdAt ?? 0) >= (a.d.createdAt ?? 0) ? b : a)).d.id : null);
  const exact = cands.filter((c) => c.names.includes(t));
  if (exact.length) return newest(exact);
  if (t.length < 3) return null;
  return newest(cands.filter((c) => c.names.some((n) => n.length >= 3 && (n.includes(t) || t.includes(n)))));
}
