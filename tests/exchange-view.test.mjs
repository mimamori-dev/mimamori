import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, raw, openSse, OWN } from './helpers.mjs';
import {
  FIXED_TEXT, isOwnView, exchangeText, historyRows, freshExchange, bubbleText, staffScore, bossCard, barModel, fmtDiff, fmtScore, listenText,
} from '../public/exchange-view.js';

// 0.3.5 段2-C1: やりとりの吹き出し・履歴パネル・点数・部長の通信簿。表示の形(DOM なし)と、サーバーの本物の snapshot をつないで確かめる。値は架空
const here = path.dirname(fileURLToPath(import.meta.url));
const pub = (n) => fs.readFileSync(path.join(here, '..', 'public', n), 'utf8');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-xv-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
let seq = 0;
const newRoot = () => { const r = path.join(dir, `root${seq++}`); fs.mkdirSync(r, { recursive: true }); return r; };
const evLine = (o) => JSON.stringify({ time: '2026-12-10T10:00:00Z', kind: 'staff', target: 'implementer', scores: { 正確さ: 8, 速さ: 5 }, total: 6.5, good: '速く終わった', improve: '確認が足りない', by: 'qa', task: '画面の直し', ...o });
const bossLine = (time, v, o = {}) => evLine({ time, kind: 'boss', target: 'boss', scores: { 目的への貢献: v, 判断の質: v, 報告の正確さ: 5, 利用枠の使い方: v }, total: v, ...o });
const writeEvals = (root, lines) => { fs.mkdirSync(path.join(root, '.mimamori'), { recursive: true }); fs.writeFileSync(path.join(root, '.mimamori', 'evaluations.jsonl'), lines.join('\n') + '\n'); };
const post = (s, p, body) => raw(s.port, p, { method: 'POST', headers: J, body: JSON.stringify(body) });
const ev = (kind, o = {}) => ({ ts: Date.now(), kind, agentId: null, agentType: null, text: '', ...o });
const snapOf = async (s, headers = {}) => { const c = await openSse(s, { headers }); try { return await c.snapshot(); } finally { c.close(); } };
async function withServer(root, fn) {
  const s = await startTestServer({ port: 0, allowedRoot: dir, treeRoot: root, evalCheckMs: 0 });
  try { await fn(s); } finally { await s.close(); }
}
const exchange = async (s) => {
  await post(s, '/event', ev('delegate', { title: '表を作る', body: '表を3つ作ってください', targetType: 'implementer' }));
  await post(s, '/event', ev('subagent_start', { agentId: 'a0', agentType: 'implementer' }));
  await post(s, '/event', ev('subagent_done', { agentId: 'a0', agentType: 'implementer', reply: '表を3つ作りました', replySource: 'message' }));
};

test('吹き出し: 自分用は要約文、撮影・スマホは固定文だけ(画面側でも文を出さない)', () => {
  const h = { t: 1000, dir: 'to', text: '表を3つ作ってください' };
  assert.equal(exchangeText(h, true), '表を3つ作ってください');
  assert.equal(exchangeText(h, false), FIXED_TEXT.to);
  assert.equal(exchangeText({ ...h, dir: 'back' }, false), FIXED_TEXT.back);
  assert.equal(bubbleText(h, { own: true, other: 'ミナト' }), 'ミナトへ: 表を3つ作ってください');
  assert.equal(bubbleText({ ...h, dir: 'back' }, { own: false, other: 'ムサシ' }), `ムサシへ報告: ${FIXED_TEXT.back}`);
  assert.ok(!bubbleText(h, { own: false, other: 'x' }).includes('表を3つ'));
  assert.equal(exchangeText({ dir: 'to', text: 'あ'.repeat(100) }, true).length, 40);
  assert.equal(isOwnView('a=1; mimamori_view=own'), true);
  assert.equal(isOwnView('mimamori_view=std'), false);
});

