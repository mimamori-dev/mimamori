// 画面から送られた社長の指示を待ち、届いたら標準出力に出して終了する(127.0.0.1 のみに接続)。
// 標準出力には指示以外を出さない。サーバーが無い間は 5 秒おきに再試行する。
// 受け取った id は小さな記録ファイルに覚え、同じ id が再配達されても二度は出さない。次の待ち受けで ack を付けて受け取りを知らせる。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolFloor, withQuery, floorRefusal, tagOf } from '../lib/tool-floor.mjs';
import { projectRootOf } from '../lib/floor-registry.mjs';

const port = Number(process.env.OFFICE_PORT ?? 4317);
const waitSec = Number(process.env.OFFICE_WAIT_SEC ?? 25);
const retryMs = Number(process.env.OFFICE_RETRY_MS ?? 5000);
if (!Number.isInteger(port) || port < 1 || port > 65535) process.exit(2);

const SEEN_MAX = 200;
const ACK_MAX = 20; // サーバーが1回に受ける数と同じ
const ID_OK = /^[A-Za-z0-9_-]{1,100}$/;
// 待ち受ける階: 環境変数(OFFICE_FLOOR・OFFICE_PROJECT) > --cwd > 起動場所(CLAUDE_PROJECT_DIR) > 今のフォルダ。サーバーが場所から階を決め、その階の受け箱だけを待つ。
// 階の指定が無い待ち受けは受け付けられない(サーバーが断る)。どの階の指示も溜めたり、別の階の待ち受けに回したりしない
const tf = toolFloor({ argv: process.argv.slice(2) });
if (tf.error) { process.stderr.write(`階を決められませんでした: ${tf.error}\n`); process.exit(2); }
// 記録ファイル: 明示の指定、データ置き場、どちらも無ければ一時フォルダ(ポート+階ごと。場所は名前に出さずハッシュにする)
let floorTag;
try { floorTag = tagOf(tf.floor ?? projectRootOf(tf.place)); } catch { process.stderr.write('階を決められませんでした: 作業フォルダから根を決められません\n'); process.exit(2); }
const seenFile = process.env.OFFICE_WAIT_SEEN_FILE
  || path.join(process.env.OFFICE_DATA_DIR || os.tmpdir(), `mimamori-wait-seen-${port}-${floorTag}.json`);

// 読めない・壊れているときは空から(待ち受けは止めない)
function loadSeen() {
  try {
    const j = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
    const ids = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && ID_OK.test(x)) : []);
    return { seen: ids(j?.seen).slice(-SEEN_MAX), ack: ids(j?.ack).slice(-ACK_MAX) };
  } catch { return { seen: [], ack: [] }; }
}
// 書けなくても続ける(重複排除はこの実行の間だけになる)。id だけで本文は書かない
// 同じポートの待ち受けが同時に動いていても互いの記録を消さないよう、書く直前のファイルの中身と合わせる
function saveSeen(m) {
  try {
    const cur = loadSeen();
    m.seen = [...cur.seen.filter((x) => !m.seen.includes(x)), ...m.seen];
  } catch { /* ignore */ }
  try {
    fs.mkdirSync(path.dirname(seenFile), { recursive: true });
    const tmp = `${seenFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, seen: m.seen.slice(-SEEN_MAX), ack: m.ack.slice(-ACK_MAX) }), { mode: 0o600 });
    fs.renameSync(tmp, seenFile);
  } catch { /* ignore */ }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let refusedOnce = false;
// 指示があれば { id, text, source? }、時間切れ(204)なら 'empty'、接続できない等は null(例外にしない)
function fetchNext(ack) {
  // ack= は空でも付ける。付けると「確認が来るまで消さない・確認の無い渡し済みは戻す」動きになる(受け取った直後に切れても指示が失われない)
  const q = `&ack=${ack.map(encodeURIComponent).join(',')}`;
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: withQuery(`/instruction/next?wait=${waitSec}${q}`, tf.query), timeout: (waitSec + 10) * 1000 }, (res) => {
      if (res.statusCode === 409) {
        // 階を決められない(その場所の階がまだ無いなど)。待ち受けは止めず、理由を標準エラーに1回だけ出して、次の試行(階ができれば届く)を待つ
        const cs = []; res.on('data', (c) => cs.push(c));
        res.on('end', () => { const why = floorRefusal(409, Buffer.concat(cs).toString('utf8')); if (why && !refusedOnce) { refusedOnce = true; process.stderr.write(`待ち受けの階を決められません: ${JSON.parse(Buffer.concat(cs).toString('utf8')).reason}\n`); } resolve(null); });
        res.on('error', () => resolve(null)); return;
      }
      if (res.statusCode !== 200) { const r = res.statusCode === 204 ? 'empty' : null; res.resume(); res.on('end', () => resolve(r)); res.on('error', () => resolve(null)); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const j = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          resolve(typeof j.id === 'string' && typeof j.text === 'string' ? j : null);
        } catch { resolve(null); }
      });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

const mem = loadSeen();
for (;;) {
  const sentAck = mem.ack.slice();
  const got = await fetchNext(sentAck);
  // サーバーに届いた(200 か 204)なら、送った ack は済み
  if (got !== null) { mem.ack = mem.ack.filter((a) => !sentAck.includes(a)); }
  if (got && got !== 'empty') {
    const okId = ID_OK.test(got.id);
    if (okId && mem.ack.length < ACK_MAX && !mem.ack.includes(got.id)) mem.ack.push(got.id);
    if (okId && mem.seen.includes(got.id)) { saveSeen(mem); continue; } // 再配達: 出さずに次を待つ(次の要求で ack を送る)
    if (okId) mem.seen.push(got.id);
    saveSeen(mem); // 出す前に覚える(出したあとに落ちても二度は出さない)
    process.stdout.write(`[Mimamori経由の社長の指示${got.source === 'remote' ? '(遠隔・スマホ)' : ''} id=${got.id}]\n${got.text}\n`, () => process.exit(0));
    break;
  }
  if (got === 'empty' && sentAck.length) saveSeen(mem); // ack が済んだときだけ書く(空振りのたびには書かない)
  if (got === null) await sleep(retryMs); // 繋がらない間の連打を避ける。時間切れ(204)は直ちに次の待ち受け
}
