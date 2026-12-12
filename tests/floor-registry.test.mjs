import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createFloorRegistry, cleanLabel, DEFAULT_COMPANY, MAX_FLOORS, projectRootOf } from '../lib/floor-registry.mjs';
import { claudeDirName } from '../lib/projects.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-reg-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
const mk = (opts = {}) => {
  const registry = new Map();
  const reg = createFloorRegistry({ registry, allowedRoot, baseRoster: base, makeFloor: (info) => ({ info }), ...opts });
  return { registry, reg };
};
// 実在しない架空の場所(読み取りだけで、作らない)
const proj = (name) => path.join(tmp, 'work', name);
const mkProj = (name) => { const d = proj(name); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
const tpath = (root, file = 's.jsonl') => path.join(allowedRoot, claudeDirName(root), file);

test('cwd から1つのフロアを自動で見つけ、同じプロジェクトなら同じフロアに入る(サブフォルダでも)', () => {
  const { reg } = mk({ strict: true });
  const a = mkProj('alpha');
  fs.mkdirSync(path.join(a, 'src', 'deep'), { recursive: true });
  const r1 = reg.resolveFloor({ cwd: a, transcriptPath: tpath(a) });
  const r2 = reg.resolveFloor({ cwd: path.join(a, 'src', 'deep') });
  assert.ok(r1.floor && r2.floor);
  assert.equal(r1.floor, r2.floor);
  assert.equal(reg.floors.size, 1);
  const b = mkProj('beta');
  assert.notEqual(reg.resolveFloor({ cwd: b }).floor, r1.floor);
  assert.equal(reg.floors.size, 2);
  assert.equal(projectRootOf(path.join(a, 'src', 'deep')), a);
});

test('フロア名の初期値は架空(第N開発部)で、フォルダ名・プロジェクト名は使わない', () => {
  const { reg } = mk({ strict: true });
  const a = mkProj('secret-client-x');
  const f = reg.resolveFloor({ cwd: a }).floor;
  assert.equal(reg.nameOf(f.info.id), '第1開発部');
  const g = reg.resolveFloor({ cwd: mkProj('another-secret') }).floor;
  assert.equal(reg.nameOf(g.info.id), '第2開発部');
  assert.ok(!reg.nameOf(f.info.id).includes('secret'));
  assert.equal(reg.company(), DEFAULT_COMPANY);
  assert.ok(!/secret/.test(reg.company()));
  assert.match(f.key, /^fl-[0-9a-f]{10}$/);
  assert.ok(!f.key.includes('secret'));
});

test('自分用の表示の名前(ownNameOf)は開いたフォルダの名前(末尾だけ)。標準の名前(nameOf)は架空のまま。付けた名前は両方で優先', () => {
  const { reg } = mk({ strict: true, isSafeFolderLabel: (l) => !/danger/.test(l) });
  const f = reg.resolveFloor({ cwd: mkProj('my-app') }).floor;
  assert.equal(reg.ownNameOf(f.info.id), 'my-app');
  assert.equal(reg.nameOf(f.info.id), '第1開発部', '撮影モード・シェア画像・スマホの名前にフォルダ名は使わない');
  assert.equal(reg.customNameOf(f.info.id), null);
  reg.setFloorName(f.info.id, '企画部');
  assert.equal(reg.ownNameOf(f.info.id), '企画部');
  assert.equal(reg.nameOf(f.info.id), '企画部');
  // 安全でない(伏せ字に当たる)・長すぎる・ホームそのものは、自分用の表示でも架空名
  const d = reg.resolveFloor({ cwd: mkProj('danger-zone') }).floor;
  assert.match(reg.ownNameOf(d.info.id), /^第\d開発部$/);
  const long = reg.resolveFloor({ cwd: mkProj('x'.repeat(30)) }).floor;
  assert.match(reg.ownNameOf(long.info.id), /^第\d開発部$/);
  const h = reg.resolveFloor({ cwd: os.homedir() }).floor;
  if (h) assert.match(reg.ownNameOf(h.info.id), /^第\d開発部$/, 'ホームそのものはフォルダ名にしない');
});

test('決められないイベントは捨てる: 相対パス・transcript が読む場所の外・別プロジェクトを指す・未知の宣言・上限', () => {
  const { reg } = mk({ strict: true });
  const a = mkProj('a1'); const b = mkProj('b1');
  assert.equal(reg.resolveFloor({}).status, 400);
  assert.equal(reg.resolveFloor({ cwd: 'relative/dir' }).status, 400);
  assert.equal(reg.resolveFloor({ cwd: a, transcriptPath: path.join(tmp, 'elsewhere', 's.jsonl') }).status, 400);
  assert.equal(reg.resolveFloor({ cwd: a, transcriptPath: tpath(b) }).status, 409);
  assert.equal(reg.resolveFloor({ project: 'nonexistent' }).status, 404);
  assert.equal(reg.resolveFloor({ project: 'demo' }).status, 404, '従来のサンプルには流さない');
  for (let i = 0; i < MAX_FLOORS; i++) reg.resolveFloor({ cwd: mkProj(`p${i}`) });
  assert.equal(reg.floors.size, MAX_FLOORS);
  assert.equal(reg.resolveFloor({ cwd: mkProj('overflow') }).status, 429);
  assert.ok(reg.resolveFloor({ cwd: mkProj('p3') }).floor, '既存のフロアは上限でも使える');
});

test('transcript だけでも別のフロアになり、同じ transcript は同じフロアに入る', () => {
  const { reg } = mk({ strict: true });
  const root = proj('onlytp');
  const r1 = reg.resolveFloor({ transcriptPath: tpath(root, 'a.jsonl') });
  const r2 = reg.resolveFloor({ transcriptPath: tpath(root, 'b.jsonl') });
  assert.ok(r1.floor);
  assert.equal(r1.floor, r2.floor);
  assert.equal(r1.floor.info.root, null);
});

test('名前の設定: 前後の空白・制御文字・長すぎ・タグを断り、フロアごとに別のファイルに保存する', () => {
  const dataDir = path.join(tmp, 'data1');
  const { reg, registry } = mk({ strict: true, dataDir });
  const f = reg.resolveFloor({ cwd: mkProj('fa') }).floor;
  const g = reg.resolveFloor({ cwd: mkProj('fb') }).floor;
  assert.equal(reg.setFloorName(f.info.id, '  企画部  '), '企画部');
  assert.equal(reg.setFloorName(g.info.id, '営業部'), '営業部');
  assert.equal(reg.setFloorName(f.info.id, ''), null);
  assert.equal(reg.setFloorName(f.info.id, 'x'.repeat(21)), null);
  assert.equal(reg.setFloorName(f.info.id, '<b>x'), null);
  assert.equal(reg.setFloorName(f.info.id, 'a\u0000b'), null);
  assert.equal(reg.nameOf(f.info.id), '企画部');
  const files = fs.readdirSync(path.join(dataDir, 'floors'));
  assert.equal(files.length, 2, 'フロアごとに別のファイル(1つの project.json を共有しない)');
  // 再起動後に階を戻すため、場所は root の項目にだけ持つ(dataDir の中だけ。画面・スマホ・外へは送らない)。名前などほかの項目にパスを入れない
  for (const x of files) { const j = JSON.parse(fs.readFileSync(path.join(dataDir, 'floors', x), 'utf8')); assert.deepEqual(Object.keys(j).sort(), ['color', 'name', 'no', 'root']); assert.ok(!/work/.test(JSON.stringify({ ...j, root: '' }))); }
  assert.ok(!/work/.test(fs.readFileSync(path.join(dataDir, 'building.json'), 'utf8')));
  assert.ok(!/[A-Za-z]:[\\/]/.test(files.map((x) => JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dataDir, 'floors', x), 'utf8')), root: '' })).join('')));
  // 作り直しても名前が残る(同じプロジェクトは同じフロア名)
  const again = mk({ strict: true, dataDir });
  const f2 = again.reg.resolveFloor({ cwd: path.join(tmp, 'work', 'fa') }).floor;
  assert.equal(again.reg.nameOf(f2.info.id), '企画部');
  assert.equal(registry.size, 2);
});

