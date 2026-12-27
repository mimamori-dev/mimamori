import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createState, replaceRoster, resetWorkState, applyEvent, snapshot, seatOfAgent, addLog, enqueueInstruction, markAssigningBubble, markAnswerRead, addDeliverable, markDeliverable, noteDeliverableOpened, beginDeliverableVerdict, confirmDeliverableVerdict, validOtherText, undoDeliverable, removeDeliverable, findDeliverable, restoreSnsDeliverable, setSnsPosted, resolveTerminalDecisions, liveQuota, POST_TEXT_MAX, addOfficeDecision, chooseDecision, chooseDecisionOther, cancelDecisionChoice, confirmDecision, resolveDecision, replyOpenDecisions } from './lib/state.mjs';
import { createInbox, validText, BODY_MAX as INSTRUCTION_BODY_MAX } from './lib/inbox.mjs';
import { createFloor } from './lib/floor.mjs';
import { createEgress } from './lib/egress.mjs';
import { createFloorRegistry, stowDaysFromEnv, FLOOR_NAME_HINT, COMPANY_HINT, DEFAULT_COMPANY } from './lib/floor-registry.mjs';
import { summarize, createDailyTracker } from './lib/building.mjs';
import { publicBuilding, publicDaily, publicTimeline, shootMaskBuilding, shootMaskDaily, shootMaskTimeline } from './lib/building-view.mjs';
import { shorten, clipInstruction, promptText, isInternalPrompt } from './lib/describe.mjs';
import { createUsageMeter } from './lib/usage-meter.mjs';
import { createCommandRunner, defaultCommands } from './lib/commands.mjs';
import { listTree } from './lib/tree.mjs';
import { rosterFromFolder, sameFolder } from './lib/roster-from-folder.mjs';
import { configureBossOverride } from './lib/boss-override.mjs';
import { browseDirs, displayBrowse, expandHome, checkRootChoice, loadRootOverrides, saveRootOverride } from './lib/folders.mjs';
import { createTalkReader } from './lib/talk.mjs';
import { createEstimates } from './lib/estimates.mjs';
import { createApprovals, readApprovalEnabled, classify } from './lib/approval.mjs';
import { checkDeliverablePath, openWithDefaultApp, revealInFolder, KINDS } from './lib/deliverables.mjs';
import { loadSns, saveSns } from './lib/sns-store.mjs';
import { sanitizeEvent } from './lib/guard.mjs';
import { createRedactor, nameCheckTerms, redactText, clipRedacted } from './lib/redact.mjs';
import { readEvaluations, latestByTarget, bossReport, reviewSummary, reviewTargets, reviewerLabel } from './lib/evaluations.mjs';
import { cachedReader, readTailscale, tailscaleView } from './lib/tailscale.mjs';
import { createPcJobsReader } from './lib/pc-jobs.mjs';
import { readMeetings, toOwnView as meetingsOwnView } from './lib/meetings.mjs';
import { createRefs, maskTree, maskBrowse } from './lib/view-mask.mjs';
import { publicMessage, publicJson, publicEstimate, createViewPolicy, toolKindOf } from './lib/public-view.mjs';
import { readAgentDefs, userAgentsDirOf } from './lib/roster-from-folder.mjs';
import { DEFAULT_PROJECT, loadProjects, transcriptInProject, projectsFromOrigin } from './lib/projects.mjs';
import { createTts, TTS_TEXT_MAX, TTS_BODY_MAX } from './lib/tts.mjs';
import { createVoicevoxLauncher } from './lib/voicevox-launcher.mjs';
import { assertPortAllowed } from './lib/port-guard.mjs';
import { isRemoteEnabled, startRemoteWatcher, findTailscaleIp } from './lib/remote-config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8'));
const BODY_MAX = 64 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };

// 依存の置き場所。npx / グローバル導入では依存がこのフォルダの node_modules ではなく兄弟に並ぶため、解決して求める
const nodeRequire = createRequire(import.meta.url);
export function packageDir(name) {
  try {
    const entry = nodeRequire.resolve(name);
    const marker = `${path.sep}node_modules${path.sep}${name}${path.sep}`;
    const i = entry.lastIndexOf(marker);
    if (i >= 0) return entry.slice(0, i + marker.length - 1);
  } catch { /* 下の既定へ */ }
  return path.join(here, 'node_modules', name);
}
const THREE_DIR = packageDir('three');
const QR_DIR = packageDir('qrcode-generator');

const STATIC_ROUTES = [
  ['/static/', 'public'],
  ['/vendor/three/', path.join(THREE_DIR, 'build')],
  ['/vendor/addons/', path.join(THREE_DIR, 'examples', 'jsm')],
];
// QR は PC 側の画面でしか使わないので、遠隔(スマホ)には配らない
const LOCAL_ONLY_ROUTES = [['/vendor/qr/', path.join(QR_DIR, 'dist')]];
const COOKIE = 'office_key';
const COOKIE_MAX_AGE_SEC = 30 * 24 * 3600; // 30日。端末紛失・合言葉漏れに備え、1年は長すぎる
// Cookie の値に世代番号を含める。世代を上げると既存の Cookie は全て無効(0 は旧形式: 合言葉そのまま)
const cookieValue = (token, generation) => (generation > 0 ? `g${generation}.${token}` : token);
// 画面のファイル一覧・成果物登録の基準フォルダ。既定はこのフォルダ。変えたいときは環境変数 OFFICE_PROJECT_ROOT
const PROJECT_ROOT = process.env.OFFICE_PROJECT_ROOT ? path.resolve(process.env.OFFICE_PROJECT_ROOT) : here;
// 保存先。npx 起動ではパッケージ内が書き込み不可・更新で消えるため、bin が OFFICE_DATA_DIR で利用者の設定フォルダを指す
const DATA_DIR = process.env.OFFICE_DATA_DIR ? path.resolve(process.env.OFFICE_DATA_DIR) : path.join(here, 'data');
const COMMAND_BODY_MAX = 1024;
const DECISION_BODY_MAX = 8 * 1024;
const ESTIMATE_BODY_MAX = 4 * 1024;

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
const sameKey = (a, b) => typeof a === 'string' && typeof b === 'string' && crypto.timingSafeEqual(sha(a), sha(b));
const cookieOf = (req, name) => {
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
};

// 「投稿済みにする」から掲示板のカードが自動で消えるまでの猶予(この間は「未投稿に戻す」で取り消せる)
export const SNS_POSTED_GRACE_MS = 3 * 60 * 1000;

