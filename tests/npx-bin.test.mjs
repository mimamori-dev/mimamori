import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configDir, pickPort, seedProjects } from '../bin/mimamori.mjs';
import { packageDir } from '../office-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('設定フォルダは OS ごとに利用者のホーム配下', () => {
  assert.equal(configDir({}, 'win32', 'C:\Users\example'), path.join('C:\Users\example', 'AppData', 'Roaming', 'mimamori'));
  assert.equal(configDir({ APPDATA: 'D:\roaming' }, 'win32', 'C:\Users\example'), path.join('D:\roaming', 'mimamori'));
  assert.equal(configDir({}, 'darwin', '/Users/example'), path.join('/Users/example', 'Library', 'Application Support', 'mimamori'));
  assert.equal(configDir({}, 'linux', '/home/example'), path.join('/home/example', '.config', 'mimamori'));
  assert.equal(configDir({ XDG_CONFIG_HOME: '/home/example/cfg' }, 'linux', '/home/example'), path.join('/home/example/cfg', 'mimamori'));
  assert.equal(configDir({ MIMAMORI_HOME: '/tmp/x' }, 'linux', '/home/example'), path.resolve('/tmp/x'));
});

test('希望ポートが空いていればそれ、塞がっていれば別の空きポート', async () => {
  assert.equal(await pickPort(4999, async () => true, async () => 1), 4999);
  assert.equal(await pickPort(4999, async () => false, async () => 45678), 45678);
});

test('初回だけ demo と _template を写し、2回目は触らない', () => {
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-seed-')), 'projects');
  assert.equal(seedProjects(dest), true);
  assert.ok(fs.existsSync(path.join(dest, 'demo', 'project.json')));
  assert.ok(!fs.existsSync(path.join(dest, 'apps')));
  fs.writeFileSync(path.join(dest, 'demo', 'project.json'), '{"edited":true}');
  assert.equal(seedProjects(dest), false);
  assert.equal(fs.readFileSync(path.join(dest, 'demo', 'project.json'), 'utf8'), '{"edited":true}');
});

test('依存の場所を解決できる', () => {
  assert.ok(fs.existsSync(path.join(packageDir('three'), 'build')));
  assert.ok(fs.existsSync(path.join(packageDir('qrcode-generator'), 'dist')));
});

test('package.json は公開できる形(private なし・bin・files に個人物なし)', () => {
  const p = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(p.private, undefined);
  assert.equal(p.bin.mimamori, 'bin/mimamori.mjs');
  assert.match(fs.readFileSync(path.join(root, 'bin', 'mimamori.mjs'), 'utf8'), /^#!\/usr\/bin\/env node/);
  assert.equal(p.repository.url, 'git+https://github.com/mimamori-dev/mimamori.git');
  for (const f of p.files) assert.ok(!/^(data|projects\/?|\.env)/.test(f) || /^projects\/(demo|_template)\/$/.test(f), f);
  assert.ok(p.engines.node.includes('>=20'));
});

test('bin を起動すると URL を出し、データを MIMAMORI_HOME に作る', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-home-'));
  const port = 4451;
  const child = spawn(process.execPath, [path.join(root, 'bin', 'mimamori.mjs'), '--port', String(port), '--no-open'], { env: { ...process.env, MIMAMORI_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  try {
    const deadline = Date.now() + 15_000;
    while (!out.includes(`http://127.0.0.1:${port}/`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(out.includes(`http://127.0.0.1:${port}/`), out);
    const res = await fetch(`http://127.0.0.1:${port}/vendor/three/three.module.js`);
    assert.equal(res.status, 200);
    assert.ok(fs.existsSync(path.join(home, 'data')));
    assert.ok(fs.existsSync(path.join(home, 'projects', 'demo')));
    assert.ok(!out.includes(os.homedir()), '出力に実際のホームパスが出ない');
  } finally {
    child.kill();
    await new Promise((r) => child.on('exit', r));
  }
});

test('--demo は「起動しています」を出し、デモの URL を出す(設定フォルダは作らない)', async () => {
  const home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-demo-home-')), 'cfg');
  const port = 4452;
  const child = spawn(process.execPath, [path.join(root, 'bin', 'mimamori.mjs'), '--demo', '--port', String(port), '--no-open'], { env: { ...process.env, MIMAMORI_HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  try {
    const deadline = Date.now() + 20_000;
    while (!out.includes(`http://127.0.0.1:${port}/?demo=1`) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    assert.ok(out.includes('起動しています'), out);
    assert.ok(out.includes(`http://127.0.0.1:${port}/?demo=1`), out);
    assert.ok(!fs.existsSync(home), 'デモは設定フォルダを作らない');
    assert.ok(!out.includes(os.homedir()), '出力に実際のホームパスが出ない');
  } finally {
    child.kill();
    await new Promise((r) => child.on('exit', r));
  }
});

test('--help に --demo の説明があり、通常起動も「起動しています」を出す', async () => {
  const help = await new Promise((resolve) => { const c = spawn(process.execPath, [path.join(root, 'bin', 'mimamori.mjs'), '--help']); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('exit', () => resolve(o)); });
  assert.match(help, /--demo/);
  assert.match(fs.readFileSync(path.join(root, 'bin', 'mimamori.mjs'), 'utf8'), /起動しています/);
});
