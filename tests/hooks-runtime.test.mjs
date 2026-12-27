// npx mimamori hooks --user: 本体の写し・PostToolUse/SessionEnd・statusLine・承認ゲート(既定オフ)の登録。利用者の実際の設定には一切触らない(すべて一時フォルダ)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { addHooks, removeHooks, makeOwn, hookCommand, EVENTS, main as hooksMain } from '../tools/install-hooks.mjs';
import { listRuntimeFiles, listRuntimeDeps, DEP_FILES } from '../lib/runtime-copy.mjs';
import { isInstalledPackage, resolvePort } from '../lib/install-info.mjs';
import { isRecordablePostTool } from '../lib/hook-payload.mjs';
import { isMain } from '../lib/is-main.mjs';
import net from 'node:net';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-hrt-'));
const CMD = 'node "/a/office-hook.mjs"';
const GATE = 'node "/a/office-approval-gate.mjs"';
const STATUS = 'node "/a/tools/statusline-quota.mjs"';

const quiet = async (fn) => {
  const lo = console.log; const le = console.error; const out = [];
  console.log = (m) => out.push(String(m)); console.error = (m) => out.push(String(m));
  try { return { code: await fn(), out: out.join('\n') }; } finally { console.log = lo; console.error = le; }
};

// 依存の偽物(DEP_FILES が要求するファイルだけ)。node_modulesDir の直下に並べる
function addFakeDeps(nm, { skip = [] } = {}) {
  for (const [name, files] of Object.entries(DEP_FILES)) {
    if (skip.includes(name)) continue;
    for (const f of files) { const x = path.join(nm, name, ...f.split('/')); fs.mkdirSync(path.dirname(x), { recursive: true }); fs.writeFileSync(x, f === 'package.json' ? JSON.stringify({ name, version: '0.0.0' }) : `// ${name}/${f}\n`); }
  }
}

// 小さな偽の本体(files に載るもの・載らないもの・除外・シンボリックリンク)
function fakePkg(version = '9.9.1') {
  const d = path.join(tmp(), '_npx', 'abc', 'node_modules', 'mimamori');
  const w = (rel, body = 'x') => { const f = path.join(d, ...rel.split('/')); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  w('package.json', JSON.stringify({ name: 'mimamori', version, files: ['lib/', 'tools/', '!tools/skip.mjs', 'office-hook.mjs', 'office-approval-gate.mjs', '../evil', 'missing.txt'], dependencies: { three: '0.0.0', 'qrcode-generator': '0.0.0' } }));
  addFakeDeps(path.dirname(d)); // npx の置き場と同じく、本体の兄弟に依存が並ぶ
  w('office-hook.mjs'); w('office-approval-gate.mjs'); w('lib/a.mjs'); w('tools/statusline-quota.mjs'); w('tools/skip.mjs');
  w('secret.txt', 'S'); w('data/user.json', 'U'); // files に無い → 写さない
  return d;
}

test('hooks: PostToolUse(Bash|Write|Edit だけ)・SessionEnd・statusLine・承認ゲートを入れ、再実行しても増えない', () => {
  const a = addHooks({}, CMD, { gateCommand: GATE, statusCommand: STATUS });
  const h = a.settings.hooks;
  assert.deepEqual(h.PostToolUse, [{ hooks: [{ type: 'command', command: CMD, timeout: 5, async: true }], matcher: 'Bash|Write|Edit' }]);
  assert.equal(h.SessionEnd[0].hooks[0].async, true);
  const gate = h.PreToolUse.find((e) => e.hooks[0].command === GATE);
  assert.equal(gate.matcher, 'Bash|PowerShell');
  assert.equal(gate.hooks[0].async, undefined); // 同期
  assert.deepEqual(a.settings.statusLine, { type: 'command', command: STATUS });
  assert.equal(a.added.length, EVENTS.length + 2);
  const b = addHooks(a.settings, CMD, { gateCommand: GATE, statusCommand: STATUS });
  assert.deepEqual(b.added, []);
  assert.deepEqual(b.settings, a.settings);
});

test('hooks: 既に別の statusLine があれば上書きせず、断りを出す。他人の hook も残す', () => {
  const mine = { statusLine: { type: 'command', command: 'my-line.sh' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] }, model: 'x' };
  const r = addHooks(mine, CMD, { gateCommand: GATE, statusCommand: STATUS });
  assert.deepEqual(r.settings.statusLine, { type: 'command', command: 'my-line.sh' });
  assert.ok(!r.added.includes('statusLine'));
  assert.match(r.notes.join(''), /既に statusLine があるので触りません\(利用枠の自動表示は出ません\)/);
  assert.equal(r.settings.hooks.Stop.length, 2);
  assert.equal(r.settings.model, 'x');
  const u = removeHooks(r.settings, CMD, { gateCommand: GATE });
  assert.deepEqual(u.settings.statusLine, { type: 'command', command: 'my-line.sh' }); // 他人の statusLine は消さない
  assert.deepEqual(u.settings.hooks, { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] });
  assert.equal(u.settings.model, 'x');
});

