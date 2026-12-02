// フロア名の設定欄: 空欄で保存すると付けた名前を外し、撮影モードでは「第N開発部」、自分用の表示ではフォルダ名に戻る。値はすべて架空
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry } from '../lib/floor-registry.mjs';
import { FLOOR_NAME_EMPTY } from '../public/settings-building.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-name-reset-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };

test('clearFloorName で付けた名前を外し、保存したファイルにも残さない', () => {
  const dataDir = path.join(tmp, 'data');
  const reg = createFloorRegistry({ registry: new Map(), allowedRoot: path.join(tmp, 'cp'), dataDir, baseRoster: base, strict: true, makeFloor: (info) => ({ info }), isSafeFolderLabel: () => true });
  const d = path.join(tmp, 'work', 'sample-app'); fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  const f = reg.resolveFloor({ cwd: d }).floor;
  assert.equal(reg.setFloorName(f.info.id, '企画部'), '企画部');
  assert.equal(reg.nameOf(f.info.id), '企画部');
  assert.equal(reg.clearFloorName(f.info.id), '');
  assert.equal(reg.customNameOf(f.info.id), null);
  assert.equal(reg.nameOf(f.info.id), '第1開発部');
  assert.equal(reg.ownNameOf(f.info.id), 'sample-app');
  const saved = fs.readdirSync(dataDir, { recursive: true }).map((n) => path.join(dataDir, n)).filter((p) => p.endsWith('.json') && fs.statSync(p).isFile()).map((p) => fs.readFileSync(p, 'utf8')).join('\n');
  assert.equal(saved.includes('企画部'), false);
});

test('設定欄に、空欄で元に戻ることを書く', () => {
  assert.match(FLOOR_NAME_EMPTY, /空欄/);
  assert.match(FLOOR_NAME_EMPTY, /第N開発部/);
});
