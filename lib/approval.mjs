// 重い承認(push・インストール・上書き・外部アップロード・削除・金額・PC設定変更・公開)を、画面で承認するための仕組み。
// 承認は「実際に実行されるコマンド文字列の指紋(SHA-256)」と1対1。画面に出す判断材料は、実コマンドから機械的に作る。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clipRedacted } from './redact.mjs';

export const fingerprint = (command) => crypto.createHash('sha256').update(String(command), 'utf8').digest('hex');

// ---- 設定(スイッチ)。既定は off。ファイルが無い・壊れている・enabled が true 以外なら off ----
export function readApprovalEnabled(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8'))?.enabled === true; } catch { return false; }
}

// ---- コマンドの分類 ----
// 最初の版の網羅は完全ではない(難読化したコマンドは見抜けない)。通常の権限確認の上に重ねる安全網であり、サンドボックスではない
const R = (re) => new RegExp(re, 'i');
// コマンド名の語として現れたときだけ当てる(パス・ファイル名の一部 例: docs/rm.md、...\OneDrive\Desktop は除く)
const NB = String.raw`(?<![\w./\\:-])`;
const NA = String.raw`(?![\w./\\-])`;
const SEG = String.raw`[^;&|\n]*`; // 同じコマンド片(; & | 改行まで)
const KINDS = [
  // [種別, 日本語名, 最重か, 正規表現]
  ['delete', '削除', true, R(String.raw`(?:^|[;&|("']\s*|\bsudo\s+|\bxargs\s+|-exec\s+)(?:rm|rmdir|del|erase|rd|unlink)(?=\s)|${NB}Remove-Item${NA}|${NB}git\s+(?:clean|branch\s+-D|reset\s+--hard)${NA}|${NB}git\s+push\b${SEG}\s--delete\b|${NB}find\b${SEG}\s-delete\b|shutil\.rmtree|\bos\.(?:remove|unlink|rmdir|removedirs)\s*\(|send2trash|\.(?:rmSync|rmdirSync|unlinkSync)\s*\(|\b(?:fs|promises)\.(?:rm|rmdir|unlink)\s*\(|\.(?:unlink|rmdir)\s*\(`)],
  // Base64 など中身を読めない実行は、何をするか分からないので削除と同じ最重として扱う
  ['opaque', '中身を読めない実行', true, R(String.raw`-EncodedCommand|(?:powershell|pwsh)(?:\.exe)?\b${SEG}\s-(?:e|ec|enc\w*)\s+[A-Za-z0-9+/=]{8,}`)],
  ['pc-setting', 'PC設定変更', true, R(String.raw`${NB}(?:reg(?:\.exe)?\s+(?:add|delete|import)|Set-ItemProperty|New-ItemProperty|Remove-ItemProperty|setx|powercfg|netsh|bcdedit|Set-ExecutionPolicy|sc(?:\.exe)?\s+(?:config|create|delete)|Set-Service|Disable-\w+|Enable-\w+|Set-MpPreference|Set-NetFirewall\w+|New-NetFirewall\w+)${NA}`)],
  // OneDrive の設定・同期・プロセスを変えるものだけ(パスに OneDrive を含むだけでは当てない)
  ['onedrive', 'OneDrive設定', true, R(String.raw`onedrive(?:\.exe)?"?\s+/(?:shutdown|reset|background|silent|setup|uninstall|configure_business|updateinstalled|killall)|(?:taskkill|Stop-Process|Stop-Service|pkill|killall)${NA}${SEG}\bonedrive(?:\.exe)?${NA}|Get-Process\b[^|;\n]*onedrive[^|;\n]*\|\s*Stop-Process|(?:Disable|Pause|Stop|Unregister|Set|Remove)-\w*OneDrive\w*|(?:reg(?:\.exe)?\s+(?:add|delete|import)|\w+-ItemProperty)\b${SEG}HK(?:CU|LM|EY_\w+|CR)[:\\]${SEG}onedrive|KFM(?:SilentOptIn|BlockOptIn|OptInWithWizard|BlockOptOut)|FilesOnDemandEnabled|DisablePersonalSync|SilentAccountConfig|known\s*folder\s*move`)],
  ['publish', '公開', true, R(String.raw`${NB}npm\s+publish${NA}|${NB}gh\s+(?:release\s+create|repo\s+(?:edit|create)\b${SEG}(?:--public|--visibility)|gist\s+create\b${SEG}--public)|${NB}git\s+push\b${SEG}\s(?:-f|--force(?:-with-lease)?)\b|${NB}gh\s+pages${NA}|${NB}vercel\b${SEG}--prod\b`)],
  ['schedule', 'タスクスケジューラ登録', true, R(String.raw`${NB}schtasks(?:\.exe)?\s+/create\b|${NB}Register-ScheduledTask${NA}|${NB}New-ScheduledTask\w*${NA}`)],
  ['money', '金額に関わる', true, R(String.raw`[¥￥]\s*\d|\d[\d,]*\s*円`)],
  ['push', 'push', false, R(String.raw`${NB}git\s+push${NA}`)],
  ['install', 'インストール', false, R(String.raw`${NB}(?:npm|pnpm|yarn|bun)\s+(?:install|i|add|ci|update|upgrade)${NA}|${NB}pip3?\s+(?:install|uninstall)${NA}|${NB}python3?\s+-m\s+pip\s+install${NA}|${NB}(?:winget|choco|scoop)\s+install${NA}|${NB}npx\s+(?!--no-install)`)],
  ['overwrite', '上書き', false, R(String.raw`(?:^|[;&|("']\s*)(?:cp|mv|copy|move|xcopy|robocopy)(?=\s)${SEG}(?:\s-f\b|\s/y\b|\s--force\b|\s/mir\b)|${NB}(?:Copy-Item|Move-Item|Set-Content|Out-File)\b${SEG}-Force\b|${NB}git\s+(?:checkout|restore)\s+(?:--\s+|\.)|${NB}git\s+stash\s+(?:drop|clear)${NA}|${NB}git\s+reset${NA}`)],
  ['upload', '外部アップロード', false, R(String.raw`${NB}curl(?:\.exe)?(?=\s)${SEG}(?:\s-T\b|\s--upload-file\b|\s-F\b|\s--form\b|\s-d\b|\s--data\S*|\s-X\s*(?:POST|PUT|PATCH|DELETE))|${NB}Invoke-(?:WebRequest|RestMethod)\b${SEG}-Method\s+(?:Post|Put|Patch|Delete)|${NB}gh\s+(?:gist|pr|issue|release)\s+(?:create|edit|comment)${NA}|${NB}scp${NA}\s|${NB}rsync\b${SEG}:|${NB}aws\s+s3\s+(?:cp|sync|mv)${NA}`)],
];
// 引用符の中身(コミットメッセージ・echo・grep の検索語など)と heredoc の本文は、コマンドではなく文字列なので判定から外す。
// ただし bash -c "…" / iex / eval など、文字列を実行するものが含まれるときは外さない(取りこぼし防止)
const RUNS_STRING = /(?:^|[\s;&|(])(?:bash|sh|zsh|cmd(?:\.exe)?|powershell(?:\.exe)?|pwsh|iex|eval)\s|\s-(?:c|e)\s+["']|-Command\b|-EncodedCommand|Invoke-Expression/i;
export function stripStrings(s) {
  if (RUNS_STRING.test(s)) return s;
  return s.replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\b/g, '').replace(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g, '""');
}
const MAX_KINDS = new Set(KINDS.filter((k) => k[2]).map((k) => k[0]));

// 戻せる種別(それだけで構成されるときだけ「戻せる」)。インストールはアンインストールで戻せる
const REVERSIBLE_KINDS = new Set(['install']);

export function classify(command) {
  const raw = String(command ?? '');
  const s = stripStrings(raw);
  // 金額と OneDrive の操作(引用符つきの exe パスなど)は、文字列の中も見る(取りこぼしより誤検知を選ぶ)
  const kinds = KINDS.filter(([k, , , re]) => re.test(k === 'money' || k === 'onedrive' || k === 'opaque' ? raw : s)).map(([k]) => k);
  const level = kinds.some((k) => MAX_KINDS.has(k)) ? 'max' : kinds.length ? 'heavy' : null;
  return { heavy: level !== null, level, kinds, kindNames: kinds.map((k) => KINDS.find((x) => x[0] === k)[1]) };
}

export function extractAmount(command) {
  const m = /[¥￥]\s*(\d[\d,]*)|(\d[\d,]*)\s*円/.exec(String(command ?? ''));
  return m ? (m[1] ?? m[2]).replace(/,/g, '') : null;
}

// 対象(宛先・パス)をコマンドから機械的に拾う: URL、git の remote/ブランチ、パスらしい語
export function extractTargets(command) {
  const s = String(command ?? '');
  const out = new Set();
  for (const m of s.matchAll(/\bhttps?:\/\/[^\s"'`)]+|\b[\w.-]+@[\w.-]+:[^\s"']+/gi)) out.add(m[0]);
  const push = /\bgit\s+push\b([^;&|\n]*)/i.exec(s);
  if (push) for (const t of push[1].trim().split(/\s+/)) if (t && !t.startsWith('-')) out.add(`git push: ${t}`);
  for (const m of s.matchAll(/(?:"([^"]+)"|'([^']+)'|(\S+))/g)) {
    const t = m[1] ?? m[2] ?? m[3];
    if (/^(?:[A-Za-z]:[\\/]|\.{1,2}[\\/]|~[\\/]|\/)|[\\/].*\.\w{1,6}$|^[\w.-]+\.\w{1,6}$/.test(t) && !/^https?:/i.test(t) && !t.startsWith('-')) out.add(t);
  }
  return [...out].slice(0, 12);
}

// 最重の確認語。金額があればその数字、無ければコマンド末尾の空白以外4文字(コマンドを読まないと打てない)
export function confirmWordFor(command) {
  const amount = extractAmount(command);
  if (amount) return amount;
  const compact = String(command ?? '').replace(/\s+/g, '');
  return compact.slice(-4);
}

const CHECK_KEYS = ['access', 'pcimpact', 'privacy'];
const CHECK_STATES = new Set(['pass', 'fail', 'na']);
// 部長の申告(本体は検証できない)。値が不正・未指定は「未実施」
export function normalizeChecks(raw) {
  const out = {};
  for (const k of CHECK_KEYS) out[k] = raw && typeof raw === 'object' && CHECK_STATES.has(raw[k]) ? raw[k] : 'none';
  return out;
}

export const COMMAND_MAX = 4000;
export const NOTE_MAX = 400;
const SHOW_ENDED_MS = 30_000;
const OPEN = new Set(['pending', 'review', 'granting', 'approved']);

// 承認カードの置き場(メモリ)。ログは追記のみ(コマンド本文・金額は書かない。指紋の先頭12文字と種別だけ)
export function createApprovals({ file = null, now = Date.now, ttlMs = 10 * 60 * 1000, graceMs = 5000, pendingTtlMs = 30 * 60 * 1000, max = 20 } = {}) {
  const cards = [];
  let seq = 1;
  const log = (op, c, extra = {}) => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify({ ts: now(), op, ...(c ? { id: c.id, fp: c.fp.slice(0, 12), level: c.level, kinds: c.kinds } : {}), ...extra })}\n`);
    } catch { /* ログが書けなくても画面は動く */ }
  };
  let dirty = false;
  const touch = () => { dirty = true; };

  // 時間で進む状態を進める。変化があれば true
  function tick() {
    const t = now();
    let changed = false;
    for (const c of cards) {
      if (c.status === 'granting' && t >= c.grantAt) { c.status = 'approved'; c.expiresAt = c.grantAt + ttlMs; log('approved', c); changed = true; }
      if (c.status === 'approved' && t >= c.expiresAt) { c.status = 'expired'; c.endedAt = t; log('expired', c); changed = true; }
      if ((c.status === 'pending' || c.status === 'review') && t >= c.createdAt + pendingTtlMs) { c.status = 'expired'; c.endedAt = t; log('expired', c); changed = true; }
    }
    // 拒否・期限切れの表示(30秒)が終わる時刻にも変化として知らせる(画面を更新させるため)
    for (const c of cards) if ((c.status === 'denied' || c.status === 'expired') && !c.gone && t - (c.endedAt ?? t) >= SHOW_ENDED_MS) { c.gone = true; changed = true; }
    if (changed) touch();
    return changed;
  }
  const find = (id) => cards.find((c) => c.id === id);

  // カードは階ごと(設計書 floor-design.md 11章)。floorId = 階の内部 id。sid・launch は、どの会話・どの起動場所から出たカードかの記録(画面には出さない)
  function create({ command, note, checks, floorId, sid = null, launch = null }) {
    tick();
    if (typeof command !== 'string' || !command.trim() || command.length > COMMAND_MAX) return { error: 'bad' };
    if (typeof floorId !== 'string' || !floorId) return { error: 'nofloor' };
    const fp = fingerprint(command);
    const dup = cards.find((c) => c.floorId === floorId && c.fp === fp && OPEN.has(c.status));
    if (dup) return { id: dup.id, duplicate: true };
    if (cards.filter((c) => c.floorId === floorId && OPEN.has(c.status)).length >= max) return { error: 'full' };
    const cls = classify(command);
    const level = cls.level ?? 'heavy'; // 分類に当たらなくても、カードが出されたなら重い承認として扱う
    const c = {
      id: `a${seq++}`, floorId, sid: typeof sid === 'string' ? sid.slice(0, 16) : null, launch: typeof launch === 'string' ? launch : null,
      fp, status: 'pending', createdAt: now(), grantAt: null, expiresAt: null,
      command, level, kinds: cls.kinds, kindNames: cls.kindNames,
      targets: extractTargets(command), amount: extractAmount(command),
      reversible: cls.kinds.length > 0 && cls.kinds.every((k) => REVERSIBLE_KINDS.has(k)),
      checks: normalizeChecks(checks), note: typeof note === 'string' ? clipRedacted(note, NOTE_MAX) : '',
      confirmWord: level === 'max' ? confirmWordFor(command) : null,
    };
    cards.push(c);
    while (cards.length > 60) { const i = cards.findIndex((x) => !OPEN.has(x.status)); if (i < 0) break; cards.splice(i, 1); }
    log('created', c);
    touch();
    return { id: c.id };
  }

  // 画面からの操作。戻り値 { ok } か { error: 'notfound'|'conflict'|'word'|'checks' }
  // floorId: 操作した画面が表示している階。カードの階と違えば「無い」と同じに断る(別の階の画面からは触れない)
  function act(id, action, { word, floorId } = {}) {
    tick();
    const c = find(id);
    if (!c || (floorId !== undefined && c.floorId !== floorId)) return { error: 'notfound' };
    if (action === 'proceed') {
      if (c.status !== 'pending') return { error: 'conflict' };
      c.status = 'review'; c.mismatch = false;
    } else if (action === 'grant') {
      if (c.status !== 'review') return { error: 'conflict' };
      if (Object.values(c.checks).includes('fail')) { log('refused', c, { reason: 'check-failed' }); return { error: 'checks' }; }
      if (c.level === 'max' && String(word ?? '').trim() !== c.confirmWord) { log('refused', c, { reason: 'word-mismatch' }); return { error: 'word' }; }
      c.status = 'granting'; c.grantAt = now() + graceMs;
      log('granting', c);
    } else if (action === 'cancel') {
      if (!['review', 'granting', 'approved'].includes(c.status)) return { error: 'conflict' };
      c.status = 'review'; c.grantAt = null; c.expiresAt = null; // 内容確認画面へ戻る(再度の許可には再度の操作が要る)
      log('cancelled', c);
    } else if (action === 'deny') {
      if (!OPEN.has(c.status)) return { error: 'conflict' };
      c.status = 'denied'; c.endedAt = now();
      log('denied', c);
    } else return { error: 'conflict' };
    touch();
    return { ok: true };
  }

  // hook からの照会。{ result: 'pass'|'allow'|'deny', reason }。allow は1回で失効
  // (階, 指紋)で照合する。別の階で承認したコマンドは、この階の照会では承認済みにならない
  function check(command, floorId) {
    tick();
    const fp = fingerprint(command);
    const mine = cards.filter((c) => c.floorId === floorId);
    const same = mine.filter((c) => c.fp === fp);
    const ok = same.find((c) => c.status === 'approved');
    if (ok) { ok.status = 'used'; log('used', ok); touch(); return { result: 'allow', id: ok.id }; }
    if (same.length) {
      const c = same[same.length - 1];
      const why = { used: '承認は1回使用済みです', expired: '承認の有効期限(10分)が切れています', denied: '拒否されています', pending: 'まだ承認されていません', review: 'まだ承認されていません', granting: '許可の取り消し猶予中です(5秒後に有効)' }[c.status] ?? '承認されていません';
      log('refused', c, { reason: `state-${c.status}` });
      return { result: 'deny', reason: `${why}(カード ${c.id})` };
    }
    if (!classify(command).heavy) return { result: 'pass' };
    const open = mine.some((c) => OPEN.has(c.status));
    log(open ? 'mismatch' : 'unapproved', null, { fp: fp.slice(0, 12) });
    if (open) { for (const c of mine) if (OPEN.has(c.status)) c.mismatch = true; touch(); }
    return { result: 'deny', reason: open ? '承認済みのコマンドと一致しません(1文字でも違えば通りません)' : '重い操作です。AIオフィスの画面で承認が必要です' };
  }

  const logRefused = (reason) => log('refused', null, { reason });
  const STEP = { pending: 'card', review: 'confirm', granting: 'grace', approved: 'approved', denied: 'rejected', expired: 'expired' };
  const CHECK_NAMES = { access: 'access-auditor', pcimpact: 'pc-impact-checker', privacy: 'privacy-checker' };
  // 画面向けの項目(docs/approval-interface.md)。終わったもの(拒否・期限切れ)は30秒だけ残す。使用済みは出さない
  function list(floorId) {
    tick();
    const t = now();
    return cards.filter((c) => c.floorId === floorId).filter((c) => OPEN.has(c.status) || ((c.status === 'denied' || c.status === 'expired') && !c.gone && t - (c.endedAt ?? t) < SHOW_ENDED_MS)).map((c) => ({
      id: c.id, kind: 'approve', tier: c.level === 'max' ? 'critical' : 'heavy',
      commandText: c.command, target: c.targets.join('\n'), ...(c.amount ? { amount: c.amount } : {}), reversible: c.reversible,
      checks: CHECK_KEYS.map((k) => ({ name: CHECK_NAMES[k], ok: c.checks[k] === 'pass' ? true : c.checks[k] === 'fail' ? false : null })),
      note: c.note, ...(c.confirmWord ? { confirmWord: c.confirmWord } : {}),
      expiresAt: c.status === 'approved' ? c.expiresAt : c.status === 'granting' ? c.grantAt + ttlMs : c.createdAt + pendingTtlMs,
      step: c.mismatch && (c.status === 'pending' || c.status === 'review') ? 'mismatch' : STEP[c.status],
      graceUntil: c.status === 'granting' ? c.grantAt : null,
    }));
  }
  // floorId を渡せばその階の件数、渡さなければ全部の階の合計(= 階ごとの件数の和)
  const pendingCount = (floorId) => { tick(); return cards.filter((c) => OPEN.has(c.status) && (floorId === undefined || c.floorId === floorId)).length; };
  return { create, act, check, list, pendingCount, tick, logRefused, take: () => { const d = dirty; dirty = false; return d; } };
}