test('社名の設定: 初期値は架空、設定すれば保存され、不正な値は断る', () => {
  const dataDir = path.join(tmp, 'data2');
  const { reg } = mk({ dataDir });
  assert.equal(reg.company(), DEFAULT_COMPANY);
  assert.equal(reg.setCompany('ひまわり商店'), 'ひまわり商店');
  assert.equal(reg.setCompany('x'.repeat(31)), null);
  assert.equal(reg.setCompany('   '), DEFAULT_COMPANY, 'CM-07: 空欄は既定の社名に戻る');
  assert.equal(reg.company(), DEFAULT_COMPANY);
  assert.equal(reg.setCompany('ひまわり商店'), 'ひまわり商店');
  assert.equal(mk({ dataDir }).reg.company(), 'ひまわり商店');
  assert.equal(cleanLabel(5, 10), null);
});

test('キーは起動をまたいでも同じ(保存した鍵から作る)で、内部 id を含まない', () => {
  const dataDir = path.join(tmp, 'data3');
  const a = mk({ strict: true, dataDir }); const k1 = a.reg.resolveFloor({ cwd: mkProj('stable') }).floor.key;
  const b = mk({ strict: true, dataDir }); const k2 = b.reg.resolveFloor({ cwd: proj('stable') }).floor.key;
  assert.equal(k1, k2);
  const c = mk({ strict: true }); // 保存先なし: 起動ごとに別の鍵
  assert.notEqual(c.reg.resolveFloor({ cwd: proj('stable') }).floor.key, k1);
});