test('hooks: 旧版の写しの command だけを新しい版へ差し替える(他人の hook・別の場所の hook は残す)', () => {
  const rt = '/cfg/runtime';
  const old = (n) => `node "${rt}/0.3.5/${n}"`;
  const nw = (n) => `node "${rt}/0.3.6/${n}"`;
  const isOwn = makeOwn({ commands: [], runtimeDirPath: rt });
  assert.equal(isOwn(old('office-hook.mjs')), true);
  assert.equal(isOwn(old('tools/statusline-quota.mjs')), true);
  assert.equal(isOwn(`node "${rt}/0.3.5/evil.mjs"`), false);
  assert.equal(isOwn('node "/other/runtime/0.3.5/office-hook.mjs"'), false);
  assert.equal(isOwn('node "/cfg/runtime-x/0.3.5/office-hook.mjs"'), false);
  const first = addHooks({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }, { type: 'command', command: old('office-hook.mjs'), async: true }] }] }, statusLine: { type: 'command', command: old('tools/statusline-quota.mjs') } }, nw('office-hook.mjs'), { gateCommand: nw('office-approval-gate.mjs'), statusCommand: nw('tools/statusline-quota.mjs'), isOwn });
  const all = JSON.stringify(first.settings);
  assert.ok(!all.includes('0.3.5'));
  assert.ok(all.includes('other.sh'));
  assert.equal(first.settings.statusLine.command, nw('tools/statusline-quota.mjs'));
  assert.equal(first.settings.hooks.Stop.flatMap((e) => e.hooks).filter((x) => x.command === nw('office-hook.mjs')).length, 1);
});

test('写しの対象は package.json の files と package.json だけ(除外・.. ・無いもの・files 外は入れない)', () => {
  const d = fakePkg();
  const list = listRuntimeFiles(d);
  assert.deepEqual(list, ['lib/a.mjs', 'office-approval-gate.mjs', 'office-hook.mjs', 'package.json', 'tools/statusline-quota.mjs']);
});

test('写しはシンボリックリンクをたどらない', (t) => {
  const d = fakePkg();
  const outside = path.join(tmp(), 'outside.txt');
  fs.writeFileSync(outside, 'OUT');
  try { fs.symlinkSync(outside, path.join(d, 'lib', 'link.mjs')); } catch { t.skip('この環境ではシンボリックリンクを作れない'); return; }
  assert.ok(!listRuntimeFiles(d).includes('lib/link.mjs'));
});

async function npxRun(args, pkg, home, cfg, extra = {}) {
  return quiet(() => hooksMain(args, pkg, { env: { MIMAMORI_HOME: cfg }, home, ...extra }));
}

