// office-hook.mjs を呼ぶ hook を .claude/settings.json に足す・取り除く。
// 使い方: npx mimamori hooks --user(npm i -g は不要)/ mimamori hooks / node tools/install-hooks.mjs [--project <dir> | --user] [--dry-run] [--yes] [--uninstall]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { redactPaths } from '../lib/redact.mjs'; // 画面録画・スクリーンショットにユーザー名入りのパスを出さない
import { isNpxCache } from '../lib/install-info.mjs'; // npx の一時置き場を指す hook は切れるので、永続の写しを指させる
import { runtimeRoot, runtimeDir, listRuntimeFiles, listRuntimeDeps, copyRuntime, readPackage } from '../lib/runtime-copy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const HOOK_SCRIPT = path.resolve(here, '..', 'office-hook.mjs');
const rel = { hook: 'office-hook.mjs', gate: 'office-approval-gate.mjs', status: 'tools/statusline-quota.mjs' };

// 元の運用設定に合わせる。SessionStart だけは同期(起動時の接続確認)、他は async
export const EVENTS = [
  { event: 'SessionStart', async: false },
  { event: 'UserPromptSubmit', async: true },
  { event: 'PreToolUse', async: true, matcher: '*' },
  { event: 'SubagentStart', async: true },
  { event: 'SubagentStop', async: true },
  { event: 'Stop', async: true },
  { event: 'Notification', async: true },
  // 結果の入力は Bash と Write/Edit だけ(ほかの道具では hook を呼ばない)
  { event: 'PostToolUse', async: true, matcher: 'Bash|Write|Edit' },
  { event: 'SessionEnd', async: true },
];
// 承認ゲート(同期)。Bash・PowerShell の前だけ。入れると Bash の実行のたびに待ちが出るので、既定では登録しない(--with-approval-gate のときだけ)。スイッチ(approval-config.json の enabled)は別で、既定オフ
export const GATE_SPEC = { event: 'PreToolUse', async: false, matcher: 'Bash|PowerShell', timeout: 10 };

// 絶対パスをダブルクォートで囲む。Windows でもシェルで崩れないよう / 区切りにする(node は / を受け付ける)
export function hookCommand(script = HOOK_SCRIPT) {
  const p = script.replace(/\\/g, '/');
  if (/["`$]/.test(p)) throw new Error(`パスに使えない文字(ダブルクォート・バッククォート・$)が含まれています: ${p}`);
  return `node "${p}"`;
}

const entryFor = (spec, command) => {
  const hook = { type: 'command', command, timeout: spec.timeout ?? 5 };
  if (spec.async) hook.async = true;
  const e = { hooks: [hook] };
  if (spec.matcher) e.matcher = spec.matcher;
  return e;
};
const hasCommand = (entry, command) => Array.isArray(entry?.hooks) && entry.hooks.some((h) => h?.command === command);

// 自分の command か(今回のもの・永続の写し <runtime>/<版>/ 配下の旧版)。他人の hook・別の場所の hook は含めない
export function makeOwn({ commands = [], runtimeDirPath = null } = {}) {
  const root = runtimeDirPath ? runtimeDirPath.replace(/\\/g, '/').replace(/\/+$/, '') : null;
  const names = Object.values(rel);
  return (c) => {
    if (typeof c !== 'string') return false;
    if (commands.includes(c)) return true;
    const m = /^node "([^"]+)"$/.exec(c);
    if (!m) return false;
    // 旧形式: npm i -g で入れた本体(…/node_modules/mimamori/<自分のファイル>)を指す hook。npx で入れ直すと二重になるので自分のものとして差し替える
    const legacy = m[1].replace(/\\/g, '/').toLowerCase();
    const li = legacy.lastIndexOf('/node_modules/mimamori/');
    if (li >= 0 && names.some((n) => legacy.slice(li + '/node_modules/mimamori/'.length) === n.toLowerCase())) return true;
    if (!root) return false;
    const p = m[1];
    if (!p.startsWith(`${root}/`)) return false;
    const rest = p.slice(root.length + 1).split('/').slice(1).join('/'); // <版>/ を除く
    return names.includes(rest);
  };
}

