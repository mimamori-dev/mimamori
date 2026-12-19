// 予想時間の元になる「終えた作業の実測」と、予想の当たり具合の記録。dataDir 配下の eta-history.json に保存する(file=null ならメモリだけ)。
// 保存するのは数字(分)と種類のキーだけ。依頼の本文・名前・パスは入れない
import fs from 'node:fs';
import path from 'node:path';

export const KEEP_PER_KEY = 50;
export const KEEP_ACCURACY = 200;
const MIN_OK = 0.1; // 分。これより短い・長いものは壊れた値として捨てる
const MAX_OK = 360;
const SHORT_LEN = 200;
const LONG_LEN = 1000;

// 初期値(事前分布): 種類ごとの所要秒の目安。実測が3件に満たないキーだけで使い、実測がたまれば置き換わる。
// 10000秒超は待ち時間込みの外れ値なので入れない(PRIOR_MAX_SEC)
export const PRIOR_MAX_SEC = 10000;
export const PRIOR_SEC = {
  implementer: [1074, 837, 1065, 190, 366, 381, 843, 245, 350, 620, 2115, 709, 1053, 1764, 1345],
  'ui-builder': [1520, 1115, 2538, 3715, 1817, 1345, 1773],
  'verify-operator': [7149, 5226, 5130, 3317, 1007, 812, 1200, 1110, 753, 2395],
  scout: [27, 104, 40, 59, 13],
  'privacy-checker': [80, 97, 300],
  auditor: [100, 16],
  recorder: [51, 50, 26],
  judge: [13],
};
export const PRIOR_MIN_OWN = 3; // 実測がこの件数以上なら実測を使う
/** 種類の初期値(分)。外れ値(10000秒超)と範囲外は除く。無ければ [] */
export function priorMinutes(type) {
  const l = Object.prototype.hasOwnProperty.call(PRIOR_SEC, type) ? PRIOR_SEC[type] : [];
  return l.filter((x) => Number.isFinite(x) && x <= PRIOR_MAX_SEC).map((x) => x / 60).filter(okMin);
}
/** 分位(線形補間)。p=0.5 が中央値、0.75 が75パーセンタイル */
export function quantile(a, p) {
  const b = [...a].sort((x, y) => x - y);
  if (!b.length) return null;
  const i = (b.length - 1) * p; const lo = Math.floor(i);
  return b[lo] + (b[Math.min(lo + 1, b.length - 1)] - b[lo]) * (i - lo);
}
export const priorStats = (type) => { const l = priorMinutes(type); return l.length ? { n: l.length, medianMin: quantile(l, 0.5), p75Min: quantile(l, 0.75) } : null; };

const shared = new Map(); // file -> store。フロアが複数あっても同じファイルを1つの store で扱う(上書きし合わない)

/** 依頼の長さの区分: 短(<200字)・中・長(>1000字)。長さが分からなければ null */
export function lenClassOf(len) {
  if (!Number.isFinite(len) || len < 0) return null;
  return len < SHORT_LEN ? 's' : len > LONG_LEN ? 'l' : 'm';
}

export const median = (a) => { const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

const okMin = (v) => typeof v === 'number' && Number.isFinite(v) && v >= MIN_OK && v <= MAX_OK;
const keyOk = (k) => typeof k === 'string' && k.length > 0 && k.length <= 80;

function load(file) {
  const out = { byKey: new Map(), accuracy: [], reAcc: [] };
  if (!file) return out;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
    if (j && typeof j.byKey === 'object' && j.byKey) {
      for (const [k, v] of Object.entries(j.byKey)) if (keyOk(k) && Array.isArray(v)) out.byKey.set(k, v.filter(okMin).slice(-KEEP_PER_KEY));
    }
    if (Array.isArray(j?.accuracy)) out.accuracy = j.accuracy.filter((r) => r && okMin(r.p) && okMin(r.a)).map((r) => ({ p: r.p, a: r.a, ...(r.basis === 'history' ? { basis: 'history' } : {}) })).slice(-KEEP_ACCURACY);
    if (Array.isArray(j?.reAcc)) out.reAcc = j.reAcc.filter((r) => r && Number.isInteger(r.n) && r.n >= 1 && r.n <= 999 && Number.isFinite(r.e) && r.e >= 0 && r.e <= MAX_OK).map((r) => ({ n: r.n, e: r.e })).slice(-KEEP_ACCURACY);
  } catch { /* 無い・壊れているときは空から始める */ }
  return out;
}

