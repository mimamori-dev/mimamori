// 名札の重なり・はみ出しを実ブラウザ(ヘッドレス Chrome)の DOM で測る共通部分。tag-overlap-dom*.test.mjs が使う。
// このフォルダ(tests/helpers)は run-all(tests/*.test.mjs だけを拾う)にも node --test の既定にも試験として拾われない。
// 別ポート・架空のデータ(HOME・データは一時フォルダ)。Chrome が無い環境(CI など)では飛ばす。
// 既定は代表の人数(1・8・16・20・24)。全人数(1〜24)は TAG_DOM_FULL=1。ポートは TAG_DOM_PORT(ファイルごとの既定を上書き。デバッグ用に +1000 も使う)。
// 3D が出ない幅(スマホ 390 は担当リストだけ)は、名札が1枚も出ないことだけを確かめる。
// run-all の1ファイル60秒の上限に収まるよう、幅の組ごとにファイルを分けている(検証の中身は減らさない)。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../../lib/platform.mjs';
import { rectsOverlap } from '../../public/tag-layout.js';
import { STAGE_LOG_ENV, appendStage } from './stage-log.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const chrome = findChrome();
const counts = process.env.TAG_DOM_COUNTS ? process.env.TAG_DOM_COUNTS.split(',').map(Number) : process.env.TAG_DOM_FULL === '1' ? Array.from({ length: 24 }, (_, i) => i + 1) : [1, 8, 16, 20, 24];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = ['report-writer', 'video-producer', 'numbers-checker', 'domain-reviewer', 'cost-auditor', 'deliverable-reviewer', 'privacy-checker', 'compliance-checker', 'pc-impact-checker', 'access-auditor', 'sns-writer', 'implementer', 'ui-builder', 'qa-tester', 'claude-code-guide', 'general-purpose'];
const CWD = path.join(path.parse(os.tmpdir()).root, 'mimamori-tagdom-office'); // 架空(フォルダは作らない)

// 画面の中の名札を測る(ページの中で動く)
const MEASURE = `(() => {
  const st = document.getElementById('stage')?.getBoundingClientRect();
  const vis = [...document.querySelectorAll('.tag')].filter((e) => e.offsetWidth > 0 && getComputedStyle(e).display !== 'none');
  const r = vis.map((e) => { const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, t: e.textContent.slice(0, 6) }; });
  return { W: innerWidth, H: innerHeight, stage: st ? { x: st.left, y: st.top, w: st.width, h: st.height } : null, tags: r };
})()`;

// 幅の組(元のテストの8通り。分割後はどのファイルがどれを受け持つかをファイル側で選ぶ)
export const CASES = {
  PC1920: { name: 'PC1920', w: 1920, h: 1080, view: 'own', mobile: false },
  PC1280: { name: 'PC1280', w: 1280, h: 800, view: 'own', mobile: false },
  SHOOT1280: { name: '撮影モード1280', w: 1280, h: 800, view: 'std', mobile: false },
  PC1280x720: { name: 'PC1280x720', w: 1280, h: 720, view: 'own', mobile: false },
  SHOOT1280x720: { name: '撮影モード1280x720', w: 1280, h: 720, view: 'std', mobile: false },
  PC1600x900: { name: 'PC1600x900', w: 1600, h: 900, view: 'own', mobile: false },
  SHOOT1600x900: { name: '撮影モード1600x900', w: 1600, h: 900, view: 'std', mobile: false },
  MOBILE390: { name: 'スマホ390', w: 390, h: 844, view: 'own', mobile: true },
};

