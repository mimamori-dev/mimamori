import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, openSse, OWN } from './helpers.mjs';
import { todayLeftEnabled, TODAY_LEFT_KEY } from '../public/quota-estimate.js';

const store = (v) => ({ getItem: (k) => (k === TODAY_LEFT_KEY ? v : null) });

async function snapshotWith(env, opts = {}) {
  const prev = process.env.OFFICE_SHOW_TODAY_LEFT;
  if (env === undefined) delete process.env.OFFICE_SHOW_TODAY_LEFT; else process.env.OFFICE_SHOW_TODAY_LEFT = env;
  const s = await startTestServer({ port: 0, ...opts });
  if (prev === undefined) delete process.env.OFFICE_SHOW_TODAY_LEFT; else process.env.OFFICE_SHOW_TODAY_LEFT = prev;
  try {
    const sse = await openSse(s, { headers: OWN });
    try { const sn = await sse.snapshot(); return { sn, raw: JSON.stringify(sn) }; } finally { sse.close(); }
  } finally { await s.close(); }
}

test('今日の残り: 環境変数が無ければ既定オフ(公開版の既定)', async () => {
  const { sn } = await snapshotWith(undefined);
  assert.equal(sn.showTodayLeft, false);
});

test('今日の残り: OFFICE_SHOW_TODAY_LEFT が 1 か true のときだけ既定オン', async () => {
  for (const v of ['1', 'true', 'TRUE']) assert.equal((await snapshotWith(v)).sn.showTodayLeft, true, v);
  for (const v of ['0', 'false', 'yes', '']) assert.equal((await snapshotWith(v)).sn.showTodayLeft, false, v);
});

test('今日の残り: 環境変数の値そのものは snapshot に出ない(真偽値だけ)', async () => {
  const { raw } = await snapshotWith('true');
  assert.ok(!raw.includes('OFFICE_SHOW_TODAY_LEFT'));
  assert.match(raw, /"showTodayLeft":true/);
});

test('今日の残り: 画面の手動設定が優先(サーバーが既定オンでも localStorage が 0 ならオフ)', () => {
  assert.equal(todayLeftEnabled(store(null), true), true, '設定が無ければサーバーの既定に従う');
  assert.equal(todayLeftEnabled(store('0'), true), false, '0 ならサーバーがオンでもオフ');
  assert.equal(todayLeftEnabled(store('1'), false), true);
  assert.equal(todayLeftEnabled(store(null), false), false);
  assert.equal(todayLeftEnabled({ getItem() { throw new Error('x'); } }, true), true, '読めないときはサーバーの既定');
  assert.equal(todayLeftEnabled(store(null)), false, '引数なしは従来どおりオフ');
});