test('別名(project-…)は鍵つきで作る: 本物のIDから鍵なしで計算できず、保存した鍵なら起動をまたいでも同じ。別名で引ける', () => {
  const dataDir = path.join(tmp, 'data4');
  const a = mk({ strict: true, dataDir }); const fa = a.reg.resolveFloor({ cwd: mkProj('guessable') }).floor;
  const id = fa.info.id;
  const al = a.reg.aliasOf(id);
  assert.match(al, /^project-[0-9a-f]{10}$/);
  assert.equal(a.reg.byParam(al), fa);
  assert.notEqual(al, fa.key); // フロアのキーとは突き合わせられない
  // 以前の鍵なしの作り方(FNV 32bit)とは一致しない(推測した名前・パスから手元で計算して照合できない)
  let h = 2166136261; for (const ch of `project:${id}`) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  assert.notEqual(al, `project-${h.toString(36).padStart(6, '0').slice(0, 6)}`);
  const b = mk({ strict: true, dataDir }); b.reg.resolveFloor({ cwd: proj('guessable') });
  assert.equal(b.reg.aliasOf(id), al);
  const c = mk({ strict: true }); // 保存先なし: 起動ごとに別の鍵
  assert.notEqual(c.reg.aliasOf(id), al);
  assert.equal(c.reg.byParam(al), undefined);
});

// 日本語のフォルダ名が第N開発部に落ちる不具合: ホームの .claude/agents を拾ってルートがホームになり、第N開発部に落ちていた
test('ホームに .claude/agents があっても、.git の無い日本語フォルダ自身がルートになり、自分用の表示でフォルダ名になる', () => {
  const home = path.join(tmp, 'fakehome');
  fs.mkdirSync(path.join(home, '.claude', 'agents'), { recursive: true });
  const proj1 = path.join(home, 'work', 'サンプル工事の記録');
  fs.mkdirSync(proj1, { recursive: true });
  assert.equal(projectRootOf(proj1, home), proj1);
  assert.equal(projectRootOf(path.join(proj1, 'sub'), home), path.join(proj1, 'sub'), '印が無ければ cwd 自身');
  assert.equal(projectRootOf(home, home), home);
  const { reg } = mk({ strict: true, isSafeFolderLabel: () => true, homeDir: home });
  const f = reg.resolveFloor({ cwd: proj1 }).floor;
  assert.equal(f.info.root, proj1);
  assert.equal(reg.ownNameOf(f.info.id), 'サンプル工事の記録');
  assert.equal(reg.nameOf(f.info.id), '第1開発部', '標準の表示は架空のまま');
  reg.setFloorName(f.info.id, '企画部');
  assert.equal(reg.ownNameOf(f.info.id), '企画部', '手で付けた名前が優先');
});

test('全角英数のフォルダ名は NFKC 後の名前になる。ホームそのものは弾く', () => {
  const { reg } = mk({ strict: true, isSafeFolderLabel: () => true });
  const f = reg.resolveFloor({ cwd: mkProj('ＡＢＣ１２３') }).floor;
  assert.equal(reg.ownNameOf(f.info.id), 'ABC123');
  const h = reg.resolveFloor({ cwd: os.homedir() }).floor;
  if (h) assert.match(reg.ownNameOf(h.info.id), /^第\d開発部$/);
});