// 試験ページだけで requestAnimationFrame を間引く(本物の画面・公開の画面には入れない。CDP で試験用の Chrome にだけ注入する)。
// 2コアの CI ではソフトウェア3D描画の毎フレームが CPU を食い切り、サーバーの応答が遅れる。名札の位置の安定判定は1.5秒なので、数フレーム/秒で十分。
export const TAG_DOM_RAF_FPS = Number(process.env.TAG_DOM_RAF_FPS ?? 10);
export const rafThrottleScript = (fps) => `(() => {
  const gap = 1000 / ${Number(fps)};
  const realRaf = window.requestAnimationFrame.bind(window), realCancel = window.cancelAnimationFrame.bind(window);
  let last = -1e9, seq = 0; const pend = new Map();
  window.requestAnimationFrame = (fn) => {
    const id = ++seq;
    const run = () => { pend.set(id, { h: realRaf((ts) => { pend.delete(id); last = performance.now(); fn(ts); }) }); };
    const wait = last + gap - performance.now();
    if (wait > 0) pend.set(id, { tm: setTimeout(run, wait) }); else run();
    return id;
  };
  window.cancelAnimationFrame = (id) => { const p = pend.get(id); if (!p) return; pend.delete(id); if (p.tm) clearTimeout(p.tm); if (p.h) realCancel(p.h); };
  window.__rafThrottled = ${Number(fps)};
})();`;

// Windows で、Chrome の子孫プロセス(レンダラー・GPU・ユーティリティ)すべての優先度を下げる。
// os.setPriority は起動した本体にしか効かず、あとから生まれた子プロセスは Chrome 自身の優先度ではなく既定で動く。
// 2コアの CI で Chrome が CPU を取り合って、サーバーの1回の応答が数秒〜17秒かかった(診断の数字)ので、サーバーを先に走らせる。
// 失敗しても試験は続ける(速度のための調整で、合否の条件ではない)。Windows 以外では何もしない。
// 根 rootPid の子孫の PID を返す(根を含む)。procs は { pid, ppid, created } の配列(created は作成時刻。比べられる数ならなんでもよい)。
// ParentProcessId だけで辿ると、親が死んだあとに PID を使い回された別のプロセスを子孫と誤認する。子は親より後に作られるので、親より古いものは外す。
export const descendantPids = (procs, rootPid) => {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const ids = new Set([rootPid]);
  const created = new Map([[rootPid, byPid.get(rootPid)?.created ?? -Infinity]]); // 一覧に根が無いときは時刻で外さない
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of procs) {
      if (ids.has(p.pid) || !ids.has(p.ppid)) continue;
      if (p.created < created.get(p.ppid)) continue; // 親より古い=PID の使い回し
      ids.add(p.pid); created.set(p.pid, p.created); grew = true;
    }
  }
  return [...ids];
};

export const lowerTreePriority = (pid) => {
  if (process.platform !== 'win32' || !pid) return false;
  const run = (ps) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 15_000, windowsHide: true });
  const list = run(`Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, $_.CreationDate.ToUniversalTime().Ticks }`);
  if (list.status !== 0) return false;
  const procs = String(list.stdout).split(/\r?\n/).map((l) => l.trim().split(' ').map(Number)).filter((v) => v.length === 3 && v.every(Number.isFinite)).map(([p, pp, c]) => ({ pid: p, ppid: pp, created: c }));
  const ids = descendantPids(procs, Number(pid));
  const r = run(`$cpu=0; foreach ($i in @(${ids.join(',')})) { try { $pr=Get-Process -Id $i -ErrorAction Stop; $pr.PriorityClass='Idle'; $cpu+=$pr.TotalProcessorTime.TotalSeconds } catch {} }; Write-Output ('procs=' + ${ids.length} + ' cpu=' + [int]$cpu + 's')`);
  return r.status === 0 ? String(r.stdout).trim() : false; // 成功なら「プロセス数と、Chrome 全体がこれまでに使った CPU 秒」(段階ログに残す)
};

// 担当 i の開始に要るイベント(依頼 → 開始の順)。同じ担当の中は順序を保つ必要がある
export const workerEvents = (i) => {
  const type = i < TYPES.length ? TYPES[i] : `extra-${i}`; // 17人目からは名簿外の種類(同じ席を分け合う)
  return [
    { kind: 'delegate', text: `${type}に依頼します`, title: `作業${i + 1}`, targetType: type },
    { kind: 'subagent_start', text: '作業を始めます', agentId: `a-${i}`, agentType: type },
  ];
};
export const workerDoneEvent = (i) => ({ kind: 'subagent_done', text: 'できました', agentId: `a-${i}`, agentType: i < TYPES.length ? TYPES[i] : `extra-${i}` });

