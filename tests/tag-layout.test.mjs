import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rectsOverlap, findOverlaps, resolveTagLayout } from '../public/tag-layout.js';

const R = (id, x, y, w = 80, h = 20, o = {}) => ({ id, x, y, w, h, ...o });

test('rectsOverlap: 重なる・離れている・接しているだけ', () => {
  assert.equal(rectsOverlap(R('a', 0, 0), R('b', 40, 10)), true);
  assert.equal(rectsOverlap(R('a', 0, 0), R('b', 200, 0)), false);
  assert.equal(rectsOverlap(R('a', 0, 0), R('b', 80, 0)), false); // 接するだけ
  assert.equal(rectsOverlap(R('a', 0, 0), R('b', 82, 0), 3), true); // 余白を含めると重なり扱い
});

test('findOverlaps: 重なる組だけ返す', () => {
  const p = findOverlaps([R('a', 0, 0), R('b', 40, 5), R('c', 300, 300)]);
  assert.deepEqual(p, [['a', 'b']]);
});

test('resolveTagLayout: 18枚が同じ場所に重なっても、並べ直すと1つも重ならない', () => {
  const items = Array.from({ length: 18 }, (_, i) => R(`t${i}`, 400 + (i % 3) * 5, 300 + (i % 2) * 4, 90, 22, { prio: i % 4 === 0 ? 2 : 0 }));
  const bounds = { x: 0, y: 0, w: 1280, h: 720 };
  const m = resolveTagLayout(items, { bounds, gap: 3 });
  const moved = items.map((it) => ({ ...it, x: it.x + m.get(it.id).dx, y: it.y + m.get(it.id).dy }));
  assert.deepEqual(findOverlaps(moved), []);
  for (const r of moved) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= 1280 && r.y + r.h <= 720, '画面の外へ出ない');
});

test('resolveTagLayout: 動かさない札(作業中の札・上の欄)は動かず、ほかの札がよける', () => {
  const items = [R('big', 100, 100, 120, 50, { fixed: true }), R('s1', 110, 110), R('s2', 100, 100)];
  const m = resolveTagLayout(items, { bounds: { x: 0, y: 0, w: 600, h: 400 } });
  assert.deepEqual(m.get('big'), { dx: 0, dy: 0 });
  const moved = items.map((it) => ({ ...it, x: it.x + m.get(it.id).dx, y: it.y + m.get(it.id).dy }));
  assert.deepEqual(findOverlaps(moved), []);
});

test('resolveTagLayout: 重なっていなければ動かさない・同じ入力には同じ答え', () => {
  const items = [R('a', 0, 0), R('b', 200, 0), R('c', 0, 100)];
  const m = resolveTagLayout(items, { bounds: { x: 0, y: 0, w: 600, h: 400 } });
  for (const it of items) assert.deepEqual(m.get(it.id), { dx: 0, dy: 0 });
  const o = [R('a', 0, 0), R('b', 10, 3)];
  assert.deepEqual([...resolveTagLayout(o)], [...resolveTagLayout(o)]);
});

test('名札の障害物に「今働いている人 N/M人」の表示を入れている(1280幅で札が隠れた件)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../public/office.js', import.meta.url), 'utf8');
  assert.match(src, /id: '#arr-row'[^}]*fixed: true/);
  const m = resolveTagLayout([{ id: 't', x: 100, y: 10, w: 100, h: 30 }, { id: '#arr-row', x: 90, y: 5, w: 150, h: 40, fixed: true }], { bounds: { x: 0, y: 0, w: 800, h: 600 } });
  const v = m.get('t');
  assert.ok(Math.abs(v.dx) + Math.abs(v.dy) > 0);
});

