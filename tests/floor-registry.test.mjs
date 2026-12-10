import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  const texts = files.map((x) => fs.readFileSync(path.join(dataDir, 'floors', x), 'utf8')).join('');
  assert.ok(!texts.includes('fa') || !/work/.test(texts), '保存ファイルにパスを入れない');
  assert.ok(!/[A-Za-z]:[\\/]/.test(texts));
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
