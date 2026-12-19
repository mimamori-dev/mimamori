// Claude Code の Stop hook 用。部長の指示待ち受け(wait-instruction)が止まっていたら、終了前に起動し直すよう促す。
// 127.0.0.1 の GET /instruction/status だけを見る(読み取り専用)。繋がらない・遅い・想定外の応答のときは何も出さず終了コード 0
// (AIオフィスを使っていない作業を止めない)。外部へは通信しない。
import http from 'node:http';
import { toolFloor, withQuery } from '../lib/tool-floor.mjs';

const port = Number(process.env.OFFICE_PORT ?? 4317);
const TIMEOUT_MS = 1000;

const BLOCK = { decision: 'block', reason: 'AIオフィスの指示待ち受け(wait-instruction.mjs)が止まっています。Bashのrun_in_backgroundで起動し直してから終了してください。' };

// hook の JSON から stop_hook_active だけを見る(読めなければ false)
function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) { resolve(''); return; }
    const chunks = [];
    const t = setTimeout(() => resolve(Buffer.concat(chunks).toString('utf8')), TIMEOUT_MS);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => { clearTimeout(t); resolve(Buffer.concat(chunks).toString('utf8')); });
    process.stdin.on('error', () => { clearTimeout(t); resolve(''); });
  });
}

// listening の true/false、分からなければ null
function fetchListening(query) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: withQuery('/instruction/status', query), timeout: TIMEOUT_MS }, (res) => {
      if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { const j = JSON.parse(Buffer.concat(chunks).toString('utf8')); resolve(typeof j.listening === 'boolean' ? j.listening : null); } catch { resolve(null); }
      });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

try {
  if (Number.isInteger(port) && port >= 1 && port <= 65535) {
    let active = false;
    let hookCwd;
    try { const j = JSON.parse(await readStdin()); active = j.stop_hook_active === true; hookCwd = typeof j.cwd === 'string' ? j.cwd : undefined; } catch { /* 読めなければ false */ }
    // 見るのは、この会話の階(起動場所、無ければ cwd)の待ち受けだけ。階を決められないとき・別の階の待ち受けは見ない(止める・促すのを間違えない)
    const tf = toolFloor({ argv: process.argv.slice(2), cwd: hookCwd ?? process.cwd() });
    if (!tf.error && !active && (await fetchListening(tf.query)) === false) process.stdout.write(`${JSON.stringify(BLOCK)}\n`);
  }
} catch { /* 何があっても作業を止めない */ }
process.exit(0);