test('吹き出し: 新しく来た履歴だけ(古いもの・同じものは出さない)', () => {
  const now = 100000;
  const hist = [{ t: now - 60000, dir: 'to', text: 'a' }, { t: now - 2000, dir: 'back', text: 'b' }];
  assert.equal(freshExchange(hist, 0, now).text, 'b');
  assert.equal(freshExchange(hist, now - 2000, now), null, '同じものは2度出さない');
  assert.equal(freshExchange([hist[0]], 0, now), null, '15秒より古いものは出さない(開き直しで再生しない)');
  assert.equal(freshExchange(undefined, 0, now), null, 'スマホ(履歴なし)でも落ちない');
  assert.equal(freshExchange([{ dir: 'to', text: 'x' }], 0, now), null);
});

test('履歴パネル: 新しい順・向き・時刻。標準は固定文だけ', () => {
  const hist = [{ t: 1, dir: 'to', text: '依頼です' }, { t: 2, dir: 'back', text: '終わりました' }];
  const own = historyRows(hist, { own: true, nick: 'ミナト', boss: 'ムサシ' });
  assert.deepEqual(own.map((r) => [r.t, r.who, r.text]), [[2, 'ミナト → ムサシ', '終わりました'], [1, 'ムサシ → ミナト', '依頼です']]);
  const std = historyRows(hist, { own: false, nick: 'ミナト', boss: 'ムサシ' });
  assert.deepEqual(std.map((r) => r.text), [FIXED_TEXT.back, FIXED_TEXT.to]);
  assert.deepEqual(historyRows(undefined), []);
});

test('点数: 差の記号・6点未満・小数', () => {
  assert.equal(fmtDiff(1.5), '▲+1.5');
  assert.equal(fmtDiff(-0.5), '▼-0.5');
  assert.equal(fmtDiff(0), '±0');
  assert.equal(fmtDiff(null), '');
  assert.equal(fmtScore(7), '7');
  assert.equal(fmtScore(7.25), '7.3');
  const m = barModel([{ total: 8 }, { total: 4 }]);
  assert.deepEqual(m.bars.map((b) => b.low), [false, true]);
  assert.deepEqual(barModel([]).bars, []);
});

test('評価が無い・空・壊れているときは何も出さない(エラーにしない)', () => {
  for (const e of [undefined, null, {}, { staff: [] }, { staff: 'x' }, { bossReport: null }, { boss: null }, 5, 'x']) {
    assert.equal(bossCard(e), null);
    assert.equal(staffScore(e, 'implementer'), null);
  }
  assert.equal(staffScore({ staff: [{ seat: 'a', total: 7 }] }, 'b'), null, '席が違えば無い');
  assert.equal(staffScore({ staff: [{ seat: 'a', total: 'x' }] }, 'a'), null);
});

test('サーバーの本物の snapshot: 通信簿の差と6点未満(自分用・標準で同じ点数)', async () => {
  const root = newRoot();
  writeEvals(root, [bossLine('2026-12-09T00:00:00Z', 8), bossLine('2026-12-10T00:00:00Z', 5), evLine({ total: 4, scores: { 正確さ: 4, 速さ: 8 } })]);
  await withServer(root, async (s) => {
    const own = bossCard((await snapOf(s, OWN)).evaluations);
    const std = bossCard((await snapOf(s)).evaluations);
    for (const b of [own, std]) {
      assert.equal(b.total, 5);
      assert.equal(b.totalDiff, -3);
      assert.equal(b.low, true);
      assert.equal(fmtDiff(b.totalDiff), '▼-3');
      assert.equal(b.items.length, 4);
      const rep = b.items.find((i) => /報告/.test(i.label));
      assert.equal(rep.low, true);
      assert.equal(rep.diff, 0);
      assert.deepEqual(b.history.map((h) => h.total), [8, 5]);
    }
    assert.equal(own.own, true);
    assert.equal(std.own, false);
    assert.ok(own.history.some((h) => h.task), '自分用は作業名が付く');
    assert.ok(std.history.every((h) => !h.task && !h.good), '標準は点数だけ');
    const so = staffScore((await snapOf(s, OWN)).evaluations, 'implementer');
    const ss = staffScore((await snapOf(s)).evaluations, 'implementer');
    assert.equal(so.total, 4); assert.equal(ss.total, 4);
    assert.equal(so.low, true); assert.equal(ss.low, true);
    assert.equal(so.good, '速く終わった');
    assert.equal(ss.good, undefined, '標準は良かった点を持たない');
    assert.ok(!JSON.stringify(ss).includes('速く終わった'));
  });
});

