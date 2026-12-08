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
