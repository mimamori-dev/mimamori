#!/usr/bin/env node
// 収納した階(OFFICE_FLOOR_STOW_DAYS で隠したもの)を表に戻す。階のデータには触らず、「いま動いた」とみなす時刻の印だけを data に書く。
// 使い方: node tools/floor-unstow.mjs [--data-dir <保存先>]   (サーバーの再起動は不要。恒久的に収納をやめるなら環境変数を外す・0 にする)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STOW_RESET_FILE } from '../lib/floor-registry.mjs';

const here = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const i = process.argv.indexOf('--data-dir');
const dataDir = path.resolve((i > 0 ? process.argv[i + 1] : undefined) ?? process.env.OFFICE_DATA_DIR ?? path.join(here, 'data'));
try {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, STOW_RESET_FILE), JSON.stringify({ at: Date.now() }));
  console.log('収納した階を表に戻しました(数秒以内に画面へ出ます)。');
} catch (e) { console.error(`書き込めませんでした: ${e.message}`); process.exit(1); }