// 担当ごとのイベント列を、同時 limit 人までの担当どうしは並列に・同じ担当の中は順に送る。直列の最大48回の往復が60秒の上限を食うのを避けつつ、
// 全員(最大24人)を一斉に送ると、CPU を取り合う2コアの CI でサーバーの応答待ちが重なって逆に遅くなった(診断: 7人同時で1回5秒)ので、少数ずつにする。
// 数字でない・0以下(NaN・空文字・負)のときは既定値に戻す。NaN のままだと送る道が0本になり、送信が1件も走らない。
export const parseSendConcurrency = (raw, fallback = 3) => { const n = Math.floor(Number(raw)); return raw != null && String(raw).trim() !== '' && Number.isFinite(n) && n > 0 ? n : fallback; };
export const SEND_CONCURRENCY = parseSendConcurrency(process.env.TAG_DOM_SEND_CONCURRENCY);
export const runPerWorker = async (groups, send, limit = SEND_CONCURRENCY) => {
  let next = 0;
  const lane = async () => { while (next < groups.length) { const evs = groups[next++]; for (const ev of evs) await send(ev); } };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, groups.length)) }, lane));
};

// 段階ごとの所要ミリ秒を測る。GITHUB_ACTIONS 上では ::notice を1行出し、赤のときにどこで時間を使ったか注釈で読めるようにする(合否には関わらない)。
// さらに、各段階の「開始」と「終了」を逐次ファイル(run-all が TAG_DOM_STAGE_LOG に渡す)へ書く。時間切れで子プロセスが殺されても、開始までは残る。
export function createTimer(label, out = (l) => console.log(l), enabled = process.env.GITHUB_ACTIONS === 'true', file = process.env[STAGE_LOG_ENV]) {
  const acc = new Map();
  const add = (name, ms) => { const a = acc.get(name) ?? { ms: 0, n: 0 }; a.ms += ms; a.n++; acc.set(name, a); };
  const t00 = Date.now();
  const note = (msg) => appendStage(file, `+${Date.now() - t00}ms ${label} ${msg}`);
  return {
    note,
    async time(name, fn) { const t = Date.now(); note(`start ${name}`); try { return await fn(); } finally { const ms = Date.now() - t; add(name, ms); note(`end ${name} ${ms}ms`); } },
    timeSync(name, fn) { const t = Date.now(); note(`start ${name}`); try { return fn(); } finally { const ms = Date.now() - t; add(name, ms); note(`end ${name} ${ms}ms`); } },
    report() {
      const line = `${label} ${[...acc].map(([k, v]) => `${k}=${v.ms}ms${v.n > 1 ? `(${v.n})` : ''}`).join(' ')}`;
      note(`summary ${line}`);
      if (!enabled) return;
      out(`::notice title=tag-dom timing::${line}`);
    },
  };
}

// Chrome は子プロセスを持つ。Windows では kill() だけだと孤児が残るので、木ごと止める
function killTree(p) {
  if (!p || p.exitCode !== null) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    else p.kill();
  } catch { /* 終了済み */ }
}

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP接続失敗')); });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
  return { send, close: () => ws.close() };
}

