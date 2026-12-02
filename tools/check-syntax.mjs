#!/usr/bin/env node
// 全 .mjs/.js に node --check をかける(型チェック・lintの代わりの最低限の文法検査)。
import { readdirSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = new Set(['node_modules', '.git']);

function walk(dir, out) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(ent.name)) continue;
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (/\.(mjs|js)$/.test(ent.name)) out.push(p);
  }
  return out;
}

const files = walk(root, []);
let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error(`NG ${relative(root, f)}\n${r.stderr}`);
  }
}
console.log(`check-syntax: ${files.length - failed}/${files.length} OK`);
process.exit(failed ? 1 : 0);
