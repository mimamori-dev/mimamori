import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { configDir, isNpxCache, isInstalledPackage, resolvePort, serverEnv, writePort, clearPort } from '../lib/install-info.mjs';
import { main as hooksMain, NPX_REFUSAL } from '../tools/install-hooks.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-npxh-'));

test('npx の一時置き場と、npm 経由の導入先を見分ける', () => {
  assert.equal(isNpxCache(String.raw`C:\x\npm-cache\_npx\abc123\node_modules\mimamori`), true);
  assert.equal(isNpxCache('/h/.npm/_npx/abc/node_modules/mimamori'), true);
  assert.equal(isNpxCache('/usr/lib/node_modules/mimamori'), false);
  assert.equal(isNpxCache('/home/u/src/mimamori'), false);
  assert.equal(isInstalledPackage('/usr/lib/node_modules/mimamori'), true);
  assert.equal(isInstalledPackage('/home/u/src/mimamori'), false);
});

test('npx の置き場からの hook 導入は、理由と正しい手順を出して断り、何も書かない', async () => {
  const errs = [];
  const orig = console.error;
  console.error = (m) => errs.push(String(m));
  let code;
  try { code = await hooksMain(['--user', '--yes'], '/h/.npm/_npx/abc/node_modules/mimamori'); } finally { console.error = orig; }
  assert.equal(code, 1);
  assert.match(errs.join('\n'), /npm i -g mimamori/);
  assert.match(errs.join('\n'), /mimamori hooks --user/);
  assert.match(errs.join('\n'), /--demo/);
  assert.equal(errs.join('\n'), NPX_REFUSAL);
});

test('mimamori hooks が bin から install-hooks へ渡る(--dry-run は何も書かない)', () => {
  const dir = tmp();
  const r = spawnSync(process.execPath, [path.join(root, 'bin', 'mimamori.mjs'), 'hooks', '--project', dir, '--dry-run'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--dry-run のため書き込みません/);
  assert.ok(!fs.existsSync(path.join(dir, '.claude')));
});

test('hook のポートは OFFICE_PORT > bin の記録(npm 経由のみ) > 4317', () => {
  const home = tmp();
  const env = { MIMAMORI_HOME: home };
  const installed = '/usr/lib/node_modules/mimamori';
  const cloned = '/home/u/src/mimamori';
  assert.equal(resolvePort({ pkgDir: installed, env }), 4317);
  assert.ok(writePort(4452, env));
  assert.equal(resolvePort({ pkgDir: installed, env }), 4452);
  assert.equal(resolvePort({ pkgDir: cloned, env }), 4317); // clone の人の動きは変えない
  assert.equal(resolvePort({ pkgDir: installed, env: { ...env, OFFICE_PORT: '4585' } }), 4585);
  clearPort(9999, env); // 別の番号の記録は消さない
  assert.equal(resolvePort({ pkgDir: installed, env }), 4452);
  clearPort(4452, env);
  assert.equal(resolvePort({ pkgDir: installed, env }), 4317);
});

test('hook が起こすサーバーは、npm 経由なら bin と同じ保存先とポート。clone は従来どおり', () => {
  const env = { MIMAMORI_HOME: '/tmp/mh' };
  const a = serverEnv({ pkgDir: '/usr/lib/node_modules/mimamori', port: 4452, env });
  assert.equal(a.OFFICE_PORT, '4452');
  assert.equal(a.OFFICE_DATA_DIR, path.join(configDir(env), 'data'));
  assert.equal(a.OFFICE_PROJECTS_DIR, path.join(configDir(env), 'projects'));
  const b = serverEnv({ pkgDir: '/home/u/src/mimamori', port: 4317, env });
  assert.equal(b.OFFICE_DATA_DIR, undefined);
  const c = serverEnv({ pkgDir: '/usr/lib/node_modules/mimamori', port: 1, env: { ...env, OFFICE_DATA_DIR: '/x' } });
  assert.equal(c.OFFICE_DATA_DIR, '/x');
});

test('mimamori hooks --help / -h は、hooks 用の説明を出して終わる(エラーにしない)', () => {
  for (const flag of ['--help', '-h']) {
    const r = spawnSync(process.execPath, [path.join(root, 'bin', 'mimamori.mjs'), 'hooks', flag], { encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.doesNotMatch(r.stdout + r.stderr, /知らない引数/);
    for (const w of ['--user', '--project', '--dry-run', '--uninstall', 'お勧め']) assert.ok(r.stdout.includes(w), w);
  }
});

test('hooks --help は npx の置き場からでも読める', async () => {
  const outs = [];
  const orig = console.log;
  console.log = (m) => outs.push(String(m));
  try { assert.equal(await hooksMain(['--help'], String.raw`C:\x\npm-cache\_npx\abc\node_modules\mimamori`), 0); } finally { console.log = orig; }
  assert.match(outs.join('\n'), /--dry-run/);
});

test('hook が起こすサーバーには、OS に要る変数とサーバーの設定だけを渡す(プロジェクトの根・拡張・階の指定は引き継がない)', () => {
  const env = { PATH: '/bin', USERPROFILE: 'C:/home', OFFICE_DATA_DIR: '/d', OFFICE_PROJECT_ROOT: '/proj', OFFICE_EXT_DIR: '/ext', OFFICE_FLOOR: 'fl-x', OFFICE_PROJECT: 'p', OFFICE_PROJECTS_DIR: '/pp', OFFICE_REMOTE: '1', OFFICE_REMOTE_DIR: '/r', OFFICE_FLOOR_STOW_DAYS: '7', CLAUDE_PROJECT_DIR: '/proj' };
  const e = serverEnv({ pkgDir: '/home/u/src/mimamori', port: 4400, env });
  assert.deepEqual(Object.keys(e).sort(), ['OFFICE_DATA_DIR', 'OFFICE_FLOOR_STOW_DAYS', 'OFFICE_PORT', 'OFFICE_PROJECTS_DIR', 'OFFICE_REMOTE', 'OFFICE_REMOTE_DIR', 'PATH', 'USERPROFILE']);
  assert.equal(e.OFFICE_PORT, '4400');
});
