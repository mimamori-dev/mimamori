// 0.3.3 の見た目の手直し(窓の社員と吹き出し・直接フロアへ・エレベーターの短縮・帯・同じ色の知らせ)。DOM を使わない部分とファイルの中身で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowSay, WINDOW_SAY, litWindows, soleFloorKey, BAR_DROP_ORDER } from '../public/building.js';
import { sameColorFloors } from '../public/settings-building.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const pub = (n) => fs.readFileSync(path.join(dir, '..', 'public', n), 'utf8');
const tile = (key, status, staff = 3) => ({ key, name: 'C:\\Users\\example\\secret-proj', staff, status, alert: null, alertCount: 0 });

test('窓の吹き出しは決まった言葉だけで、灯っている窓に出る。休みのフロアには出さない', () => {
  const all = Object.values(WINDOW_SAY).flat();
  for (const status of ['working', 'waiting', 'error']) {
    for (let t = 0; t < 60000; t += 7000) {
      const f = tile('fl-0000000001', status);
      const s = windowSay(f, 2, t);
      assert.ok(s, status);
      assert.ok(all.includes(s.text), s.text);
      assert.ok(litWindows(f).includes(s.win));
      assert.ok(!s.text.includes('example'), 'フロア名などサーバーの文字は入れない');
    }
  }
  assert.equal(windowSay(tile('fl-0000000001', 'idle'), 1, 0), null);
  assert.equal(windowSay(tile('fl-0000000001', 'working', 0), 1, 0), null);
});

test('窓の社員の絵は固定の SVG で、文字は textContent で入れる', () => {
  const js = pub('building.js');
  assert.match(js, /function charSvg\(i\)/);
  assert.doesNotMatch(js, /\.innerHTML\s*=/);
});

test('フロアが1つだけ、または今動いているフロアが1つだけなら、最初はそのフロアへ直接入る', () => {
  assert.equal(soleFloorKey([tile('demo-1', 'idle')]), 'demo-1');
  assert.equal(soleFloorKey([tile('demo-1', 'idle'), tile('demo-2', 'working')]), 'demo-2');
  assert.equal(soleFloorKey([tile('demo-1', 'waiting'), tile('demo-2', 'working')]), null);
  assert.equal(soleFloorKey([tile('demo-1', 'idle'), tile('demo-2', 'idle')]), null);
  assert.equal(soleFloorKey([]), null);
  assert.match(pub('app.js'), /const key = soleFloorKey\(summary\.floors\);/);
});

test('エレベーターの演出は2秒以内で開き、押すと飛ばせる', () => {
  const app = pub('app.js');
  const ms = Number(/const LIFT_MAX_MS = (\d+);/.exec(app)?.[1]);
  assert.ok(ms > 0 && ms <= 2000, String(ms));
  assert.match(app, /setTimeout\(open, LIFT_MAX_MS\)/);
  assert.match(app, /l\.root\.onclick = open;/);
});

test('上の帯: 確認待ちは社名のすぐ後。入りきらない数字は丸ごと隠し、確認待ちは隠さない', () => {
  const js = pub('building.js');
  assert.match(js, /head,\s*waitStat\(b, summary\),/);
  assert.ok(!BAR_DROP_ORDER.includes('.bb-wait'));
  assert.doesNotMatch(pub('building.css'), /mask-image/);
});

test('フロアの色: ほかのフロアと同じ色(おまかせの色を含む)なら、その階を知らせる', () => {
  const d = sameColorFloors([{ index: 0, value: 'sky' }, { index: 1, value: '' }, { index: 2, value: 'peach' }]);
  // おまかせの 2F は「そら」(階の順の2番目)なので 1F と同じ
  assert.deepEqual(d.get(0), [2]);
  assert.deepEqual(d.get(1), [1]);
  assert.equal(d.get(2), undefined);
  assert.equal(sameColorFloors([{ index: 0, value: '' }, { index: 1, value: '' }]).size, 0);
});

test('PC の「絵だけ表示」は表と数字を隠し、フロアを出るときに外す', () => {
  assert.match(pub('mobile.js'), /classList\.toggle\('stage-only', on\)/);
  assert.match(pub('style.css'), /body\.stage-only #leftcol/);
  assert.match(pub('floor.js'), /'stage-only'\)/);
});
