// 動画・画面確認用: 架空の役員会議(または株主総会)を、指定したルートの .mimamori/ に書く。ネットワークは使わない。
// 使い方: node tools/demo-meeting.mjs --root <フロアのルート> [--kind board|agm] [--attendees 4]
//   既定は board・出席者4人。書いた会議は「いま」の時刻なので、画面を開いている間に数秒で上演が始まる(新しい会議を10分以内に1回だけ)。
//   同じルートでもう一度上演したいときは、もう一度このコマンドを実行する(会議の id は毎回新しい)。
// 内容は全部架空。実名・パス・URL は入れない(入れると記録の検証で断られる)。
import path from 'node:path';
import { buildMeeting, appendMeeting, ROLE_NAMES } from '../lib/meetings.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const root = path.resolve(arg('--root', process.env.MIMAMORI_ROOT || process.cwd()));
const kind = arg('--kind', 'board') === 'agm' ? 'agm' : 'board';
const n = Math.max(1, Math.min(10, Number(arg('--attendees', '4')) || 4));

const VOICES = [
  { stance: 'do', tag: 'do-value', opinion: '見守りの画面が分かりやすくなるので、進めたいです' },
  { stance: 'reshape', tag: 'reshape-scope', opinion: 'まず待機の欄だけに絞れば、今週中に終わります' },
  { stance: 'do', tag: 'do-safe', opinion: '伏せ字の確認が済んでいるので、安全に出せます' },
  { stance: 'stop', tag: 'stop-later', opinion: '公開前の確認が先なので、今は見送りたいです' },
  { stance: 'reshape', tag: 'reshape-safe', opinion: '撮影用の表示でも崩れないか、確認を足したいです' },
];
const attendees = Array.from({ length: n }, (_, i) => ({ role: ROLE_NAMES[(i + 1) % ROLE_NAMES.length], ...VOICES[i % VOICES.length] }));
const decision = kind === 'agm' ? 'approve' : 'reshape';
const r = buildMeeting({ kind, why: kind === 'agm' ? 'weekly' : 'feature', attendees, decision, minutes: kind === 'agm' ? '今週の成績を確かめ、承認した' : '範囲を絞って、小さく始めることにした' });
if (!r.ok) { process.stderr.write(`会議を作れませんでした: ${r.error}\n`); process.exit(1); }
appendMeeting(root, r.entry);

process.stdout.write(`[デモの会議 id=${r.entry.id} kind=${kind} 出席者=${n}人]\n`);
