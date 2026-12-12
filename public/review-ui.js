// 動画の採点のバッジ列(成果物のカードと「採点」欄が共有する部品)。押すと詳細(exchange.js の詳細パネル)が開く。
// 数字を必ず出し、6点未満は色だけでなく ⚠ も付ける。文は入れない(点数・周・固定の役職名だけ)。
import { roleShort, fmtScore, fmtDiff, diffKind } from './exchange-view.js';

export function reviewBadges(document, rv, { title = '', onOpen = () => {} } = {}) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `rv-row${rv.low ? ' low' : ''}`;
  b.setAttribute('aria-label', `採点の詳細を見る(${rv.reviewers.length}人の平均 ${fmtScore(rv.average)}点)`);
  const head = document.createElement('span'); head.className = 'rv-head';
  if (title) { const t = document.createElement('span'); t.className = 'rv-title'; t.textContent = title; head.append(t); }
  const av = document.createElement('span'); av.className = 'rv-avg';
  const n = document.createElement('b'); n.textContent = fmtScore(rv.average);
  const lab = document.createElement('small'); const nRev = rv.reviewers.length;
  lab.textContent = `平均点(${nRev}人${rv.latestRound !== null ? `・第${rv.latestRound}周` : ''}・10点満点)`;
  const d = document.createElement('span'); d.className = `xc-d ${diffKind(rv.averageDiff)}`; d.textContent = fmtDiff(rv.averageDiff);
  av.append(lab, n, d);
  if (rv.low) { const m = document.createElement('span'); m.className = 'xc-m'; m.textContent = '⚠'; av.append(m); }
  head.append(av);
  const list = document.createElement('span'); list.className = 'rv-list';
  for (const x of rv.reviewers) {
    const c = document.createElement('span'); c.className = `rv-b${x.low ? ' low' : ''}`;
    const r = document.createElement('i'); r.textContent = roleShort(x.role);
    const v = document.createElement('b'); v.textContent = `${fmtScore(x.total)}${x.low ? '⚠' : ''}`;
    c.append(r, v);
    list.append(c);
  }
  const more = document.createElement('small'); more.className = 'rv-more'; more.textContent = '押すと1人ずつの点と周ごとの動き';
  b.append(head, list, more);
  b.addEventListener('click', (e) => { e.stopPropagation(); onOpen(rv); });
  return b;
}
