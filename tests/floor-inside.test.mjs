import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFloorRegistry } from '../lib/floor-registry.mjs';
import { claudeDirName } from '../lib/projects.mjs';

// 起動したフォルダの中の作業用フォルダ(別リポジトリの worktree など)からの合図を、起動したフォルダのフロアに入れる判定
const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'floor-inside-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const base = { company: '基準', members: [{ type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル' }] };
const allowedRoot = path.join(tmp, 'claude-projects');
const mk = () => createFloorRegistry({ registry: new Map(), allowedRoot, baseRoster: base, strict: true, makeFloor: (info) => ({ info }) });
const mkdir = (...p) => { const d = path.join(tmp, 'work', ...p); fs.mkdirSync(d, { recursive: true }); return d; };
const tpath = (root) => path.join(allowedRoot, claudeDirName(root), 's.jsonl');

// 起動したフォルダ(.claude があるプロジェクト)と、その中の別リポジトリの worktree
const proj = mkdir('proj');
fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
const inner = mkdir('proj', 'repo-a');
fs.mkdirSync(path.join(inner, '.git'), { recursive: true });
const wt = mkdir('proj', 'repo-a', '.claude', 'worktrees', 'task1');
fs.writeFileSync(path.join(wt, '.git'), 'gitdir: x');
const plain = mkdir('proj', 'docs', 'deep');
const proj2 = mkdir('proj2');
fs.mkdirSync(path.join(proj2, '.git'), { recursive: true });
const outside = mkdir('outside-target');
fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
const sibling = mkdir('proj-sibling');
fs.mkdirSync(path.join(sibling, '.git'), { recursive: true });

test('フロアが1つも無い状態から、中(別リポジトリの worktree を含む)からの合図は起動したフォルダのフロアに入る', () => {
  const ref = mk().resolveFloor({ cwd: proj, transcriptPath: tpath(proj) }).floor;
  for (const cwd of [inner, wt, plain]) {
    const reg = mk();
    const r = reg.resolveFloor({ cwd, transcriptPath: tpath(proj) });
    assert.ok(r.floor, `${path.relative(tmp, cwd)} は受け付ける`);
    assert.equal(r.floor.info.root, proj);
    assert.equal(r.floor.info.id, ref.info.id);
    assert.equal(reg.floors.size, 1);
  }
});

test('中のリポジトリのフロアが登録済みでも、起動したフォルダ(transcript 側)のフロアに入る。登録の順番で結果は変わらない', () => {
  const reg = mk();
  // 1. 中のリポジトリで直接起動したセッション(transcript も中)は、中のフロア
  const innerFloor = reg.resolveFloor({ cwd: inner, transcriptPath: tpath(inner) }).floor;
  assert.equal(innerFloor.info.root, inner);
  // 2. 起動したフォルダ側の transcript で、中の worktree から合図 → 起動したフォルダのフロア(中のフロアではない)
  const r2 = reg.resolveFloor({ cwd: wt, transcriptPath: tpath(proj) });
  assert.ok(r2.floor);
  assert.notEqual(r2.floor, innerFloor);
  assert.equal(r2.floor.info.root, proj);
  // 3. 起動したフォルダのフロアができたあとも同じ
  const r3 = reg.resolveFloor({ cwd: wt, transcriptPath: tpath(proj) });
  assert.equal(r3.floor, r2.floor);
  // 中で直接起動したセッションは今までどおり中のフロア
  assert.equal(reg.resolveFloor({ cwd: wt, transcriptPath: tpath(inner) }).floor, innerFloor);
  assert.equal(reg.resolveFloor({ cwd: inner, transcriptPath: tpath(inner) }).floor, innerFloor);
  assert.equal(reg.floors.size, 2);
});

test('起動したフォルダを先に見ていなくても、中からの合図で起動したフォルダのフロアができる', () => {
  const reg = mk();
  const r = reg.resolveFloor({ cwd: wt, transcriptPath: tpath(proj) });
  assert.ok(r.floor);
  assert.equal(r.floor.info.root, proj);
  assert.equal(reg.resolveFloor({ cwd: proj }).floor, r.floor);
});

