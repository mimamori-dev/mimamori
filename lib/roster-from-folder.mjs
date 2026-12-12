import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyTheme, COMPANY_THEME_IDS } from './themes.mjs';
import { normPath } from './platform.mjs';

// 選んだフォルダの .claude/agents/*.md(Claude Code のサブエージェント定義)から、画面に出す社員の名簿を作る。
// 読むのは各 .md の先頭の name と description だけ。本文は読まない・外へ送らない。
// 3D の席は固定(部署ごとの専用席 + 開発部3席 + 調査部2席)なので、席のある種類はそのまま使い、
// 知らない種類は開発部→調査部の空き席に入れる。入りきらない分は座らせない。

const AGENTS_DIR = path.join('.claude', 'agents');
const MAX_FILES = 60;
const MAX_BYTES = 64 * 1024;
const DEV_MAX = 3;
const RESEARCH_MAX = 2;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const PALETTE = ['#f4a58f', '#7fd0d6', '#9ad9c9', '#f7b79f', '#ee9a86', '#8fc7e8', '#b6a4e6', '#9bd8a8'];
const BUILTIN = new Set(['general-purpose', 'researcher']); // どのフォルダでも使える組み込みの種類は、定義ファイルが無くても席を残す

const seatIdOf = (m) => m.seat ?? m.type;
const deptKind = (d) => (/^(dev|開発)/.test(String(d ?? '')) ? 'dev' : /^(research|調査)/.test(String(d ?? '')) ? 'research' : null);

// 先頭の --- ... --- の「key: 値」だけを読む(YAML の全機能は扱わない)
export function parseFrontmatter(text) {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const out = {};
  if (!m) return out;
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv && !(kv[1] in out)) out[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

// 画面に出す役割名: description の最初の句(「実装担当。…」の「実装担当」)。名札で切れないよう ROLE_MAX 字までにし、超えたら省略記号
export const ROLE_MAX = 10;
export const labelOf = (desc, fallback) => {
  const first = String(desc ?? '').split(/[。.\n、,:：]/)[0].trim();
  const chars = [...(first || fallback)];
  return chars.length <= ROLE_MAX ? chars.join('') : `${chars.slice(0, ROLE_MAX - 1).join('')}…`;
};

// ユーザー全体の担当定義の置き場(~/.claude/agents)。Claude Code の仕様の場所
export const userAgentsDirOf = (home = os.homedir()) => path.join(home, '.claude', 'agents');

// root のプロジェクトの担当定義。userAgentsDir を渡すと、ユーザー全体の担当定義(name・description だけ)も後ろに足す(同じ名前はプロジェクトのものが先)
export function readAgentDefs(root, { userAgentsDir = null } = {}) {
  const defs = readDefsFrom(path.join(root, AGENTS_DIR));
  if (!userAgentsDir || path.resolve(userAgentsDir) === path.resolve(root, AGENTS_DIR)) return defs;
  const seen = new Set(defs.map((d) => d.name));
  return [...defs, ...readDefsFrom(userAgentsDir).filter((d) => !seen.has(d.name))];
}

function readDefsFrom(dir) {
  let files;
  try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md')).map((d) => d.name).sort().slice(0, MAX_FILES); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const file = path.join(dir, f);
      if (fs.statSync(file).size > MAX_BYTES) continue;
      const fm = parseFrontmatter(fs.readFileSync(file, 'utf8'));
      const name = fm.name || f.replace(/\.md$/i, '');
      if (!NAME_RE.test(name)) continue;
      out.push({ name, description: fm.description ?? '' });
    } catch { /* 読めない1件は飛ばす */ }
  }
  return out;
}

// ---- 社員の名前: フォルダごとに自動で決める(同じフォルダなら、いつも同じ名前)----
export const NAME_POOL = ['ハルト', 'ユイ', 'レン', 'アオイ', 'ソウタ', 'ミオ', 'ダイチ', 'ナナ', 'コウ', 'リク', 'サクラ', 'ケイ', 'アカリ', 'シン', 'ヒナ', 'トウマ', 'カエデ', 'ユウト', 'ミサキ', 'ジュン', 'ハル', 'イブキ', 'ナギ', 'リョウ', 'マヒロ', 'カイ', 'ココロ', 'テツ', 'ノア', 'ヒカル', 'セナ', 'ガク'];
export const BUCHO_POOL = ['ゲンジ', 'ヤマト', 'カズマ', 'タケシ', 'シンゴ', 'ムネオ', 'サダオ', 'ケンイチ', 'リュウジ', 'ハジメ', 'トラオ', 'マサト'];
const hash = (str) => { let h = 2166136261; for (const ch of str) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; };
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const norm = (p) => normPath(p);
export const sameFolder = (a, b) => !!a && !!b && norm(path.resolve(a)) === norm(path.resolve(b));

