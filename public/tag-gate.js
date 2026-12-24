// 名札の重なり検査(checkTagOverhead・layoutTags)を「見た目が変わったときだけ」やり直すための門。DOM 計測(getBoundingClientRect)を呼ばずに、
// 「前回と同じなら結果も同じ」と言える値(署名)だけを読む。ブラウザ・3D を使わない(テストは偽の要素で直接確かめる)。

/** 署名が前回と違うか、前回の再計測から maxStaleMs 以上たったときだけ true を返す */
export function createTagGate(maxStaleMs = 2000) {
  let last = null;
  let at = -Infinity;
  return {
    changed(sig, nowMs) {
      if (sig === last && nowMs - at < maxStaleMs) return false;
      last = sig;
      at = nowMs;
      return true;
    },
  };
}

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

/** 札・吹き出し・欄・窓・カメラの「今の状態」を1つの文字列にする(layout を強制しない読み取りだけ) */
export function tagSignature({ stage, walls, avatars, camera, win }) {
  const p = [stage?.offsetWidth, stage?.offsetHeight, win?.innerWidth, win?.innerHeight, win?.scrollX, win?.scrollY];
  const m = camera?.matrixWorld?.elements;
  if (m) for (let i = 0; i < m.length; i++) p.push(r2(m[i]));
  for (const w of walls) p.push(w ? `${w.offsetWidth},${w.offsetHeight},${w.offsetLeft},${w.offsetTop},${w.hidden ? 1 : 0}` : '-');
  for (const [id, a] of avatars) {
    const t = a.tagObj.element;
    const bw = a.bubbleWrap;
    const b = bw.firstElementChild;
    p.push(
      id, a.tagWant ? 1 : 0, a.tagBlock ? 1 : 0, r2(a.stand), a.tagD ? `${r2(a.tagD.dx)},${r2(a.tagD.dy)}` : '',
      r2(a.root.position.x), r2(a.root.position.y), r2(a.root.position.z), r2(a.root.rotation?.y),
      t.offsetWidth, t.offsetHeight, t.className, t.style.display, t.style.translate ?? '', t.textContent,
      bw.style.display, b ? `${b.offsetWidth},${b.offsetHeight},${b.textContent}` : '',
    );
  }
  return p.join('|');
}
