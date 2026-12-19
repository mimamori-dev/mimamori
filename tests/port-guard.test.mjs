import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { portGuardDecision, assertPortAllowed } from '../lib/port-guard.mjs';
import { startTestServer } from './helpers.mjs';
import { startServer } from '../office-server.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'port-guard-'));
const noMarker = () => false;

test('予約された PC で OFFICE_LIVE=1 が無いと 4317 は拒否される', () => {
  const d = portGuardDecision({ port: 4317, env: { OFFICE_RESERVE_LIVE_PORT: '1' }, home: tmp, exists: noMarker });
  assert.equal(d.ok, false);
  assert.match(d.reason, /ライブ専用/);
  // 印のファイルでも同じ
  assert.equal(portGuardDecision({ port: 4317, env: {}, home: tmp, exists: (p) => p.endsWith('reserve-live-port') }).ok, false);
});

test('OFFICE_LIVE=1 なら 4317 は通る', () => {
  assert.equal(portGuardDecision({ port: 4317, env: { OFFICE_RESERVE_LIVE_PORT: '1', OFFICE_LIVE: '1' }, home: tmp, exists: noMarker }).ok, true);
});

test('別ポートは予約があっても起動できる', () => {
  for (const port of [0, 4318, 4390, 50123]) assert.equal(portGuardDecision({ port, env: { OFFICE_RESERVE_LIVE_PORT: '1' }, home: tmp, exists: noMarker }).ok, true);
});

test('予約が無い PC(公開版の利用者)では 4317 を止めない', () => {
  assert.equal(portGuardDecision({ port: 4317, env: {}, home: tmp, exists: noMarker }).ok, true);
});

test('拒否は stderr と記録ファイルに1行残り、EPORTGUARD を投げる', () => {
  const log = path.join(tmp, 'g.log');
  const orig = console.error; console.error = () => {};
  try {
    assert.throws(() => assertPortAllowed({ port: 4317, env: { OFFICE_RESERVE_LIVE_PORT: '1', OFFICE_PORT_GUARD_LOG: log }, home: tmp, exists: noMarker, now: () => 0 }), (e) => e.code === 'EPORTGUARD');
  } finally { console.error = orig; }
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /拒否 port=4317/);
});

test('startServer も、予約された環境で OFFICE_LIVE 無しの 4317 を拒否する(実際には待ち受けない)', async () => {
  const saved = { r: process.env.OFFICE_RESERVE_LIVE_PORT, l: process.env.OFFICE_LIVE, g: process.env.OFFICE_PORT_GUARD_LOG };
  process.env.OFFICE_RESERVE_LIVE_PORT = '1'; delete process.env.OFFICE_LIVE; process.env.OFFICE_PORT_GUARD_LOG = path.join(tmp, 's.log');
  const orig = console.error; console.error = () => {};
  try {
    await assert.rejects(() => startServer({ port: 4317 }), (e) => e.code === 'EPORTGUARD');
  } finally {
    console.error = orig;
    for (const [k, v] of [['OFFICE_RESERVE_LIVE_PORT', saved.r], ['OFFICE_LIVE', saved.l], ['OFFICE_PORT_GUARD_LOG', saved.g]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('試験の起動補助は 4317 を拒否し、別ポート(port:0)は起動できる', async () => {
  await assert.rejects(() => startTestServer({ port: 4317 }), /4317/);
  const s = await startTestServer({ port: 0 });
  try { assert.notEqual(s.port, 4317); assert.equal((await fetch(`http://127.0.0.1:${s.port}/health`)).status, 200); } finally { await s.close(); }
});
