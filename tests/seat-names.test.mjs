import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState, snapshot as snapshotAny } from '../lib/state.mjs';
import { publicSnapshot, createViewPolicy } from '../lib/public-view.mjs';
import { createRedactor } from '../lib/redact.mjs';

// PR-01: 定義名「auditor」が名簿に無くても、access-auditor・cost-auditor など区切り付きの席 id が壊れない。
// 17人以上の名簿でも、全員が席か休み席に重ならず出る
const TYPES = ['access-auditor', 'cost-auditor', 'privacy-checker', 'qa-tester', 'domain-reviewer', 'numbers-checker', 'deliverable-reviewer', 'compliance-checker', 'pc-impact-checker', 'video-viewer-a', 'video-viewer-b', 'video-viewer-c', 'video-youtuber', 'pr-metrics', 'verify-operator', 'verify-hunter', 'impl-1', 'impl-2'];
const mem = (type, i, rest) => ({ type, nickname: `N${i}`, name: `役${i}`, dept: rest ? '休み席' : '制作部', color: '#111', ...(rest ? { rest: true } : {}) });

test('PR-01: 18人の名簿(休み席含む)で、auditor の別名があっても全員の席 id が一意に残り、席・休み席に出る', () => {
  const members = TYPES.slice(0, 12).map((t, i) => mem(t, i, false));
  const restMembers = TYPES.slice(12).map((t, i) => mem(t, i + 12, true));
  const st = createState({ company: 'c', members, restMembers });
  const snap = snapshotAny(st, Date.now(), { local: true });
  const policy = createViewPolicy({ rosters: [{ company: 'c', members: [...members, ...restMembers] }] });
  const redactor = createRedactor({ aliasIds: new Map([['auditor', '担当1']]) });
  const out = redactor.deep(publicSnapshot(snap, policy));
  const seats = out.members.map((m) => m.seat);
  assert.equal(new Set(seats).size, TYPES.length, seats.join(','));
  for (const t of TYPES) assert.ok(seats.includes(t), `${t} が席・休み席から消えた`);
  assert.equal(out.members.filter((m) => m.rest).length, 6);
});

import { speakerForSeat, voicePool, cleanSeat, seatHash, FALLBACK_NOTICE } from '../public/speech-seat.js';
import { applyEvent } from '../lib/state.mjs';
import fs from 'node:fs';

// VO-: 席の名前で話者を自動で決める。同じ席はいつも同じ声
const LIST = [{ name: 'A', styles: [{ id: 3 }, { id: 4 }] }, { name: 'B', styles: [{ id: 8 }] }, { name: 'C', styles: [{ id: 10 }, { id: 11 }] }, { name: 'D', styles: [{ id: 14 }] }];

test('VO-01: voicePool は話者1人につき先頭のスタイルだけ。不正な値は落とす', () => {
  assert.deepEqual(voicePool(LIST), [3, 8, 10, 14]);
  assert.deepEqual(voicePool(null), []);
  assert.deepEqual(voicePool([{ styles: [] }, { styles: [{ id: -1 }] }, { styles: [{ id: '5' }] }]), []);
});
test('VO-02: 同じ席は常に同じ話者・席が違えば散らばる・部長と席なしは選んだ声', () => {
  const pool = voicePool(LIST);
  for (const t of TYPES) assert.equal(speakerForSeat(t, pool, 11), speakerForSeat(t, pool, 11));
  const used = new Set(TYPES.map((t) => speakerForSeat(t, pool, 11)));
  assert.ok(used.size >= 3, [...used].join(','));
  for (const t of TYPES) assert.ok(pool.includes(speakerForSeat(t, pool, 11)));
  assert.equal(speakerForSeat('bucho', pool, 11), 11);
  assert.equal(speakerForSeat(null, pool, 11), 11);
  assert.equal(speakerForSeat('x y<>', pool, 11), 11); // 安全な文字でない席名は使わない
  assert.equal(speakerForSeat('qa-tester', [], 11), 11); // 候補が取れなければ選んだ声
  assert.equal(seatHash('qa-tester'), seatHash('qa-tester'));
});
test('VO-03: 席名は安全な短い文字だけ。標準の声に落ちるときの文言は固定', () => {
  assert.equal(cleanSeat('access-auditor'), 'access-auditor');
  assert.equal(cleanSeat('C:\\Users\\x'), null);
  assert.equal(cleanSeat('a'.repeat(65)), null);
  assert.equal(FALLBACK_NOTICE, 'VOICEVOXに繋がらないため標準の声で読みます');
  assert.ok(fs.readFileSync(new URL('../public/floor.js', import.meta.url), 'utf8').includes(FALLBACK_NOTICE));
  assert.ok(fs.readFileSync(new URL('../public/speech.js', import.meta.url), 'utf8').includes("getElementById('tts-fallback')"));
});
test('VO-04: 発言・相談回答は席の名前を持ち、標準の表示でも許可リストの席名か別名だけ(本文は固定文のまま)', () => {
  const ms = [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル', color: '#f2c879' }, mem('qa-tester', 1, false)];
  const st = createState({ company: 'c', members: ms });
  applyEvent(st, { ts: 1, kind: 'say', agentId: null, text: '秘密の本文' });
  applyEvent(st, { ts: 2, kind: 'answer', question: 'q', answer: '秘密の答え' });
  const snap = snapshotAny(st, Date.now(), { local: true });
  assert.ok(snap.talk[0].seat && snap.answers[0].seat);
  const out = publicSnapshot(snap, createViewPolicy({ rosters: [{ company: 'c', members: ms }] }));
  assert.equal(out.talk[0].seat, snap.talk[0].seat);
  assert.ok(!JSON.stringify(out).includes('秘密の'));
  const out2 = publicSnapshot({ ...snap, talk: [{ ts: 1, who: 'x', seat: 'C:\\Users\\alice\\p', text: 't' }] });
  assert.equal(out2.talk[0].seat, null);
});

test('VO-05: 読み上げON・VOICEVOX不通なら、発言を待たず「標準の声で読みます」を出す条件', async () => {
  const { fallbackVisible } = await import('../public/speech-seat.js');
  assert.equal(fallbackVisible({ on: true, isRemote: false, vvRunning: false }), true);
  assert.equal(fallbackVisible({ on: true, isRemote: false, vvRunning: true }), false);
  assert.equal(fallbackVisible({ on: true, isRemote: false, vvRunning: null }), false); // まだ見ていない
  assert.equal(fallbackVisible({ on: false, isRemote: false, vvRunning: false }), false);
  assert.equal(fallbackVisible({ on: true, isRemote: true, vvRunning: false }), false); // スマホ・遠隔
  const src = fs.readFileSync(new URL('../public/speech.js', import.meta.url), 'utf8');
  assert.ok(src.includes('if (!isRemote) void vvRefresh(); } else { stopAll(); }'), 'ONにした直後に状態を見る');
  assert.match(src, /vvRunning = false; syncFallback\(\)/, '確認できないときも不通として出す');
});

test('上の欄の役職名の title は全文: 名札で切った役割名の「切る前」を roleFull で持ち、短いものは持たない', async () => {
  const { fullLabelOf, labelOf } = await import('../lib/roster-from-folder.mjs');
  assert.equal(labelOf('部長(Claude本体)。指示役', 'x'), '部長(Claude…');
  assert.equal(fullLabelOf('部長(Claude本体)。指示役', 'x'), '部長(Claude本体)');
  assert.equal(fullLabelOf('実装担当。コードを書く', 'x'), undefined);
});
