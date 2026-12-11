import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickLocalJaVoice } from '../public/speech-voice.js';

const net = { name: 'Google 日本語', lang: 'ja-JP', localService: false };
const local = { name: 'Haruka', lang: 'ja-JP', localService: true };

test('PC の中の日本語の声を選ぶ(ネットワークの声が先でも)', () => {
  assert.equal(pickLocalJaVoice([net, local]), local);
});
test('ネットワークの声しか無ければ null', () => {
  assert.equal(pickLocalJaVoice([net]), null);
});
test('localService が未定義の声は選ばない', () => {
  assert.equal(pickLocalJaVoice([{ name: 'x', lang: 'ja-JP' }]), null);
});
test('日本語でない PC の中の声は選ばない', () => {
  assert.equal(pickLocalJaVoice([{ name: 'Zira', lang: 'en-US', localService: true }]), null);
});
test('一覧が空・null・不正でも落ちない', () => {
  assert.equal(pickLocalJaVoice([]), null);
  assert.equal(pickLocalJaVoice(null), null);
  assert.equal(pickLocalJaVoice(undefined), null);
  assert.equal(pickLocalJaVoice([null, { localService: true }]), null);
});

// ---- 0.3.5 段2-C2: 声の選択(一覧・選んだ声が無いとき・読み込み待ち) ----
import { localJaVoices, resolveVoice, waitVoices, parseSaved, voiceKey, VOICE_NOTES } from '../public/speech-voice.js';
const V = (name, lang, localService) => ({ name, lang, localService });
const HARUKA = V('Microsoft Haruka', 'ja-JP', true);
const ICHIRO = V('Microsoft Ichiro', 'ja-JP', true);
const ONLINE = V('Microsoft Nanami Online (Natural)', 'ja-JP', false);
const GOOGLE = V('Google 日本語', 'ja-JP', false);

test('声: 設定の一覧は PC の中の日本語の声だけ(インターネットの声・外国語・localService 不明は出ない)', () => {
  const l = localJaVoices([ONLINE, HARUKA, GOOGLE, V('Zira', 'en-US', true), V('x', 'ja-JP'), ICHIRO, HARUKA]);
  assert.deepEqual(l.map((v) => v.name), ['Microsoft Haruka', 'Microsoft Ichiro']);
  assert.deepEqual(localJaVoices(null), []);
});

test('声: 一覧が空 → 読み込み待ち。読み込み後も空 → 無い。オンライン声しか無い → 無い(使わない)', () => {
  assert.equal(resolveVoice([], null, false).status, 'loading');
  assert.equal(resolveVoice([], null, true).status, 'none');
  assert.equal(resolveVoice([ONLINE, GOOGLE], null, false).status, 'none', '声は来ているが使えるものが無い');
  assert.equal(resolveVoice([ONLINE], null, true).voice, null);
});

test('声: 選んだ声が無いときは黙って替えず、missing で知らせる。見つかれば ok', () => {
  const saved = JSON.stringify({ name: 'Microsoft Ichiro', lang: 'ja-JP' });
  const r = resolveVoice([HARUKA, ICHIRO], saved);
  assert.equal(r.status, 'ok'); assert.equal(r.voice, ICHIRO);
  const gone = resolveVoice([HARUKA], saved);
  assert.equal(gone.status, 'missing'); assert.equal(gone.voice, HARUKA);
  assert.equal(VOICE_NOTES.missing, '選んだ声がこのブラウザに無いため、ふだんの声で読み上げています');
  // 選んだのがオンライン声(今は使えない)でも、一覧に無いので missing
  assert.equal(resolveVoice([HARUKA, ONLINE], JSON.stringify({ name: ONLINE.name, lang: 'ja-JP' })).status, 'missing');
  assert.equal(resolveVoice([HARUKA], null).status, 'ok');
  assert.equal(parseSaved('{bad'), null);
  assert.equal(parseSaved(JSON.stringify({ name: 'a', lang: 'ja-JP' })).name, 'a');
  assert.equal(voiceKey(HARUKA), 'Microsoft Haruka|ja-JP');
});

test('声: 一覧の読み込みを待つ(voiceschanged か上限)', async () => {
  const ls = new Map();
  let voices = [];
  const ss = { getVoices: () => voices, addEventListener: (t, f) => ls.set(t, f), removeEventListener: (t) => ls.delete(t) };
  const p = waitVoices(ss, { timeoutMs: 10000 });
  voices = [HARUKA]; ls.get('voiceschanged')();
  assert.deepEqual(await p, { voices: [HARUKA], loaded: true });
  assert.equal(ls.size, 0, '待ち終わったら聞くのをやめる');
  // 来ないときは上限で終わる
  let fire = null;
  const t = waitVoices({ getVoices: () => [], addEventListener() {}, removeEventListener() {} }, { timeoutMs: 5, timers: { setTimeout: (f, ms) => (fire = setTimeout(f, ms)), clearTimeout } });
  assert.deepEqual(await t, { voices: [], loaded: false });
  // 最初から入っていれば待たない
  assert.equal((await waitVoices({ getVoices: () => [HARUKA] })).loaded, true);
});
