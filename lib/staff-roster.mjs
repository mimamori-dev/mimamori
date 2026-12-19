import fs from 'node:fs';
import path from 'node:path';

// プロジェクトのフォルダの .mimamori/staff.json(社員の名簿)を読む。形は [{ name, role, note }]。
// 読めない・形が違う・無いときは null(従来の表示のまま)。決して例外を投げない。note は表示専用で、ログ・公開物へは写さない
const MAX_BYTES = 64 * 1024;
const MAX_STAFF = 40;
const clip = (v, n) => (typeof v === 'string' ? [...v.replace(/[\r\n\t]+/g, ' ').trim()].slice(0, n).join('') : '');

export function readStaff(root) {
  if (typeof root !== 'string' || !root) return null;
  try {
    const file = path.join(root, '.mimamori', 'staff.json');
    if (fs.statSync(file).size > MAX_BYTES) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(raw)) return null;
    const seen = new Set();
    const out = [];
    for (const x of raw) {
      const name = clip(x?.name, 40);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({ name, role: clip(x?.role, 20), note: clip(x?.note, 120) });
      if (out.length >= MAX_STAFF) break;
    }
    return out.length ? out : null;
  } catch { return null; }
}
