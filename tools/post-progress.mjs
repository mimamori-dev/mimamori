// 進み具合(何%・あと約N分)を Mimamoriの席に出す。TodoWrite などの「やることの道具」が使えない担当が、Bash から呼ぶ。127.0.0.1 のみに接続。
// 本物の hook(office-hook.mjs)と同じ形のイベント(TodoWrite 相当)を同じ入口(/event)へ送るので、% と「約N分(目安)」の計算はサーバーの既存の処理をそのまま使う。
// 使い方(作業の初めに --done 0、終わるたびに --done を増やして呼ぶ):
//   node tools/post-progress.mjs --who 部長 --done 2 --total 6 --doing "確認中"
//   標準入力(UTF-8)に JSON: { "who": "部長", "todos": [{ "content": "調べる", "status": "completed" }, ...] }  または  { "who": "...", "done": 2, "total": 6, "doing": "確認中" }
// 一覧が未完のあいだは、作業の区切り(Stop)でも消えません。全部完了か、30分更新が無いときに消えます。担当は作業の最初に1回呼ぶと、自分の席にも % が出ます。
// who: 部長なら「部長」(省略も同じ)。担当は、席の名札・呼び名・種類のどれか(例: 実装担当)。席に着いていない担当は、サーバーが捨てる(部長の席には載せない)。
// --cwd <絶対パス>: フロアを決める作業フォルダ(省略は環境変数 CLAUDE_PROJECT_DIR、なければいまの作業フォルダ)。部長のセッションと違う場所から呼ぶ(worktree など)と別のフロアに載るので、部長の作業の本拠地を指定する。載ったか確かめ、載らなければ終了コード1。
// 宛先: 環境変数 OFFICE_URL(既定 http://127.0.0.1:4317。ホストは 127.0.0.1 か localhost のみ)、なければ OFFICE_PORT。フロアは OFFICE_PROJECT(hook の --project と同じ)と、いまの作業フォルダ(cwd)で決まる。
// 成功すると標準出力に [進み具合 done/total] を1行。送れなければ終了コード1、引数が不正なら2(理由は標準エラー。パスは出さない)。
import http from 'node:http';
import path from 'node:path';
import { toOfficeEvent } from '../lib/describe.mjs';
import { sanitizeEvent } from '../lib/guard.mjs';

const TOTAL_MAX = 50;
const fail = (msg, code) => { process.stderr.write(`${msg}\n`); process.exit(code); };

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined; };