test('npx --user: 隔離したホームへ、写し・hook・statusLine を入れる(dry-run は何も書かない・再実行は増えない・版違いは差し替え・uninstall は写しを消さない)', async () => {
  const pkg = fakePkg('9.9.1');
  const home = tmp(); const cfg = path.join(tmp(), 'cfg');
  const settings = path.join(home, '.claude', 'settings.json');
  const dry = await npxRun(['--user', '--dry-run'], pkg, home, cfg);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /本体の写し/);
  assert.ok(!fs.existsSync(settings) && !fs.existsSync(cfg));
  // 既存の設定を壊さない
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ model: 'm', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] } }));
  const r1 = await npxRun(['--user', '--yes'], pkg, home, cfg);
  assert.equal(r1.code, 0, r1.out);
  const dest = path.join(cfg, 'runtime', '9.9.1');
  assert.ok(fs.existsSync(path.join(dest, 'office-hook.mjs')));
  assert.ok(fs.existsSync(path.join(dest, 'package.json')));
  assert.ok(!fs.existsSync(path.join(dest, 'secret.txt')) && !fs.existsSync(path.join(dest, 'data')) && !fs.existsSync(path.join(dest, 'tools', 'skip.mjs')));
  const s1 = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const hookPath = (dest + path.sep + 'office-hook.mjs').replace(/\\/g, '/');
  assert.ok(s1.hooks.PostToolUse[0].hooks[0].command.includes(hookPath));
  assert.ok(!JSON.stringify(s1).includes('_npx'));
  assert.equal(s1.model, 'm');
  assert.ok(s1.hooks.Stop.some((e) => e.hooks[0].command === 'other.sh'));
  assert.ok(s1.statusLine.command.endsWith('/tools/statusline-quota.mjs"'));
  assert.ok(fs.readdirSync(path.dirname(settings)).some((n) => n.startsWith('settings.json.bak-')));
  // 目印があるので、写しは npm 経由と同じポート・保存先の扱い
  assert.equal(isInstalledPackage(dest), true);
  assert.equal(resolvePort({ pkgDir: dest, env: { MIMAMORI_HOME: cfg } }), 4317);
  // 再実行
  const r2 = await npxRun(['--user', '--yes'], pkg, home, cfg);
  assert.equal(r2.code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(settings, 'utf8')), s1);
  // 版が変わった
  const pkg2 = fakePkg('9.9.2');
  const r3 = await npxRun(['--user', '--yes'], pkg2, home, cfg);
  assert.equal(r3.code, 0, r3.out);
  const s3 = JSON.stringify(JSON.parse(fs.readFileSync(settings, 'utf8')));
  assert.ok(!s3.includes('9.9.1') && s3.includes('9.9.2'));
  assert.ok(fs.existsSync(path.join(cfg, 'runtime', '9.9.1', 'office-hook.mjs'))); // 旧版は消さない
  // uninstall
  const u = await npxRun(['--user', '--yes', '--uninstall'], pkg2, home, cfg);
  assert.equal(u.code, 0);
  const s4 = JSON.parse(fs.readFileSync(settings, 'utf8'));
  assert.deepEqual(s4, { model: 'm', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }] } });
  assert.ok(fs.existsSync(path.join(cfg, 'runtime', '9.9.2', 'office-hook.mjs'))); // 写しは消さない
});

