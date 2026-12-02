// 重い操作の承認カードを AIオフィスの画面に出す。標準入力に JSON { command, note?, checks?: { access, pcimpact, privacy } }(各 'pass'|'fail'|'na')。
// 判断材料(対象・金額・戻せるか・段階)は本体が command から作る。note は別枠の補足。カードidを標準出力に出す。
// スイッチ off のときは出せない(終了コード 3)=ターミナルで確認する。127.0.0.1 のみに接続。
import http from 'node:http';

const port = Number(process.env.OFFICE_PORT ?? 4317);
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
let input;
try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { input = null; }
if (!input || typeof input.command !== 'string') { process.stderr.write('標準入力に { command } の JSON が必要です\n'); process.exit(2); }
const body = Buffer.from(JSON.stringify({ command: input.command, note: input.note, checks: input.checks }), 'utf8');
const r = await new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/approval', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }, timeout: 5000 }, (res) => {
    const cs = []; res.on('data', (c) => cs.push(c)); res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(cs).toString('utf8') }));
  });
  req.on('timeout', () => req.destroy()); req.on('error', () => resolve(null)); req.end(body);
});
if (r?.status === 201) { process.stdout.write(`[承認カード id=${JSON.parse(r.text).id}]\n`); process.exit(0); }
if (r?.status === 409) { process.stderr.write('画面での承認はoffです。ターミナルで確認してください\n'); process.exit(3); }
process.stderr.write(`承認カードを出せませんでした(${r ? r.status : '接続できません'})\n`);
process.exit(1);
