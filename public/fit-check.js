// 文字の矩形が枠の矩形に収まっているかを測る純関数(DOM を使わない。画面の確認・テストで使う)。矩形は { x, y, w, h }
/** 枠からはみ出したピクセル数(収まっていれば全部 0)。tol は丸めの許容 */
export function overflowOf(inner, outer, tol = 0.5) {
  const f = (v) => (v > tol ? Math.round(v * 10) / 10 : 0);
  return {
    left: f(outer.x - inner.x), top: f(outer.y - inner.y),
    right: f(inner.x + inner.w - (outer.x + outer.w)), bottom: f(inner.y + inner.h - (outer.y + outer.h)),
  };
}
export const fits = (inner, outer, tol) => Object.values(overflowOf(inner, outer, tol)).every((v) => v === 0);
/** 要素のはみ出し検査の対象。{ id, text:{x,y,w,h}, box:{x,y,w,h} } の並びから、収まっていないものだけ返す */
export const findOverflows = (items, tol) => items.filter((it) => !fits(it.text, it.box, tol)).map((it) => ({ id: it.id, ...overflowOf(it.text, it.box, tol) }));