test('resolveTagLayout: 近い札2〜3枚が±6pxゆれても、前回のずらしを保って10回連続で位置が変わらない(ちらつき防止)', () => {
  const base = [R('a', 300, 200, 90, 22, { prio: 2 }), R('b', 310, 210, 90, 22), R('c', 305, 215, 90, 22)];
  const bounds = { x: 0, y: 0, w: 1280, h: 720 };
  let prev = new Map(), first = null;
  for (let n = 0; n < 10; n++) {
    const jit = (n % 2 ? 6 : -6);
    const items = base.map((it, i) => ({ ...it, y: it.y + (i === 2 ? jit : 0), x: it.x + (i === 1 ? jit : 0) }));
    const m = resolveTagLayout(items, { bounds, gap: 3, prev });
    const moved = items.map((it) => ({ ...it, x: it.x + m.get(it.id).dx, y: it.y + m.get(it.id).dy }));
    assert.deepEqual(findOverlaps(moved), []);
    const snap = JSON.stringify([...m].sort((p, q) => p[0].localeCompare(q[0])));
    first ??= snap;
    assert.equal(snap, first, `${n}回目も同じ位置`);
    prev = m;
  }
});

// 画面の組み立てに近い配置: 左の欄・上の欄・右の欄を動かさない四角にして、真ん中の空きに札を並べる。
const stageFixed = (W, H) => [
  { id: '#leftcol', x: 10, y: 95, w: 245, h: H - 110, fixed: true },
  { id: '#board', x: 270, y: 55, w: Math.min(720, W - 560), h: 185, fixed: true },
  { id: '#feed', x: W - 280, y: 55, w: 270, h: H - 70, fixed: true },
  { id: '#arr-row', x: 440, y: 245, w: 370, h: 28, fixed: true },
];
const tagsAround = (n, W, H, seed = 1) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2 + seed;
  return R(`w${i}`, 640 + Math.cos(a) * 260 * (W / 1280) - 70, 430 + Math.sin(a) * 140, 150, 75, { prio: 2 });
});

test('resolveTagLayout: 作業中が1〜24人でも(PC幅1920・1280)重ならず、画面の内側に収まる', () => {
  for (const [W, H] of [[1920, 1000], [1280, 800]]) {
    for (let n = 1; n <= 24; n++) {
      const fixed = stageFixed(W, H);
      const items = [...tagsAround(n, W, H), ...fixed];
      const m = resolveTagLayout(items, { bounds: { x: 0, y: 0, w: W, h: H }, gap: 3 });
      const moved = items.map((it) => ({ ...it, x: it.x + (m.get(it.id)?.dx ?? 0), y: it.y + (m.get(it.id)?.dy ?? 0) }));
      assert.deepEqual(findOverlaps(moved, 3), [], `${W}幅 ${n}人`);
      for (const r of moved) assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H, `${W}幅 ${n}人: ${r.id} が画面の外`);
    }
  }
});

test('resolveTagLayout: 画面の外へはみ出した札は、端で内向きに寄せる(左上のはみ出し)', () => {
  const m = resolveTagLayout([R('o', -40, -20, 150, 75)], { bounds: { x: 0, y: 0, w: 1280, h: 800 } });
  const v = m.get('o');
  assert.ok(-40 + v.dx >= 0 && -20 + v.dy >= 0);
});

test('resolveTagLayout: 16人が中央に集まっても、前回のずらしを保って10回再配置しても位置が変わらない', () => {
  const W = 1280, H = 800, bounds = { x: 0, y: 0, w: W, h: H };
  const fixed = stageFixed(W, H);
  const base = tagsAround(16, W, H);
  let prev = new Map(), first = null;
  for (let n = 0; n < 10; n++) {
    // 実際の画面と同じく、いまの四角 = 元の位置 + 前回のずらし量
    const items = [...base.map((it) => ({ ...it, x: it.x + (prev.get(it.id)?.dx ?? 0), y: it.y + (prev.get(it.id)?.dy ?? 0) })), ...fixed];
    const pv = new Map([...prev]);
    const m = resolveTagLayout(items.map((it) => it.fixed ? it : { ...it, x: it.x - (pv.get(it.id)?.dx ?? 0), y: it.y - (pv.get(it.id)?.dy ?? 0) }), { bounds, gap: 3, prev });
    const snap = JSON.stringify([...m].sort((p, q) => p[0].localeCompare(q[0])));
    first ??= snap;
    assert.equal(snap, first, `${n}回目も同じ位置`);
    prev = m;
  }
});

