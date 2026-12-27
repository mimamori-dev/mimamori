// 「このファイルが直接実行されたか」の判定。Node は import.meta.url を実体のパスに解決するが、
// process.argv[1] は指定されたまま(macOS の /var → /private/var など、シンボリックリンク経由だと食い違う)。
// 単純比較だと何も起動せず終了コード0で終わるので、両方を realpath にそろえて比べる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

export function isMain(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return real(argv1) === real(fileURLToPath(metaUrl));
}
