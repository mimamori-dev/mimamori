import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../office-server.mjs';
import { browseDirs, checkRootChoice, homeDisplay, expandHome, displayBrowse } from '../lib/folders.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-pick-'));

test('browseDirs: フォルダ名だけを返し、ファイル・隠しフォルダは出さない。相対パスは400', () => {
  const d = mk();
  try {
    fs.mkdirSync(path.join(d, 'b')); fs.mkdirSync(path.join(d, 'a')); fs.mkdirSync(path.join(d, '.git'));
    fs.writeFileSync(path.join(d, 'secret.txt'), 'x');
    const r = browseDirs(d);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.entries.map((e) => e.name), ['a', 'b']);
    assert.equal(browseDirs('relative/dir').status, 400);
    assert.equal(browseDirs(path.join(d, 'nothing')).status, 404);
    assert.equal(browseDirs(path.join(d, 'secret.txt')).status, 404);
    assert.equal(browseDirs('').status, 200); // 一番上
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('checkRootChoice: フォルダだけ通す。ドライブ直下・ファイル・相対パスは断る', () => {
  const d = mk();
  try {
    assert.equal(checkRootChoice(d).ok, true);
    assert.equal(checkRootChoice(path.parse(d).root).ok, false);
    assert.equal(checkRootChoice(path.join(d, 'none')).ok, false);
    assert.equal(checkRootChoice('a/b').ok, false);
    assert.equal(checkRootChoice(123).ok, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('POST /project-root で基準フォルダが変わり、/tree に反映され、再起動後も残る。他サイト・不正は拒否', async () => {
  const d = mk();
  const dataDir = mk();
  const rootsFile = path.join(dataDir, 'project-roots.json');
  const pick = path.join(d, '選んだ場所');
  fs.mkdirSync(path.join(pick, '子'), { recursive: true });
  const opts = { port: 0, rootsFile, snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') };
  const post = (s, body, headers = {}) => fetch(`http://127.0.0.1:${s.port}/project-root`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'mimamori_view=own', ...headers }, body: JSON.stringify(body) });
  try {
    let s = await startServer(opts);
    try {
      assert.equal((await post(s, { root: 'rel' })).status, 400);
      assert.equal((await post(s, { root: path.join(d, 'none') })).status, 400);
      assert.equal((await post(s, { root: pick }, { Origin: 'http://evil.example' })).status, 403);
      const r = await post(s, { root: pick });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true, saved: true, rootName: '選んだ場所' });
      const t = await (await fetch(`http://127.0.0.1:${s.port}/tree?path=`, { headers: { Cookie: 'mimamori_view=own' } })).json();
      assert.equal(t.rootName, '選んだ場所');
      assert.deepEqual(t.entries.map((e) => e.name), ['子']);
    } finally { await s.close(); }
    s = await startServer(opts); // 再起動
    try {
      const t = await (await fetch(`http://127.0.0.1:${s.port}/tree?path=`, { headers: { Cookie: 'mimamori_view=own' } })).json();
      assert.deepEqual(t.entries.map((e) => e.name), ['子']);
      const b = await fetch(`http://127.0.0.1:${s.port}/browse?path=${encodeURIComponent(d)}`, { headers: { Origin: 'http://evil.example' } });
      assert.equal(b.status, 403);
    } finally { await s.close(); }
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('browseDirs: よく使う場所(places)と、1つ上(parent)を返す', () => {
  const d = mk();
  try {
    fs.mkdirSync(path.join(d, 'sub'));
    const r = browseDirs(path.join(d, 'sub'));
    assert.equal(r.body.parent, fs.realpathSync(d));
    assert.ok(Array.isArray(r.body.places));
    for (const pl of r.body.places) {
      assert.equal(typeof pl.label, 'string');
      assert.ok(path.isAbsolute(pl.path) && fs.statSync(pl.path).isDirectory()); // 存在する場所だけ
    }
    assert.ok(browseDirs('').body.places.every((pl) => path.isAbsolute(pl.path)));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('GET /browse?from=root は、いまの基準フォルダの1つ上(兄弟が並ぶ所)から始める。指定がなければ従来どおり一番上', async () => {
  const d = mk();
  const dataDir = mk();
  const cur = path.join(d, '今のフォルダ');
  fs.mkdirSync(cur); fs.mkdirSync(path.join(d, '兄弟'));
  const s = await startServer({ port: 0, treeRoot: cur, rootsFile: null, snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  try {
    const get = (q) => fetch(`http://127.0.0.1:${s.port}/browse?${q}`, { headers: { Cookie: 'mimamori_view=own' } }).then((r) => r.json());
    const a = await get('path=&from=root');
    assert.equal(a.path, homeDisplay(fs.realpathSync(d))); // ホームの下は ~/… の形(ユーザー名を出さない)
    assert.deepEqual(a.entries.map((e) => e.name).sort(), ['今のフォルダ', '兄弟'].sort());
    assert.equal((await get('path=')).drives === true || (await get('path=')).path === path.parse(d).root, true); // 指定なしは一番上
    const b = await get(`path=${encodeURIComponent(path.join(d, '兄弟'))}&from=root`); // path があればそちらが優先
    assert.equal(b.path, homeDisplay(fs.realpathSync(path.join(d, '兄弟'))));
  } finally { await s.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('/projects は PC の画面にだけ基準フォルダの名前を返す(パスは出さない)', async () => {
  const d = mk();
  const dataDir = mk();
  const pick = path.join(d, '見出しになる名前');
  fs.mkdirSync(pick);
  const s = await startServer({ port: 0, treeRoot: pick, rootsFile: null, snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  try {
    const text = await (await fetch(`http://127.0.0.1:${s.port}/projects`, { headers: { Cookie: 'mimamori_view=own' } })).text();
    const demo = JSON.parse(text).find((p) => p.id === 'demo');
    assert.equal(demo.folderName, '見出しになる名前');
    assert.equal(text.includes(d), false); // フォルダ名だけ。パスは出さない
  } finally { await s.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('フォルダ選択の表示は ~/… の形で、ユーザー名を出さない。戻ってきた ~/… は本物のホームに戻す', async () => {
  const home = path.join(os.tmpdir(), 'office-home-x', 'someuser');
  const sub = path.join(home, 'work', 'proj');
  fs.mkdirSync(sub, { recursive: true });
  try {
    assert.equal(homeDisplay(home, home), '~');
    assert.equal(homeDisplay(sub, home), '~/work/proj');
    assert.equal(expandHome('~/work/proj', home), path.join(home, 'work', 'proj'));
    assert.equal(expandHome('~', home), home);
    assert.equal(expandHome('D:\\work', home), 'D:\\work');
    const shown = displayBrowse({ path: sub, parent: path.dirname(sub), entries: [{ name: 'x' }], places: [{ label: 'ホーム', path: home }] }, home);
    assert.equal(JSON.stringify(shown).includes('someuser'), false);
    assert.equal(shown.parent, '~/work');
    // ホームの1つ上(他の利用者の名前が並ぶ所)は中身を出さない
    const users = displayBrowse({ path: path.dirname(home), parent: '', entries: [{ name: 'someuser' }, { name: 'other' }] }, home);
    assert.deepEqual(users.entries, []);
  } finally { fs.rmSync(path.join(os.tmpdir(), 'office-home-x'), { recursive: true, force: true }); }
});

test('標準の表示のフォルダ選択: 名前もユーザー名も返さず、ref で移動して選べる。/name-check は名前を返さず当たりだけ答える', async () => {
  const d = mk();
  const dataDir = mk();
  const cur = path.join(d, 'secretish-current');
  fs.mkdirSync(path.join(cur, 'inner'), { recursive: true }); fs.mkdirSync(path.join(d, 'secretish-sibling'));
  const s = await startServer({ port: 0, treeRoot: cur, rootsFile: null, snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  const base = `http://127.0.0.1:${s.port}`;
  const J = (u, o) => fetch(base + u, o).then(async (r) => ({ status: r.status, text: await r.text() }));
  try {
    const a = await J('/browse?path=&from=root');
    const aj = JSON.parse(a.text);
    assert.equal(aj.masked, true);
    for (const bad of ['secretish', os.userInfo().username, os.homedir()]) assert.ok(!a.text.includes(bad), `漏れた: ${bad}`);
    assert.equal(aj.path, '(フォルダ)'); // 許可リスト方式: 場所は決まった語だけ(~/… の形も送らない)
    assert.deepEqual(aj.places, []); // よく使う場所の見出しも送らない
    assert.equal(aj.entries.length, 2);
    // 同じ階層の1つ目に入る -> さらに ref でたどれて、選べる(選ぶとサーバーが本物の場所を使う)
    const inCur = JSON.parse((await J(`/browse?ref=${encodeURIComponent(aj.entries[0].ref)}`)).text);
    assert.equal(inCur.parentRef !== null, true);
    for (const bad of ['secretish', 'inner']) assert.ok(!JSON.stringify(inCur).includes(bad));
    const pick = await J('/project-root', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: aj.entries[1].ref }) });
    assert.equal(pick.status, 200);
    assert.equal((await J('/browse?ref=nope')).status, 404);
    assert.equal((await J('/project-root', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: 'nope' }) })).status, 400);
    // 名前の照合: 当たりかどうかだけ
    const hit = await J('/name-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'ACME secretish' }) });
    assert.equal(hit.status, 200);
    assert.ok(!hit.text.includes('secretish'));
    const own = Object.keys(JSON.parse(hit.text));
    assert.deepEqual(own, ['hit']);
    const none = JSON.parse((await J('/name-check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'まったく別の会社' }) })).text);
    assert.equal(none.hit, false);
    assert.equal((await J('/name-check', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' })).status, 403);
  } finally { await s.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
});
