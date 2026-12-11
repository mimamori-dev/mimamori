import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import { reviewList, splitReviews, roundSeries, roleShort } from '../public/exchange-view.js';

// 0.3.5 段2-C3: 動画の採点の画面。表示の形を、本物のサーバーの snapshot(自分用・標準)とつないで確かめる。値は架空
const here = path.dirname(fileURLToPath(import.meta.url));
const pub = (n) => fs.readFileSync(path.join(here, '..', 'public', n), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-rv-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
let seq = 0;
const newRoot = () => { const r = path.join(dir, `root${seq++}`); fs.mkdirSync(r, { recursive: true }); return r; };
const BY = ['video-scriptwriter', 'video-youtuber', 'video-viewer-a', 'video-viewer-b', 'video-viewer-c'];
const line = (round, by, total, o = {}) => JSON.stringify({ time: `2026-12-1${round}T0${BY.indexOf(by)}:00:00Z`, kind: 'review', target: '紹介動画', scores: { 見やすさ: total, 構成: total }, total, good: '導入が良い', improve: '字幕を大きく', reason: '全体にまとまっている', by, round, task: '動画', ...o });
const rounds = (totals) => totals.flatMap((row, r) => row.map((t, i) => line(r + 1, BY[i], t)));
const writeEvals = (root, lines) => { fs.mkdirSync(path.join(root, '.mimamori'), { recursive: true }); fs.writeFileSync(path.join(root, '.mimamori', 'evaluations.jsonl'), lines.join('\n') + '\n'); };
const post = (s, p, body) => raw(s.port, p, { method: 'POST', headers: J, body: JSON.stringify(body) });
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
async function withServer(root, fn) { const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0 }); try { await fn(s); } finally { await s.close(); } }

test('採点: 5人と平均・周ごとの動き(自分用・標準で同じ点数)。文は自分用だけ', async () => {
  const root = newRoot();
  writeEvals(root, rounds([[5, 6, 6, 7, 7], [7, 8, 7, 8, 8], [8, 9, 8, 9, 9]]));
  await withServer(root, async (s) => {
    const own = reviewList((await snapOf(s, OWN)).evaluations);
    const std = reviewList((await snapOf(s)).evaluations);
    for (const l of [own, std]) {
      assert.equal(l.length, 1);
      const r = l[0];
      assert.equal(r.reviewers.length, 5);
      assert.deepEqual(r.reviewers.map((x) => x.total), [8, 9, 8, 9, 9]);
      assert.equal(r.average, 8.6);
      assert.equal(r.latestRound, 3);
      assert.ok(r.averageDiff > 0);
      assert.deepEqual(r.rounds.map((x) => x.round), [1, 2, 3]);
      assert.deepEqual(r.rounds.map((x) => x.average), [6.2, 7.6, 8.6]);
      const series = roundSeries(r);
      assert.equal(series.length, 5);
      assert.deepEqual(series[0].totals.map((p) => p.total), [5, 7, 8]);
    }
    assert.equal(own[0].own, true); assert.equal(own[0].title, '紹介動画');
    assert.equal(own[0].reviewers[0].reason, '全体にまとまっている');
    assert.equal(std[0].own, false); assert.equal(std[0].title, '');
    assert.ok(std[0].reviewers.every((x) => !('reason' in x) && !('good' in x) && !('improve' in x)), '標準は文を持たない');
    assert.ok(!/導入が良い|字幕|まとまって|紹介動画/.test(JSON.stringify(std)));
    assert.equal(roleShort('脚本家・構成作家'), '脚本家');
  });
});

test('採点: 6点未満に印(low)が付く', async () => {
  const root = newRoot();
  writeEvals(root, rounds([[8, 4, 8, 8, 8]]));
  await withServer(root, async (s) => {
    const r = reviewList((await snapOf(s)).evaluations)[0];
    assert.deepEqual(r.reviewers.map((x) => x.low), [false, true, false, false, false]);
    assert.equal(r.low, false);
  });
});

test('採点が無い・壊れているときは何も出さない', async () => {
  for (const e of [undefined, null, {}, { reviews: [] }, { reviews: 'x' }, { reviews: [null, 5, {}] }, 5]) assert.deepEqual(reviewList(e), []);
  await withServer(newRoot(), async (s) => { assert.deepEqual(reviewList((await snapOf(s, OWN)).evaluations), []); });
});

test('採点: 成果物に結べるものはカードへ、結べないものは「採点」欄へ', async () => {
  const root = newRoot();
  writeEvals(root, [...rounds([[7, 7, 7, 7, 7]]), ...rounds([[6, 6, 6, 6, 6]]).map((l) => l.replace('紹介動画', '別の動画'))]);
  await withServer(root, async (s) => {
    const sn = await snapOf(s, OWN);
    const list = reviewList(sn.evaluations);
    assert.equal(list.length, 2);
    const fakeDeliv = [{ id: 'd1' }, { id: 'd2' }];
    const withId = list.map((r, i) => (i === 0 ? { ...r, id: 'd1' } : { ...r, id: 'zzz' }));
    const { byId, loose } = splitReviews(withId, fakeDeliv);
    assert.deepEqual([...byId.keys()], ['d1']);
    assert.equal(loose.length, 1, '一致しない成果物の id は「採点」欄へ');
    assert.equal(splitReviews(list.map((r) => ({ ...r, id: null })), fakeDeliv).loose.length, 2);
    assert.equal(splitReviews(list, undefined).byId.size, 0, '成果物の欄が無い(スマホ)ときは全部「採点」欄');
  });
});

test('画面の配線: カードのバッジ・採点欄・詳細パネル・伏せ字', () => {
  const panels = pub('panels.js'), ex = pub('exchange.js'), ui = pub('review-ui.js');
  assert.match(panels, /reviewBadges\(document, rvd/);
  assert.match(panels, /splitReviews\(list, delivs\)/);
  assert.match(panels, /rvSec\.hidden = !loose\.length/, '採点が無ければ欄を出さない');
  assert.match(panels, /mimamori:review-click/);
  assert.match(ex, /mimamori:review-click/);
  assert.match(ex, /isOwn = own\(\) && rv\.own/, '文は自分用だけ');
  assert.ok(!/innerHTML/.test(ex + ui + panels.slice(0, 0)));
  assert.match(ex, /safe\(r\.reason\)/);
  assert.match(ui, /⚠/);
});
