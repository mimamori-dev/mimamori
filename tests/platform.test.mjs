import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normPath, browserOpenSpec, findChrome } from '../lib/platform.mjs';
import { findEngineExe } from '../lib/voicevox-launcher.mjs';

test('normPath: Windows と macOS は大文字小文字を区別せず、Linux は区別する', () => {
  assert.equal(normPath('/Home/Example/A', 'win32'), '/home/example/a');
  assert.equal(normPath('/Users/Example/A', 'darwin'), '/users/example/a');
  assert.equal(normPath('/home/Example/A', 'linux'), '/home/Example/A');
});

test('browserOpenSpec: OS ごとの起動コマンド(shell を介さない引数配列)', () => {
  assert.deepEqual(browserOpenSpec('http://127.0.0.1:4317/', 'win32'), { cmd: 'cmd', args: ['/c', 'start', '', 'http://127.0.0.1:4317/'] });
  assert.deepEqual(browserOpenSpec('http://127.0.0.1:4317/', 'darwin'), { cmd: 'open', args: ['http://127.0.0.1:4317/'] });
  assert.deepEqual(browserOpenSpec('http://127.0.0.1:4317/', 'linux'), { cmd: 'xdg-open', args: ['http://127.0.0.1:4317/'] });
});

test('findEngineExe: 非 Windows は指定が無く標準の置き場所にも無ければ null(黙って無効)', () => {
  assert.equal(findEngineExe({ env: { HOME: '/home/example' }, platform: 'linux' }), null);
});

test('findChrome: CHROME_BIN が存在しないファイルなら null', () => {
  assert.equal(findChrome({ CHROME_BIN: '/home/example/none/chrome' }, 'linux'), null);
});

test('restrictToOwner: Windows は icacls で継承を切って自分だけに絞る。それ以外は何もしない', async () => {
  const { restrictToOwner } = await import('../lib/platform.mjs');
  let args = null;
  assert.equal(restrictToOwner('D', { platform: 'win32', user: 'me', run: (c, a) => { args = [c, ...a]; return { status: 0 }; } }), true);
  assert.deepEqual(args, ['icacls', 'D', '/inheritance:r', '/grant:r', 'me:(OI)(CI)F']);
  assert.equal(restrictToOwner('D', { platform: 'win32', user: 'me', run: () => ({ status: 5 }) }), false);
  assert.equal(restrictToOwner('D', { platform: 'win32', user: 'me', run: () => { throw new Error('x'); } }), false);
  assert.equal(restrictToOwner('D', { platform: 'linux', run: () => { throw new Error('no'); } }), true);
});