export function startServer({ port, host = '127.0.0.1', allowedRoot = path.join(os.homedir(), '.claude', 'projects'), now = Date.now, waitMaxSec = 30, assignBubbleMs = 2500, treeRoot = PROJECT_ROOT, commands = null, commandTimeoutMs = 30_000, decisionGraceMs = 5000, deliverableGraceMs = 5000, snsPostedGraceMs = SNS_POSTED_GRACE_MS, openMinIntervalMs = 1000, opener = openWithDefaultApp, revealer = revealInFolder, projectsDir = process.env.OFFICE_PROJECTS_DIR ? path.resolve(process.env.OFFICE_PROJECTS_DIR) : path.join(here, 'projects'), narrowTranscripts = false, snsFile = path.join(DATA_DIR, 'sns-queue.json'), estimatesFile = path.join(DATA_DIR, 'estimates.jsonl'), rootsFile = treeRoot === PROJECT_ROOT ? path.join(DATA_DIR, 'project-roots.json') : null, remoteAllowed = isRemoteEnabled(), extDir = process.env.OFFICE_EXT_DIR || null, voicevoxUrl = 'http://127.0.0.1:50021', voicevoxLauncher = null, ttsTimeoutMs = 30_000, approvalConfigFile = process.env.OFFICE_APPROVAL_CONFIG || path.join(DATA_DIR, 'approval-config.json'), approvalLogFile = path.join(DATA_DIR, 'approvals.jsonl'), approvalTtlMs = 10 * 60 * 1000, approvalGraceMs = 5000, dataDir = null, remoteDir = null, remoteFindIp = findTailscaleIp, tailscaleReader = readTailscale, remoteListenPort = undefined, timers = { setTimeout, clearTimeout, setInterval, clearInterval }, strictFloors = false, demo = false, evalCheckMs = 5000, meetCheckMs = 30_000, pcJobsCheckMs = 15_000, maskNames = process.env.OFFICE_MASK_NAMES === '1', showFolderName = process.env.OFFICE_SHOW_FOLDER === '1', showTodayLeft = ['1', 'true'].includes(String(process.env.OFFICE_SHOW_TODAY_LEFT ?? '').trim().toLowerCase()), userAgentsDir = null } = {}) {
  try { assertPortAllowed({ port }); } catch (e) { return Promise.reject(e); } // 4317 はライブ専用(予約された PC で OFFICE_LIVE=1 が無ければ拒否)
  configureBossOverride(dataDir); // 部長の上書き(data/bucho-override.json)の置き場。名簿を組む前に決める
  const pricing = readJson('pricing.json');
  // treeRoot は demo(既定のプロジェクト)のルートを上書きする(テスト用。strictFloors の本番では上書きしない)。ほかのプロジェクトのルートは project.json
  const registry = loadProjects({ projectsDir, legacyRosterPath: path.join(here, 'roster.json'), defaultRoot: treeRoot, keepOwnRoot: strictFloors });
  // 画面で選んだ基準フォルダ(data/project-roots.json)。いまも使えるフォルダのものだけ、project.json の root より優先する
  // treeRoot を明示した起動(テスト)では、保存済みの選択で上書きしない
  for (const [id, root] of Object.entries(rootsFile ? loadRootOverrides(rootsFile) : {})) {
    const info = registry.get(id);
    const c = info && typeof root === 'string' ? checkRootChoice(root) : { ok: false };
    if (c.ok) { info.baseRoster = info.roster; info.baseRoot = info.root; info.root = c.root; info.roster = rosterFromFolder(c.root, info.roster, { keepNames: sameFolder(c.root, info.baseRoot), userAgentsDir }); } // 前回選んだフォルダの .claude/agents から社員を組む
  }
  const clients = new Map(); // res -> { remote: 遠隔側の接続か, project: 見ているプロジェクトの id }
  let listenPort = port;
  const runner = createCommandRunner({
    commands: commands ?? defaultCommands({ officeDir: here, projectRoot: PROJECT_ROOT, health: () => ({ ok: true, clients: clients.size, pid: process.pid }) }),
    timeoutMs: commandTimeoutMs,
  });
  let remote = null; // { host, token, allowedHosts, port, server }
  const tsRead = cachedReader(tailscaleReader, { now });
  // 公開版の遠隔は既定オフ。画面の「スマホで見る」で入れた状態は dataDir の下に保存し、次の起動から最初からオンにする
  const remoteSettingFile = dataDir ? path.join(dataDir, 'remote-setting.json') : null;
  const readRemoteSettingFile = () => { try { const j = JSON.parse(fs.readFileSync(remoteSettingFile, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };
  const readRemoteSetting = () => readRemoteSettingFile().enabled === true;
  // スマホにフォルダ名を出す(既定オフ)。手で remote-setting.json に "phoneFolderNames": true と書き、再起動すると効く。画面のボタンは無い
  const phoneFolderNamesOn = remoteSettingFile ? readRemoteSettingFile().phoneFolderNames === true : false;
  const writeRemoteSetting = (enabled) => {
    if (!remoteSettingFile) return;
    fs.mkdirSync(path.dirname(remoteSettingFile), { recursive: true });
    fs.writeFileSync(remoteSettingFile, JSON.stringify({ ...readRemoteSettingFile(), enabled }), { mode: 0o600 }); // 手で足した項目を消さない
    try { fs.chmodSync(remoteSettingFile, 0o600); } catch { /* Windows などでは権限を変えられない */ }
  };
  if (remoteSettingFile && readRemoteSetting()) remoteAllowed = true;
  let remoteWatch = null;
  const REMOTE_NOTICE = '同じネットワークの人も URL を知れば見られます。URL を人に見せないでください';
  // QR は毎回の snapshot に載せず、遠隔の状態が変わった時・/remote-info を取った時から60秒だけ載せる(画面側も60秒で消す)
  const QR_WINDOW_MS = 60_000;
  let qrUntil = 0;
  const openQr = () => { qrUntil = now() + QR_WINDOW_MS; };
  const qrCache = { url: null, svg: null };
  const qrSvgOf = (url) => {
    if (qrCache.url === url) return qrCache.svg;
    let svg = null;
    try { const q = nodeRequire('qrcode-generator')(0, 'M'); q.addData(url); q.make(); svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); } catch { /* QR が作れなくても URL は返す */ }
    qrCache.url = url; qrCache.svg = svg;
    return svg;
  };
  // snapshot の remote。URL・QR・警告文は自分用の表示だけに届く(標準・撮影・スマホは public-view が enabled の真偽だけにする)
  // withUrl: 直接返す応答(POST・/remote-info)だけ true。SSE の snapshot は伏せ字(合言葉の値を必ず伏せる)を通るので URL を載せない(画面は /remote-info で取る)。QR は図形なので届く
  const remoteView = (isRemote, withUrl = false) => {
    if (isRemote) return { enabled: true };
    const url = remote ? `http://${remote.host}:${remote.port}/?k=${remote.token}` : null;
    return { enabled: remoteAllowed, canToggle: true, ...(withUrl ? { url } : {}), qrSvg: url && (withUrl || now() < qrUntil) ? qrSvgOf(url) : null, notice: remoteAllowed ? REMOTE_NOTICE : null };
  };
  // 画面・ログ・成果物ボード・回答掲示板・通知・読み上げへ出す値の出口は、ここ(outbound)の1か所。
  // パス・認証情報・コマンド全文・内部タグ等は常に伏せ、プロジェクト名・フォルダ名は maskNames(OFFICE_MASK_NAMES=1。公開用スクリーンショット向け)のときだけ「プロジェクトA」等にする。
  // 受信箱(指示本文)・フックへの応答など、動作に使う値はここを通さない
  // 表示は2種類。標準は「伏せた表示」(プロジェクト名・フォルダ名を「プロジェクトA」等に、~ の下は ~/… に、金額・確認の言葉も伏せる=撮影しても安全)。
  // 「自分用の表示」(Cookie mimamori_view=own。PC の画面だけ。PC で開くと最初はこちら。「撮影モード」は std で標準の表示)は名前・~ の下のフォルダ名を出すが、鍵・コマンド全文・ユーザー名・内部タグなどは常に伏せる。
  // 書き出すファイル・シェア画像は、どちらの表示でも「伏せた表示」と同じ規則(exportRedact)
  const redactors = new Map();
  const osUserNames = () => [(() => { try { return os.userInfo().username; } catch { return ''; } })(), path.basename(os.homedir() || '')];
  // フォルダ名をフロア名に使ってよいか。ユーザー名・ホーム名を含む、または伏せ字が何かを伏せるもの(キー等)は使わない
  const folderCheckRedactor = createRedactor({ projects: [], userNames: osUserNames(), collapsePaths: false, maskAmounts: false, bareCommands: true });
  const isSafeFolderLabel = (label) => {
    const l = label.toLowerCase();
    if (nameCheckTerms(osUserNames()).some((n) => l.includes(n))) return false;
    try { return folderCheckRedactor.text(label) === label; } catch { return false; }
  };
  // 担当の定義ファイル名(.claude/agents/<名前>.md)のうち、元の名簿に無いもの。ブラウザへは別名(agent-…)で送る。読み直しは5秒に1回まで
  // 表示名は「担当1」「担当2」…の通し番号。初めて見た順に振り、同じ名前は同じ番号(定義名の hash を画面に出さない)
  const agentNameCache = new Map();
  const agentSeq = new Map();
  const foreignAgentNames = () => {
    const out = new Map();
    for (const i of registry.values()) {
      if (!i.root) continue;
      const c = agentNameCache.get(i.root);
      let names = c && now() - c.at < 5000 ? c.names : null;
      if (!names) { try { names = readAgentDefs(i.root, { userAgentsDir }).map((d) => d.name); } catch { names = []; } agentNameCache.set(i.root, { at: now(), names }); }
      const known = new Set([...(i.baseRoster ?? i.roster)?.members ?? []].map((m) => m.type));
      for (const n of names) if (!known.has(n)) { if (!agentSeq.has(n)) agentSeq.set(n, `担当${agentSeq.size + 1}`); out.set(n, agentSeq.get(n)); }
    }
    return out;
  };
  const redactorFor = (masked) => {
    const projects = masked ? [...registry.values()].map((i) => [i.name, i.id, i.root ? path.basename(i.root) : null].filter(Boolean)) : [];
    // OS のユーザー名と、ホームフォルダ名(通常は同じ語。違う場合もあるので両方)
    const userNames = [(() => { try { return os.userInfo().username; } catch { return ''; } })(), path.basename(os.homedir() || '')];
    const aliasIds = foreignAgentNames();
    // 遠隔の合言葉は、どの表示(自分用も)でも値そのものを伏せる(「合言葉」の語を付けずに書かれても画面・保存に出さない)
    const secretValues = remote?.token ? [remote.token] : [];
    const key = JSON.stringify([masked, projects, userNames, [...aliasIds], secretValues]);
    if (!redactors.has(key)) { redactors.clear(); redactors.set(key, createRedactor({ projects, userNames, aliasIds, secretValues, collapsePaths: masked, maskAmounts: masked, bareCommands: true })); }
    return redactors.get(key);
  };
  const VIEW_COOKIE = 'mimamori_view';
  // 標準の表示は、許可リスト(lib/public-view.mjs)で型を決めて組み立てた値だけを送る。伏せ字(outbound)はその上に保険として重ねる(担当の定義名の別名もここ)
  const viewRefs = createRefs(); // 標準の表示のファイル一覧・フォルダ選択で、本物の場所の代わりに渡す目印
  const exportRedact = (v) => redactorFor(true).deep(v);
  const exportSecrets = (v) => redactorFor(true).secrets(v); // SNS の投稿文の保存用(秘密の値だけ)
  // サーバーからブラウザへ送り出す出口(SSE・JSON 応答・フォルダ選択)は、この outbound / send / json のどれかを必ず通す
  // 許可名・席の別名は、利用者が入れた元の名簿(フォルダの担当定義ではない)から決める。別名の鍵は起動ごと
  const viewSalt = crypto.randomBytes(16);
  // フロアごとの許可リスト: そのフロアの元の名簿と社名の設定だけから許可名を作る(別フロアの名前は許可しない)。別名の鍵もフロアごとに別
  const policies = new Map(); // フロアの id -> { key, salt, policy }
  const policyFor = (floorId) => {
    const f = floorReg.floors.get(floorId);
    const rosters = f ? [f.info.baseRoster ?? f.info.roster, { company: floorReg.company(), members: [] }] : [];
    const key = JSON.stringify(rosters);
    const c = policies.get(floorId);
    if (c && c.key === key) return c.policy;
    const salt = c?.salt ?? crypto.randomBytes(16);
    const policy = createViewPolicy({ rosters, salt });
    policies.set(floorId, { key, salt, policy });
    return policy;
  };
  // 社名・フロア名は設定値に置き換える(標準の表示。自分用の表示は、フロア名だけ足す)。フォルダ名由来のフロア名は自分用の表示だけ
  // 撮影モード(標準の表示)は、設定した社名・フロア名ではなく架空の名前(DEFAULT_COMPANY・第N開発部)にする。金額・利用枠・トークン量は従来どおり
  const decorate = (name, out, floorId, res, own) => {
    if (!out || typeof out !== 'object') return out;
    const local = !clients.get(res)?.remote;
    // 遠隔(合言葉で通したスマホ)は撮影ではなく社長本人の画面なので、設定した名前は従来どおり(遠隔の社名は元から送らない)
    const shoot = !own && local;
    const title = own ? floorReg.ownNameOf(floorId) : shoot ? floorReg.fictionalNameOf(floorId) : local ? floorReg.nameOf(floorId) : floorReg.phoneNameOf(floorId);
    const put = (o) => { if (!o || typeof o !== 'object') return o; return own ? { ...o, title } : { ...o, ...(local ? { company: DEFAULT_COMPANY } : {}), title }; };
    if (name === 'snapshot') return put(out);
    if (name === 'office') return { ...out, snapshot: put(out.snapshot) };
    return out;
  };
  const fictionName = (key) => { const f = floorReg.byKey(key); return f ? floorReg.fictionalNameOf(f.info.id) : ''; };
  const { setView, isOwn, outRedactor, outbound, send, sendBuilding, json, toolJson, allowed } = createEgress({ redactorFor, policyFor, decorate, phoneLabel: (v) => floorReg.isPhoneFolderLabel(v) });
  function serveFile(res, root, rel, extraHeaders = {}) {
    // デコード後に検査する(%2e%2e や %00 を通さない)
    if (rel.includes('..') || rel.includes('\\') || rel.includes('\0')) return notFound(res);
    const base = path.resolve(here, root);
    const file = path.join(base, rel);
    if (!file.startsWith(base + path.sep)) return notFound(res);
    fs.readFile(file, (err, buf) => {
      if (err) return notFound(res);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', ...extraHeaders });
      res.end(buf);
    });
  }
  const notFound = (res) => { res.writeHead(404); res.end(); };

  // 画面(同一オリジン)以外のブラウザ由来を断る。hook・待ち受けは Origin を付けない
  const crossSite = (req) => {
    const h = req.headers;
    // Host は相手が書き換えられるので信用せず、Origin は自分の待ち受け先(固定)と比べる
    const okOrigins = [`http://127.0.0.1:${listenPort}`, `http://localhost:${listenPort}`];
    return (h.origin !== undefined && !okOrigins.includes(h.origin)) || (h['sec-fetch-site'] !== undefined && h['sec-fetch-site'] !== 'same-origin');
  };

  // ---- 重い承認(画面で承認)。スイッチ(設定ファイル)が off の間は、カードも照会も受けない(従来どおりターミナルだけ) ----
  let nameCheckHits = [];
  const approvals = createApprovals({ file: approvalLogFile, ttlMs: approvalTtlMs, graceMs: approvalGraceMs });
  const approvalOn = () => readApprovalEnabled(approvalConfigFile);
  const uiCookies = new Set(); // 画面(PC のブラウザ)に渡した Cookie。起動のたびに作り直す
  const UI_COOKIE = 'office_local';
  // 承認として数えてよい操作か。PC 本人の画面(127.0.0.1・同一Origin・Sec-Fetch-Site: same-origin・Cookie)だけ。理由を返す(null なら可)
  const approvalGateReason = (req, isRemote) => {
    if (isRemote) return 'remote';
    const h = req.headers;
    if (!(h.origin !== undefined && [`http://127.0.0.1:${listenPort}`, `http://localhost:${listenPort}`].includes(h.origin))) return 'origin';
    if (h['sec-fetch-site'] !== 'same-origin') return 'fetch-site';
    if (!uiCookies.has(cookieOf(req, UI_COOKIE))) return 'cookie';
    return null;
  };
  const pushApprovals = () => { for (const pr of projects.values()) pr.pushDecision(); };
  const approvalTimer = timers.setInterval(() => { approvals.tick(); if (approvals.take()) pushApprovals(); }, 500);
  approvalTimer.unref?.();
  function readApprovalBody(req, res, onBody) {
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= 16 * 1024) chunks.push(c); });
    req.on('end', () => {
      try {
        if (size > 16 * 1024) { res.writeHead(413); res.end(); return; }
        let b; try { b = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { b = null; }
        if (!b || typeof b !== 'object' || Array.isArray(b)) { res.writeHead(400); res.end(); return; }
        onBody(b);
      } catch { if (!res.headersSent) res.writeHead(400); res.end(); }
    });
  }
  // 道具(tools/*.mjs)が送った場所(cwd)から階を決める。階の指定(?floor=)があればそれ。無ければ場所。どちらも無ければ、本番(strict)は決められない
  // 戻り: { floor } か { reason }(理由つきで断る。demo に落とさない・黙って捨てない。設計書 floor-design.md 11章)
  function floorOfTool(url, body = null) {
    const key = url.searchParams.get('floor') ?? url.searchParams.get('project');
    if (key !== null) { const f = floorReg.byParam(key); return f ? { floor: f } : { reason: '指定された階がありません' }; }
    const place = url.searchParams.get('cwd') ?? (typeof body?.cwd === 'string' ? body.cwd : null);
    if (place !== null) return floorReg.floorOfToolPlace(place);
    return strictFloors ? { reason: '階の指定も作業フォルダ(cwd)もありません' } : { floor: floorReg.byParam(DEFAULT_PROJECT) };
  }
  const refuseFloor = (res, reason) => { toolJson(res, 409, { error: 'floor', reason: `階を決められませんでした: ${reason}` }); };
  function handleApproval(req, res, p, isRemote, url) {
    // 部長(post-approval.mjs)がカードを出す。画面の操作ではないので Origin は付かない(付いていたら他サイトとして断る)
    if (p === '/approval') {
      if (crossSite(req) || req.headers.origin !== undefined) { res.writeHead(403); res.end(); return; }
      if (!approvalOn()) { toolJson(res, 409, { error: 'disabled' }); return; }
      readApprovalBody(req, res, (b) => {
        // 会話(sid)が階に結び付いていれば、/approval-check と同じ階にカードを置く(部長が別の worktree に cd しても、承認が別の階に行かない)。階の明示(?floor=)があればそれが先
        const hasKey = url.searchParams.get('floor') !== null || url.searchParams.get('project') !== null;
        const bound = !hasKey && typeof b.sid === 'string' ? floorReg.floorOfSid(b.sid) : null;
        const t = bound ? { floor: bound } : floorOfTool(url, b);
        if (!t.floor) { refuseFloor(res, t.reason); return; }
        const r = approvals.create({ command: b.command, note: b.note, checks: b.checks, floorId: t.floor.info.id, sid: typeof b.sid === 'string' ? b.sid : null, launch: url.searchParams.get('cwd') ?? (typeof b.cwd === 'string' ? b.cwd : null) });
        if (r.error === 'bad') { res.writeHead(400); res.end(); return; }
        if (r.error === 'full') { res.writeHead(429); res.end(); return; }
        floorReg.markActive(t.floor);
        toolJson(res, 201, { id: r.id });
        pushApprovals();
      });
      return;
    }
    // hook(office-approval-gate.mjs)の照会。実行されるコマンド全文を受け、指紋はこちらで作る。階は hook の入力の sid・起動場所・cwd から、合図(/event)と同じ決まりで決める
    if (p === '/approval-check') {
      if (req.headers.origin !== undefined) { res.writeHead(403); res.end(); return; }
      if (!approvalOn()) { toolJson(res, 200, { result: 'pass', off: true }); return; }
      readApprovalBody(req, res, (b) => {
        if (typeof b.command !== 'string') { res.writeHead(400); res.end(); return; }
        const fl = strictFloors
          ? floorReg.resolveFloor({ cwd: typeof b.cwd === 'string' ? b.cwd : undefined, launchDir: typeof b.launchDir === 'string' ? b.launchDir : undefined, sid: typeof b.sid === 'string' ? b.sid : undefined, agentId: typeof b.agentId === 'string' ? b.agentId : undefined })
          : { floor: (typeof b.cwd === 'string' ? floorReg.floorOfToolPlace(b.cwd).floor : null) ?? floorReg.byParam(DEFAULT_PROJECT) }; // /approval と同じ階の決め方(カードと照会が別の階にならない)
        // 階を決められないときは、承認済みかを確かめようがない。重い操作は止め、そうでなければ通す
        if (!fl.floor) { toolJson(res, 200, classify(b.command).heavy ? { result: 'deny', reason: '階(どのプロジェクトの承認か)を決められないため、重い操作は実行できません' } : { result: 'pass' }); return; }
        const r = approvals.check(b.command, fl.floor.info.id);
        toolJson(res, 200, r);
        if (approvals.take()) pushApprovals();
      });
      return;
    }
    // 画面の操作。/approve-step(確認画面へ)・/approve-confirm(実行を許可。最重は語が要る)・/approve-cancel(取り消し・拒否)
    const why = approvalGateReason(req, isRemote);
    if (why) { approvals.logRefused(`gate-${why}`); res.writeHead(403); res.end(); return; }
    if (!approvalOn()) { json(res, 409, { error: 'disabled' }); return; }
    const action = { '/approve-step': 'proceed', '/approve-confirm': 'grant', '/approve-cancel': 'deny' }[p];
    // 画面の操作は、表示中の階のキー(?floor=)が必須(本番)。無い・知らない・カードの階と違うときは断る。既定の階(demo)へは送らない
    const shown = url.searchParams.has('floor') || url.searchParams.has('project') ? floorReg.byParam(url.searchParams.get('floor') ?? url.searchParams.get('project')) : strictFloors ? null : floorReg.byParam(DEFAULT_PROJECT);
    if (!shown) { json(res, url.searchParams.has('floor') || url.searchParams.has('project') ? 404 : 400, { error: 'floor-required' }); return; }
    readApprovalBody(req, res, (b) => {
      if (typeof b.id !== 'string') { res.writeHead(400); res.end(); return; }
      const r = approvals.act(b.id, action, { word: b.word, floorId: shown.info.id });
      if (r.error === 'notfound') { res.writeHead(404); res.end(); return; }
      if (r.error === 'conflict') { res.writeHead(409); res.end(); return; }
      if (r.error === 'word') { json(res, 400, { error: 'word' }); return; }
      if (r.error) { json(res, 422, { error: r.error }); return; }
      res.writeHead(204); res.end();
      pushApprovals();
    });
  }

  // 読み上げの中継(任意機能)。PC の画面(同一オリジン)だけ。遠隔・他サイトは 403。VOICEVOX が無ければ 503
  const tts = createTts({ baseUrl: voicevoxUrl, timeoutMs: ttsTimeoutMs });
  // 読み上げの設定からの VOICEVOX の起動・停止(任意機能)。PC の画面(同一オリジン)だけ。遠隔・他サイトは 403。パスは返さない
  const voicevox = voicevoxLauncher ?? createVoicevoxLauncher({ baseUrl: voicevoxUrl });
  async function handleVoicevox(req, res, isRemote, action) {
    if (isRemote || crossSite(req)) { res.writeHead(403); res.end(); return; }
    const result = action === 'start' ? await voicevox.start() : action === 'stop' ? await voicevox.stop() : { ok: true, state: 'status' };
    json(res, 200, { ...result, status: await voicevox.status() });
  }
  function handleTtsPost(req, res, isRemote) {
    if (isRemote || crossSite(req)) { res.writeHead(403); res.end(); return; }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
    if (Number(req.headers['content-length']) > TTS_BODY_MAX) { res.writeHead(413); res.end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= TTS_BODY_MAX) chunks.push(c); });
    req.on('end', async () => {
      try {
        if (size > TTS_BODY_MAX) { res.writeHead(413); res.end(); return; }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400); res.end(); return; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) { res.writeHead(400); res.end(); return; }
        const text = body.text;
        const speaker = body.speaker === undefined ? 11 : body.speaker;
        if (typeof text !== 'string' || !text.trim()) { res.writeHead(400); res.end(); return; }
        if (text.length > TTS_TEXT_MAX) { res.writeHead(413); res.end(); return; }
        if (!Number.isInteger(speaker) || speaker < 0 || speaker > 9999) { res.writeHead(400); res.end(); return; }
        let wav;
        try { wav = await tts.synthesize(outRedactor(res).text(text), speaker); } catch { res.writeHead(503, { 'Retry-After': '30' }); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Cache-Control': 'no-store' });
        res.end(wav);
      } catch { if (!res.headersSent) res.writeHead(500); res.end(); }
    });
  }

  // コマンド窓。許可リストの id だけを実行する(文字列はシェルに渡さない)。PC の画面(同一オリジン)だけ
  function handleCommandPost(req, res) {
    if (crossSite(req)) { res.writeHead(403); res.end(); return; }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
    if (Number(req.headers['content-length']) > COMMAND_BODY_MAX) { res.writeHead(413); res.end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= COMMAND_BODY_MAX) chunks.push(c); });
    req.on('end', async () => {
      try {
        if (size > COMMAND_BODY_MAX) { res.writeHead(413); res.end(); return; }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) { res.writeHead(400); res.end(); return; }
        const r = await runner.run(body.id);
        res.writeHead(r.status, r.body ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } : {});
        res.end(r.body ? JSON.stringify(outbound(isOwn(res) ? r.body : publicJson(r.body), res)) : undefined);
      } catch {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      }
    });
  }

  // 判断カードまわりの小さな JSON 受け口。PC の画面と post-decision.mjs(どちらも 127.0.0.1)だけ
  function readSmallJson(req, res, max, onBody) {
    if (crossSite(req)) { res.writeHead(403); res.end(); return; }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers['content-type'] ?? ''))) { res.writeHead(415); res.end(); return; }
    if (Number(req.headers['content-length']) > max) { res.writeHead(413); res.end(); return; }
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size <= max) chunks.push(c); });
    req.on('end', () => {
      try {
        if (size > max) { res.writeHead(413); res.end(); return; }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { body = null; }
        if (!body || typeof body !== 'object' || Array.isArray(body)) { res.writeHead(400); res.end(); return; }
        onBody(body);
      } catch {
        if (!res.headersSent) res.writeHead(400);
        res.end();
      }
    });
  }

  const handler = (isRemote) => (req, res) => {
    // 自分用の表示は、この PC の画面(同一オリジン)で Cookie が own のときだけ。遠隔・他サイトからの要求・撮影モード(std)は標準の表示
    setView(res, !isRemote && !maskNames && !crossSite(req) && cookieOf(req, VIEW_COOKIE) === 'own', { remote: isRemote });
    try { route(req, res, isRemote); } catch {
      if (!res.headersSent) { res.writeHead(400); }
      res.end();
    }
  };
  // 拡張の差し込み口(OFFICE_EXT_DIR/ext.mjs)。壊れていても本体は止めず、警告だけ出す
  const warn = (msg) => console.warn(`Mimamori: 拡張の警告: ${msg}`);
  const extRoot = extDir ? path.resolve(extDir) : null;
  let ext = null; // { routes: Map('METHOD /path' -> fn), allowed: Set, panelsJs, panelsCss }
  async function loadExt() {
    if (!extRoot) return;
    const file = path.join(extRoot, 'ext.mjs');
    if (!fs.existsSync(file)) return;
    try {
      const def = (await import(pathToFileURL(file).href)).default;
      if (!def || typeof def !== 'object') throw new Error('default export がオブジェクトではありません');
      const routes = new Map();
      for (const [key, fn] of Object.entries(def.routes ?? {})) {
        if (/^(GET|POST) \/[^\s]*$/.test(key) && typeof fn === 'function') routes.set(key, fn); else warn(`routes の項目を無視しました: ${key}`);
      }
      ext = { routes, allowed: new Set(Array.isArray(def.remoteAllowed) ? def.remoteAllowed.filter((k) => typeof k === 'string') : []), panelsJs: def.panelsJs === true, panelsCss: def.panelsCss === true };
    } catch (e) {
      warn(`ext.mjs を読み込めませんでした(拡張なしで続行): ${e?.message ?? e}`);
    }
  }
  const extReady = loadExt(); // 起動(listen)前に読み終える
  const EXT_PANELS = { '/ext/panels.js': ['panels.js', 'panelsJs'], '/ext/panels.css': ['panels.css', 'panelsCss'] };
  // 本体のどの経路にも一致しなかった要求だけ受ける。true を返したら処理済み
  function dispatchExt(req, res, url, proj, isRemote) {
    if (!ext) return false;
    const p = url.pathname;
    const key = `${req.method} ${p}`;
    const panel = req.method === 'GET' ? EXT_PANELS[p] : undefined;
    const fn = ext.routes.get(key);
    if (!fn && !(panel && ext[panel[1]])) return false;
    // 遠隔(スマホ)は、拡張が remoteAllowed に挙げた経路だけ通す(既定は全て 403)
    if (isRemote && !ext.allowed.has(key)) { res.writeHead(403); res.end(); return true; }
    if (panel && !fn) {
      const base = path.join(extRoot, 'public');
      try {
        const real = fs.realpathSync(path.join(base, panel[0]));
        if (!real.startsWith(fs.realpathSync(base) + path.sep)) return notFound(res), true;
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(real)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(fs.readFileSync(real));
      } catch { notFound(res); }
      return true;
    }
    if (!proj) { notFound(res); return true; }
    // POST は副作用を持つので、他サイト由来は本体側で断る(GET は拡張が必要なら ctx.crossSite を自分で呼ぶ)
    if (req.method === 'POST' && crossSite(req)) { res.writeHead(403); res.end(); return true; }
    const ctx = { info: proj.info, inbox: proj.inbox, state: proj.state, now, json: toolJson, readSmallJson, enqueueInstruction, opener, crossSite, openGate: proj.openGate, validOtherText, extDir: extRoot, dataDir: path.join(extRoot, 'data') };
    const fail = (e) => { warn(`${key} が失敗しました: ${e?.message ?? e}`); if (!res.headersSent) res.writeHead(500); res.end(); };
    try { Promise.resolve(fn(req, res, ctx)).catch(fail); } catch (e) { fail(e); }
    return true;
  }

  const server = http.createServer(handler(false));

  // 遠隔(Tailscale 経由のスマホ)は、合言葉を持つ閲覧だけ通す。通らなければ理由を伝えず 403
  const REMOTE_POST_PER_MIN = 10;
  const remotePosts = []; // 受け付けた指示POSTの時刻(直近1分の回数制限)
  // 画面が付ける階のキー(fl-…・demo-N)と別名(project-…)は通す。本物のプロジェクトIDは route と同じく 403(名前の当てずっぽうで実在を確かめさせない)
  const remoteMayInstruct = (target) => target === DEFAULT_PROJECT || (!!floorReg.byParam(target) && (!floorReg.floors.has(target) || !!floorReg.byKey(target)));
  function remoteGate(req, res, url) {
    const hostOk = [remote.host, ...remote.allowedHosts].some((h) => req.headers.host === `${h}:${remote.port}`);
    const viaCookie = sameKey(cookieOf(req, COOKIE), cookieValue(remote.token, remote.generation));
    const viaQuery = sameKey(url.searchParams.get('k'), remote.token);
    // 唯一の例外: POST /instruction。Cookie 必須(?k= だけは不可)・Origin か Referer が自分の遠隔ホストと一致
    if (req.method === 'POST' && url.pathname === '/instruction') {
      const self = `http://${req.headers.host}`;
      const o = req.headers.origin;
      const ref = String(req.headers.referer ?? '');
      const sameOrigin = o !== undefined ? o === self : (ref === self || ref.startsWith(`${self}/`));
      const site = req.headers['sec-fetch-site'];
      if (!hostOk || !viaCookie || !sameOrigin || (site !== undefined && site !== 'same-origin')) { res.writeHead(403); res.end(); return false; }
      // 遠隔から指示を送れるのは既定プロジェクトだけ。宛先は route と同じく ?floor= を ?project= より先に見る(?floor= で他を指定されても 403)
      if (!remoteMayInstruct(url.searchParams.get('floor') ?? url.searchParams.get('project') ?? DEFAULT_PROJECT)) { res.writeHead(403); res.end(); return false; }
      const t = now();
      while (remotePosts.length && t - remotePosts[0] > 60_000) remotePosts.shift();
      if (remotePosts.length >= REMOTE_POST_PER_MIN) { res.writeHead(429, { 'Retry-After': '60' }); res.end(); return false; }
      remotePosts.push(t);
      return true;
    }
    if (!hostOk || req.method !== 'GET' || !(viaCookie || viaQuery)) { res.writeHead(403); res.end(); return false; }
    if (!viaCookie) {
      // URL の合言葉は Cookie に移して、履歴に残る URL から外す
      res.writeHead(302, { 'Set-Cookie': `${COOKIE}=${cookieValue(remote.token, remote.generation)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_MAX_AGE_SEC}`, Location: url.pathname, 'Cache-Control': 'no-store' });
      res.end(); return false;
    }
    if (url.searchParams.has('k')) {
      // Cookie があっても ?k= 付きで開かれたら、合言葉をアドレスバー・履歴・スクショから外す(k だけ除いて 302)
      const rest = new URLSearchParams(url.searchParams); rest.delete('k');
      res.writeHead(302, { Location: `${url.pathname}${rest.size ? `?${rest}` : ''}`, 'Cache-Control': 'no-store' });
      res.end(); return false;
    }
    res.setHeader('Referrer-Policy', 'no-referrer');
    return true;
  }

  // ---- ビル: 複数フロア(1フロア=1プロジェクト)の集計 ----
  const tracker = createDailyTracker({ now });
  const buildingClients = new Map(); // res -> { remote }(ビルの SSE)
  // 利用枠はアカウント全体で1つ。いちばん新しく届いたものを、どのフロアの画面にも同じ値で出す(送らないフロアが「取得できません」になるのを防ぐ)
  const accountQuota = (nowMs) => {
    let best = null;
    for (const f of projects.values()) { const q = f.state.quota; if (q && (!best || (q.updatedAt ?? -Infinity) >= (best.updatedAt ?? -Infinity))) best = q; }
    return liveQuota(best, nowMs);
  };
  // ---- 評価(<フロアのルート>/.mimamori/evaluations.jsonl)。読むだけ。ファイルが無ければ snapshot に何も載せない ----
  // 毎回ディスクを読まない: evalCheckMs ごとに更新時刻・大きさだけ確かめ、変わったときだけ読み直す
  const evalCache = new Map(); // フロアの id -> { root, checkedAt, sig, value }
  // 自分用の表示に出す文は、読み込んだときに伏せ字の共通関数を通して短くする(出口の伏せ字はその上の保険)
  const evalText = (s, n) => (typeof s === 'string' && s ? clipRedacted(redactText(clipRedacted(s.replace(/\s+/g, ' ').trim(), n * 4)).trim(), n) : '');
  const evalAdj = (l) => (Array.isArray(l) ? l.map((x) => ({ pts: x.pts, why: evalText(x.why, 120) })) : []);
  const evalEntry = (e) => (e ? { time: e.time, scores: Object.fromEntries(Object.entries(e.scores).map(([k, v]) => [evalText(k, 20), v])), total: e.total, bonus: evalAdj(e.bonus), penalty: evalAdj(e.penalty), good: evalText(e.good, 300), improve: evalText(e.improve, 300), by: evalText(e.by, 40), task: evalText(e.task, 80) } : null);
  // 評価の target(担当名)を、そのフロアの名簿の席に結ぶ。部長(boss)は bucho。見つからなければ null
  const evalSeatOf = (info, kind, target) => {
    if (kind === 'boss') return 'bucho';
    const m = (info.roster?.members ?? []).find((x) => [x?.seat, x?.type, x?.name, x?.nickname, ...(Array.isArray(x?.types) ? x.types : [])].includes(target));
    return m ? m.seat ?? m.type ?? null : null;
  };
  const buildEvaluations = (info, entries) => {
    if (!entries.length) return null;
    // 動画などの採点(kind: review)。担当名(by)は役職名のラベル(role)にも置き換えて持つ。deliverableId は floor.mjs が成果物と結ぶ
    const reviews = reviewTargets(entries).slice(0, 10).map((tg) => {
      const r = reviewSummary(entries, tg);
      const rev = (x) => ({ by: evalText(x.by, 40), role: reviewerLabel(x.by) });
      return {
        target: evalText(tg, 80), latestRound: r.latestRound, average: r.average, averageDiff: r.averageDiff,
        byReviewer: r.byReviewer.map((x) => ({ ...rev(x), total: x.total, diff: x.diff, round: x.round, time: x.time, scores: evalEntry(x).scores, good: evalText(x.good, 300), improve: evalText(x.improve, 300), reason: evalText(x.reason, 300), task: evalText(x.task, 80) })),
        rounds: r.rounds.map((o) => ({ round: o.round, average: o.average, byReviewer: o.byReviewer.map((x) => ({ ...rev(x), total: x.total })) })),
      };
    });
    const staff = latestByTarget(entries).filter((s) => s.kind === 'staff').map((s) => ({ seat: evalSeatOf(info, s.kind, s.target), target: evalText(s.target, 40), count: s.count, latest: evalEntry(s.latest), previous: evalEntry(s.previous), diff: s.diff, low: s.low }));
    const br = bossReport(entries);
    const boss = { ...br, latest: evalEntry(br.latest), previous: evalEntry(br.previous), items: br.items.map((it) => ({ ...it, name: evalText(it.name, 20) })), history: br.history.map((h) => ({ ...evalEntry(h), task: evalText(h.task, 80) })) };
    return { staff, bossReport: boss, reviews };
  };
  const evaluationsOf = (info) => {
    const root = info?.root;
    if (typeof root !== 'string' || !root) return null;
    const c = evalCache.get(info.id);
    const t = now();
    if (c && c.root === root && t - c.checkedAt < evalCheckMs) return c.value;
    let sig = null;
    try { const st = fs.statSync(path.join(root, '.mimamori', 'evaluations.jsonl')); sig = st.isFile() ? `${st.mtimeMs}:${st.size}` : null; } catch { /* 無い */ }
    if (c && c.root === root && c.sig === sig) { c.checkedAt = t; return c.value; }
    let value = null;
    try { value = sig ? buildEvaluations(info, readEvaluations(root)) : null; } catch { value = null; }
    evalCache.set(info.id, { root, checkedAt: t, sig, value });
    return value;
  };
  // ---- 役員会議(<フロアのルート>/.mimamori/meetings.jsonl)。評価と同じ読み方: 更新時刻・大きさが変わったときだけ読み直す ----
  // 自分用の意見・議事録は、読み込むときに伏せ字の共通関数を通す。標準・撮影・スマホは public-view の許可リストが固定文にする
  const MEET_OWN_MAX = 50;
  const fileSig = (root, name) => { try { const st = fs.statSync(path.join(root, '.mimamori', name)); return st.isFile() ? `${st.mtimeMs}:${st.size}` : '-'; } catch { return '-'; } };
  const makeFileCache = (names, build) => {
    const cache = new Map(); // フロアの id -> { root, checkedAt, sig, value }
    const read = (info) => {
      const root = info?.root;
      if (typeof root !== 'string' || !root) return null;
      const c = cache.get(info.id);
      const t = now();
      if (c && c.root === root && t - c.checkedAt < evalCheckMs) return c.value;
      const sig = names.map((n) => fileSig(root, n)).join('|');
      if (c && c.root === root && c.sig === sig) { c.checkedAt = t; return c.value; }
      let value = null;
      try { value = build(root); } catch { value = null; }
      cache.set(info.id, { root, checkedAt: t, sig, value });
      return value;
    };
    read.invalidate = (floorId) => cache.delete(floorId);
    return read;
  };
  const meetingsOf = makeFileCache(['meetings.jsonl'], (root) => {
    // id・週・時刻は自由な文字列のまま出さない(手で書き換えた行にパスが入っていても、形が合わなければ捨てる・正規の形にそろえる)
    const list = readMeetings(root).filter((m) => /^[A-Za-z0-9_-]{1,64}$/.test(m.id)).slice(0, MEET_OWN_MAX)
      .map((m) => ({ ...m, time: new Date(m.t).toISOString(), week: typeof m.week === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.week) ? m.week : undefined }));
    return list.length ? meetingsOwnView(list, { redact: (v) => evalText(v, 600) }) : null;
  });
  // 会議・評価のファイルが変わったら、開いている画面へ snapshot を送り直す(会議を送ってすぐ上演できるように)
  const meetSigs = new Map();
  const meetDue = new Map(); // 階の id -> 次に調べてよい時刻
  const meetTick = timers.setInterval(() => {
    const t = now();
    for (const f of projects.values()) {
      const root = f.info?.root;
      if (typeof root !== 'string' || !root) continue;
      // 階ごとに meetCheckMs(既定30秒)に1回だけ stat する。3秒ごとに最大32階×2ファイルを調べると、OneDrive 配下では数秒止まるため
      const due = meetDue.get(f.info.id);
      if (due !== undefined && t < due && t >= due - meetCheckMs) continue;
      meetDue.set(f.info.id, t + meetCheckMs);
      const sig = ['meetings.jsonl', 'evaluations.jsonl'].map((n) => fileSig(root, n)).join('|');
      const prev = meetSigs.get(f.info.id);
      meetSigs.set(f.info.id, sig);
      if (prev !== undefined && prev !== sig) { meetingsOf.invalidate(f.info.id); f.pushSnapshot(); }
    }
  }, 3000);
  meetTick.unref?.();
  // ---- PC作業中(<フロアのルート>/.ai_office/pc_jobs.json)。階ごとの root だけ読む。読み方・安全の条件は lib/pc-jobs.mjs ----
  const pcJobsOf = createPcJobsReader({ now, clean: evalText, checkMs: pcJobsCheckMs });
  const pcSigs = new Map(); // 階の id -> 前回の中身(変わったとき・止まっているかもに変わったときに画面へ送る)
  const pcTick = timers.setInterval(() => {
    for (const f of projects.values()) {
      if (typeof f.info?.root !== 'string' || !f.info.root) continue;
      const sig = typeof f.pcSig === 'function' ? f.pcSig() : JSON.stringify(pcJobsOf(f.info)); // 手書きの一覧に hook から作った分も含めて見る
      const prev = pcSigs.get(f.info.id);
      pcSigs.set(f.info.id, sig);
      if (prev !== undefined && prev !== sig) { f.pushSnapshot(); scheduleBuildingPush(); } // ビルの窓の印(pc)も同じ変化で更新する
    }
  }, Math.max(20, pcJobsCheckMs));
  pcTick.unref?.();
  const floorCtx = { etaFile: dataDir ? path.join(dataDir, 'eta-history.json') : null, accountQuota, evaluationsOf, meetingsOf, pcJobsOf, pricing, allowedRoot, estimatesFile, now, waitMaxSec, narrowTranscripts, clients, send, outRedactor, exportRedact, exportSecrets, snsFile, snsPostedGraceMs, openMinIntervalMs, decisionGraceMs, deliverableGraceMs, assignBubbleMs, opener, revealer, approvalOn, approvals, getRemote: () => remote, remoteView, readSmallJson, json, crossSite, isOwn, showFolderName, showTodayLeft: showTodayLeft === true, userAgentsDir, timers,
    onChange: () => scheduleBuildingPush(),
    onActivity: (id, a) => tracker.record(id, { toolKind: a.kind === 'tool' ? toolKindOf(a.toolName) : null, alert: a.alert }) };
  const makeProject = (info) => createFloor(floorCtx, info);
  const floorReg = createFloorRegistry({ registry, allowedRoot, dataDir, baseRoster: readJson('roster.json'), strict: strictFloors, makeFloor: makeProject, isSafeFolderLabel, userAgentsDir, phoneFolderNames: () => phoneFolderNamesOn, now, stowDays: () => stowDaysFromEnv(), keepVisible: () => [...clients.values()].map((c) => c.project), log: (m) => console.log(`Mimamori: ${m}`) });
  floorReg.init({ restore: !demo && strictFloors });
  const projects = floorReg.floors;
  if (demo) {
    // デモ: 架空の3フロアだけを表に出す。実際のイベントは流さない(流し込みは demoIngest から)
    for (const f of projects.values()) f.hidden = true;
    registry.clear(); // 従来のサンプルなどの名前・id は、伏せ字がデモの鍵(demo-1)を書き換えないよう外す
    floorReg.addDemo((k) => ({ id: `dmf${k.slice(-1)}`, name: '', color: '', root: null, roster: readJson('roster.json') }), Number(process.env.OFFICE_DEMO_FLOORS) || 3); // 3以外はデモ起動(tools/demo.mjs --floors N)のときだけ
  }
  const entriesNow = () => floorReg.visible().map((f) => ({ id: f.info.id, key: f.key, name: floorReg.nameOf(f.info.id), ownName: floorReg.ownNameOf(f.info.id), phoneName: floorReg.phoneNameOf(f.info.id), color: floorReg.colorOf(f.info.id), ...(floorReg.folderNameOf(f.info.id) !== null ? { folderName: floorReg.folderNameOf(f.info.id) } : {}), approvalsHere: approvalOn() ? approvals.pendingCount(f.info.id) : 0, ...f.glance() }));
  const internalBuilding = (entries = entriesNow()) => {
    const b = summarize(entries, now(), { company: floorReg.company() });
    tracker.noteStaff(b.staffTotal);
    return b;
  };
  // ビルの SSE は1秒に1回までにまとめる(先頭は即時、途中の更新は1秒後にまとめて1回)
  let lastBuildingPush = -Infinity;
  let buildingTimer = null;
  function pushBuilding() {
    lastBuildingPush = now();
    if (!buildingClients.size) return;
    const b = internalBuilding();
    const std = shootMaskBuilding(publicBuilding(b), { company: DEFAULT_COMPANY, fictionName });
    let own = null;
    let plain = null;
    for (const [res] of buildingClients) {
      if (res.destroyed || res.writableEnded) { buildingClients.delete(res); continue; }
      if (isOwn(res)) { own ??= publicBuilding(b, { own: true }); sendBuilding(res, own); } else if (buildingClients.get(res)?.remote) { plain ??= publicBuilding(b, { phone: true }); sendBuilding(res, plain); } else sendBuilding(res, std);
    }
  }
  function scheduleBuildingPush() {
    if (!buildingClients.size || buildingTimer) return;
    const wait = lastBuildingPush + 1000 - now();
    if (wait <= 0) { pushBuilding(); return; }
    buildingTimer = timers.setTimeout(() => { buildingTimer = null; pushBuilding(); }, wait);
    buildingTimer.unref?.();
  }
  // 画面を開いたままでも、時間で変わる値(休みになってからの時間など)を更新する
  const buildingTick = timers.setInterval(() => { if (buildingClients.size) pushBuilding(); }, 10_000);
  buildingTick.unref?.();

  // フックからのイベント。許可リスト・伏せ字を通し、宣言(project、無ければ demo)を登録済みの id と照合し、
  // hook 入力の cwd / transcript_path から導いたプロジェクトと食い違えば捨てる
  // 同じ hook の入力が2回届く(全体とプロジェクトの両方に hook がある)ときの重複除け。受け付けた合図の dk を5秒・2000件まで覚え、同じ dk は数えずに 200 で返す。断った合図は覚えない(もう片方が通れる)
  const DK_TTL_MS = 5000;
  const DK_MAX = 2000;
  const seenDk = new Map();
  const dkSeen = (dk) => {
    if (typeof dk !== 'string') return false;
    const t = now();
    for (const [k, at] of seenDk) { if (t - at > DK_TTL_MS || seenDk.size > DK_MAX) seenDk.delete(k); else break; }
    return seenDk.has(dk) && t - seenDk.get(dk) <= DK_TTL_MS;
  };
  function handleEventPost(req, res) {
    const h = req.headers;
    // ブラウザ経由の他サイトからの注入を断る(hook は Origin を付けない)
    if (h.origin !== undefined || (h['sec-fetch-site'] !== undefined && !['same-origin', 'none'].includes(h['sec-fetch-site']))) {
      res.writeHead(403); res.end(); return;
    }
    if (!/^application\/json\s*(;|$)/i.test(String(h['content-type'] ?? ''))) {
      res.writeHead(415); res.end(); return;
    }
    const reject413 = () => { res.writeHead(413, { Connection: 'close' }); res.end(() => setTimeout(() => req.destroy(), 100).unref()); }; // 即座に切ると 413 が相手に届く前にリセットされる
    if (Number(h['content-length']) > BODY_MAX) return reject413();
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', (c) => {
      if (rejected) return;
      size += c.length;
      if (size > BODY_MAX) {
        rejected = true;
        reject413();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (rejected) return;
      try {
        let raw;
        try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { raw = null; }
        const ev = sanitizeEvent(raw); // source / instrId など内部用の項目もここで落ちる
        if (!ev) { res.writeHead(400); res.end(); return; }
        if (demo) { res.writeHead(404); res.end(); return; } // デモ中は、実際のイベントを受けない
        if (dkSeen(ev.dk)) { res.writeHead(200); res.end(); return; }
        // 部長の回答(post-answer。kind=answer)は道具の送信: 既にある階だけに入れ、決められなければ理由つきで断る(階を作らない・demo に落とさない)
        let r;
        if (ev.kind === 'answer' && strictFloors) {
          const t = ev.project ? ((f) => (f ? { floor: f } : { reason: '指定された階がありません' }))(floorReg.byParam(ev.project)) : floorReg.floorOfToolPlace(ev.launchDir ?? ev.cwd);
          if (!t.floor) { refuseFloor(res, t.reason); return; }
          floorReg.markActive(t.floor);
          r = { floor: t.floor };
        } else r = floorReg.resolveFloor({ project: ev.project, cwd: ev.cwd, launchDir: ev.launchDir, sid: ev.sid, agentId: ev.agentId, transcriptPath: ev.transcriptPath });
        if (!r.floor) { res.writeHead(r.status ?? 400); res.end(); return; }
        const proj = r.floor;
        proj.hidden = false;
        if (typeof ev.dk === 'string') { seenDk.delete(ev.dk); seenDk.set(ev.dk, now()); }
        delete ev.project;
        delete ev.cwd;
        delete ev.launchDir;
        const sid = typeof ev.sid === 'string' ? ev.sid : null;
        delete ev.sid;
        delete ev.dk;
        res.setHeader('X-Office-Floor', floorReg.aliasOf(proj.id)); // どのフロアに載ったか(post-progress が席の確認に使う。別名の値だけでパスは含まない)
        proj.ingest(ev, res, sid);
      } catch {
        // 'end' はルーターの try/catch の外なので、ここで止めないとプロセスごと落ちる
        if (!res.headersSent) res.writeHead(400);
        res.end();
      }
    });
  }

  const FLOOR_ROUTES = new Set(['/instruction', '/instruction/status', '/instruction/next', '/answer-read', '/decision', '/decision-resolve', '/estimate', '/estimate/update', '/deliverable', '/deliverable-open', '/deliverable-reveal', '/deliverable-undo', '/deliverable-dismiss', '/deliverable-approve', '/deliverable-reject', '/deliverable-posted', '/deliverable-unposted', '/answer', '/answer-cancel']);
  function route(req, res, isRemote = false) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    // プロジェクトは ?project=(省略は demo)。登録されていなければ、プロジェクトごとの経路は 404
    // 標準の表示の /projects は、プロジェクトIDの代わりに別名(project-…)を渡す。別名でも引ける
    const projParam = url.searchParams.get('floor') ?? url.searchParams.get('project') ?? DEFAULT_PROJECT;
    // 遠隔は本物のプロジェクトID(既定の demo を除く)では引かない。無いIDと同じ 404 にして、名前の当てずっぽうで実在を確かめられないようにする
    const realIdFromRemote = isRemote && projParam !== DEFAULT_PROJECT && floorReg.floors.has(projParam) && !floorReg.byKey(projParam);
    let proj = realIdFromRemote ? undefined : floorReg.byParam(projParam);
    // 階ごとに分かれる欄への操作(指示・判断・成果物・見積・承認の受け取りなど)。階の指定(?floor=)が無いときは、道具が送った作業フォルダ(?cwd=)から階を決め、
    // それも無ければ(本番)断る。demo に落とさず、見えない階に溜めない(設計書 floor-design.md 11章 (2)(4))
    let floorRefusal = null;
    if (FLOOR_ROUTES.has(p) && !url.searchParams.has('floor') && !url.searchParams.has('project')) {
      if (url.searchParams.has('cwd') && isRemote) {
        // スマホ(遠隔)は作業フォルダから階を引かない(フォルダの有無を探る穴・表示中の階の鍵なしの送信になる)。鍵が無ければ断る。断りの返事は合言葉の確認のあと
        proj = undefined; floorRefusal = '階の指定がありません(スマホからは表示中の階のキーが要ります)';
      } else if (url.searchParams.has('cwd')) {
        // 他サイト由来は、cwd を fs に渡す前(階の引き当て・隠れた階を出す前)に断る(SR-1)
        if (crossSite(req)) { res.writeHead(403); res.end(); return; }
        const t = floorReg.floorOfToolPlace(url.searchParams.get('cwd'));
        if (t.floor) { proj = t.floor; if (req.method === 'POST' && ['/deliverable', '/decision', '/estimate', '/estimate/update'].includes(p)) floorReg.markActive(t.floor); } else { proj = undefined; floorRefusal = t.reason ?? '階を決められません'; }
      } else if (strictFloors) { proj = undefined; floorRefusal = '階の指定がありません(画面の操作は表示中の階のキー、道具は作業フォルダが要ります)'; }
    }
    // 指示の送受信は PC 側(127.0.0.1)だけ。遠隔は合言葉があっても常に 403
    // 承認の操作は遠隔(スマホ)からは常に 403(合言葉があっても)。記録は残す
    if (isRemote && (p.startsWith('/approval') || p.startsWith('/approve-'))) { approvals.logRefused('gate-remote'); res.writeHead(403); res.end(); return; }
    if (isRemote && ((p === '/instruction' && req.method !== 'POST') || p.startsWith('/instruction/') || p === '/answer-read' || p === '/decision' || p === '/answer' || p === '/answer-cancel' || p === '/decision-resolve' || p === '/estimate' || p === '/estimate/update' || p === '/deliverable' || p === '/deliverable-open' || p === '/deliverable-reveal' || p === '/deliverable-undo' || p === '/deliverable-dismiss' || p === '/deliverable-approve' || p === '/deliverable-reject' || p === '/deliverable-posted' || p === '/deliverable-unposted' || p === '/commands' || p === '/command' || p === '/tree' || p === '/browse' || p === '/project-root' || p === '/name-check' || p === '/floor-settings' || p === '/building-settings' || p === '/demo-event')) { res.writeHead(403); res.end(); return; }
    if (isRemote) {
      if (!remote || !remoteGate(req, res, url)) return;
      if (p === '/health' || p === '/remote-info' || LOCAL_ONLY_ROUTES.some(([pre]) => p.startsWith(pre))) { res.writeHead(404); res.end(); return; }
    } else {
      const hostHeader = String(req.headers.host ?? '');
      if (hostHeader !== `127.0.0.1:${listenPort}` && hostHeader !== `localhost:${listenPort}`) {
        res.writeHead(403); res.end(); return;
      }
    }
    if (floorRefusal !== null) { refuseFloor(res, floorRefusal); return; }
    if (req.method === 'GET' && p === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, clients: clients.size, pid: process.pid }));
    } else if (req.method === 'POST' && (p === '/approval' || p === '/approval-check' || p === '/approve-step' || p === '/approve-confirm' || p === '/approve-cancel')) {
      handleApproval(req, res, p, isRemote, url);
    } else if (req.method === 'POST' && p === '/event') {
      handleEventPost(req, res);
    } else if (req.method === 'POST' && p === '/instruction') {
      if (proj) proj.handleInstructionPost(req, res, isRemote); else notFound(res);
    } else if (req.method === 'POST' && p === '/answer-read') {
      if (proj) proj.handleAnswerRead(req, res); else notFound(res);
    } else if (req.method === 'POST' && p === '/decision') {
      if (proj) proj.handleDecisionPost(req, res); else notFound(res);
    } else if (req.method === 'POST' && (p === '/estimate' || p === '/estimate/update')) {
      if (proj) proj.handleEstimatePost(req, res, p === '/estimate/update'); else notFound(res);
    } else if (req.method === 'POST' && p === '/deliverable') {
      if (proj) proj.handleDeliverablePost(req, res); else notFound(res);
    } else if (req.method === 'POST' && (p === '/deliverable-open' || p === '/deliverable-reveal' || p === '/deliverable-undo' || p === '/deliverable-dismiss' || p === '/deliverable-approve' || p === '/deliverable-reject' || p === '/deliverable-posted' || p === '/deliverable-unposted')) {
      // 撮影モード(画面共有・録画向け。Cookie std か OFFICE_MASK_NAMES=1)からは、ファイルを開く・承認などの操作を受けない(画面もボタンを出さない)
      if (maskNames || cookieOf(req, VIEW_COOKIE) === 'std') { res.writeHead(403); res.end(); return; }
      if (proj) proj.handleDeliverableAct(req, res, p); else notFound(res);
    } else if (req.method === 'POST' && p === '/decision-resolve') {
      if (proj) proj.handleDecisionResolve(req, res); else notFound(res);
    } else if (req.method === 'POST' && p === '/answer') {
      if (proj) proj.handleAnswerPost(req, res); else notFound(res);
    } else if (req.method === 'POST' && p === '/answer-cancel') {
      if (proj) proj.handleAnswerCancel(req, res); else notFound(res);
    } else if (req.method === 'POST' && p === '/tts') {
      handleTtsPost(req, res, isRemote);
    } else if (req.method === 'GET' && p === '/voicevox/speakers') {
      // 声を名前で選ぶための一覧。PC の画面だけ。エンジンが動いていなければ 503
      if (isRemote || crossSite(req)) { res.writeHead(403); res.end(); return; }
      // 声の名前は読み上げエンジン(手元の VOICEVOX)の製品の名前で、利用者のデータではない。標準の表示でも、文字だけの短い名前に限って送る
      const voiceName = (v) => (typeof v === 'string' && /^[\p{L}\p{N}ー・ ()（）]{1,40}$/u.test(v) ? v : '');
      tts.speakers().then((list) => { res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(outbound({ speakers: list.map((sp) => ({ name: voiceName(sp.name), styles: sp.styles.map((st) => ({ name: voiceName(st.name), id: st.id })) })) }, res))); }).catch(() => { res.writeHead(503); res.end(); });
    } else if (p === '/voicevox' || p === '/voicevox/start' || p === '/voicevox/stop') {
      const action = p === '/voicevox' ? 'status' : p.slice('/voicevox/'.length);
      if (req.method !== (action === 'status' ? 'GET' : 'POST')) { res.writeHead(405); res.end(); return; }
      handleVoicevox(req, res, isRemote, action).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end(); } });
    } else if (req.method === 'POST' && p === '/command') {
      handleCommandPost(req, res);
    } else if (req.method === 'GET' && p === '/commands') {
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(outbound(runner.list(), res)));
    } else if (req.method === 'GET' && p === '/tree') {
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      const masked = !isOwn(res);
      const refRel = masked && url.searchParams.has('ref') ? viewRefs.get(url.searchParams.get('ref')) : undefined;
      if (masked && url.searchParams.has('ref') && refRel === undefined) { res.writeHead(404); res.end(); return; }
      const r = proj?.info.root ? listTree(proj.info.root, refRel ?? url.searchParams.get('path') ?? '') : { status: 404 };
      if (masked && r.body) {
        // 標準の表示: 応答に名前は出さず、画面の移動は ref で行う
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ...maskTree(r.body, viewRefs), rootName: '' })); // 標準の表示はフォルダ名を送らない
        return;
      }
      if (r.body?.entries) r.body.entries = r.body.entries.map((e) => ({ ...e, name: outbound(e.name, res) })); // 一覧の名前も出口を通す(名前マスク時のみ変わる)
      if (r.body) r.body.rootName = outbound(path.basename(proj.info.root) || proj.info.root, res); // 画面の見出し用(フォルダ名だけ。フルパスは出さない)
      res.writeHead(r.status, r.body ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } : {});
      res.end(r.body ? JSON.stringify(r.body) : undefined);
    } else if (req.method === 'GET' && p === '/browse') {
      // 「フォルダを選ぶ」用。フォルダ名だけを返す(絶対パス指定。空なら一番上)。PC の画面だけ。名前を伏せる設定(maskNames)では、実際のフォルダ名が並ぶので使えない
      if (crossSite(req) || maskNames) { res.writeHead(403); res.end(); return; }
      // 表示は ~/… の形(ユーザー名を出さない)。受け取るときは ~ を本物のホームに戻す(内部では本物のパスを使う)
      // from=root で path が空なら、いまの基準フォルダの1つ上(兄弟フォルダが並ぶ所)から始める。開けなければ一番上
      const masked = !isOwn(res);
      // 標準の表示: 画面は場所を ref(サーバーが覚えている本物の場所)で指す。応答は名前を伏せた形
      let want;
      if (masked && url.searchParams.has('ref')) { want = viewRefs.get(url.searchParams.get('ref')); if (want === undefined) { res.writeHead(404); res.end(); return; } }
      else want = expandHome(url.searchParams.get('path') ?? '');
      let r = want === '' && url.searchParams.get('from') === 'root' && proj?.info.root ? browseDirs(path.dirname(path.resolve(proj.info.root))) : { status: 0 };
      if (r.status !== 200) r = browseDirs(want);
      res.writeHead(r.status, r.body ? { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } : {});
      res.end(r.body ? JSON.stringify(masked ? maskBrowse(r.body, viewRefs) : displayBrowse(r.body)) : undefined);
    } else if (req.method === 'POST' && p === '/project-root') {
      if (!proj) { notFound(res); return; }
      readSmallJson(req, res, 2048, (body) => {
        // 標準の表示は ref で、自分用の表示は ~/… の形のパスで受ける(本物のパスは画面に渡していない)
        const chosen = typeof body.ref === 'string' ? viewRefs.get(body.ref) : typeof body.root === 'string' ? expandHome(body.root) : body.root;
        const c = checkRootChoice(chosen);
        if (!c.ok) return json(res, 400, { ok: false, reason: c.reason });
        proj.setRosterFromFolder(c.root); // 社員の構成も、そのフォルダの担当(.claude/agents)に合わせる
        proj.info.root = c.root; // 基準フォルダは info を直接見ているので、成果物の登録先・ファイル一覧・hook の振り分けに即反映される
        let saved = true;
        try { if (!rootsFile) throw new Error('no file'); saveRootOverride(rootsFile, proj.info.id, c.root); } catch { saved = false; }
        json(res, 200, { ok: true, saved, rootName: isOwn(res) ? outbound(path.basename(c.root) || c.root, res) : '' });
      });
    } else if (req.method === 'GET' && p === '/instruction/status') {
      if (proj) proj.handleInstructionStatus(req, res); else notFound(res);
    } else if (req.method === 'GET' && p === '/instruction/next') {
      if (proj) proj.handleInstructionNext(req, res, url); else notFound(res);
    } else if (req.method === 'POST' && p === '/name-check') {
      // 日報カードの会社名などが、実際のプロジェクト名・フォルダ名に当たるかを答える(本物の名前はブラウザへ送らず、当たったかどうかだけ返す)
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      // 当てずっぽうの総当たりで名前を割り出せないよう、回数を制限する(超えたら 429。画面は安全側=当たった扱いにする)
      const nowMs = Date.now();
      nameCheckHits = nameCheckHits.filter((t0) => nowMs - t0 < 60_000);
      if (nameCheckHits.length >= 30) { res.writeHead(429); res.end(); return; }
      nameCheckHits.push(nowMs);
      readSmallJson(req, res, 2048, (body) => {
        const t = typeof body.text === 'string' ? body.text.toLowerCase() : '';
        const osUser = (() => { try { return os.userInfo().username; } catch { return ''; } })();
        const names = nameCheckTerms([...[...registry.values()].flatMap((i) => [i.name, i.id, i.root ? path.basename(i.root) : null]), osUser, path.basename(os.homedir() || '')]);
        json(res, 200, { hit: names.some((n) => t.includes(n)) });
      });
    } else if (req.method === 'GET' && p === '/projects') {
      // 登録済みプロジェクトの一覧(表示名・色と、PC の画面にだけ基準フォルダの名前。ルートのパスは出さない)
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      const alias = (i) => `プロジェクト${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;
      // デモでは、隠したサンプルのフロアを一覧に出さない(ビルの3フロアと件数を合わせる)。ふだんは従来どおり全件
      const listed = () => (demo ? [...projects.values()].filter((f) => !f.hidden) : [...projects.values()]);
      const hex = (c) => (typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c) ? c : null);
      // 標準の表示: 別名の id・「プロジェクトA」・色だけ(プロジェクト名・フォルダ名は送らない)
      if (isRemote || !isOwn(res)) { res.end(JSON.stringify(outbound(listed().map(({ info }, i) => ({ id: info.id === DEFAULT_PROJECT ? info.id : floorReg.aliasOf(info.id), name: alias(i), color: hex(info.color) })), res))); return; }
      res.end(JSON.stringify(outbound(listed().map(({ info }, i) => ({ id: isRemote || !isOwn(res) ? (info.id === DEFAULT_PROJECT ? info.id : floorReg.aliasOf(info.id)) : info.id, name: isRemote ? `プロジェクト${i < 26 ? String.fromCharCode(65 + i) : i + 1}` : info.name, color: info.color, ...(!isRemote && floorReg.folderNameOf(info.id) !== null ? { folderName: floorReg.folderNameOf(info.id), titleFromFolder: showFolderName } : {}) })), res)));
    } else if (req.method === 'POST' && (p === '/remote/enable' || p === '/remote/disable')) {
      // PC 本人の画面(127.0.0.1・同一オリジン・自分用の表示)だけ。遠隔(スマホ)は remoteGate が先に 403 にする
      const o = req.headers.origin;
      if (isRemote || !isOwn(res) || crossSite(req) || !(o === `http://127.0.0.1:${listenPort}` || o === `http://localhost:${listenPort}`)) { res.writeHead(403); res.end(); return; }
      (p === '/remote/enable' ? setRemoteOn() : setRemoteOff()).then((ok) => {
        res.writeHead(ok ? 200 : 409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok, remote: remoteView(false, true) })); // 自分用の応答なので URL を含む(/remote-info と同じ扱い。伏せ字を通さない)
      }).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
    } else if (req.method === 'GET' && p === '/remote-info') {
      // 遠隔が無効(OFFICE_REMOTE=1 なし)でも 404 にしない(画面の開発者ツールに赤いエラーが出るため)。無効であることを返す
      if (!remoteAllowed) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify({ enabled: false, url: null })); return; }
      if (crossSite(req)) { res.writeHead(403); res.end(); return; } // 合言葉入りの URL を返すので、他サイトのページからは読ませない
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      // 公開用スクリーンショットの設定(maskNames と標準の表示)では、合言葉入りの URL を画面に渡さない(QR が写らない)
      if (remote && isOwn(res)) openQr();
      const own = isOwn(res);
      const body = { url: remote && own ? `http://${remote.host}:${remote.port}/?k=${remote.token}` : null, ...(remote && own ? { qrSvg: qrSvgOf(`http://${remote.host}:${remote.port}/?k=${remote.token}`) } : {}) };
      // Tailscale の状態(読むだけ)。撮影・標準の表示には出さない(状態の詳細も写さない)
      if (!own) { res.end(JSON.stringify(body)); return; }
      tsRead().then((t) => tailscaleView(t, { port: remote?.port })).catch(() => null).then((tailscale) => res.end(JSON.stringify(tailscale ? { ...body, tailscale } : body)));
    } else if (p === '/building' || p === '/building/events' || p === '/building/share-snapshot' || p === '/building/timeline') {
      // ビル全体(許可リスト版だけ。自分用の表示でも、フォルダ名を足す以外は同じ)。シェア画像・日報・タイムラプスの元データもここ
      if (req.method !== 'GET') { res.writeHead(405); res.end(); return; }
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      const entries = entriesNow();
      const b = internalBuilding(entries);
      if (p === '/building') allowed(res, 200, isOwn(res) ? publicBuilding(b, { own: true }) : isRemote ? publicBuilding(b, { phone: true }) : shootMaskBuilding(publicBuilding(b), { company: DEFAULT_COMPANY, fictionName }));
      else if (p === '/building/share-snapshot') { const d = publicDaily(tracker.daily(entries), { company: b.company, staffTotal: b.staffTotal, tokensTotal: b.tokensTotal }); allowed(res, 200, isOwn(res) || isRemote ? d : shootMaskDaily(d, { company: DEFAULT_COMPANY, fictionName })); }
      else if (p === '/building/timeline') { const t = publicTimeline(tracker.timeline(entries, { demoFill: demo })); allowed(res, 200, isOwn(res) || isRemote ? t : shootMaskTimeline(t, { fictionName })); }
      else {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
        sendBuilding(res, isOwn(res) ? publicBuilding(b, { own: true }) : isRemote ? publicBuilding(b, { phone: true }) : shootMaskBuilding(publicBuilding(b), { company: DEFAULT_COMPANY, fictionName }));
        buildingClients.set(res, { remote: isRemote });
        req.on('close', () => buildingClients.delete(res));
      }
    } else if (p === '/floor-settings' || p === '/building-settings') {
      // 設定(フロア名・社名)。PC の画面だけ。他サイト・遠隔・画面の Cookie が無い要求は 403
      if (isRemote || crossSite(req) || !uiCookies.has(cookieOf(req, UI_COOKIE))) { res.writeHead(403); res.end(); return; }
      const isFloor = p === '/floor-settings';
      const target = isFloor && url.searchParams.has('floor') ? floorReg.byParam(url.searchParams.get('floor')) : null;
      if (isFloor && !target) { res.writeHead(404); res.end(); return; }
      const current = () => (isFloor ? { name: floorReg.nameOf(target.info.id), color: floorReg.colorOf(target.info.id) ?? '', hint: FLOOR_NAME_HINT } : { company: floorReg.company(), hint: COMPANY_HINT });
      if (req.method === 'GET') { allowed(res, 200, current()); return; }
      if (req.method !== 'POST') { res.writeHead(405); res.end(); return; }
      if (approvalGateReason(req, isRemote)) { res.writeHead(403); res.end(); return; }
      readSmallJson(req, res, 1024, (body) => {
        if (isFloor && 'color' in body && !('name' in body)) {
          if (typeof body.color !== 'string' || floorReg.setFloorColor(target.info.id, body.color) === null) { allowed(res, 400, { error: 'invalid' }); return; }
          scheduleBuildingPush();
          allowed(res, 200, current());
          return;
        }
        const value = isFloor ? body.name : body.company;
        // 実在の名前(プロジェクト名・フォルダ名・ユーザー名)に当たる値は、スクショ・シェア画像に写らないよう受けない
        const t = typeof value === 'string' ? value.toLowerCase() : '';
        const osUser = (() => { try { return os.userInfo().username; } catch { return ''; } })();
        // 付けた名前は自分用の表示・自分用のシェア画像・遠隔に出る(撮影モードは架空の名前)ので、フォルダ名・プロジェクト名・ユーザー名に当たる値は断る
        const realTerms = nameCheckTerms([...[...registry.values()].flatMap((i) => [i.name, i.id, i.root ? path.basename(i.root) : null]), osUser, path.basename(os.homedir() || '')]);
        if (t && realTerms.some((n) => t.includes(n))) { allowed(res, 400, { error: 'real-name' }); return; }
        const saved = isFloor ? (value === '' ? floorReg.clearFloorName(target.info.id) : floorReg.setFloorName(target.info.id, value)) : floorReg.setCompany(value);
        if (saved === null) { allowed(res, 400, { error: 'invalid' }); return; }
        if (isFloor) target.pushSnapshot(); else for (const f of projects.values()) f.pushSnapshot();
        scheduleBuildingPush();
        allowed(res, 200, current());
      });
    } else if (req.method === 'POST' && p === '/demo-event') {
      // デモ用の流し込み(架空のイベントを demo-1〜3 に入れる)。デモの起動のときだけ。ブラウザ由来は 403
      const f = demo && url.searchParams.has('floor') ? floorReg.byKey(url.searchParams.get('floor')) : null;
      if (!f || !f.demo) { notFound(res); return; }
      if (req.headers.origin !== undefined || crossSite(req)) { res.writeHead(403); res.end(); return; }
      readSmallJson(req, res, BODY_MAX, (body) => {
        const ev = sanitizeEvent(body);
        if (!ev) { res.writeHead(400); res.end(); return; }
        delete ev.project; delete ev.cwd;
        f.ingest(ev, res);
        f.addDemoUsage(ev);
      });
    } else if (req.method === 'GET' && p === '/share-snapshot') {
      // シェア画像(日報カード)の元データ。自分用の表示でも、標準の表示と同じ許可リストの snapshot だけを渡す
      if (!proj) { notFound(res); return; }
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      // 評価はシェア画像に使わない(点数でも、外に出る画像の元データには入れない)
      const { evaluations: _evals, ...shareSnap } = proj.snap(isRemote);
      const shared = publicMessage('snapshot', shareSnap, policyFor(proj.id));
      // 自分用の表示は設定した社名・フロア名のまま(フォルダ名由来の名前は画像に使わない)。撮影モードは架空の名前
      res.end(JSON.stringify(exportRedact(isOwn(res) || isRemote ? { ...shared, company: floorReg.company(), title: floorReg.nameOf(proj.id) } : decorate('snapshot', shared, proj.id, res, false))));
    } else if (req.method === 'GET' && p === '/meetings') {
      // 議事録の一覧。自分用(この PC の自分用の表示)だけ意見・全項目つき。標準・撮影・スマホは固定文と数だけ(public-view と同じ許可リスト)
      if (!proj) { notFound(res); return; }
      if (crossSite(req)) { res.writeHead(403); res.end(); return; }
      const own = !isRemote && isOwn(res);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(outbound(proj.meetingsBody(own), res)));
    } else if (req.method === 'GET' && p === '/events') {
      if (!proj) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      clients.set(res, { remote: isRemote, project: proj.id });
      send(res, 'snapshot', proj.snap(isRemote), proj.id);
      req.on('close', () => clients.delete(res));
    } else if (req.method === 'GET') {
      if (p === '/') {
        // 承認の操作に使う Cookie(PC のブラウザにだけ。遠隔には渡さない)
        const set = [];
        if (!isRemote && !uiCookies.has(cookieOf(req, UI_COOKIE))) { const v = crypto.randomBytes(24).toString('hex'); uiCookies.add(v); if (uiCookies.size > 20) uiCookies.delete(uiCookies.values().next().value); set.push(`${UI_COOKIE}=${v}; Path=/; HttpOnly; SameSite=Strict`); }
        // この PC で開いたときは、最初から自分用の表示(まだ選んでいないときだけ。撮影モードの std はそのまま)。画面のボタンが書き換えるので HttpOnly にしない
        if (!isRemote && !maskNames && cookieOf(req, VIEW_COOKIE) === null) set.push(`${VIEW_COOKIE}=own; Path=/; Max-Age=31536000; SameSite=Strict`);
        // 標準の表示に固定する起動(OFFICE_MASK_NAMES=1。テレビ・画面共有向け)では、画面の印も「撮影モード中」にそろえる(この起動の間だけの Cookie)
        if (!isRemote && maskNames && cookieOf(req, VIEW_COOKIE) !== 'std') set.push(`${VIEW_COOKIE}=std; Path=/; SameSite=Strict`);
        return serveFile(res, 'public', 'index.html', set.length ? { 'Set-Cookie': set } : {});
      }
      if (p === '/shared/redact.mjs') return serveFile(res, 'lib', 'redact.mjs'); // 画面と同じ伏せ字の実装(1ファイルだけ配る)
      for (const [prefix, root] of [...STATIC_ROUTES, ...(isRemote ? [] : LOCAL_ONLY_ROUTES)]) {
        if (p.startsWith(prefix) && p.length > prefix.length) {
          let rel;
          try { rel = decodeURIComponent(p.slice(prefix.length)); } catch { return notFound(res); }
          return serveFile(res, root, rel);
        }
      }
      if (!dispatchExt(req, res, url, proj, isRemote)) notFound(res);
    } else {
      if (!dispatchExt(req, res, url, proj, isRemote)) { res.writeHead(405); res.end(); }
    }
  }

  // 遠隔用の待ち受けを足す。host はこの PC の Tailscale の宛先だけを渡す(0.0.0.0 は断る)
  function enableRemote({ host: rHost, token, generation = 0, allowedHosts = [], port: rPort = listenPort }) {
    if (remote || !remoteAllowed) return Promise.resolve(false);
    if (!rHost || rHost === '0.0.0.0' || rHost === '::' || typeof token !== 'string' || token.length < 16) return Promise.resolve(false);
    const rs = http.createServer(handler(true));
    return new Promise((resolve) => {
      rs.once('error', () => resolve(false));
      rs.listen(rPort, rHost, () => {
        openQr();
        remote = { host: rHost, token, generation: Number.isInteger(generation) && generation > 0 ? generation : 0, allowedHosts, port: rs.address().port, server: rs };
        resolve(true);
      });
    });
  }

  const pushAllSnaps = () => { for (const pr of projects.values()) pr.pushSnapshot?.(); };
  // 内部の watcher に渡す口。口が開いたら画面へ知らせる
  const remoteHandle = { remotePort: () => remote?.port ?? null, enableRemote: async (o) => { const ok = await enableRemote(o); if (ok) pushAllSnaps(); return ok; } };
  const startWatch = () => {
    if (remoteWatch || !remoteDir) return null;
    remoteWatch = startRemoteWatcher(remoteHandle, remoteDir, { env: { ...process.env, OFFICE_REMOTE: '1' }, findIp: remoteFindIp, ...(remoteListenPort === undefined ? {} : { port: remoteListenPort }) });
    return remoteWatch;
  };
  async function setRemoteOn() {
    if (!remoteDir) return false; // 合言葉の置き場が無い起動(テスト・組み込み)では有効にしない
    remoteAllowed = true;
    try { writeRemoteSetting(true); } catch { remoteAllowed = false; return false; }
    const t = startWatch();
    await t?.first;
    openQr();
    pushAllSnaps();
    return true;
  }
  async function setRemoteOff() {
    remoteAllowed = false;
    if (remoteWatch) { clearInterval(remoteWatch); remoteWatch = null; }
    if (remote) { const r = remote; remote = null; r.server.close(); r.server.closeAllConnections(); }
    let ok = true;
    try { writeRemoteSetting(false); } catch { ok = false; }
    openQr();
    pushAllSnaps();
    return ok;
  }

  return extReady.then(() => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      listenPort = server.address().port;
      if (remoteAllowed) startWatch(); // 環境変数かこれまでの設定で最初からオン
      resolve({
        port: listenPort,
        enableRemote,
        remotePort: () => remote?.port ?? null,
        remoteManaged: true, // 遠隔の待ち受けの監視(Tailscale 探し)は本体の中で動く。起動用の外側の watcher は不要(二重にしない目印)
        // デモ: 架空のイベントを、demo-1〜3 のフロアへ入れる(デモの起動のときだけ)
        demoIngest: (key, ev) => { const f = demo ? floorReg.byKey(key) : null; if (!f?.demo) throw new Error('demo floor only'); const e = sanitizeEvent(ev); if (!e) throw new Error('bad event'); delete e.project; delete e.cwd; delete e.launchDir; delete e.sid; delete e.dk; f.ingest(e); f.addDemoUsage(e); },
        floorKeys: () => floorReg.visible().map((f) => f.key),
        close: () => new Promise((r) => {
          for (const proj of projects.values()) proj.close();
          timers.clearInterval(buildingTick);
          timers.clearInterval(meetTick);
          timers.clearInterval(pcTick);
          if (buildingTimer) timers.clearTimeout(buildingTimer);
          for (const c of buildingClients.keys()) c.end();
          buildingClients.clear();
          voicevox.dispose?.(); // このツールが起動した VOICEVOX は残さない
          for (const c of clients.keys()) c.end();
          clients.clear();
          if (remoteWatch) { clearInterval(remoteWatch); remoteWatch = null; }
          remote?.server.close();
          remote?.server.closeAllConnections();
          server.close(() => r());
          server.closeAllConnections();
        }),
      });
    });
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.OFFICE_PORT ?? 4317);
  // 3D 表示に使う three が無いと画面が真っ白になる。起動前に案内して止める
  if (!fs.existsSync(THREE_DIR)) {
    console.error('node_modules がありません(または不完全です)。このフォルダで `npm ci` を実行してから、もう一度起動してください。');
    process.exit(1);
  }
  let handle;
  try {
    handle = await startServer({ port, narrowTranscripts: true, strictFloors: true, userAgentsDir: userAgentsDirOf(), dataDir: DATA_DIR, remoteDir: process.env.OFFICE_DATA_DIR ? DATA_DIR : here });
  } catch (e) {
    if (e?.code === 'EADDRINUSE') console.error(`${port}は使用中です。OFFICE_PORT=… で変更してください(hookやtoolsにも同じ指定が必要)。すでに起動していないかも確認してください。`);
    else if (e?.code === 'ERR_MODULE_NOT_FOUND') console.error(`必要なモジュールが見つかりません。\`npm ci\` を実行してください: ${e.message}`);
    else console.error(`起動できませんでした: ${e?.message ?? e}`);
    process.exit(1);
  }
  console.log(`Mimamori: http://127.0.0.1:${handle.port}/`);
  // 遠隔の watcher は startServer の中で動く(OFFICE_REMOTE=1、または画面の「スマホで見る」で保存した設定のとき最初から)
  if (isRemoteEnabled()) console.log('Mimamori: スマホ用の遠隔は有効です(OFFICE_REMOTE=1)。Tailscale が見つかると URL と合言葉が出ます。人に見せないでください');
  else console.log('Mimamori: スマホ用の遠隔は、画面の「スマホで見る」を押すか、環境変数 OFFICE_REMOTE=1 で有効にします(保存した設定があればそれに従います)');
}