// 自分の旧い command(版違いの写し)を取り除いた配列を返す
const dropStale = (arr, isOwn, keep, staleEvents, event) => {
  const out = [];
  for (const e of arr) {
    if (!Array.isArray(e?.hooks) || !e.hooks.some((h) => isOwn(h?.command) && !keep.includes(h?.command))) { out.push(e); continue; }
    staleEvents.add(event);
    const rest = e.hooks.filter((h) => !(isOwn(h?.command) && !keep.includes(h?.command)));
    if (rest.length) out.push({ ...e, hooks: rest });
  }
  return out;
};

// settings を壊さずに追加した新しいオブジェクトと、追加した event の一覧を返す
// opts: { gateCommand(承認ゲートも入れる)・isOwn(旧版の自分の command を差し替える)・statusCommand(statusLine を入れる) }
export function addHooks(settings, command, opts = {}) {
  const next = structuredClone(settings ?? {});
  const added = [];
  const notes = [];
  const keep = [command, opts.gateCommand].filter(Boolean);
  const isOwn = opts.isOwn ?? (() => false);
  const stale = new Set();
  if (next.hooks !== undefined && (typeof next.hooks !== 'object' || next.hooks === null || Array.isArray(next.hooks))) throw new Error('settings.json の hooks がオブジェクトではありません');
  next.hooks ??= {};
  for (const [ev, list] of Object.entries(next.hooks)) if (list !== undefined && !Array.isArray(list)) throw new Error(`hooks.${ev} が配列ではありません`);
  const specs = [...EVENTS.map((s) => ({ ...s, cmd: command })), ...(opts.gateCommand ? [{ ...GATE_SPEC, cmd: opts.gateCommand, gate: true }] : [])];
  for (const spec of specs) {
    const raw = next.hooks[spec.event];
    const arr = raw ? dropStale(raw, isOwn, keep, stale, spec.event) : [];
    if (arr.some((e) => hasCommand(e, spec.cmd))) { if (raw) next.hooks[spec.event] = arr; continue; }
    arr.push(entryFor(spec, spec.cmd));
    next.hooks[spec.event] = arr;
    added.push(spec.gate ? `${spec.event}(承認ゲート)` : spec.event);
  }
  for (const [ev, list] of Object.entries(next.hooks)) if (!list.length) delete next.hooks[ev];
  // 旧い自分の項目(承認ゲートなど)を外しただけのときも、変更ありとして知らせる(でないと「導入済み」で書かれない)
  if (stale.size && !added.length) for (const ev of stale) added.push(`${ev}(旧い項目の整理)`);
  if (opts.statusCommand) {
    const cur = next.statusLine;
    if (cur === undefined || cur === null) { next.statusLine = { type: 'command', command: opts.statusCommand }; added.push('statusLine'); }
    else if (cur.command === opts.statusCommand) { /* 導入済み */ }
    else if (isOwn(cur.command)) { next.statusLine = { ...cur, command: opts.statusCommand }; added.push('statusLine'); }
    else notes.push('既に statusLine があるので触りません(利用枠の自動表示は出ません)');
  }
  return { settings: next, added, notes };
}

// 自分の command だけを取り除く。空になった entry・event・hooks は片づける
export function removeHooks(settings, command, opts = {}) {
  const next = structuredClone(settings ?? {});
  const removed = [];
  const own = (c) => c === command || (!!opts.gateCommand && c === opts.gateCommand) || (opts.isOwn ? opts.isOwn(c) : false);
  if (next.hooks && typeof next.hooks === 'object') {
    for (const [event, list] of Object.entries(next.hooks)) {
      if (!Array.isArray(list)) continue;
      const kept = [];
      for (const e of list) {
        if (!Array.isArray(e?.hooks) || !e.hooks.some((h) => own(h?.command))) { kept.push(e); continue; }
        const rest = e.hooks.filter((h) => !own(h?.command));
        removed.push(event);
        if (rest.length) kept.push({ ...e, hooks: rest });
      }
      if (kept.length) next.hooks[event] = kept; else delete next.hooks[event];
    }
    if (Object.keys(next.hooks).length === 0) delete next.hooks;
  }
  if (next.statusLine && own(next.statusLine.command)) { delete next.statusLine; removed.push('statusLine'); }
  return { settings: next, removed };
}

