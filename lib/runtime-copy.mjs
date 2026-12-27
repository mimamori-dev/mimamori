// npx mimamori hooks --user のとき、npx の一時置き場(消える・版が変わる)ではなく、利用者の設定フォルダに本体の写しを置き、hook はそこを指す。
// 写すのは package.json の "files" に載っているものと package.json だけ(それ以外・シンボリックリンクはたどらない)。写し先は <設定フォルダ>/runtime/<版> の中だけ。
import fs from 'node:fs';
import path from 'node:path';
import { configDir, RUNTIME_MARKER } from './install-info.mjs';

const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,40}$/;

export function readPackage(pkgRoot) {
  return JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));
}

export function runtimeRoot(env = process.env, platform = process.platform, home) {
  return path.join(configDir(env, platform, home), 'runtime');
}

export function runtimeDir(version, env = process.env, platform = process.platform, home) {
  if (!VERSION_RE.test(String(version))) throw new Error(`版の表記が不正です: ${String(version).slice(0, 40)}`);
  return path.join(runtimeRoot(env, platform, home), String(version));
}

// files の1行が安全か(絶対パス・.. ・ドライブ指定は拒否)
const safeRel = (rel) => rel && !path.isAbsolute(rel) && !/^[a-zA-Z]:/.test(rel) && !rel.split('/').includes('..') && !rel.includes('\0');

// 写す相対パスの一覧(ファイルだけ。シンボリックリンク・除外指定のものは入れない)
export function listRuntimeFiles(pkgRoot) {
  const pkg = readPackage(pkgRoot);
  const files = Array.isArray(pkg.files) ? pkg.files.filter((f) => typeof f === 'string') : [];
  const includes = files.filter((f) => !f.startsWith('!')).map((f) => f.replace(/\\/g, '/'));
  const excludes = new Set(files.filter((f) => f.startsWith('!')).map((f) => f.slice(1).replace(/\\/g, '/')));
  const out = new Set(['package.json']);
  const walk = (rel) => {
    if (!safeRel(rel) || excludes.has(rel)) return;
    const abs = path.join(pkgRoot, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) walk(`${rel}/${n}`); return; }
    if (st.isFile()) out.add(rel);
  };
  for (const f of includes) walk(f.replace(/\/+$/, ''));
  return [...out].sort();
}

// サーバーが実行時に使う依存(office-server.mjs が require する・public が /vendor/ から配る)の、必要なファイルだけ。
// 全部写すと数十MBになるので、実際に使うものに絞る。dependencies に増えたものがここに無ければ、黙って壊れないよう断る
export const DEP_FILES = {
  three: ['package.json', 'build/three.cjs', 'build/three.core.js', 'build/three.module.js', 'examples/jsm/controls/OrbitControls.js', 'examples/jsm/renderers/CSS2DRenderer.js'],
  'qrcode-generator': ['package.json', 'dist/qrcode.js', 'dist/qrcode.mjs'],
};
export const DEPS_MAX_BYTES = 6 * 1024 * 1024;

// 依存 name の置き場所を、node の解決と同じ順(本体の隣の node_modules・上の階層の node_modules)で探す。npx の置き場でも npm -g でも兄弟に並ぶ
function findDepDir(pkgRoot, name) {
  let dir = path.resolve(pkgRoot);
  for (;;) {
    const cands = [path.join(dir, 'node_modules', name)];
    if (path.basename(dir) === 'node_modules') cands.push(path.join(dir, name));
    for (const c of cands) { try { if (fs.statSync(path.join(c, 'package.json')).isFile()) return c; } catch { /* 次へ */ } }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// 写す依存ファイルの一覧 [{ rel(写し先の相対・/ 区切り), from }]。見つからない・読めない・リンク・大きすぎるときは例外(何も書く前に呼ぶ)
export function listRuntimeDeps(pkgRoot) {
  const deps = Object.keys(readPackage(pkgRoot).dependencies ?? {});
  const out = [];
  let total = 0;
  for (const name of deps) {
    const want = DEP_FILES[name];
    if (!want || !safeRel(name) || name.includes('\\')) throw new Error(`依存 ${name} の写し方が決まっていません`);
    const dir = findDepDir(pkgRoot, name);
    if (!dir) throw new Error(`依存 ${name} が本体の隣に見つかりません`);
    for (const f of want) {
      if (!safeRel(f)) throw new Error(`依存のファイル指定が不正です: ${f}`);
      const from = path.join(dir, ...f.split('/'));
      let st;
      try { st = fs.lstatSync(from); } catch { throw new Error(`依存 ${name} の ${f} を読めません`); }
      if (!st.isFile()) throw new Error(`依存 ${name} の ${f} が通常のファイルではありません`);
      total += st.size;
      if (total > DEPS_MAX_BYTES) throw new Error('依存の写しが上限(6MB)を超えます');
      out.push({ rel: `node_modules/${name}/${f}`, from });
    }
  }
  return out;
}

// 写す。写し先は runtimeRoot の下だけ(それ以外を指すと断る)。既存の同じ版は上書き更新、旧版のフォルダは触らない
// 依存が揃わないときは、何も書かずに例外(中途半端な写しを残さない)
export function copyRuntime(pkgRoot, dest, { env = process.env, platform = process.platform, home } = {}) {
  const base = path.resolve(runtimeRoot(env, platform, home));
  const d = path.resolve(dest);
  if (path.dirname(d) !== base) throw new Error('写し先が設定フォルダの runtime の外です');
  const files = listRuntimeFiles(pkgRoot);
  const deps = listRuntimeDeps(pkgRoot);
  for (const rel of files) {
    const to = path.join(d, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(pkgRoot, ...rel.split('/')), to);
  }
  for (const { rel, from } of deps) {
    const to = path.join(d, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  fs.writeFileSync(path.join(d, RUNTIME_MARKER), 'mimamori runtime copy\n');
  return [...files, ...deps.map((x) => x.rel)];
}
