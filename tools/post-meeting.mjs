// 役員会議・株主総会の記録を .mimamori/meetings.jsonl に1行足す。ネットワークは使わない。
// 使い方: node tools/post-meeting.mjs [--root <プロジェクトのルート>] < 会議.json  (日本語は標準入力の JSON で渡す)
// 入力: { kind:'board'|'agm', why, attendees:[{role,tag,stance,opinion}], decision, minutes, week? }
// パス・URL・鍵らしい文字列が入っていれば、書かずに断る(終了コード 1)。
// ルート: --root > 環境変数 MIMAMORI_ROOT(どちらも明示。そのまま使う) > --cwd > 環境変数 CLAUDE_PROJECT_DIR(起動場所) > 今のフォルダ。
// 明示が無いときは、場所から階の決まり(プロジェクトの根)で根を決める(別の階の cwd から呼んでも別のプロジェクトに書かない・入れ子のフォルダでも根に書く)。
import path from 'node:path';
import { buildMeeting, appendMeeting } from '../lib/meetings.mjs';
import { projectRootOf } from '../lib/floor-registry.mjs';

const at = process.argv.indexOf('--root');
const ci = process.argv.indexOf('--cwd');
const place = (ci >= 0 ? process.argv[ci + 1] : null) || process.env.CLAUDE_PROJECT_DIR || process.cwd();
const explicit = (at >= 0 ? process.argv[at + 1] : null) || process.env.MIMAMORI_ROOT;
if (!explicit && !path.isAbsolute(place)) { process.stderr.write('作業フォルダ(--cwd)は絶対パスにしてください\n'); process.exit(2); }
if (/^[\\/]{2}/.test(explicit || place)) { process.stderr.write('作業フォルダにネットワークの場所は使えません\n'); process.exit(2); }
let root;
try { root = explicit || projectRootOf(place); } catch { process.stderr.write('作業フォルダからプロジェクトの根を決められませんでした\n'); process.exit(2); }

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let input;
try { input = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '')); } catch { input = null; }
if (input === null) { process.stderr.write('標準入力に JSON が必要です\n'); process.exit(2); }

const r = buildMeeting(input);
if (!r.ok) { process.stderr.write(`記録しませんでした: ${r.error}\n`); process.exit(1); }
try { appendMeeting(root, r.entry); } catch { process.stderr.write('書き込めませんでした\n'); process.exit(1); }
process.stdout.write(`[会議 id=${r.entry.id}]\n`, () => process.exit(0));
