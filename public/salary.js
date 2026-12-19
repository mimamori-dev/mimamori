// 「今月の給与(架空)」: 評価の平均点(10点満点)から出す遊びの数字。実在の金額に見えないよう、通貨の記号や「円」は使わない
export const BASE_PAY = 300000; // 架空の基本給(ポイント)
export const SALARY_NOTE = '架空・実際の支払いではありません';

// 平均点(0〜10)→ 架空ポイント(整数)。数でない・範囲外は null(0〜10 の外は出さない)
export function salaryPoints(avg) {
  if (typeof avg !== 'number' || !Number.isFinite(avg) || avg < 0 || avg > 10) return null;
  return Math.round(BASE_PAY * avg / 10);
}

const comma = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

// 画面に出す2行(1行目: 金額 / 2行目: 但し書き。狭い欄で折り返して詰まらないよう分ける)。点数が使えなければ null
export function salaryLines(avg) {
  const p = salaryPoints(avg);
  return p === null ? null : [`今月の給与(架空) 架空 ${comma(p)}ポイント`, `(${SALARY_NOTE})`];
}
// 1行にまとめた文(テスト・文字だけの出力用)
export function salaryLine(avg) {
  const l = salaryLines(avg);
  return l === null ? null : l.join('');
}
