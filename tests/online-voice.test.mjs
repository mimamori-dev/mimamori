import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { localJaVoices, resolveVoice, onlineAllowed, isOnlineJa, ownScreen } from '../public/speech-voice.js';

// 0.3.5 バッチ3: インターネットの声(既定オフ。確認の文に「はい」と答えた自分用の表示だけ)
const V = [
  { name: 'Microsoft Ayumi - Japanese (Japan)', lang: 'ja-JP', localService: true },
  { name: 'Google 日本語', lang: 'ja-JP', localService: false },
  { name: 'Microsoft 七海 Online (Natural)', lang: 'ja-JP', localService: false },
  { name: 'Microsoft Zira', lang: 'en-US', localService: true },
  { name: 'Unknown ja', lang: 'ja-JP' },
];
test('既定は PC の中の日本語の声だけ', () => {
  assert.deepEqual(localJaVoices(V).map((v) => v.name), ['Microsoft Ayumi - Japanese (Japan)']);
  assert.equal(resolveVoice(V, null, true).list.length, 1);
});
test('オンのときだけ localService=false の日本語の声も出る(未定義・英語は出ない)。ふだんの声は PC の中の声', () => {
  const r = resolveVoice(V, null, true, { online: true });
  assert.deepEqual(r.list.map((v) => v.name).sort(), ['Google 日本語', 'Microsoft Ayumi - Japanese (Japan)', 'Microsoft 七海 Online (Natural)'].sort());
  assert.equal(r.voice.localService, true);
  assert.ok(V.filter(isOnlineJa).length === 2);
});
test('オフに戻すと、選んでいたオンライン声は無い扱い(ふだんの声に替え、注意を出す)', () => {
  const saved = { name: 'Google 日本語', lang: 'ja-JP' };
  assert.equal(resolveVoice(V, saved, true, { online: true }).voice.name, 'Google 日本語');
  const off = resolveVoice(V, saved, true, { online: false });
  assert.equal(off.status, 'missing');
  assert.equal(off.voice.localService, true);
});
test('同意(はい)と自分用の表示の両方がそろったときだけ使える。撮影・スマホは同意が保存されていても不可', () => {
  assert.equal(onlineAllowed({ consent: true, own: true }), true);
  assert.equal(onlineAllowed({ consent: true, own: false }), false);
  assert.equal(onlineAllowed({ consent: false, own: true }), false);
  assert.equal(onlineAllowed({ consent: undefined, own: true }), false);
});
test('画面の配線: 確認文を出さずにはオンにならない。オンの保存は「はい」だけ。欄は自分用だけ', () => {
  const s = fs.readFileSync(new URL('../public/speech.js', import.meta.url), 'utf8');
  const f = fs.readFileSync(new URL('../public/floor.js', import.meta.url), 'utf8');
  assert.match(s, /if \(olBox\.checked\) \{ e\.preventDefault\(\); olConfirm\.hidden = false;/);
  assert.equal((s.match(/lsSet\(KEY_ONLINE, '1'\)/g) ?? []).length, 1);
  assert.match(s, /tts-online-yes'\)\?\.addEventListener\('click', \(\) => \{ lsSet\(KEY_ONLINE, '1'\)/);
  assert.match(s, /olRow\.hidden = !ownNow\(\)/);
  assert.match(s, /\{ online: onlineOn\(\) \}/);
  assert.match(f, /読み上げる文が Google や Microsoft など外のサーバーに送られます。内容に注意してください。それでもオンにしますか/);
  assert.match(f, /id="tts-online" type="checkbox">/);
  assert.doesNotMatch(f, /id="tts-online" type="checkbox" checked/);
});

test('自分用の画面: Cookie だけでは足りず、snapshot が PC 用(遠隔でなく本文あり)のときだけ', () => {
  const pc = { inbox: { canSend: true }, talk: [] };
  assert.equal(ownScreen({ cookieOwn: true, snap: pc }), true);
  assert.equal(ownScreen({ cookieOwn: true, snap: null }), false);
  assert.equal(ownScreen({ cookieOwn: true, snap: { inbox: { canSend: false }, talk: [] } }), false);
  assert.equal(ownScreen({ cookieOwn: true, snap: { inbox: { canSend: true } } }), false);
  assert.equal(ownScreen({ cookieOwn: false, snap: pc }), false);
  assert.equal(onlineAllowed({ consent: true, own: ownScreen({ cookieOwn: true, snap: { inbox: { canSend: false }, talk: [] } }) }), false);
});