test('npx --user: 壊れた JSON は何も変えず、写しも置かない', async () => {
  const pkg = fakePkg();
  const home = tmp(); const cfg = path.join(tmp(), 'cfg');
  const settings = path.join(home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{ broken');
  const r = await npxRun(['--user', '--yes'], pkg, home, cfg);
  assert.equal(r.code, 1);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ broken');
  assert.ok(!fs.existsSync(cfg));
});

test('npx から --project は断る(絶対パスを公開しうる場所には入れない)', async () => {
  const pkg = fakePkg();
  const r = await npxRun(['--project', tmp()], pkg, tmp(), tmp());
  assert.equal(r.code, 1);
  assert.match(r.out, /npx mimamori hooks --user/);
});

test('hookCommand は node "<絶対パス>" の形のまま(写しの中の office-hook.mjs)', () => {
  assert.equal(hookCommand('/c/runtime/0.3.6/office-hook.mjs'), 'node "/c/runtime/0.3.6/office-hook.mjs"');
});

test('PostToolUse の受け入れは Bash と Write/Edit だけ', () => {
  for (const t of ['Bash', 'Write', 'Edit']) assert.equal(isRecordablePostTool({ hook_event_name: 'PostToolUse', tool_name: t }), true);
  for (const t of ['Read', 'Grep', 'Glob', 'WebFetch', 'TodoWrite', undefined]) assert.equal(isRecordablePostTool({ hook_event_name: 'PostToolUse', tool_name: t }), false);
  assert.equal(isRecordablePostTool({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }), false);
  assert.equal(isRecordablePostTool(null), false);
});

test('office-hook: PostToolUse の Read などは何も送らず、未知の入力・壊れた入力でも落ちない(終了コード0)', async () => {
  let posts = 0;
  const srv = http.createServer((req, res) => { if (req.method === 'POST') posts++; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true,"clients":1}'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  const run = (input) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(root, 'office-hook.mjs')], { env: { ...process.env, OFFICE_PORT: String(port), OFFICE_NO_BROWSER: '1' }, stdio: ['pipe', 'ignore', 'ignore'] });
    c.on('exit', (code) => resolve(code));
    c.stdin.end(input);
  });
  try {
    const base = { session_id: 's1', cwd: root };
    assert.equal(await run(JSON.stringify({ ...base, hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, tool_response: {} })), 0);
    assert.equal(posts, 0);
    assert.equal(await run(JSON.stringify({ ...base, hook_event_name: 'PostToolUse', tool_name: { x: 1 } })), 0);
    assert.equal(await run('not json'), 0);
    assert.equal(await run(JSON.stringify({ ...base, hook_event_name: 'SessionEnd' })), 0);
    assert.equal(posts, 0);
    assert.equal(await run(JSON.stringify({ ...base, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } })), 0); // 対照: 従来のイベントは届く
    assert.equal(posts, 1);
  } finally { srv.close(); }
});

// ---- 依存の写し・旧形式の入れ替え・承認ゲートの既定 ----

test('依存の写し: 一覧は DEP_FILES の必要最小限だけ。写しの中の node_modules に入る', () => {
  const d = fakePkg();
  const deps = listRuntimeDeps(d);
  assert.deepEqual(deps.map((x) => x.rel).sort(), Object.entries(DEP_FILES).flatMap(([n, fs2]) => fs2.map((f) => `node_modules/${n}/${f}`)).sort());
  assert.ok(deps.every((x) => !x.rel.includes('..')));
});

test('依存の写し: 本体の隣に依存が無い・必要なファイルが欠ける・知らない依存が増えたときは例外(何も書かない)', async () => {
  const d = fakePkg();
  const nm = path.dirname(d);
  fs.rmSync(path.join(nm, 'three', 'build', 'three.core.js'));
  assert.throws(() => listRuntimeDeps(d), /three/);
  fs.rmSync(path.join(nm, 'qrcode-generator'), { recursive: true });
  assert.throws(() => listRuntimeDeps(d), /three|qrcode/);
  const d2 = fakePkg();
  const pj = JSON.parse(fs.readFileSync(path.join(d2, 'package.json'), 'utf8'));
  pj.dependencies.lodash = '1.0.0';
  fs.writeFileSync(path.join(d2, 'package.json'), JSON.stringify(pj));
  assert.throws(() => listRuntimeDeps(d2), /lodash/);
  // hooks 全体: 設定も写しも作らず終了コード 1。「自動起動はしない」と明示
  const d3 = fakePkg();
  fs.rmSync(path.join(path.dirname(d3), 'three'), { recursive: true });
  const home = tmp(); const cfg = path.join(tmp(), 'cfg');
  const r = await quiet(() => hooksMain(['--user', '--yes'], d3, { env: { MIMAMORI_HOME: cfg }, home }));
  assert.equal(r.code, 1);
  assert.match(r.out, /自動起動はしません/);
  assert.ok(!fs.existsSync(cfg) && !fs.existsSync(path.join(home, '.claude', 'settings.json')));
});

test('依存の写し: 大きすぎる(6MB 超)・リンクのときは断る', (t) => {
  const d = fakePkg();
  fs.writeFileSync(path.join(path.dirname(d), 'three', 'build', 'three.core.js'), Buffer.alloc(7 * 1024 * 1024));
  assert.throws(() => listRuntimeDeps(d), /上限/);
  const d2 = fakePkg();
  const target = path.join(path.dirname(d2), 'three', 'build', 'three.module.js');
  const out = path.join(tmp(), 'o.js'); fs.writeFileSync(out, 'x'); fs.rmSync(target);
  try { fs.symlinkSync(out, target); } catch { t.skip('この環境ではシンボリックリンクを作れない'); return; }
  assert.throws(() => listRuntimeDeps(d2), /通常のファイル/);
});