// 指定した幅の組(cases)を、サーバー1つ・Chrome 1つで順に測る。defaultPort はファイルごとに別の値にする(同時に流れても衝突しない)。
export async function runTagDom(t, cases, defaultPort) {
  const PORT = Number(process.env.TAG_DOM_PORT ?? defaultPort);
  const DBG = PORT + 1000;
  const tm = createTimer(`port${PORT}`);
  t.after(() => tm.report()); // 時間切れで強制終了されたときのため、幅の組ごとの終わりにも途中経過を出す

  // 混雑した環境(CI の2コアなど)では、Chrome の描画にサーバーが押されて応答が5秒を超えることがある。応答待ちは30秒にし、時間切れのときだけ最大3回送り直す(同じ担当の開始・依頼は何度届いても同じ席になる)
  const postMs = [];
  const postStats = () => (postMs.length ? `posts=${postMs.length} max=${Math.max(...postMs)}ms avg=${Math.round(postMs.reduce((x, y) => x + y, 0) / postMs.length)}ms` : 'posts=0');
  async function post(ev) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      const tp = Date.now();
      try {
        tm.note(`start post ${ev.kind} ${ev.agentId ?? ev.targetType ?? ''}`.trimEnd());
        const r = await tm.time('post', () => fetch(`http://127.0.0.1:${PORT}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd: CWD, ...ev }), signal: AbortSignal.timeout(30_000) }));
        postMs.push(Date.now() - tp);
        assert.ok(r.ok, `イベント送信 ${ev.kind} ${r.status}`);
        if (process.env.TAG_DOM_TRACE && Date.now() - tp > 1000) console.error(`[trace] post ${ev.kind} ${Date.now() - tp}ms`);
        return;
      } catch (e) {
        if (e?.name !== 'TimeoutError' && e?.message !== 'fetch failed') throw e; // 混雑での時間切れ・接続のリセットだけ送り直す(assert の失敗は即失敗)
        if (process.env.TAG_DOM_TRACE) console.error(`[trace] post失敗 ${ev.kind} ${attempt + 1}回目 ${Date.now() - tp}ms ${e?.name}`);
        last = e;
      }
    }
    throw new Error(`イベント送信 ${ev.kind} が3回とも失敗: ${last?.name} ${last?.message} ${last?.cause?.code ?? ''}`, { cause: last }); // CI の注釈に理由が出るよう、原因を文面に入れる
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-tagdom-'));
  fs.mkdirSync(path.join(tmp, '.data'), { recursive: true });
  fs.cpSync(path.join(root, 'projects', 'demo'), path.join(tmp, 'p', 'dmo'), { recursive: true }); // 名簿(17人)のある架空のプロジェクト
  fs.writeFileSync(path.join(tmp, 'p', 'dmo', 'project.json'), JSON.stringify({ id: 'dmo', name: '', color: '#f2c879', root: CWD }));
  const server = spawn(process.execPath, ['--max-old-space-size=2048', 'office-server.mjs'], {
    cwd: root, stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, OFFICE_PORT: String(PORT), OFFICE_PROJECTS_DIR: path.join(tmp, 'p'), OFFICE_DATA_DIR: path.join(tmp, '.data'), OFFICE_NO_BROWSER: '1', OFFICE_REMOTE: '0', OFFICE_APPROVAL_CONFIG: path.join(tmp, 'approval.json'), HOME: tmp, USERPROFILE: tmp },
  });
  try { if (server.pid) os.setPriority(server.pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* 設定できなくても続ける */ } // サーバーを Chrome より先に走らせる
  let br = null, cdp = null;
  t.after(async () => {
    try { cdp?.close(); } catch { /* 終了済み */ }
    killTree(br);
    try { server?.kill(); } catch { /* 終了済み */ }
    await sleep(500);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* OS の掃除に任せる */ }
  });
  await tm.time('server-up', async () => { for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/projects`)).ok) break; } catch { /* まだ */ } await sleep(250); } });

  // Chrome を起動し、/json/list を 100ms ごとに見て、ページが出た時点ですぐ進む(上限20秒)。出なければ Chrome を畳んで1回だけ起動し直す。
  // 速度に関係する起動引数(拡張・バックグラウンド通信・自動更新・同期・音を切る)で、混雑した環境の起動負荷を減らす。
  let chromeErr = null;
  const launchChrome = async (n) => {
    br = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${path.join(tmp, `chrome${n}`)}`, '--no-first-run', '--no-default-browser-check',
      '--disable-extensions', '--disable-background-networking', '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--mute-audio', '--disable-default-apps', '--disable-breakpad',
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--enable-unsafe-swiftshader', '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
    br.on('error', (e) => { chromeErr = e; });
    const t0 = Date.now();
    while (Date.now() - t0 < 20_000 && br.exitCode === null) {
      try {
        const pg = (await (await fetch(`http://127.0.0.1:${DBG}/json/list`, { signal: AbortSignal.timeout(3000) })).json()).find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
        if (pg) {
          // 2コアの CI では、Chrome の3D描画(ソフトウェア描画)が CPU を食い切ってサーバーの応答が数十秒遅れる。ページが出たら下げ(子プロセスは優先度を引き継ぐ)、サーバーと試験を先に走らせる。
          // 起動中から最低優先度にすると、ほかの処理で CPU が埋まった PC では Chrome が起動待ちの20秒内にページを出せない
          try { if (br.pid) os.setPriority(br.pid, os.constants.priority.PRIORITY_LOW); } catch { /* 設定できなくても続ける */ }
          return pg;
        }
      } catch { /* まだ */ }
      await sleep(100);
    }
    return null;
  };
  let page = await tm.time('chrome', async () => {
    let pg = await launchChrome(1);
    if (!pg) { killTree(br); await sleep(1000); pg = await launchChrome(2); }
    return pg;
  });
  assert.ok(page, `Chrome のページが開けない(起動の失敗: ${chromeErr?.code ?? 'なし'}、終了: ${br.exitCode ?? '動作中'})`);
  cdp = await tm.time('cdp', async () => { const c = await cdpConnect(page.webSocketDebuggerUrl); await c.send('Page.enable'); await c.send('Runtime.enable'); await c.send('Network.enable'); return c; });
  if (TAG_DOM_RAF_FPS > 0) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: rafThrottleScript(TAG_DOM_RAF_FPS) }); // 描画の負荷を下げる(0 で無効=比較用)
  await cdp.send('Performance.enable').catch(() => {});
  // Chrome(ページ)の CPU 時間(秒)。描画が CPU を食っているかを、段階ログで見る
  const chromeCpu = async () => { try { const m = (await cdp.send('Performance.getMetrics')).metrics; const g = (n) => Number(m.find((x) => x.name === n)?.value ?? 0).toFixed(1); return `chromeCpu task=${g('TaskDuration')}s script=${g('ScriptDuration')}s layout=${g('LayoutDuration')}s`; } catch { return 'chromeCpu n/a'; } };
  const evalPage = async (expr, wait = false) => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: wait })).result.value;

  // 読み込み完了と3Dの舞台(#stage)を待つ。固定の3.5秒待ちをやめ、整ったらすぐ進む(上限10秒。その後の測定は従来どおり札の安定を待つ)
  const pageReady = async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 10_000) {
      if (await evalPage(`document.readyState === 'complete' && !!document.getElementById('stage')`).catch(() => false)) break;
      await sleep(100);
    }
  };

  await post({ kind: 'session_start', text: '出社しました' });
  await post({ kind: 'prompt', text: '依頼を受けました', title: '架空の依頼', body: '架空の依頼です' });

  let started = 0; // これまでに送った担当の数(人数は増やす方向にだけ進める)
  const failures = [];
  for (const c of cases) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: c.w, height: c.h, deviceScaleFactor: 1, mobile: c.mobile });
    await cdp.send('Network.setCookie', { name: 'mimamori_view', value: c.view, url: `http://127.0.0.1:${PORT}/` });
    await tm.time('navigate', async () => {
      if (process.env.TAG_DOM_DIAG_STALL_MS) await sleep(Number(process.env.TAG_DOM_DIAG_STALL_MS)); // 診断の確認用: 意図的に待たせて時間切れを起こす(通常は未設定)
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
      // Mobile passes by having 0 tags, so keep a fixed wait: polling could pass before a slow render shows tags.
      if (c.mobile) await sleep(3500); else await pageReady();
    });
    tm.note(`lowerTreePriority ${lowerTreePriority(br.pid)}`); // ページの読み込みで増えた子プロセスにも効かせる
    if (TAG_DOM_RAF_FPS > 0) assert.equal(await evalPage('window.__rafThrottled'), TAG_DOM_RAF_FPS, '描画の間引きが試験ページに効いていない'); // 実ブラウザ側で効いていることの確認
    for (const n of counts) {
      if (started < n) { // 新しい担当ぶんを、担当どうし並列・担当の中は順に送る
        const from = started; started = n;
        await tm.time('send', () => runPerWorker(Array.from({ length: n - from }, (_, k) => workerEvents(from + k)), post));
      }
      // 札の数と位置が1.5秒(実時間)変わらなくなったらすぐ抜ける(最大20秒)。確認は1回の呼び出しの中で行い、
      // 混雑で描画が遅くても、往復のたびに待たされない。
      const t0 = Date.now();
      const m = await tm.time('stable', () => evalPage(`new Promise((resolve) => {
        const measure = () => ${MEASURE};
        const need = ${c.mobile ? 0 : 1}; // 同じ担当は札1枚にまとまるので、人数ぶんの枚数は待たない(待つと毎回上限まで使われる)
        const t0 = Date.now(); let last = '', since = Date.now(), m = null;
        const tick = () => {
          m = measure();
          const sig = JSON.stringify(m.tags.map((x) => [Math.round(x.x), Math.round(x.y)]));
          if (sig !== last) { last = sig; since = Date.now(); }
          if ((Date.now() - since >= 1500 && m.tags.length >= need) || Date.now() - t0 > 20000) return resolve(m);
          setTimeout(tick, 100);
        };
        tick();
      })`, true));
      tm.note(`${c.name} ${n}人 ${postStats()} ${await chromeCpu()}`);
      if (process.env.TAG_DOM_TRACE) console.error(`[trace] ${c.name} ${n}人 待ち${Date.now() - t0}ms 札${m.tags.length}`);
      if (process.env.TAG_DOM_SHOTS) { // 目で確かめる用の画像(TAG_DOM_SHOTS=出力フォルダ)
        fs.mkdirSync(process.env.TAG_DOM_SHOTS, { recursive: true });
        fs.writeFileSync(path.join(process.env.TAG_DOM_SHOTS, `${c.name}-${n}.png`), Buffer.from((await tm.time('shot', () => cdp.send('Page.captureScreenshot', { format: 'png' }))).data, 'base64'));
      }
      if (c.mobile) { if (m.tags.length) failures.push(`${c.name} ${n}人: 3Dが出ない幅なのに名札が ${m.tags.length} 枚`); continue; }
      const bd = { x: 0, y: 0, w: m.W, h: m.H };
      m.tags.forEach((a, i) => {
        if (a.x < bd.x - 0.5 || a.y < bd.y - 0.5 || a.x + a.w > bd.w + 0.5 || a.y + a.h > bd.h + 0.5) failures.push(`${c.name} ${n}人: 「${a.t}」が画面の外 (${Math.round(a.x)},${Math.round(a.y)},${Math.round(a.w)}x${Math.round(a.h)})`);
        for (let j = i + 1; j < m.tags.length; j++) if (rectsOverlap(a, m.tags[j], 0)) failures.push(`${c.name} ${n}人: 「${a.t}」と「${m.tags[j].t}」が重なる`);
      });
      if (!m.tags.length) failures.push(`${c.name} ${n}人: 名札が1枚も出ていない(測れていない)`);
    }
    await tm.time('send', () => runPerWorker(Array.from({ length: started }, (_, i) => [workerDoneEvent(i)]), post));
    started = 0;
    tm.report();
    if (c !== cases[cases.length - 1]) await sleep(1500);
  }
  assert.deepEqual(failures, []);
}