export function openEtaStore(file = null) {
  const key = file ? path.resolve(file) : null;
  if (key && shared.has(key)) return shared.get(key);
  const data = load(key);
  const store = {
    file: key,
    byKey: data.byKey,
    accuracy: data.accuracy,
    reAcc: data.reAcc,
    samples(k) { return this.byKey.get(k) ?? []; },
    /** 完了1件を、粗いキー・細かいキー・全体('*')に追記する。予想(predicted)があれば当たり具合も残す */
    record({ coarse, fine = null, actualMin, predictedMin = null, basis = 'default', re = null }) {
      if (!okMin(actualMin)) return;
      for (const k of [coarse, fine, '*']) {
        if (!keyOk(k)) continue;
        this.byKey.set(k, [...(this.byKey.get(k) ?? []), actualMin].slice(-KEEP_PER_KEY));
      }
      if (okMin(predictedMin)) this.accuracy = [...this.accuracy, { p: predictedMin, a: actualMin, ...(basis === 'history' ? { basis: 'history' } : {}) }].slice(-KEEP_ACCURACY);
      if (re && Number.isInteger(re.n) && re.n >= 1 && Number.isFinite(re.errMin) && re.errMin >= 0 && re.errMin <= MAX_OK) this.reAcc = [...this.reAcc, { n: Math.min(999, re.n), e: re.errMin }].slice(-KEEP_ACCURACY);
      this.save();
    },
    /** 平均の絶対誤差(分)と、予想が実際の±30%に収まった割合(0〜1)。記録が無ければ n=0 */
    accuracyStats() { return { ...accuracyOf(this.accuracy), ...reAccuracyOf(this.reAcc) }; },
    save() {
      if (!this.file) return;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ byKey: Object.fromEntries(this.byKey), accuracy: this.accuracy, reAcc: this.reAcc }), 'utf8');
        fs.renameSync(tmp, this.file);
      } catch { /* 保存できなくても表示は止めない */ }
    },
  };
  if (key) shared.set(key, store);
  return store;
}

/** 再予想の当たり具合: 再予想した作業の数(reRuns)・再予想の延べ回数(reCount)・最後の再予想と実際の終了の平均ずれ(分) */
export function reAccuracyOf(rows) {
  const r = (rows ?? []).filter((x) => x && Number.isFinite(x.e) && Number.isInteger(x.n));
  if (!r.length) return { reRuns: 0, reCount: 0, reMeanAbsErrMin: null };
  return { reRuns: r.length, reCount: r.reduce((s, x) => s + x.n, 0), reMeanAbsErrMin: Math.round(r.reduce((s, x) => s + x.e, 0) / r.length * 10) / 10 };
}

export function accuracyOf(rows) {
  const r = (rows ?? []).filter((x) => x && okMin(x.p) && okMin(x.a));
  if (!r.length) return { n: 0, meanAbsErrMin: null, within30Pct: null };
  const mae = r.reduce((s, x) => s + Math.abs(x.p - x.a), 0) / r.length;
  const hit = r.filter((x) => Math.abs(x.p - x.a) <= 0.3 * x.a).length / r.length;
  return { n: r.length, meanAbsErrMin: Math.round(mae * 10) / 10, within30Pct: Math.round(hit * 100) / 100 };
}

/** テスト用: 同じファイルを開き直したときに保存から読み直す */
export function forgetEtaStores() { shared.clear(); }