// 導入済みの event 一覧(doctor 用)
export const installedEvents = (settings, command) => EVENTS.filter((s) => Array.isArray(settings?.hooks?.[s.event]) && settings.hooks[s.event].some((e) => hasCommand(e, command))).map((s) => s.event);

export function settingsPath({ user, project }, home = os.homedir()) {
  return user ? path.join(home, '.claude', 'settings.json') : path.join(path.resolve(project ?? process.cwd()), '.claude', 'settings.json');
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.(\d+)Z$/, '$1').replace('T', '-');

export function parseArgs(argv) {
  const o = { user: false, project: null, dryRun: false, yes: false, uninstall: false, withGate: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--user') o.user = true;
    else if (a === '--project') { o.project = argv[++i]; if (!o.project) throw new Error('--project にはフォルダを指定してください'); }
    else if (a === '--dry-run') o.dryRun = true;
    else if (a === '--yes' || a === '-y') o.yes = true;
    else if (a === '--uninstall') o.uninstall = true;
    else if (a === '--with-approval-gate') o.withGate = true;
    else throw new Error(`知らない引数です: ${a}`);
  }
  if (o.user && o.project) throw new Error('--user と --project は同時に指定できません');
  return o;
}

const confirm = (q) => new Promise((resolve) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let answered = false;
  rl.question(q, (a) => { answered = true; rl.close(); resolve(/^y(es)?$/i.test(a.trim())); });
  rl.on('close', () => { if (!answered) resolve(false); });
});

export const NPX_REFUSAL = [
  'npx からは、全プロジェクト共通の設定(--user)にだけ入れられます。npx の一時置き場は消える・版が変わるため、本体の写しを設定フォルダに置いてそこを指します。',
  '次のように実行してください(npm i -g は不要です。試すだけなら `npx mimamori --demo`)。',
  '  npx mimamori hooks --user',
].join('\n');

export const HOOKS_HELP = `使い方: mimamori hooks [--user | --project <フォルダ>] [--dry-run] [--yes] [--uninstall] [--with-approval-gate]
(npx mimamori hooks --user だけで入ります。git clone したフォルダでは node tools/install-hooks.mjs)
  --user            全プロジェクト共通の設定(~/.claude/settings.json)に入れる。ふだんはこちらをお勧めします(npx のときはこれだけ使えます。本体の写しを設定フォルダの runtime/<版> に置きます)
  --project <dir>   そのフォルダの .claude/settings.json に入れる(絶対パスが入るので、git に入れて公開しないでください)
  --dry-run         追加する内容を表示するだけで、何も書かない
  --yes, -y         書き込み前の確認(y/N)を省く
  --uninstall       このツールが足した分だけ取り除く
  --with-approval-gate  承認ゲート(Bash・PowerShell の前の同期 hook)も登録する。既定では登録しません(入れると実行のたびに約0.3秒待つため)。付けずに再実行すると、前に入れた承認ゲートは外します
  --help, -h        この説明
hook のほか、利用枠の表示(statusLine)も入れます。既に別の statusLine がある場合は、触らずに残します。
書き込み前に内容を表示して確認し、既存の設定は日時つきのバックアップ(settings.json.bak-日時)を残します。`;

