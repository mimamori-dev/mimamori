// スマホ幅(390)の撮影モード(Cookie std)で、重い承認カードの上端が、上の固定の帯と「利用枠の目安を足しました」の吹き出しの下に出ることを、
// 実ブラウザ(ヘッドレス Chrome)の DOM で測る。別ポート(既定 4391。APPROVAL_MOBILE_PORT で変更)・架空のデータ。Chrome が無い環境では飛ばす。
// APPROVAL_MOBILE_SHOTS=出力フォルダ を付けると、目で確かめる用の画像を保存する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from '../lib/platform.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = findChrome();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CWD = path.join(path.parse(os.tmpdir()).root, 'mimamori-apmob-office'); // 架空(フォルダは作らない)

async function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP接続失敗')); });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); } };
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, (d) => (d.error ? rej(new Error(d.error.message)) : res(d.result))); ws.send(JSON.stringify({ id: i, method, params })); });
  return { send, close: () => ws.close() };
}

// 画面の中で測る: 承認カード・上の帯・吹き出しの、画面上の位置
const MEASURE = `(() => {
  const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: b.height }; };
  const ap = document.getElementById('approval');
  return { scrollY: window.scrollY, shown: !!ap && !ap.hidden && ap.offsetHeight > 0, card: r(ap), bar: r(document.getElementById('building-bar')), notice: r(document.getElementById('quota-notice')) };
})()`;

for (const W of [390, 1400]) {
  test(`スマホ・PC幅 ${W}: 撮影モードの承認カードの上端が、固定の帯と吹き出しに隠れない`, { skip: !chrome && 'Chrome が無い' }, async (t) => {
    const mobile = W < 760;
    const PORT = Number(process.env.APPROVAL_MOBILE_PORT ?? 4391) + (mobile ? 0 : 2);
    const DBG = PORT + 1000;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mimamori-apmob-'));
    fs.mkdirSync(path.join(tmp, '.data'), { recursive: true });
    fs.cpSync(path.join(root, 'projects', 'demo'), path.join(tmp, 'p', 'dmo'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'p', 'dmo', 'project.json'), JSON.stringify({ id: 'dmo', name: '', color: '#f2c879', root: CWD }));
    fs.writeFileSync(path.join(tmp, 'approval.json'), JSON.stringify({ enabled: true }));
    const server = spawn(process.execPath, ['--max-old-space-size=2048', 'office-server.mjs'], {
      cwd: root, stdio: 'ignore',
      env: { ...process.env, OFFICE_PORT: String(PORT), OFFICE_PROJECTS_DIR: path.join(tmp, 'p'), OFFICE_DATA_DIR: path.join(tmp, '.data'), OFFICE_NO_BROWSER: '1', OFFICE_REMOTE: '0', OFFICE_APPROVAL_CONFIG: path.join(tmp, 'approval.json'), HOME: tmp, USERPROFILE: tmp },
    });
    let br = null, cdp = null;
    t.after(async () => {
      try { cdp?.close(); } catch { /* 終了済み */ }
      try { br?.kill(); } catch { /* 終了済み */ }
      try { server.kill(); } catch { /* 終了済み */ }
      await sleep(700);
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* OS の掃除に任せる */ }
    });
    for (let i = 0; i < 80; i++) { try { if ((await fetch(`http://127.0.0.1:${PORT}/projects`)).ok) break; } catch { /* まだ */ } await sleep(250); }
    const post = (p, body) => fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    assert.ok((await post('/event', { cwd: CWD, kind: 'session_start', text: '出社しました' })).ok);
    assert.ok((await post('/event', { cwd: CWD, kind: 'prompt', text: '依頼を受けました', title: '架空の依頼', body: '架空の依頼です' })).ok);
    const sec = Math.floor(Date.now() / 1000); // 利用枠が届くと「利用枠の目安を足しました」の吹き出しが出る
    assert.ok((await post('/event', { cwd: CWD, kind: 'quota', text: '', title: '', fiveHour: { pct: 20, resetsAt: sec + 3 * 3600 }, sevenDay: { pct: 30, resetsAt: sec + 3 * 86400 } })).ok);
    const ar = await post('/approval?project=dmo', { command: 'git push --force origin main', note: '架空の確認' });
    assert.equal(ar.status, 201, `承認カードを出せない(${ar.status})`);

    br = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${path.join(tmp, 'chrome')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking', '--mute-audio', '--enable-unsafe-swiftshader', '--window-size=1400,900', 'about:blank'], { stdio: 'ignore' });
    let page = null;
    for (let i = 0; i < 150 && !page; i++) { try { page = (await (await fetch(`http://127.0.0.1:${DBG}/json/list`)).json()).find((p) => p.type === 'page' && p.webSocketDebuggerUrl); } catch { /* まだ */ } if (!page) await sleep(100); }
    assert.ok(page, 'Chrome のページが開けない');
    cdp = await cdpConnect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable'); await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: W, height: mobile ? 844 : 900, deviceScaleFactor: 1, mobile });
    await cdp.send('Network.setCookie', { name: 'mimamori_view', value: 'std', url: `http://127.0.0.1:${PORT}/` });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    const ev = async (expr) => (await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.value;
    // 吹き出しは1回だけ出る(閉じるまで残る)ので、出るのを待つ(出ない環境では帯だけで測る)
    let m = null;
    for (let i = 0; i < 60; i++) { await sleep(250); m = await ev(MEASURE); if (m.shown && m.notice) break; }
    await sleep(1500); // 自動のスクロールが終わるまで
    m = await ev(MEASURE);
    if (process.env.APPROVAL_MOBILE_SHOTS) {
      fs.mkdirSync(process.env.APPROVAL_MOBILE_SHOTS, { recursive: true });
      fs.writeFileSync(path.join(process.env.APPROVAL_MOBILE_SHOTS, `approval-${W}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    }
    assert.ok(m.shown, '承認カードが出ていない');
    const lines = [m.bar?.bottom ?? 0, mobile ? (m.notice?.bottom ?? 0) : 0]; // PC の吹き出しは別の件(板の見出しとの重なり)なので、ここでは帯だけ測る
    const floor = Math.max(...lines);
    assert.ok(m.card.top >= floor - 0.5, `カードの上端(${Math.round(m.card.top)})が、帯の下端(${Math.round(m.bar?.bottom ?? 0)})か吹き出しの下端(${Math.round(m.notice?.bottom ?? 0)})より上にある(scrollY=${Math.round(m.scrollY)})`);
  });
}
