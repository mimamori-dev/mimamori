// 名札(画面上の2Dの四角)が重ならないように並べる部品。DOM・3D を使わない(テストはこの関数を直接確かめる)。
// 3D の名札は画面へ投影した「四角」にして渡す: { id, x, y, w, h, fixed?, prio? }(x,y は左上)。
// fixed の四角(作業中の札・上の欄など)は動かさず、ほかの札をずらして避ける。

/** 2つの四角が重なるか(gap だけ余白をとる。接しているだけは重ならない) */
export function rectsOverlap(a, b, gap = 0) {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;
}

/** 重なっている組を [idA, idB] の配列で返す */
export function findOverlaps(rects, gap = 0) {
  const out = [];
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) if (rectsOverlap(rects[i], rects[j], gap)) out.push([rects[i].id, rects[j].id]);
  }
  return out;
}

const overlapArea = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const inside = (r, bd) => !bd || (r.x >= bd.x && r.y >= bd.y && r.x + r.w <= bd.x + bd.w && r.y + r.h <= bd.y + bd.h);

/**
 * 段組み(格子)に並べる最後の手段: 札を、いちばん大きい札の大きさの升に置く。動かさない四角と重ならない升を、元の位置に近い順に配る。
 * 格子のずれは「使える升が一番多い」ものを選ぶ。全員が入らなければ null(呼び出し側は前の結果を使う)。
 * prev(前回のずらし量)で前回と同じ升にいられるなら、そのまま保つ(ゆれ止め)。
 */
export function latticePlace(movable, fixedRects, bounds, gap = 3, prev = null) {
  if (!movable.length) return new Map();
  const cw = Math.max(...movable.map((m) => m.w)) + gap, ch = Math.max(...movable.map((m) => m.h)) + gap;
  const cellsFor = (ox, oy) => {
    const cells = [];
    for (let x = bounds.x + ox; x + cw - gap <= bounds.x + bounds.w + 0.01; x += cw) {
      for (let y = bounds.y + oy; y + ch - gap <= bounds.y + bounds.h + 0.01; y += ch) {
        const r = { x, y, w: cw - gap, h: ch - gap };
        if (!fixedRects.some((f) => rectsOverlap(r, f, gap))) cells.push(r);
      }
    }
    return cells;
  };
  let cells = [], bestN = -1;
  for (let ox = 0; ox < cw; ox += 12) for (let oy = 0; oy < ch; oy += 12) { const c = cellsFor(ox, oy); if (c.length > bestN) { bestN = c.length; cells = c; } }
  if (cells.length < movable.length) return null;
  const taken = new Set(), out = new Map();
  const same = (it, c) => { const pv = prev?.get?.(it.id); return !!pv && Math.abs(it.x + pv.dx - c.x) < 0.5 && Math.abs(it.y + pv.dy - c.y) < 0.5; };
  for (const it of movable) {
    const i = cells.findIndex((c, k) => !taken.has(k) && same(it, c));
    if (i >= 0) { taken.add(i); out.set(it.id, { dx: cells[i].x - it.x, dy: cells[i].y - it.y }); }
  }
  for (const it of movable) {
    if (out.has(it.id)) continue;
    let bi = -1, bd = Infinity;
    cells.forEach((c, k) => { if (taken.has(k)) return; const d = Math.hypot(c.x - it.x, (c.y - it.y) * 1.3); if (d < bd) { bd = d; bi = k; } });
    taken.add(bi);
    out.set(it.id, { dx: cells[bi].x - it.x, dy: cells[bi].y - it.y });
  }
  return out;
}

let unresolvedMemo = null;

/**
 * 重ならない位置を探す。戻り値: Map(id -> {dx, dy})(動かさない札は {0,0})。
 * 動かす順番は prio の大きい順(作業中の札を優先)、同じなら上から下、左から右。決まった入力には決まった答えを返す(ちらつかない)。
 * 探す順: 近くの空き → 画面の外へはみ出す札は内側へ寄せる → 角に詰める → 細かい格子 → 全員を段組み(latticePlace)。札は縮めない。
 * @param {{id:any,x:number,y:number,w:number,h:number,fixed?:boolean,prio?:number}[]} items
 * prev(前回のずらし量。get(id) を持つもの)があれば、ずらし→戻しの繰り返し(ちらつき)を防ぐ: 前回ずらした札は、前回の位置がまだ空いていればそのまま保ち、元の位置へ戻すのは gap より広く(backGap)空いたときだけ。
 * @param {{bounds?:{x:number,y:number,w:number,h:number}, gap?:number, rings?:number, prev?:{get:(id:any)=>({dx:number,dy:number}|null|undefined)}|null, backGap?:number}} [opt]
 */
