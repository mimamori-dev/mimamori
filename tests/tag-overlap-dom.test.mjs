// 実際のブラウザ(ヘッドレス Chrome)で、作業中の人が1〜24人のとき、名札の四角が重ならず画面の内側に収まることを DOM で測る。
// 別ポート・架空のデータ(HOME・データは一時フォルダ)。Chrome が無い環境(CI など)では飛ばす。
// 既定は代表の人数(1・8・16・20・24)。全人数(1〜24)は TAG_DOM_FULL=1。ポートは TAG_DOM_PORT(既定 4405。デバッグ用に +1000 も使う)。
// 3D が出ない幅(スマホ 390 は担当リストだけ)は、名札が1枚も出ないことだけを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../lib/platform.mjs';
import { rectsOverlap } from '../public/tag-layout.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = findChrome();
const PORT = Number(process.env.TAG_DOM_PORT ?? 4405);
const DBG = PORT + 1000;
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

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP接続失敗')); });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
  return { send, close: () => ws.close() };
}

async function post(ev) {
  const r = await fetch(`http://127.0.0.1:${PORT}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd: CWD, ...ev }), signal: AbortSignal.timeout(5000) });
  assert.ok(r.ok, `イベント送信 ${ev.kind} ${r.status}`);
}
const addWorker = async (i) => {
  const type = i < TYPES.length ? TYPES[i] : `extra-${i}`; // 17人目からは名簿外の種類(同じ席を分け合う)
  await post({ kind: 'delegate', text: `${type}に依頼します`, title: `作業${i + 1}`, targetType: type });
  await post({ kind: 'subagent_start', text: '作業を始めます', agentId: `a-${i}`, agentType: type });
};

test('名札の重なり・はみ出し: 作業中1〜24人 × 幅1920・1280・撮影モード・スマホ390(DOM)', { skip: !chrome && 'Chrome が無い', timeout: 900_000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-tagdom-'));
  fs.mkdirSync(path.join(tmp, '.data'), { recursive: true });
  fs.cpSync(path.join(root, 'projects', 'demo'), path.join(tmp, 'p', 'dmo'), { recursive: true }); // 名簿(17人)のある架空のプロジェクト
  fs.writeFileSync(path.join(tmp, 'p', 'dmo', 'project.json'), JSON.stringify({ id: 'dmo', name: '', color: '#f2c879', root: CWD }));
  const server = spawn(process.execPath, ['--max-old-space-size=2048', 'office-server.mjs'], {
    cwd: root, stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...process.env, OFFICE_PORT: String(PORT), OFFICE_PROJECTS_DIR: path.join(tmp, 'p'), OFFICE_DATA_DIR: path.join(tmp, '.data'), OFFICE_NO_BROWSER: '1', OFFICE_REMOTE: '0', OFFICE_APPROVAL_CONFIG: path.join(tmp, 'approval.json'), HOME: tmp, USERPROFILE: tmp },
  });
  let br = null, cdp = null;
  t.after(async () => {
    try { cdp?.close(); } catch { /* 終了済み */ }
    for (const p of [br, server]) { try { p?.kill(); } catch { /* 終了済み */ } }
    await sleep(500);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* OS の掃除に任せる */ }
  });
  for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/projects`)).ok) break; } catch { /* まだ */ } await sleep(250); }

  br = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--no-first-run', '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--enable-unsafe-swiftshader', '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' });
  let page = null;
  for (let i = 0; i < 80 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((p) => p.type === 'page'); } catch { /* まだ */ }
    if (!page) await sleep(250);
  }
  assert.ok(page, 'Chrome のページが開けない');
  cdp = await cdpConnect(page.webSocketDebuggerUrl);
  await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
  const evalPage = async (expr) => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;

  await post({ kind: 'session_start', text: '出社しました' });
  await post({ kind: 'prompt', text: '依頼を受けました', title: '架空の依頼', body: '架空の依頼です' });

  const cases = [
    { name: 'PC1920', w: 1920, h: 1080, view: 'own', mobile: false },
    { name: 'PC1280', w: 1280, h: 800, view: 'own', mobile: false },
    { name: '撮影モード1280', w: 1280, h: 800, view: 'std', mobile: false },
    { name: 'PC1280x720', w: 1280, h: 720, view: 'own', mobile: false },
    { name: '撮影モード1280x720', w: 1280, h: 720, view: 'std', mobile: false },
    { name: 'PC1600x900', w: 1600, h: 900, view: 'own', mobile: false },
    { name: '撮影モード1600x900', w: 1600, h: 900, view: 'std', mobile: false },
    { name: 'スマホ390', w: 390, h: 844, view: 'own', mobile: true },
  ];
  let started = 0; // これまでに送った担当の数(人数は増やす方向にだけ進める)
  const failures = [];
  for (const c of cases) {
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: c.w, height: c.h, deviceScaleFactor: 1, mobile: c.mobile });
    await cdp.send('Network.setCookie', { name: 'mimamori_view', value: c.view, url: `http://127.0.0.1:${PORT}/` });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await sleep(3500);
    for (const n of counts) {
      while (started < n) await addWorker(started++);
      let m = null, last = '', same = 0;
      for (let k = 0; k < 40; k++) { // 札の数と位置が1.5秒変わらなくなるまで待つ(最大12秒)
        await sleep(300);
        m = await evalPage(MEASURE);
        const sig = JSON.stringify(m.tags.map((x) => [Math.round(x.x), Math.round(x.y)]));
        same = sig === last ? same + 1 : 0; // 負荷で動きが遅いと、止まって見えるのは一瞬。コメントどおり 1.5 秒(300ms × 5回)続けて同じになるまで待つ
        if (same >= 5 && (c.mobile || m.tags.length >= Math.min(n, 16))) break;
        last = sig;
      }
      if (process.env.TAG_DOM_SHOTS) { // 目で確かめる用の画像(TAG_DOM_SHOTS=出力フォルダ)
        fs.mkdirSync(process.env.TAG_DOM_SHOTS, { recursive: true });
        fs.writeFileSync(path.join(process.env.TAG_DOM_SHOTS, `${c.name}-${n}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
      }
      if (c.mobile) { if (m.tags.length) failures.push(`${c.name} ${n}人: 3Dが出ない幅なのに名札が ${m.tags.length} 枚`); continue; }
      const bd = { x: 0, y: 0, w: m.W, h: m.H };
      m.tags.forEach((a, i) => {
        if (a.x < bd.x - 0.5 || a.y < bd.y - 0.5 || a.x + a.w > bd.w + 0.5 || a.y + a.h > bd.h + 0.5) failures.push(`${c.name} ${n}人: 「${a.t}」が画面の外 (${Math.round(a.x)},${Math.round(a.y)},${Math.round(a.w)}x${Math.round(a.h)})`);
        for (let j = i + 1; j < m.tags.length; j++) if (rectsOverlap(a, m.tags[j], 0)) failures.push(`${c.name} ${n}人: 「${a.t}」と「${m.tags[j].t}」が重なる`);
      });
      if (!m.tags.length) failures.push(`${c.name} ${n}人: 名札が1枚も出ていない(測れていない)`);
    }
    for (let i = 0; i < started; i++) await post({ kind: 'subagent_done', text: 'できました', agentId: `a-${i}`, agentType: i < TYPES.length ? TYPES[i] : `extra-${i}` });
    started = 0;
    await sleep(1500);
  }
  assert.deepEqual(failures, []);
});