test('名前が前方一致するだけの隣のフォルダ・兄弟・別のプロジェクトの transcript は今までどおり 409', () => {
  const reg = mk();
  assert.equal(reg.resolveFloor({ cwd: proj2, transcriptPath: tpath(proj) }).status, 409, '隣(proj2)');
  assert.equal(reg.resolveFloor({ cwd: inner, transcriptPath: tpath(proj2) }).status, 409, '別のプロジェクトの transcript');
  assert.equal(reg.resolveFloor({ cwd: sibling, transcriptPath: tpath(proj) }).status, 409, '兄弟');
  assert.equal(reg.floors.size, 0);
});

// 注: cwd が起動したフォルダの親のとき、従来の判定(transcript のフォルダ名が cwd のルート名で始まる=サブフォルダ起動)が先に通す。この修正では変えていない

test('存在しないパスは捨てる(実体を解決できない)', () => {
  const reg = mk();
  assert.equal(reg.resolveFloor({ cwd: path.join(inner, 'no-such', 'dir'), transcriptPath: tpath(proj) }).status, 409);
  assert.equal(reg.floors.size, 0);
});

test('リンク経由で外を指すパスは捨てる(junction / symlink。作れない環境では、その旨を出して確かめない)', (t) => {
  const reg = mk();
  const link = path.join(inner, 'escape-link');
  try { fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) {
    t.diagnostic(`リンクを作れない環境のため、リンク経由の確認は行っていない(${e.code ?? e.message})`);
    return;
  }
  assert.equal(reg.resolveFloor({ cwd: link, transcriptPath: tpath(proj) }).status, 409);
  assert.equal(reg.resolveFloor({ cwd: path.join(link, 'sub'), transcriptPath: tpath(proj) }).status, 409);
  assert.equal(reg.floors.size, 0);
});

test('リンクを通っても実体が起動したフォルダの中なら受け付ける', (t) => {
  const reg = mk();
  const link = path.join(inner, 'inner-link');
  try { fs.symlinkSync(plain, link, process.platform === 'win32' ? 'junction' : 'dir'); } catch (e) {
    t.diagnostic(`リンクを作れない環境のため、リンク経由の確認は行っていない(${e.code ?? e.message})`);
    return;
  }
  assert.ok(reg.resolveFloor({ cwd: link, transcriptPath: tpath(proj) }).floor);
});

test('大文字小文字・区切り文字の違いは実体で比べる(Windows と macOS)', (t) => {
  if (process.platform !== 'win32' && process.platform !== 'darwin') { t.diagnostic('大文字小文字を区別する OS のため、この確認は行っていない'); return; }
  const reg = mk();
  const swapped = wt.replace(/[a-z]/g, (c) => c.toUpperCase());
  assert.ok(reg.resolveFloor({ cwd: swapped, transcriptPath: tpath(proj) }).floor);
  if (process.platform === 'win32') assert.ok(reg.resolveFloor({ cwd: wt.replace(/\\/g, '/'), transcriptPath: tpath(proj) }).floor);
});

test('hook の --project の宣言と食い違えば、中からの合図でも今までどおり 409', () => {
  const reg = mk();
  const other = reg.resolveFloor({ cwd: inner, transcriptPath: tpath(inner) }).floor; // 中のリポジトリのフロアが先に登録済み
  const f = reg.resolveFloor({ cwd: proj, transcriptPath: tpath(proj) }).floor;
  assert.notEqual(f, other);
  assert.equal(reg.resolveFloor({ project: other.info.id, cwd: wt, transcriptPath: tpath(proj) }).status, 409);
  assert.equal(reg.resolveFloor({ project: f.info.id, cwd: wt, transcriptPath: tpath(proj) }).floor, f);
  assert.equal(reg.resolveFloor({ project: other.info.id, cwd: wt, transcriptPath: tpath(inner) }).floor, other, '中で直接起動したセッションは中のフロア');
});
