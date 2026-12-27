// npm 経由(node_modules 配下)で入ったときの、保存先・ポートの共有と、npx の一時置き場の判定。
// bin と hook で同じ答えにするため lib に置く(以前は bin だけが設定フォルダを知っていた)。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// 利用者のホーム配下の設定フォルダ(OS別)。MIMAMORI_HOME で上書きできる
export function configDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.MIMAMORI_HOME) return path.resolve(env.MIMAMORI_HOME);
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'mimamori');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'mimamori');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'mimamori');
}

const parts = (p) => String(p).split(/[\\/]+/);

// npm にインストールされたもの(git clone ではない)か。clone の人の保存先(data/)は変えないための判定
// runtime-copy.mjs が作る永続コピー(npx hooks 用)も、保存先・ポートは npm 経由と同じ扱いにする(目印のファイルで見分ける)
export const RUNTIME_MARKER = '.mimamori-runtime';
export const isInstalledPackage = (pkgDir) => parts(pkgDir).includes('node_modules') || fs.existsSync(path.join(String(pkgDir), RUNTIME_MARKER));

// npx の一時置き場(…/_npx/<ハッシュ>/node_modules/mimamori)か。ここを指す hook は版やキャッシュ掃除で切れる
export const isNpxCache = (pkgDir) => parts(pkgDir).includes('_npx');

const portFile = (env, platform, home) => path.join(configDir(env, platform, home), 'port');

// bin が実際に選んだポートを残す(hook が同じポートへ送るため)。書けなくても起動は止めない
export function writePort(port, env = process.env, platform = process.platform, home = os.homedir()) {
  try {
    const f = portFile(env, platform, home);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, String(port));
    return true;
  } catch { return false; }
}
export function clearPort(port, env = process.env, platform = process.platform, home = os.homedir()) {
  try {
    const f = portFile(env, platform, home);
    if (fs.readFileSync(f, 'utf8').trim() === String(port)) fs.unlinkSync(f); // 後から起動した別の bin の記録は消さない
  } catch { /* 無ければよい */ }
}

// hook の送り先。OFFICE_PORT が最優先。npm 経由のときだけ bin の記録を見て、無ければ 4317
export function resolvePort({ pkgDir, env = process.env, platform = process.platform, home = os.homedir() }) {
  if (env.OFFICE_PORT) return Number(env.OFFICE_PORT);
  if (isInstalledPackage(pkgDir)) {
    try {
      const n = Number(fs.readFileSync(portFile(env, platform, home), 'utf8').trim());
      if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
    } catch { /* 記録が無ければ既定 */ }
  }
  return 4317;
}

// hook が起こすサーバーの環境変数。npm 経由のときだけ、bin と同じ保存先にそろえる
// プロジェクトごとの変数(その hook を持つプロジェクトの根・拡張の場所・階の指定)は引き継がない(設計書 floor-design.md 6章)。
// 環境変数つきのプロジェクトの hook が起こしたサーバーがそれを持つと、別のプロジェクトの階が混ざる。サーバー自体の設定(遠隔・保存先・収納日数など)は通す
const PROJECT_VARS = new Set(['OFFICE_PROJECT_ROOT', 'OFFICE_EXT_DIR', 'OFFICE_FLOOR', 'OFFICE_PROJECT', 'CLAUDE_PROJECT_DIR', 'MIMAMORI_ROOT']);
// 渡すのは許可リストだけ(API キーなど無関係な秘密を、自動起動のサーバーへ引き継がない)。OFFICE_* と、OS・Node・保存先の解決に要る変数
const PASS_VARS = new Set(['PATH', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'SYSTEMDRIVE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'OS', 'NUMBER_OF_PROCESSORS', 'ONEDRIVE', 'ONEDRIVECOMMERCIAL', 'ONEDRIVECONSUMER', 'MIMAMORI_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'LANG', 'LANGUAGE', 'TZ', 'SHELL', 'USER', 'LOGNAME', 'DISPLAY', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS']);
const passes = (k) => k.startsWith('OFFICE_') || k.startsWith('LC_') || PASS_VARS.has(k.toUpperCase());
export function serverEnv({ pkgDir, port, env = process.env, platform = process.platform, home = os.homedir() }) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string' && !PROJECT_VARS.has(k) && passes(k)) out[k] = v;
  out.OFFICE_PORT = String(port);
  if (isInstalledPackage(pkgDir)) {
    const root = configDir(env, platform, home);
    out.OFFICE_DATA_DIR ||= path.join(root, 'data');
    out.OFFICE_PROJECTS_DIR ||= path.join(root, 'projects');
  }
  return out;
}