export function resolveTagLayout(items, { bounds = null, gap = 3, rings = 14, prev = null, backGap = 8 } = {}) {
  // 解決できなかった入力は、同じ入力(札の位置・大きさ・余白・範囲)なら前回の結果を返す。300msごとの再計算で全探索(重い)を繰り返してメインスレッドを止めないため
  const sig = bounds ? JSON.stringify([items.map((it) => [it.id, it.x, it.y, it.w, it.h, it.fixed ? 1 : 0, it.prio ?? 0]), bounds, gap, rings, backGap]) : null;
  if (sig !== null && unresolvedMemo?.sig === sig) return new Map(unresolvedMemo.out);
  const fixedItems = items.filter((it) => it.fixed);
  const movable = items.filter((it) => !it.fixed).sort((a, b) => (b.prio ?? 0) - (a.prio ?? 0) || a.y - b.y || a.x - b.x || String(a.id).localeCompare(String(b.id)));
  // 動かす順番を変えて貪欲に置く。先に置いた札が空きを割ってしまい、あとの札が入らないことがあるので、順番を変えて重ならない並びを探す
  const run = (order, pack = null) => {
    const out = new Map();
    const placed = [];
    for (const it of fixedItems) { placed.push({ ...it }); out.set(it.id, { dx: 0, dy: 0 }); }
  for (const it of order) {
      const free = (c, g) => { const r = { ...it, x: it.x + c.dx, y: it.y + c.dy }; return inside(r, bounds) && !placed.some((p) => rectsOverlap(r, p, g)); };
      const pv = prev?.get?.(it.id);
      if (pv && (Math.abs(pv.dx) > 0.5 || Math.abs(pv.dy) > 0.5)) {
        if (free({ dx: 0, dy: 0 }, backGap)) { placed.push({ ...it }); out.set(it.id, { dx: 0, dy: 0 }); continue; }
        if (free(pv, gap)) { placed.push({ ...it, x: it.x + pv.dx, y: it.y + pv.dy }); out.set(it.id, { dx: pv.dx, dy: pv.dy }); continue; }
      }
      const sx = it.w / 2 + gap, sy = it.h / 2 + gap;
      const cand = [{ dx: 0, dy: 0, d: 0 }];
      for (let k = 1; k <= rings; k++) {
        for (let i = -k; i <= k; i++) {
          for (let j = -k; j <= k; j++) {
            if (Math.max(Math.abs(i), Math.abs(j)) !== k) continue;
            const dx = i * sx, dy = j * sy;
            cand.push({ dx, dy, d: Math.hypot(dx, dy * 1.3) }); // 横より縦にずらすほうを少し先に試す
          }
        }
      }
      if (bounds) { // 画面の外にはみ出している札は、まず内側へ寄せた位置(端でクランプ)を試す
        const cx = Math.min(Math.max(it.x, bounds.x), bounds.x + bounds.w - it.w) - it.x, cy = Math.min(Math.max(it.y, bounds.y), bounds.y + bounds.h - it.h) - it.y;
        if (cx || cy) cand.push({ dx: cx, dy: cy, d: Math.hypot(cx, cy * 1.3) * 0.5 });
      }
      cand.sort((a, b) => a.d - b.d);
      let best = null, bestScore = Infinity;
      const scan = (list) => {
        for (const c of list) {
          const r = { ...it, x: it.x + c.dx, y: it.y + c.dy };
          if (!inside(r, bounds)) continue;
          let score = 0;
          for (const p of placed) if (rectsOverlap(r, p, gap)) score += overlapArea(r, p) + 1;
          if (score === 0) { best = { c, r }; bestScore = 0; return; }
          if (score < bestScore) { bestScore = score; best = { c, r }; }
        }
      };
      if (pack && bounds) { // 詰め込み: 元の位置に近い順ではなく、決まった隅から順に詰めて、空きを細かく割らない
      const g = [];
      for (let x = bounds.x; x + it.w <= bounds.x + bounds.w + 0.01; x += 4) for (let y = bounds.y; y + it.h <= bounds.y + bounds.h + 0.01; y += 4) g.push({ dx: x - it.x, dy: y - it.y, d: pack(x, y, it) });
      g.sort((a, b) => a.d - b.d);
      scan(g);
    } else scan(cand);
      if (bestScore > 0 && bounds) { // 空きが細かく割れて入らない: すでにある四角・画面の端にぴったり接する位置(角)だけを試し、すき間なく詰める
        const xs = new Set([bounds.x, bounds.x + bounds.w - it.w]), ys = new Set([bounds.y, bounds.y + bounds.h - it.h]);
        for (const p of placed) { xs.add(p.x + p.w + gap); xs.add(p.x - it.w - gap); xs.add(p.x); ys.add(p.y + p.h + gap); ys.add(p.y - it.h - gap); ys.add(p.y); }
        const g = [];
        for (const x of xs) for (const y of ys) g.push({ dx: x - it.x, dy: y - it.y, d: Math.hypot(x - it.x, (y - it.y) * 1.3) });
        g.sort((a, b) => a.d - b.d);
        scan(g);
      }
      if (bestScore > 0 && bounds) { // それでも入らない: 画面全体を細かい格子で探す
        const step = 8, g = [];
        for (let x = bounds.x; x + it.w <= bounds.x + bounds.w + 0.01; x += step) for (let y = bounds.y; y + it.h <= bounds.y + bounds.h + 0.01; y += step) g.push({ dx: x - it.x, dy: y - it.y, d: Math.hypot(x - it.x, (y - it.y) * 1.3) });
        g.sort((a, b) => a.d - b.d);
        scan(g);
      }
      if (!best) best = { c: { dx: 0, dy: 0 }, r: { ...it } };
      placed.push(best.r);
      out.set(it.id, { dx: best.c.dx, dy: best.c.dy });
    }
    return out;
  };
  const conflicts = (out) => {
    const fin = items.map((it) => { const v = out.get(it.id); return it.fixed || !v ? it : { ...it, x: it.x + v.dx, y: it.y + v.dy }; });
    const fixedIds = new Set(fixedItems.map((it) => it.id));
    return fin.filter((r) => !r.fixed && !inside(r, bounds)).length + findOverlaps(fin, gap).filter(([p, q]) => !(fixedIds.has(p) && fixedIds.has(q))).length;
  };
  let out = run(movable);
  let bad = 0;
  if (bounds && movable.length > 1) {
    bad = conflicts(out);
    const orders = [
      (a, b) => (b.prio ?? 0) - (a.prio ?? 0) || b.w * b.h - a.w * a.h || a.x - b.x || a.y - b.y || String(a.id).localeCompare(String(b.id)),
      (a, b) => (b.prio ?? 0) - (a.prio ?? 0) || a.x - b.x || a.y - b.y || String(a.id).localeCompare(String(b.id)),
      (a, b) => (b.prio ?? 0) - (a.prio ?? 0) || b.y - a.y || a.x - b.x || String(a.id).localeCompare(String(b.id)),
      (a, b) => (b.prio ?? 0) - (a.prio ?? 0) || b.x - a.x || b.y - a.y || String(a.id).localeCompare(String(b.id)),
      (a, b) => (b.prio ?? 0) - (a.prio ?? 0) || a.w - b.w || a.y - b.y || a.x - b.x || String(a.id).localeCompare(String(b.id)),
    ];
    if (bad) {
      for (const cmp of orders) {
        const o2 = run([...movable].sort(cmp));
        const b2 = conflicts(o2);
        if (b2 < bad) { out = o2; bad = b2; }
        if (!bad) break;
      }
    }
    if (bad) { // 順番を変えても入らない: 隅から詰める(札どうしの間を縦横に詰めるので、空きが割れにくい)
      const packs = [(x, y) => y * 4 + x, (x, y) => x * 4 + y, (x, y) => y * 4 - x, (x, y) => -y * 4 + x];
      for (const pk of packs) {
        for (const cmp of orders) {
          const o2 = run([...movable].sort(cmp), pk);
          const b2 = conflicts(o2);
          if (b2 < bad) { out = o2; bad = b2; }
          if (!bad) break;
        }
        if (!bad) break;
      }
    }
    if (bad) { // 1枚でも重なる・はみ出すなら、全員を段組みに並べ直す(入れば採用)
      const lat = latticePlace(movable, fixedItems, bounds, gap, prev);
      if (lat) for (const [id, v] of lat) out.set(id, v);
    }
  }
  unresolvedMemo = bad > 0 && sig !== null ? { sig, out: new Map(out) } : null;
  return out;
}