test('resolveTagLayout: 1280×720 で障害物が多く、貪欲に置くと入らない並びでも、順番と詰め方を変えて18枚が重ならない', () => {
  const W = 1280, H = 720, bounds = { x: 0, y: 0, w: W, h: H };
  const fixed = [
    { id: '#leftcol', x: 10, y: 98, w: 236, h: 610, fixed: true }, { id: '#board', x: 270, y: 55, w: 720, h: 180, fixed: true },
    { id: '#feed', x: 1000, y: 55, w: 260, h: 650, fixed: true }, { id: '#waitbar', x: 310, y: 590, w: 640, h: 98, fixed: true },
    { id: '#arr-row', x: 437, y: 238, w: 372, h: 24, fixed: true },
    ...[[600, 365, 150, 50], [645, 425, 90, 30], [735, 435, 90, 30], [680, 450, 90, 30], [735, 465, 90, 30], [685, 315, 160, 50]].map(([x, y, w, h], i) => ({ id: `bubble:${i}`, x, y, w, h, fixed: true })),
  ];
  const tags = Array.from({ length: 18 }, (_, i) => ({ id: `t${i}`, x: 500 + (i % 4) * 25, y: 290 + Math.floor(i / 4) * 30, w: 190, h: 40, prio: 2 }));
  const m = resolveTagLayout([...tags, ...fixed], { bounds, gap: 3 });
  const fin = [...tags.map((t) => ({ ...t, x: t.x + m.get(t.id).dx, y: t.y + m.get(t.id).dy })), ...fixed];
  const fixedIds = new Set(fixed.map((f) => f.id));
  assert.deepEqual(findOverlaps(fin, 3).filter(([p, q]) => !(fixedIds.has(p) && fixedIds.has(q))), []);
  assert.ok(fin.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= W && r.y + r.h <= H));
});

test('CR2-3: 解決できない入力(札15枚以上)は、2回目以降が前回の結果の再利用で速い。解決できる入力の結果は変わらない', () => {
  const bounds = { x: 0, y: 0, w: 640, h: 360 };
  const fixedBig = R('#wall', 0, 0, 640, 340, { fixed: true }); // ほぼ全面を塞ぐ→札が入らない
  const items = [fixedBig, ...Array.from({ length: 15 }, (_, i) => R(`t${i}`, 300 + (i % 4) * 6, 200 + (i % 3) * 4, 90, 22))];
  const t0 = process.hrtime.bigint();
  const first = resolveTagLayout(items, { bounds, gap: 3 });
  const d1 = Number(process.hrtime.bigint() - t0) / 1e6;
  const later = [];
  let again;
  for (let k = 0; k < 3; k++) { const t = process.hrtime.bigint(); again = resolveTagLayout(items, { bounds, gap: 3, prev: first }); later.push(Number(process.hrtime.bigint() - t) / 1e6); }
  assert.ok(d1 > 15, `1回目は全探索で時間がかかる前提(${d1.toFixed(1)}ms)`);
  for (const d of later) assert.ok(d < d1 / 5, `2回目以降は1回目の数分の一以下(${d.toFixed(2)}ms / ${d1.toFixed(1)}ms)`);
  assert.deepEqual([...again], [...first], '同じ結果を返す');
  // 解決できる入力は、直前に解決不能な入力があっても従来どおり(キャッシュを返さない)
  const ok = Array.from({ length: 12 }, (_, i) => R(`u${i}`, 300 + (i % 3) * 5, 300 + (i % 2) * 4, 90, 22));
  const m1 = resolveTagLayout(ok, { bounds, gap: 3 });
  const m2 = resolveTagLayout(ok, { bounds, gap: 3 });
  assert.deepEqual([...m1], [...m2]);
  assert.deepEqual(findOverlaps(ok.map((it) => ({ ...it, x: it.x + m1.get(it.id).dx, y: it.y + m1.get(it.id).dy }))), []);
});