test('サーバーの本物の snapshot: 評価ファイルが無いプロジェクトは通信簿も点数も出ない', async () => {
  await withServer(newRoot(), async (s) => {
    for (const h of [OWN, {}]) {
      const sn = await snapOf(s, h);
      assert.equal(bossCard(sn.evaluations), null);
      assert.equal(staffScore(sn.evaluations, 'implementer'), null);
    }
  });
});

test('サーバーの本物の snapshot: 吹き出しの文は自分用だけ要約、標準は固定文(撮影モードで文が出ない)', async () => {
  await withServer(newRoot(), async (s) => {
    await exchange(s);
    const own = (await snapOf(s, OWN)).members.find((m) => m.seat === 'implementer').history;
    const std = (await snapOf(s)).members.find((m) => m.seat === 'implementer').history;
    assert.deepEqual(own.map((h) => h.dir), ['to', 'back']);
    const fresh = (h) => freshExchange(h, 0, Date.now());
    assert.match(bubbleText(fresh(own.slice(0, 1)), { own: true, other: 'A' }), /表を/);
    for (const h of std) assert.ok(!/表を/.test(bubbleText(h, { own: false, other: 'A' })));
    // 画面側も、標準なら自分用のデータが来ても文を出さない
    assert.ok(!historyRows(own, { own: false }).some((r) => /表を/.test(r.text)));
    assert.ok(freshExchange(std, 0, Date.now()), '直後の履歴は吹き出しになる');
  });
});

test('待ち受けの文言: 止まっていても受け付ける。件数の有無で文が変わる', () => {
  assert.equal(listenText({ listening: true, pending: 0 }), '部長は待ち受け中');
  assert.equal(listenText({ listening: false, pending: 2 }), '部長が戻ったら渡します(2件待ち)');
  assert.equal(listenText({ listening: false, pending: 0 }), '受け付けています(待ち受け再開で渡します)');
  const js = pub('office.js');
  assert.ok(js.includes('listenText(ibInfo)'));
  assert.ok(!/ibSend\.disabled\s*=\s*!ibInfo|ibSend\.disabled\s*=\s*!?\s*ibInfo\??\.listening/.test(js), '待ち受けが止まっていても送るボタンを無効にしない');
});

test('画面の配線: 席のクリック・名札・通信簿・詳細パネル・Esc の扱い・伏せ字', () => {
  const office = pub('office.js'), ex = pub('exchange.js'), floor = pub('floor.js');
  assert.match(office, /mimamori:seat-click/);
  assert.match(office, /tag\.addEventListener\('click'/);
  assert.match(office, /exchangeSync\(\)/);
  assert.match(floor, /mountExchange\(scope\)/);
  assert.match(floor, /#xp:not\(\[hidden\]\)/, '詳細パネルが開いているときの Esc はフロアを出ない');
  assert.match(ex, /redactText/);
  assert.ok(!/innerHTML/.test(ex), '文字は textContent で入れる');
  assert.match(ex, /s\.own/, '良かった点・直す点・作業名は自分用だけ');
  assert.match(ex, /まだ評価がありません/, '評価が無いフロアでも通信簿の欄を出し、「まだ評価がありません」と書く');
  assert.match(pub('style.css'), /\.xc-row\.low/);
  assert.match(pub('mobile.js'), /li\.dataset\.seat = m\.seat/);
});
