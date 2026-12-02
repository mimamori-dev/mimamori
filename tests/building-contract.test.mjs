import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkBuildingSummary, checkBuildingDaily, checkTimeline, checkFloorTile } from '../lib/building-contract.mjs';

const fx = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8'));

test('見本は契約の検証に通る', () => {
  for (const f of ['building-summary.json', 'building-summary-many.json', 'building-summary-empty.json']) assert.deepEqual(checkBuildingSummary(fx(f)), [], f);
  assert.deepEqual(checkBuildingDaily(fx('building-daily.json')), []);
  assert.deepEqual(checkTimeline(fx('building-timeline.json')), []);
});

test('想定外の項目・不正な値は検証で落ちる', () => {
  const s = fx('building-summary.json');
  s.floors[0].folderName = 'x';
  assert.ok(checkBuildingSummary(s).length > 0, '標準の表示に folderName は載らない');
  assert.deepEqual(checkBuildingSummary(s, { own: true }), []);
  const t = fx('building-summary.json').floors[0];
  assert.ok(checkFloorTile({ ...t, status: 'busy' }).length > 0);
  assert.ok(checkFloorTile({ ...t, key: 'fl-xyz' }).length > 0);
  assert.ok(checkFloorTile({ ...t, path: 'C:/x' }).length > 0);
  const tl = fx('building-timeline.json'); tl.floors[0].slots[3] = 9;
  assert.ok(checkTimeline(tl).length > 0);
});

test('デモ3フロアの見本は標準の表示で通り、folderName 入りの見本は自分用の表示だけで通る', () => {
  assert.deepEqual(checkBuildingSummary(fx('building-demo-summary.json')), []);
  const own = fx('building-summary-own.json');
  assert.ok(checkBuildingSummary(own).length > 0, '標準の表示に folderName は載らない');
  assert.deepEqual(checkBuildingSummary(own, { own: true }), []);
});