test('同名のフロアは親フォルダ名を添えて区別し、添えられないときは番号を付ける', () => {
  const { reg } = mk({ strict: true, isSafeFolderLabel: (l) => !/danger/.test(l) });
  const a = path.join(tmp, 'w1', '甲社', '設計'); const b = path.join(tmp, 'w1', '乙社', '設計');
  for (const d of [a, b]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  const fa = reg.resolveFloor({ cwd: a }).floor; const fb = reg.resolveFloor({ cwd: b }).floor;
  assert.equal(reg.ownNameOf(fa.info.id), '設計 · 甲社');
  assert.equal(reg.ownNameOf(fb.info.id), '設計 · 乙社');
  assert.match(reg.nameOf(fa.info.id), /^第\d開発部$/);
  const c = path.join(tmp, 'w2', 'danger', '設計'); const d2 = path.join(tmp, 'w2', 'ok', '設計');
  for (const d of [c, d2]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  const fc = reg.resolveFloor({ cwd: c }).floor; const fd = reg.resolveFloor({ cwd: d2 }).floor;
  const names = [reg.ownNameOf(fc.info.id), reg.ownNameOf(fd.info.id)].filter((n) => !n.includes('·'));
  assert.ok(names.some((n) => /^設計 \(\d\)$/.test(n)) || names.length === 2);
  assert.notEqual(reg.ownNameOf(fc.info.id), reg.ownNameOf(fd.info.id));
});

test('全角のスラッシュ・チルダを含む名前は NFKC 後も弾き、OneDrive で始まる親名は添えず番号にする', () => {
  const { reg } = mk({ strict: true, isSafeFolderLabel: () => true });
  for (const n of ['ａ／ｂ', '～／ｘ', 'ａ～']) {
    const f = reg.resolveFloor({ cwd: mkProj(n) }).floor;
    assert.match(reg.ownNameOf(f.info.id), /^第\d開発部$/, n);
  }
  const a = path.join(tmp, 'w3', 'OneDrive - サンプル社', '設計'); const b = path.join(tmp, 'w3', '丙社', '設計');
  for (const d of [a, b]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  const fa = reg.resolveFloor({ cwd: a }).floor; const fb = reg.resolveFloor({ cwd: b }).floor;
  const na = reg.ownNameOf(fa.info.id); const nb = reg.ownNameOf(fb.info.id);
  assert.ok(!na.includes('OneDrive') && !nb.includes('OneDrive'));
  assert.notEqual(na, nb);
  assert.ok([na, nb].some((n) => /^設計 \(2\)$/.test(n)));
});

// ---- 0.3.5 段1-F: 4プロジェクトが別々の階に出る ----
const mkWithDemo = (demoRoot, dataDir) => {
  const registry = new Map([['demo', { id: 'demo', name: 'demo', color: '', root: demoRoot, roster: structuredClone(base) }]]);
  const reg = createFloorRegistry({ registry, allowedRoot, baseRoster: base, makeFloor: (info) => ({ info }), strict: true, dataDir, isSafeFolderLabel: () => true });
  reg.init();
  return { registry, reg };
};
const names4 = ['p-one', 'p-two', 'p-three', 'p-four'];

test('demo の根が4つ目のプロジェクトの根と同じでも、4つとも別々の階に出る', () => {
  const roots = names4.map(mkProj);
  const { reg } = mkWithDemo(roots[3]);
  assert.equal(reg.visible().length, 0, 'demo は動くまで出ない');
  for (const r of roots) reg.resolveFloor({ cwd: r, transcriptPath: tpath(r) });
  assert.equal(reg.visible().length, 4);
  assert.equal(new Set(reg.visible().map((f) => reg.nameOf(f.info.id))).size, 4);
  assert.equal(reg.folderNameOf(reg.resolveFloor({ cwd: roots[3] }).floor.info.id), 'p-four');
});

test('demo の根が親フォルダでも、中の別プロジェクトは demo に合流せず別の階になる', () => {
  const parent = path.join(tmp, 'parent-of-all');
  const roots = names4.map((n) => { const d = path.join(parent, n); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; });
  fs.mkdirSync(path.join(parent, '.git'), { recursive: true });
  const { reg } = mkWithDemo(parent);
  for (const r of roots) reg.resolveFloor({ cwd: r, transcriptPath: tpath(r) });
  assert.equal(reg.visible().length, 4);
  assert.ok(!reg.visible().some((f) => f.info.id === 'demo'));
});

test('番号が重なった古い登録ファイルを読んでも階数は減らず、順を替えても同じ番号とフロア名になる', () => {
  const dataDir = path.join(tmp, 'data-dup');
  const roots = names4.map(mkProj);
  const result = (order) => {
    const { reg } = mkWithDemo(roots[3], dataDir);
    for (const i of order) reg.resolveFloor({ cwd: roots[i], transcriptPath: tpath(roots[i]) });
    return roots.map((r) => reg.nameOf(reg.resolveFloor({ cwd: r }).floor.info.id));
  };
  // 最初の起動で登録され、その後に番号が重なった古いファイルへ書き換えたことにする
  const first = result([0, 1, 2, 3]);
  const dir = path.join(dataDir, 'floors');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  for (const f of files.slice(0, 2)) fs.writeFileSync(path.join(dir, f), JSON.stringify({ no: 2, name: null }));
  for (const f of files.slice(2, 4)) fs.writeFileSync(path.join(dir, f), JSON.stringify({ no: 3, name: null, color: null }));
  const reordered = result([3, 2, 1, 0]);
  assert.equal(new Set(reordered).size, 4, '番号の重なりで同じ名前の階ができない');
  const { reg } = mkWithDemo(roots[3], dataDir);
  for (const r of roots) reg.resolveFloor({ cwd: r });
  assert.equal(reg.visible().length, 4);
  assert.deepEqual(result([1, 0, 3, 2]), reordered, '振り直した番号は保存され、順を替えても変わらない');
  assert.equal(first.length, 4);
});

test('親フォルダ名の除外: 同期サービス・標準フォルダは使わず、普通の名前は使う', () => {
  const parents = ['Dropbox', 'Dropbox (Personal)', 'Google Drive', 'GoogleDrive', 'iCloud Drive', 'iCloudDrive', 'OneDrive - 会社', 'Documents', 'Desktop', 'デスクトップ'];
  const names = (pa, pb) => {
    const { reg } = mk({ strict: true, isSafeFolderLabel: () => true });
    const a = path.join(tmp, 'ex', pa, 'ap'); const b = path.join(tmp, 'ex2', pb, 'ap');
    for (const d of [a, b]) fs.mkdirSync(path.join(d, '.git'), { recursive: true });
    const fa = reg.resolveFloor({ cwd: a }).floor; const fb = reg.resolveFloor({ cwd: b }).floor;
    return [reg.ownNameOf(fa.info.id), reg.ownNameOf(fb.info.id)];
  };
  for (const p of parents) { const [x] = names(p, 'other'); assert.ok(!x.includes(p), `${p} は親フォルダ名に使わない: ${x}`); }
  const [y] = names('documents-ab', 'other');
  assert.ok(y.includes('documents-ab'), `似た名前の普通のフォルダは誤って除外しない: ${y}`);
});

// 到着順に依存しない番号: 重複した保存ファイル(2が2件・3が2件)を、登録の古い順で一度に解消する
test('保存済みの番号が重複していても、到着順に関係なく番号と名前が同じで、古い階が番号を保つ', async () => {
  const roots = ['ord-a', 'ord-b', 'ord-c', 'ord-d'].map(mkProj);
  const idOf = (r) => { const { reg } = mkWithDemo(roots[3]); return reg.resolveFloor({ cwd: r, transcriptPath: tpath(r) }).floor.info.id; };
  const ids = roots.map(idOf);
  const fileOf = (dataDir, id) => path.join(dataDir, 'floors', `${crypto.createHash('sha256').update(id).digest('hex').slice(0, 24)}.json`);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // A→B→C→D の順に作成(作成時刻が古い順)。A=2, B=2, C=3, D=3, Bには付けた名前
  const makeData = async (name) => {
    const dataDir = path.join(tmp, name);
    fs.mkdirSync(path.join(dataDir, 'floors'), { recursive: true });
    const nos = [2, 2, 3, 3];
    for (let i = 0; i < 4; i++) {
      fs.writeFileSync(fileOf(dataDir, ids[i]), JSON.stringify({ no: nos[i], name: i === 1 ? '付けた名前' : null, color: i === 2 ? 'sky' : null }));
      await sleep(30);
    }
    return dataDir;
  };
  const run = (dataDir, order) => {
    const { reg } = mkWithDemo(roots[3], dataDir);
    for (const i of order) reg.resolveFloor({ cwd: roots[i], transcriptPath: tpath(roots[i]) });
    return roots.map((r) => { const id = reg.resolveFloor({ cwd: r }).floor.info.id; return [reg.nameOf(id), reg.colorOf(id)]; });
  };
  const expected = [['第2開発部', null], ['付けた名前', null], ['第3開発部', 'sky'], ['第4開発部', null]];
  for (const [i, order] of [[0, [0, 1, 2, 3]], [1, [3, 2, 1, 0]], [2, [1, 3, 0, 2]]]) {
    const dataDir = await makeData(`data-ord-${i}`);
    assert.deepEqual(run(dataDir, order), expected, `順 ${order} でも同じ`);
    // 保存ファイルの番号が更新されている(Bは1、Dは4。名前・色はそのまま)
    const no = (k) => JSON.parse(fs.readFileSync(fileOf(dataDir, ids[k]), 'utf8'));
    assert.deepEqual([0, 1, 2, 3].map((k) => no(k).no), [2, 1, 3, 4]);
    assert.equal(no(1).name, '付けた名前');
    assert.equal(no(2).color, 'sky');
    // 再起動しても同じ(別の順でも)
    assert.deepEqual(run(dataDir, [2, 0, 3, 1]), expected, '再起動後も同じ');
  }
});

test('重複のない保存ファイルは番号を変えず、新しい階は最大番号の次の最小の空きになる', () => {
  const dataDir = path.join(tmp, 'data-nodup');
  const roots = ['nd-a', 'nd-b', 'nd-c'].map(mkProj);
  const { reg } = mkWithDemo(roots[2], dataDir);
  const nm = (r) => reg.nameOf(reg.resolveFloor({ cwd: r, transcriptPath: tpath(r) }).floor.info.id);
  assert.deepEqual(roots.map(nm), ['第1開発部', '第2開発部', '第3開発部']);
  const { reg: reg2 } = mkWithDemo(roots[2], dataDir);
  const nm2 = (r) => reg2.nameOf(reg2.resolveFloor({ cwd: r, transcriptPath: tpath(r) }).floor.info.id);
  assert.deepEqual([...roots].reverse().map(nm2), ['第3開発部', '第2開発部', '第1開発部']);
  assert.equal(nm2(mkProj('nd-d')), '第4開発部');
});

// ---- スマホのフロア名(phoneFolderNames。既定オフ) ----
test('スマホの名前: 既定は第N、オンでフォルダ名、付けた名前が優先、撮影・標準(nameOf)は常に第N', () => {
  let on = false;
  const { reg } = mk({ strict: true, isSafeFolderLabel: () => true, phoneFolderNames: () => on });
  const f = reg.resolveFloor({ cwd: mkProj('phone-app') }).floor;
  const id = f.info.id;
  assert.equal(reg.phoneNameOf(id), '第1開発部', '既定(オフ)は第N');
  on = true;
  assert.equal(reg.phoneNameOf(id), 'phone-app');
  assert.equal(reg.nameOf(id), '第1開発部', '標準・撮影・シェア画像はフォルダ名を使わない');
  assert.equal(reg.fictionalNameOf(id), '第1開発部');
  reg.setFloorName(id, '企画部');
  assert.equal(reg.phoneNameOf(id), '企画部', '付けた名前が優先');
});

test('スマホの名前: 安全でない名前・長すぎる名前・: @ を含む名前・同名の階は第N', () => {
  const { reg } = mk({ strict: true, isSafeFolderLabel: (l) => !/danger/.test(l), phoneFolderNames: () => true });
  const id = (n) => reg.resolveFloor({ cwd: mkProj(n) }).floor.info.id;
  assert.equal(reg.phoneNameOf(id('danger-x')), '第1開発部');
  assert.equal(reg.phoneNameOf(id('a'.repeat(17))), '第2開発部');
  assert.equal(reg.phoneNameOf(id('mail@home')), '第3開発部');
  assert.equal(reg.phoneNameOf(id('ok-name')), 'ok-name');
  const dup = (p) => { const d = path.join(tmp, 'work', p, 'same'); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
  const a = reg.resolveFloor({ cwd: dup('p1') }).floor.info.id;
  const b = reg.resolveFloor({ cwd: dup('p2') }).floor.info.id;
  assert.match(reg.phoneNameOf(a), /^第\d+開発部$/);
  assert.match(reg.phoneNameOf(b), /^第\d+開発部$/);
});

test('スマホの名前: ホームそのもの・パス区切りを含む名前は出さない', () => {
  const home = path.join(tmp, 'fakehome');
  fs.mkdirSync(path.join(home, '.git'), { recursive: true });
  const { reg } = mk({ strict: true, isSafeFolderLabel: () => true, phoneFolderNames: () => true, homeDir: home });
  const r = reg.resolveFloor({ cwd: path.join(tmp, 'work', 'ok2') });
  assert.ok(r.floor);
  const id = r.floor.info.id;
  // 場所を直に差し替えて、ホームの名前が出ないことを確かめる
  reg.floors.get(id).info.root = home;
  assert.match(reg.phoneNameOf(id), /^第\d+開発部$/);
  reg.floors.get(id).info.root = path.join(tmp, 'a~b');
  assert.match(reg.phoneNameOf(id), /^第\d+開発部$/);
});

// ---- フロアの場所の保存と再起動後の復元(案C) ----
test('再起動後: 保存した場所のフロアが、イベントが来る前から空席の階として出る。番号・付けた名前も戻る', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  const roots = ['r1', 'r2', 'r3', 'r4'].map(mkProj);
  const first = mk({ strict: true, dataDir: data });
  first.reg.init({ restore: true });
  const ids = roots.map((r) => first.reg.resolveFloor({ cwd: r }).floor.info.id);
  assert.equal(first.reg.visible().length, 4);
  first.reg.setFloorName(ids[2], '三階');
  const nos = ids.map((id) => first.reg.nameOf(id));
  // 再起動
  const second = mk({ strict: true, dataDir: data });
  second.reg.init({ restore: true });
  assert.equal(second.reg.visible().length, 4, '4階とも出る');
  assert.deepEqual([...second.reg.floors.keys()].sort(), [...ids].sort());
  assert.deepEqual(ids.map((id) => second.reg.nameOf(id)), nos);
  assert.ok(second.reg.visible().every((f) => f.info.root && f.info.roster), '名簿(空席)つきで出る');
  // 同じ場所のイベントは、同じ階に入る(二重に作らない)
  assert.equal(second.reg.resolveFloor({ cwd: roots[0] }).floor.info.id, ids[0]);
  assert.equal(second.reg.floors.size, 4);
});

test('再起動後: restore しない(既定)起動・場所が消えたフロア・ホームは出さない', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  const a = mkProj('keep-a');
  const b = mkProj('gone-b');
  const first = mk({ strict: true, dataDir: data });
  first.reg.resolveFloor({ cwd: a });
  first.reg.resolveFloor({ cwd: b });
  fs.rmSync(b, { recursive: true, force: true });
  const plain = mk({ strict: true, dataDir: data });
  plain.reg.init();
  assert.equal(plain.reg.visible().length, 0, '既定では戻さない(デモ・テスト)');
  const second = mk({ strict: true, dataDir: data });
  second.reg.init({ restore: true });
  assert.equal(second.reg.visible().length, 1, '消えた場所は戻さない');
  const home = mk({ strict: true, dataDir: data, homeDir: a });
  home.reg.init({ restore: true });
  assert.equal(home.reg.visible().length, 0, 'ホームそのものは戻さない');
});

test('再起動後: 登録済みの階(demo の根)と同じ場所なら、その階を出す(demo は動くまで隠れていた)', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  const root = mkProj('demo-root');
  const mkWith = () => {
    const registry = new Map([['demo', { id: 'demo', name: 'demo', color: '', root, roster: base }]]);
    const reg = createFloorRegistry({ registry, allowedRoot, baseRoster: base, makeFloor: (info) => ({ info }), strict: true, dataDir: data });
    return reg;
  };
  const r1 = mkWith();
  r1.init({ restore: true });
  assert.equal(r1.visible().length, 0);
  assert.equal(r1.resolveFloor({ cwd: root }).floor.info.id, 'demo');
  assert.equal(r1.visible().length, 1);
  const r2 = mkWith();
  r2.init({ restore: true });
  assert.equal(r2.visible().length, 1, '再起動後も demo の階が出る');
  assert.equal(r2.floors.size, 1);
});

test('設定の保存: 色・名前を変えても場所(root)を消さない', () => {
  const data = fs.mkdtempSync(path.join(tmp, 'data-'));
  const a = mkProj('keep-root');
  const first = mk({ strict: true, dataDir: data });
  const id = first.reg.resolveFloor({ cwd: a }).floor.info.id;
  first.reg.setFloorColor(id, 'sky');
  first.reg.setFloorName(id, '名前');
  first.reg.clearFloorName(id);
  const second = mk({ strict: true, dataDir: data });
  second.reg.init({ restore: true });
  assert.equal(second.reg.visible().length, 1);
});

test('ホームを根にした保存済みの階は、配下の別プロジェクトを吸わない(先でも後でも・再起動後も)。ホーム階は番号と名前を保つ', () => {
  const home = fs.mkdtempSync(path.join(tmp, 'home-'));
  const mkIn = (n) => { const d = path.join(home, 'work', n); fs.mkdirSync(path.join(d, '.git'), { recursive: true }); return d; };
  const others = ['p-a', 'p-b', 'p-c', 'p-d'].map(mkIn);
  const prepare = () => {
    // 古い版が作ったホーム階(番号3・名前あり)の保存ファイルを用意する
    const data = fs.mkdtempSync(path.join(tmp, 'data-'));
    const old = mk({ strict: true, dataDir: data, homeDir: path.join(tmp, 'elsewhere') });
    old.reg.resolveFloor({ cwd: mkProj('old-1') });
    old.reg.resolveFloor({ cwd: mkProj('old-2') });
    const h = old.reg.resolveFloor({ cwd: home }).floor.info.id;
    old.reg.setFloorName(h, '古いホーム階');
    return { data, h };
  };
  const records = (data) => fs.readdirSync(path.join(data, 'floors')).map((n) => JSON.parse(fs.readFileSync(path.join(data, 'floors', n), 'utf8')));
  const check = (r, data, hId) => {
    const ids = others.map((o) => r.reg.resolveFloor({ cwd: o }).floor.info.id);
    assert.equal(new Set(ids).size, 4, '4プロジェクトが別々の階');
    assert.ok(!ids.includes(hId), 'ホーム階には合流しない');
    assert.equal(r.reg.resolveFloor({ cwd: home }).floor.info.id, hId, 'cwd がホームそのものならホーム階');
    assert.equal(r.reg.customNameOf(hId), '古いホーム階');
    const hr = records(data).find((x) => x.root === home);
    assert.equal(hr.no, 3); assert.equal(hr.name, '古いホーム階');
    assert.equal(new Set(records(data).map((x) => x.no)).size, records(data).length, '番号は重複しない');
  };
  // ホーム階を先に流す
  { const { data, h } = prepare(); const r = mk({ strict: true, dataDir: data, homeDir: home });
    assert.equal(r.reg.resolveFloor({ cwd: home }).floor.info.id, h); check(r, data, h); }
  // ホーム階を後に流す
  { const { data, h } = prepare(); const r = mk({ strict: true, dataDir: data, homeDir: home }); check(r, data, h); }
  // 再起動後(restore): ホーム階は戻さず、別の階は出る
  { const { data, h } = prepare(); const r1 = mk({ strict: true, dataDir: data, homeDir: home }); r1.reg.resolveFloor({ cwd: home }); check(r1, data, h);
    const r2 = mk({ strict: true, dataDir: data, homeDir: home }); r2.reg.init({ restore: true });
    assert.equal(r2.reg.visible().length, 6, 'old 2 + 4 プロジェクトが出る(ホームの階は戻さない)');
    check(r2, data, h); }
  // ホーム階が空(イベントなし)でも他の階は出る
  { const { data } = prepare(); const r = mk({ strict: true, dataDir: data, homeDir: home });
    const ids = others.map((o) => r.reg.resolveFloor({ cwd: o }).floor.info.id);
    assert.equal(new Set(ids).size, 4); }
});
