#!/usr/bin/env node
// 部長を手で替える: フロアごとの上書き(data/bucho-override.json)に、部長の愛称・色・声・口調を書く。書く前に日時つきのバックアップを取る。
// 使い方: node tools/set-bucho.mjs --floor <フォルダのパス または 階の id> --nickname ゲンジ部長 [--color #8fb8e5] [--voice 11] [--tone 落ち着いた] [--data-dir <保存先>]
// 反映はサーバーの再起動後(名簿は起動時に計算するため)。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorKeyOf, readOverrideFile, writeOverrideFile, OVERRIDE_FILE_NAME } from '../lib/boss-override.mjs';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : undefined; };
const fail = (m) => { console.error(m); process.exit(1); };

const floor = arg('floor');
const nickname = (arg('nickname') ?? '').trim();
if (!floor || !nickname) fail('使い方: node tools/set-bucho.mjs --floor <フォルダのパス|階のid> --nickname <愛称> [--color #rrggbb] [--voice 話者番号] [--tone 口調] [--data-dir <保存先>]');
if ([...nickname].length > 20 || /[\\/:<>|"?*\r\n]/.test(nickname)) fail('愛称は20字まで、記号(\\ / : < > | " ? *)は使えません');
const color = arg('color');
if (color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(color)) fail('色は #rrggbb の形で');
const voiceRaw = arg('voice');
const voice = voiceRaw === undefined ? undefined : Number(voiceRaw);
if (voice !== undefined && !(Number.isInteger(voice) && voice >= 0 && voice <= 999)) fail('声(話者番号)は 0〜999 の整数で');
const tone = arg('tone');
if (tone !== undefined && [...tone].length > 20) fail('口調は20字までの短い言葉で');

const dataDir = arg('data-dir') ?? process.env.OFFICE_DATA_DIR ?? path.join(here, 'data');
const f = path.join(path.resolve(dataDir), OVERRIDE_FILE_NAME);
const key = floorKeyOf(floor);
const prev = readOverrideFile(f).floors[key];
const value = { current: { nickname, ...(color ? { color } : {}), ...(voice !== undefined ? { voice } : {}), ...(tone ? { tone } : {}) }, retired: prev?.retired ?? [] };
if (!writeOverrideFile(f, key, value, { backup: true })) fail('書き込めませんでした');
console.log(`部長を「${nickname}」に設定しました(サーバーを再起動すると反映されます)`);
