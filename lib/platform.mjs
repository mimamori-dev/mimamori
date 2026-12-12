import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// OS ごとに変わる処理の分岐を1か所に置く(Windows / macOS / Linux)。

// パス比較用の正規化。Windows と macOS(既定の APFS は大文字小文字を区別しない)は小文字にそろえる
export const normPath = (p, platform = process.platform) => (platform === 'win32' || platform === 'darwin' ? p.toLowerCase() : p);

// URL を既定のブラウザで開くコマンド。shell を介さない引数配列。Linux は xdg-open が無ければ起動に失敗するだけ(黙って無効)
export function browserOpenSpec(url, platform = process.platform) {
  if (platform === 'win32') return { cmd: 'cmd', args: ['/c', 'start', '', url] };
  if (platform === 'darwin') return { cmd: 'open', args: [url] };
  return { cmd: 'xdg-open', args: [url] };
}

// ヘッドレスのスクリーンショット用に Chrome を探す(CI 用)。見つからなければ null。CHROME_BIN があればそれだけを見る
export function findChrome(env = process.env, platform = process.platform) {
  const isFile = (f) => { try { return !!f && fs.statSync(f).isFile(); } catch { return false; } };
  if (env.CHROME_BIN) return isFile(env.CHROME_BIN) ? env.CHROME_BIN : null;
  const c = [];
  if (platform === 'win32') {
    for (const b of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA]) if (b) c.push(path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  } else if (platform === 'darwin') c.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  const hit = c.find(isFile);
  if (hit) return hit;
  if (platform === 'win32') return null;
  for (const n of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('which', [n], { encoding: 'utf8' }); // shell を介さない
    const first = r.status === 0 ? r.stdout.trim().split(/\r?\n/)[0] : '';
    if (first) return first;
  }
  return null;
}

// フォルダを「自分だけ」が読める状態にする。Windows は 0600 が効かないので icacls で継承を切って自分だけに絞る。
// 成功したら true。失敗・対象外は false(呼び側は本文を短く切るなど別の守りに回る)。POSIX は mode で守るので true
export function restrictToOwner(dir, { platform = process.platform, run = spawnSync, user = null } = {}) {
  if (platform !== 'win32') return true;
  try {
    const name = user ?? process.env.USERNAME;
    if (!name) return false;
    const r = run('icacls', [dir, '/inheritance:r', '/grant:r', `${name}:(OI)(CI)F`], { encoding: 'utf8', windowsHide: true });
    return r.status === 0;
  } catch { return false; }
}
