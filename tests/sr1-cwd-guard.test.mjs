// SR-1: ?cwd= の値は、他サイト判定より前に fs へ渡さない。UNC(ネットワーク)パスは fs を呼ばずに断る(Windows の NTLM ハッシュ送出の穴)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';
import { createFloorRegistry, UNKNOWN_ID } from '../lib/floor-registry.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-sr1-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// fs の呼び出しを数える(floor-registry は default import の fs.existsSync などを使う)
function spyFs(fn) {
  const names = ['existsSync', 'statSync', 'lstatSync', 'readdirSync', 'realpathSync'];
  const orig = {}; const calls = [];
  for (const n of names) { orig[n] = fs[n]; fs[n] = function (p, ...a) { calls.push([n, String(p)]); return orig[n].call(this, p, ...a); }; }
  return Promise.resolve().then(fn).then(() => calls, (e) => { throw e; }).finally(() => { for (const n of names) fs[n] = orig[n]; });
}
const uncOnly = (calls) => calls.filter(([, p]) => /^(\\\\|\/\/)/.test(p) || /hostx|evil/i.test(p));

const UNC = ['\\\\hostx\\share\\x', '//hostx/share/x', '\\\\?\\UNC\\hostx\\share\\x', '\\\\.\\pipe\\x'];

async function start() {
  const projectsDir = path.join(tmp, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  return startTestServer({ port: 0, strictFloors: true, allowedRoot: path.join(tmp, 'cp'), dataDir: path.join(tmp, 'data'), projectsDir, openMinIntervalMs: 0 });
}

test('他サイト(Origin / Sec-Fetch-Site)の ?cwd= つき GET・POST は、fs を呼ぶ前に 403', async () => {
  const s = await start();
  try {
    const cwd = encodeURIComponent(path.join(tmp, 'somewhere'));
    const hdrs = [{ Origin: 'http://evil.example' }, { 'Sec-Fetch-Site': 'cross-site' }];
    const calls = await spyFs(async () => {
      for (const h of hdrs) {
        for (const [m, p] of [['GET', '/instruction/next'], ['POST', '/deliverable'], ['POST', '/decision'], ['POST', '/estimate'], ['POST', '/instruction']]) {
          const r = await raw(s.port, `${p}?cwd=${cwd}`, { method: m, headers: { ...h, 'Content-Type': 'application/json' }, body: m === 'POST' ? '{}' : undefined });
          assert.equal(r.status, 403, `${m} ${p} ${JSON.stringify(h)}`);
        }
      }
    });
    assert.deepEqual(calls.filter(([, p]) => p.includes('somewhere')), [], '他サイト由来の cwd で fs を呼んだ');
  } finally { await s.close(); }
});

test('UNC の cwd は fs を呼ばずに断る(409)。/approval・/event(answer)・/approval-check も', async () => {
  const s = await start();
  try {
    const calls = await spyFs(async () => {
      for (const u of UNC) {
        const q = encodeURIComponent(u);
        for (const p of ['/deliverable', '/decision', '/estimate', '/approval']) {
          const r = await raw(s.port, `${p}?cwd=${q}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"t","command":"c"}' });
          assert.ok([400, 409].includes(r.status), `${p} ${u} -> ${r.status}`);
        }
        const g = await raw(s.port, `/instruction/next?cwd=${q}`);
        assert.ok([400, 409].includes(g.status), `GET ${u} -> ${g.status}`);
        await raw(s.port, '/approval-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'ls', cwd: u }) });
        await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'answer', cwd: u, text: 'x' }) });
        await raw(s.port, '/event', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'PreToolUse', cwd: u, sid: 's1' }) });
      }
    });
    assert.deepEqual(uncOnly(calls), [], 'UNC パスで fs を呼んだ');
  } finally { await s.close(); }
});

test('floorOfToolPlace・resolveFloor は UNC の場所で fs を呼ばない', async () => {
  const registry = new Map(); 
  const calls = await spyFs(async () => {
    const reg = createFloorRegistry({ registry: new Map(), allowedRoot: path.join(tmp, 'cp'), baseRoster: { company: 'x', members: [] }, makeFloor: (info) => ({ info }), strict: true, isSafeFolderLabel: () => true });
    for (const u of UNC) {
      const t = reg.floorOfToolPlace(u);
      assert.ok(!t.floor && t.reason, u);
      // POSIX では \\host\... は相対パス扱いで「フロア不明」に出る(実在の階には当たらず、fs も呼ばない)。Windows では断られる。どちらも実在の階にならなければよい
      const r = reg.resolveFloor({ cwd: u });
      assert.ok(!r.floor || r.floor.info.id === UNKNOWN_ID, u);
      const r2 = reg.resolveFloor({ launchDir: u, cwd: u });
      assert.ok(!r2.floor || r2.floor.info.id === UNKNOWN_ID, u);
    }
  });
  void registry;
  assert.deepEqual(uncOnly(calls), []);
});

test('通常の localhost からの cwd 付き(ふつうのパス)は従来どおり階を引ける・引けないなら理由つき 409', async () => {
  const s = await start();
  try {
    const r = await raw(s.port, `/deliverable?cwd=${encodeURIComponent(path.join(tmp, 'nofloor'))}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"title":"t"}' });
    assert.equal(r.status, 409);
    assert.match(r.text, /floor/);
  } finally { await s.close(); }
});