// ---- オフィスの雰囲気(テーマ): フォルダごとに自動で決める。元から設定された既定のフォルダは 'default'(従来の雰囲気)----
export const THEME_IDS = ['wood', 'night', 'sea', 'washitsu', 'forest', 'sunset'];
export const themeOf = (root) => THEME_IDS[hash(norm(path.resolve(root)) + '|theme') % THEME_IDS.length];

// 部長以外に、重ならない名前(〜くん/〜さん)を割り当てる。部長は「〜部長」
export function nameMembers(members, root) {
  const rand = rng(hash(norm(path.resolve(root))));
  const pool = [...NAME_POOL];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const bucho = BUCHO_POOL[Math.floor(rand() * BUCHO_POOL.length)];
  let k = 0;
  return members.map((m) => {
    if (m.type === 'bucho') return { ...m, nickname: `${bucho}部長` };
    const n = pool[k % pool.length];
    const suffix = rand() < 0.5 ? 'くん' : 'さん';
    k++;
    return { ...m, nickname: `${n}${k > pool.length ? k : ''}${suffix}` };
  });
}

// base: そのプロジェクトの元の名簿。keepNames: 元の名前のまま使う(元から設定された既定のフォルダ)。戻り値は同じ形の名簿({ company, members })
// 見立て(会社テーマ)の決め方: 引数 > OFFICE_THEME 環境変数 > 名簿設定(roster.json の theme) > 既定 'it'。
// 元から設定された既定のフォルダ(keepNames)は、明示の指定が無い限り元の名前のまま
export function companyThemeOf(base, { keepNames = false, theme } = {}) {
  for (const c of [theme, process.env.OFFICE_THEME, base?.theme]) if (COMPANY_THEME_IDS.includes(c)) return c;
  return keepNames ? null : 'it';
}

export function rosterFromFolder(root, base, { keepNames = false, theme, userAgentsDir = null } = {}) {
  const baseMembers = Array.isArray(base?.members) ? base.members : [];
  const byType = new Map(baseMembers.map((m) => [m.type, m]));
  const defs = readAgentDefs(root, { userAgentsDir });
  const used = new Set();
  const usedSeats = new Set(); // 別の部署の席へ座らせた担当の席 id
  const members = [];
  const count = { dev: 0, research: 0 };
  const add = (m) => { members.push(m); const k = deptKind(m.dept); if (k) count[k]++; used.add(m.type); };

  const bucho = byType.get('bucho') ?? { type: 'bucho', nickname: '部長', name: '部長', dept: '会議テーブル', color: '#f2c879' };
  add({ ...bucho });
  // 1) 席のある(元の名簿にある)種類と、組み込みの種類
  for (const d of defs) if (byType.has(d.name) && !used.has(d.name) && d.name !== 'bucho') add({ ...byType.get(d.name) });
  for (const t of BUILTIN) if (byType.has(t) && !used.has(t)) add({ ...byType.get(t) });
  // 2) 知らない種類は、開発部→調査部の空き席へ
  let i = 0;
  for (const d of defs) {
    if (used.has(d.name) || d.name === 'bucho') continue;
    const label = labelOf(d.description, d.name);
    const dept = count.dev < DEV_MAX ? 'dev' : count.research < RESEARCH_MAX ? 'research' : null;
    if (dept) { add({ type: d.name, nickname: label, name: label, dept, color: PALETTE[i++ % PALETTE.length] }); continue; }
    // 開発部・調査部が埋まったら、このフォルダで使われていない別の部署の席(元の名簿の席)へ。席の id(seat)は元のまま、担当の種類(type)だけ差し替える
    const free = baseMembers.find((m) => m.type !== 'bucho' && !deptKind(m.dept) && !used.has(m.type) && !usedSeats.has(seatIdOf(m)));
    if (!free) break; // 席が無い
    usedSeats.add(seatIdOf(free));
    members.push({ ...free, seat: seatIdOf(free), type: d.name, nickname: label, name: label });
    used.add(d.name);
  }
  const named = { company: path.basename(root) || root, theme: keepNames ? 'default' : themeOf(root), members: keepNames ? members : nameMembers(members, root) };
  // エージェント定義の name を愛称に使わない(漏えい低減)ため、通常は会社テーマの架空名に置き換える。theme は画面の雰囲気(別物)のまま
  const ct = companyThemeOf(base, { keepNames, theme });
  return ct ? { ...applyTheme(named, ct, { seed: path.resolve(root) }), theme: named.theme, companyTheme: ct } : named;
}