function freePort() {
  return new Promise((resolve, reject) => { const s = net.createServer(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
}

test('直接実行の判定は、シンボリックリンク経由(macOS の /var → /private/var など)でも成り立つ', (t) => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-ism-'));
  const file = path.join(real, 'x.mjs'); fs.writeFileSync(file, '');
  const link = path.join(tmp(), 'lnk');
  try { fs.symlinkSync(real, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch { t.skip('この環境ではリンクを作れない'); return; }
  const meta = pathToFileURL(fs.realpathSync(file)).href; // Node が解決した後の import.meta.url
  assert.equal(isMain(meta, path.join(link, 'x.mjs')), true);
  assert.equal(isMain(meta, file), true);
  assert.equal(isMain(meta, path.join(real, 'y.mjs')), false);
  assert.equal(isMain(meta, undefined), false);
});

test('実物: 本体の写し(依存つき)から実際にサーバーが起動し、/health が ok になる(別ポート・隔離)', async () => {
  const cfg = path.join(tmp(), 'cfg'); const home = tmp();
  const r = await quiet(() => hooksMain(['--user', '--yes'], realNpxLikePkg(), { env: { MIMAMORI_HOME: cfg }, home }));
  assert.equal(r.code, 0, r.out);
  const dest = path.join(cfg, 'runtime', JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version);
  assert.ok(fs.existsSync(path.join(dest, 'node_modules', 'three', 'build', 'three.module.js')));
  assert.ok(!fs.existsSync(path.join(dest, 'node_modules', 'three', 'build', 'three.webgpu.js'))); // 必要最小限だけ
  const port = await freePort(); // 乱数ポートは他と衝突しうる。OS に空きを選ばせる
  const env = { ...process.env, OFFICE_PORT: String(port), OFFICE_NO_BROWSER: '1', MIMAMORI_HOME: cfg, OFFICE_DATA_DIR: path.join(tmp(), 'data') };
  const c = spawn(process.execPath, [path.join(dest, 'office-server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = ''; c.stderr.on('data', (b) => { err += b; }); c.stdout.on('data', (b) => { err += b; });
  let exited = null; c.on('exit', (code) => { exited = code; });
  try {
    let body = null;
    for (let i = 0; i < 60 && body === null && exited === null; i++) {
      body = await new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/health' }, (res) => { let t = ''; res.on('data', (x) => { t += x; }); res.on('end', () => resolve(res.statusCode === 200 ? t : null)); }).on('error', () => resolve(null)); });
      if (body === null) await new Promise((x) => setTimeout(x, 250));
    }
    assert.equal(exited, null, `サーバーが終了した(出力の末尾): ${err.slice(-500)}`);
    assert.match(String(body), /ok/);
    // 画面が使う three も写しから配られる
    const code = await new Promise((resolve) => { http.get({ host: '127.0.0.1', port, path: '/vendor/three/three.module.js' }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', () => resolve(0)); });
    assert.equal(code, 200);
  } finally { c.kill(); }
});

// 実物の本体フォルダを使うが、npx の置き場(…/_npx/x/node_modules/mimamori)の形にして、依存は兄弟に並べる(実物の依存を一時フォルダへ一部だけ写す)
function realNpxLikePkg() {
  const nm = path.join(tmp(), '_npx', 'x', 'node_modules');
  const pkg = path.join(nm, 'mimamori');
  fs.mkdirSync(pkg, { recursive: true });
  const real = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify(real));
  for (const rel of listRuntimeFiles(root)) {
    if (rel === 'package.json') continue;
    const to = path.join(pkg, ...rel.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(root, ...rel.split('/')), to);
  }
  for (const [n, files] of Object.entries(DEP_FILES)) for (const f of files) {
    const to = path.join(nm, n, ...f.split('/')); fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, 'node_modules', n, ...f.split('/')), to);
  }
  return pkg;
}

test('旧形式(npm i -g の node_modules/mimamori を指す hook)も自分のものとして入れ替える。無関係な hook は触らない', () => {
  const rtRoot = '/cfg/runtime';
  const isOwn = makeOwn({ commands: [], runtimeDirPath: rtRoot });
  assert.equal(isOwn('node "/usr/lib/node_modules/mimamori/office-hook.mjs"'), true);
  assert.equal(isOwn('node "C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\mimamori\\office-hook.mjs"'), true);
  assert.equal(isOwn('node "C:/Users/a/AppData/Roaming/npm/node_modules/Mimamori/Tools/statusline-quota.mjs"'), true);
  assert.equal(isOwn('node "/usr/lib/node_modules/mimamori/office-approval-gate.mjs"'), true);
  assert.equal(isOwn('node "/usr/lib/node_modules/mimamori/evil.mjs"'), false); // 自分のファイル名以外
  assert.equal(isOwn('node "/usr/lib/node_modules/mimamori-other/office-hook.mjs"'), false);
  assert.equal(isOwn('node "/home/a/my-tools/office-hook.mjs"'), false); // 別の場所の同名
  assert.equal(isOwn('other.sh'), false);
  // 実際の入れ替え: 旧形式が消え、新しい写しの1つになる。他人の hook は残る
  const nw = (n) => `node "${rtRoot}/0.3.6/${n}"`;
  const old = 'node "/usr/lib/node_modules/mimamori/office-hook.mjs"';
  const s = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'mine.sh' }, { type: 'command', command: old, async: true }] }], SessionStart: [{ hooks: [{ type: 'command', command: old }] }] } };
  const r = addHooks(s, nw('office-hook.mjs'), { statusCommand: nw('tools/statusline-quota.mjs'), isOwn });
  const all = JSON.stringify(r.settings);
  assert.ok(!all.includes('node_modules/mimamori'));
  assert.ok(all.includes('mine.sh'));
  assert.equal(r.settings.hooks.Stop.flatMap((e) => e.hooks).filter((h) => h.command === nw('office-hook.mjs')).length, 1);
});

test('承認ゲートは既定で登録しない。--with-approval-gate のときだけ入れ、付けずに再実行すると外し、--uninstall は常に外す', async () => {
  const pkg = fakePkg('9.9.1');
  const home = tmp(); const cfg = path.join(tmp(), 'cfg');
  const settings = path.join(home, '.claude', 'settings.json');
  const read = () => JSON.parse(fs.readFileSync(settings, 'utf8'));
  const hasGate = () => JSON.stringify(read()).includes('office-approval-gate.mjs');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine-gate.sh' }] }] } }));
  assert.equal((await npxRun(['--user', '--yes'], pkg, home, cfg)).code, 0);
  assert.equal(hasGate(), false);
  assert.ok(JSON.stringify(read()).includes('mine-gate.sh'));
  assert.equal((await npxRun(['--user', '--yes', '--with-approval-gate'], pkg, home, cfg)).code, 0);
  assert.equal(hasGate(), true);
  assert.equal((await npxRun(['--user', '--yes', '--with-approval-gate'], pkg, home, cfg)).code, 0);
  assert.equal(JSON.stringify(read()).split('office-approval-gate.mjs').length - 1, 1); // 増えない
  // 付けずに再実行 = 旧い承認ゲートを外す(外すだけでも書き込まれる)
  const again = await npxRun(['--user', '--yes'], pkg, home, cfg);
  assert.equal(again.code, 0);
  assert.equal(hasGate(), false);
  assert.ok(JSON.stringify(read()).includes('mine-gate.sh'));
  // --uninstall はフラグなしでも承認ゲートを外す
  assert.equal((await npxRun(['--user', '--yes', '--with-approval-gate'], pkg, home, cfg)).code, 0);
  assert.equal((await npxRun(['--user', '--yes', '--uninstall'], pkg, home, cfg)).code, 0);
  assert.deepEqual(read(), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'mine-gate.sh' }] }] } });
});
