import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRecentWriter, loadRecent } from '../lib/recent-events.mjs';
import { publicSnapshot } from '../lib/public-view.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-rf-'));

test('復元用の合図: 最後の返答(answer)と jobKey はディスクに残さない。席の復元に要る項目は残る', () => {
  const dir = tmp();
  try {
    const now = Date.now();
    const w = createRecentWriter({ dir, id: 'fl-r', now: () => now });
    w.push({ ts: now, kind: 'stop', agentId: null, agentType: null, answer: 'ANSWERSECRET', text: '' });
    w.push({ ts: now, kind: 'tool', agentId: 'a1', agentType: 'x', jobKey: 'JOBKEYSECRET', text: '' });
    w.flush();
    const raw = fs.readFileSync(w.file, 'utf8');
    assert.doesNotMatch(raw, /ANSWERSECRET|JOBKEYSECRET|answer|jobKey/);
    const list = loadRecent(w.file, now);
    assert.equal(list.length, 2);
    assert.equal(list[1].agentId, 'a1');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('標準の表示: pcJobs の題は空(利用者が書いた題を出さない)', () => {
  const snap = { pcJobs: [{ id: 'j1', title: 'ACMECORP-SECRETPROJ', worker: 'x', percent: 10 }] };
  const out = publicSnapshot(snap);
  assert.ok(!JSON.stringify(out).includes('SECRETPROJ'));
  assert.equal(out.pcJobs[0].title, '');
});

test('hooks: 先頭に BOM がある settings.json も壊れた扱いにしない', () => {
  const dir = tmp();
  try {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    const f = path.join(dir, '.claude', 'settings.json');
    fs.writeFileSync(f, '\uFEFF{"theme":"dark"}', 'utf8');
    const r = spawnSync(process.execPath, [path.join(root, 'tools', 'install-hooks.mjs'), '--project', dir, '--dry-run'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stderr, /壊れた/);
    assert.match(r.stdout, /--dry-run のため書き込みません/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