function target() {
  const raw = process.env.OFFICE_URL;
  if (raw) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`); } catch { fail('OFFICE_URL が正しくありません', 2); }
    if (u.protocol !== 'http:' || (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost')) fail('OFFICE_URL は 127.0.0.1 か localhost だけ使えます', 2);
    return { host: '127.0.0.1', port: Number(u.port || 80) };
  }
  return { host: '127.0.0.1', port: Number(process.env.OFFICE_PORT ?? 4317) };
}

// 件数から TodoWrite 相当の一覧を作る(完了 done 件・進行中 1 件・残りは未着手)
function todosFromCount(done, total, doing) {
  const label = typeof doing === 'string' && doing.trim() ? doing.trim() : '作業中';
  return Array.from({ length: total }, (_, i) => {
    if (i < done) return { content: `手順${i + 1}`, status: 'completed' };
    if (i === done) return { content: label, activeForm: label, status: 'in_progress' };
    return { content: `手順${i + 1}`, status: 'pending' };
  });
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

let who = opt('who');
let doing = opt('doing');
let todos;
const countArgs = opt('total') !== undefined || opt('done') !== undefined;
if (countArgs) {
  const total = Number(opt('total'));
  const done = Number(opt('done') ?? 0);
  if (!Number.isInteger(total) || total < 1 || total > TOTAL_MAX) fail(`--total は 1〜${TOTAL_MAX} の整数にしてください`, 2);
  if (!Number.isInteger(done) || done < 0 || done > total) fail('--done は 0〜total の整数にしてください', 2);
  todos = todosFromCount(done, total, doing);
} else {
  let input;
  try { input = JSON.parse(await readStdin()); } catch { input = null; }
  if (Array.isArray(input)) input = { todos: input };
  if (!input || typeof input !== 'object') fail('--done と --total か、標準入力の JSON(todos、または done と total)が必要です', 2);
  who ??= typeof input.who === 'string' ? input.who : undefined;
  if (Array.isArray(input.todos)) todos = input.todos.slice(0, TOTAL_MAX);
  else {
    const { total, done } = input;
    if (!Number.isInteger(total) || total < 1 || total > TOTAL_MAX || !Number.isInteger(done ?? 0) || (done ?? 0) < 0 || (done ?? 0) > total) fail('done と total が正しくありません', 2);
    todos = todosFromCount(done ?? 0, total, typeof input.doing === 'string' ? input.doing : doing);
  }
}

// フロアは cwd で決まる。部長のセッションと違う場所(worktree など)から呼ぶと別のフロアに載るので、--cwd か CLAUDE_PROJECT_DIR で作業の本拠地を指定できる
const cwdRaw = opt('cwd') ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
if (!path.isAbsolute(cwdRaw)) fail('--cwd は絶対パスにしてください', 2);
const hookInput = { hook_event_name: 'PreToolUse', tool_name: 'TodoWrite', tool_input: { todos }, cwd: cwdRaw };
// --at <ミリ秒>: イベントの時刻(テスト用。省略は今)
const at = Number(opt('at'));
const built = toOfficeEvent(hookInput, Number.isFinite(at) && at > 0 ? at : Date.now());
const project = process.env.OFFICE_PROJECT;
const whoName = typeof who === 'string' && who.trim() && who.trim() !== '部長' ? who.trim().slice(0, 40) : undefined;
const ev = built ? sanitizeEvent({ ...built, ...(project && /^[A-Za-z0-9_-]{1,64}$/.test(project) ? { project } : {}), cwd: hookInput.cwd, ...(whoName ? { who: whoName } : {}) }) : null;
if (!ev) fail('使える項目(status が pending・in_progress・completed のもの)がありません', 2);

const { host, port } = target();
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('ポートが正しくありません', 2);
const body = Buffer.from(JSON.stringify(ev), 'utf8');
const sent = await new Promise((resolve) => {
  const req = http.request({ host, port, path: '/event', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }, timeout: 3000 }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, floor: res.headers['x-office-floor'] })); res.on('error', () => resolve({ status: null })); });
  req.on('timeout', () => req.destroy());
  req.on('error', () => resolve({ status: null }));
  req.end(body);
});
const status = sent.status;
if (status !== 200 && status !== 204) fail(`進み具合を送れませんでした(${status ?? '接続できません'})`, 1);
const done = todos.filter((t) => t?.status === 'completed').length;

// 載った先のフロアの最初の snapshot を読み、席に進み具合が入ったか確かめる(読むだけ)
function readSnapshot(floor) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: `/events?project=${encodeURIComponent(floor)}`, timeout: 3000 }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        const m = /data: (.*)\n\n/.exec(buf);
        if (m) { req.destroy(); try { resolve(JSON.parse(m[1])); } catch { resolve(null); } }
      });
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}
let landed = null;
if (typeof sent.floor === 'string' && sent.floor) {
  const snap = await readSnapshot(sent.floor);
  const members = Array.isArray(snap?.members) ? snap.members : [];
  const cand = whoName ? members.filter((m) => m.seat !== 'bucho') : members.filter((m) => m.seat === 'bucho');
  landed = cand.find((m) => m.progress && m.progress.total === todos.length && m.progress.done === done) ?? null;
}
if (sent.floor !== undefined && !landed) process.stderr.write('席に進み具合が載ったことを確かめられませんでした(別のフロアに送ったか、--who の担当が席にいません)。部長の席に載せたいときは、部長のセッションの作業フォルダを --cwd で指定してください\n');
process.stdout.write(`[進み具合 ${done}/${todos.length}]${landed ? ` ${landed.progress.pct ?? landed.progress.percent}%` : ''}\n`, () => process.exit(landed || sent.floor === undefined ? 0 : 1));