export async function main(argv, pkgRoot = path.resolve(here, '..'), ctx = {}) {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? os.homedir();
  if (argv.includes('--help') || argv.includes('-h')) { console.log(HOOKS_HELP); return 0; }
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(e.message); return 1; }
  const viaNpx = isNpxCache(pkgRoot);
  if (viaNpx && !o.user) { console.error(NPX_REFUSAL); return 1; }
  const file = settingsPath(o, home);
  // npx のときは設定フォルダの永続の写しを指す。それ以外は今いる本体を指す
  let base = pkgRoot;
  let rtRoot;
  let copyTo = null;
  try {
    rtRoot = runtimeRoot(env, process.platform, home);
    if (viaNpx) { copyTo = runtimeDir(readPackage(pkgRoot).version, env, process.platform, home); base = copyTo; }
  } catch (e) { console.error(redactPaths(e.message)); return 1; }
  let command, gateCommand, statusCommand;
  try {
    command = hookCommand(path.join(base, rel.hook));
    gateCommand = hookCommand(path.join(base, rel.gate));
    statusCommand = hookCommand(path.join(base, rel.status));
  } catch (e) { console.error(e.message); return 1; }
  const isOwn = makeOwn({ commands: [command, gateCommand, statusCommand], runtimeDirPath: rtRoot });
  let before = {};
  let existed = false;
  try {
    const text = fs.readFileSync(file, 'utf8');
    existed = true;
    const body = text.replace(/^\uFEFF/, ''); // PowerShell で保存した BOM つきも読む(書き戻しは BOM なし)
    before = body.trim() ? JSON.parse(body) : {};
  } catch (e) {
    if (e.code !== 'ENOENT') { console.error(`${redactPaths(file)} を読めません(壊れたJSONの可能性)。何も変更しません: ${redactPaths(e.message)}`); return 1; }
  }
  if (typeof before !== 'object' || before === null || Array.isArray(before)) { console.error(`${redactPaths(file)} の中身がオブジェクトではありません。何も変更しません`); return 1; }
  let result;
  try { result = o.uninstall ? removeHooks(before, command, { gateCommand, isOwn }) : addHooks(before, command, { gateCommand: o.withGate ? gateCommand : undefined, statusCommand, isOwn }); } catch (e) { console.error(`${e.message}。何も変更しません`); return 1; }
  const changed = o.uninstall ? result.removed : result.added;
  console.log(`対象: ${redactPaths(file)}${existed ? '' : '(まだ無いので新規作成)'}`);
  console.log(`hook: ${redactPaths(command)}`);
  for (const n of result.notes ?? []) console.log(n);
  let files = [];
  if (copyTo && !o.uninstall) {
    try { files = listRuntimeFiles(pkgRoot); } catch (e) { console.error(`本体の写しの一覧を作れません。何も変更しません: ${redactPaths(e.message)}`); return 1; }
    try { listRuntimeDeps(pkgRoot); } catch (e) { console.error(`サーバーが使う依存を本体の隣に見つけられないため、本体の写しからの自動起動はしません。設定は何も変更していません: ${redactPaths(e.message)}`); return 1; }
    console.log(`本体の写し: ${redactPaths(copyTo)} に ${files.length} 個のファイルを置きます(npx の一時置き場は指しません。写し先は設定フォルダの中だけ。旧版の写しは消しません)`);
  }
  if (!changed.length && !(copyTo && !o.uninstall)) { console.log(o.uninstall ? '取り除くものはありません(未導入)。' : 'すでに導入済みです。変更なし。'); return 0; }
  if (changed.length) {
    console.log(`${o.uninstall ? '取り除く' : '追加する'}項目(上の設定ファイルの中。既存の項目はそのまま):`);
    for (const ev of changed) console.log(`  ${o.uninstall ? '-' : '+'} ${ev}`);
  } else console.log('設定ファイルの変更はありません(本体の写しだけ更新します)。');
  if (o.dryRun) { console.log('--dry-run のため書き込みません。'); return 0; }
  if (!o.yes && !(await confirm(`${o.uninstall ? '取り除き' : '書き込み'}ますか? (y/N) `))) { console.log('中止しました。'); return 0; }
  if (copyTo && !o.uninstall) {
    try { copyRuntime(pkgRoot, copyTo, { env, home }); } catch (e) { console.error(`本体の写しを置けませんでした。設定は変更していません: ${redactPaths(e.message)}`); return 1; }
    console.log('本体の写しを置きました。');
  }
  if (changed.length) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (existed) {
      const bak = `${file}.bak-${stamp()}`;
      fs.copyFileSync(file, bak);
      console.log(`バックアップ: ${redactPaths(bak)}`);
    }
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(result.settings, null, 2) + '\n');
    fs.renameSync(tmp, file);
  }
  console.log(o.uninstall ? '取り除きました。' : '導入しました。Claude Code を再起動(または /hooks で確認)してください。');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => { console.error(e.message); process.exitCode = 1; });
}
