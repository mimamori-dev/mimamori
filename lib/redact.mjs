// 伏せ字の共通実装(サーバーと画面で同じファイルを使う。node の組み込みモジュールに依存しない)。
// 画面へは office-server が /shared/redact.mjs として同じファイルを配る(二重実装しない)。
// どの関数も冪等: 伏せた結果にもう一度かけても変わらない(伏せ字の文言は、どの規則にも当たらない形にしてある)。

export const MASK = '(伏せ字)';
export const MONEY_LABEL = '(金額)';
const PATH_MASK = '(パス)';
export const LABEL = {
  mail: '(メール)',
  tailscale: '(Tailscaleアドレス)',
  lan: '(社内アドレス)',
  user: '(ユーザー)',
  task: '(タスク通知)',
  system: '(システム通知)',
  tag: '(内部タグ)',
  agent: '(担当からの報告)',
};

// ---- コマンド全文 → 種別だけ ----
// 先頭の語(実行ファイル名)だけを残す。環境変数の代入・sudo 等の前置きは飛ばす。読めなければ「その他」
export function commandKind(cmd) {
  const words = String(cmd ?? '').trim().split(/\s+/);
  for (const w0 of words) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w0) || /^(sudo|env|time|nohup|call|start)$/i.test(w0) || w0 === '&' || w0 === '.') continue;
    const base = w0.replace(/^["'`(]+|["'`);]+$/g, '').split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1|sh|mjs|js|py)$/i, '').toLowerCase();
    return /^[a-z0-9][a-z0-9._-]{0,19}$/.test(base) ? base : 'その他';
  }
  return 'その他';
}
export const commandLabel = (cmd) => `コマンド(${commandKind(cmd)})`;
// 標準の表示: 種別は、よく知られた実行ファイル名だけ残す。パスの最後の名前(フォルダ名・プロジェクト名)や独自の名前は「その他」(冪等)
const KNOWN_KINDS = new Set('git npm npx node pnpm yarn bun deno python python3 py pip pip3 pytest uv ls dir cat type cd rm rmdir del mv cp copy move mkdir echo curl wget ssh scp rsync grep rg find sed awk head tail wc sort touch diff patch jq tar zip unzip chmod chown kill taskkill sudo make cargo go dotnet java javac tsc eslint prettier vitest jest docker gh brew apt apt-get choco winget scoop robocopy xcopy reg schtasks powershell pwsh bash sh zsh cmd code open start explorer set export test tree which where ping ipconfig tasklist netstat'.split(' '));
export const safeKinds = (s) => String(s).replace(/(コマンド実行|コマンド|Bash|PowerShell)\(([^()\n]*)\)/g, (m, head, k) => (k === 'その他' || KNOWN_KINDS.has(k) ? m : `${head}(その他)`));

// ---- XML 風タグ(内部の通知・指示)とその中身 → 要約 ----
const KNOWN_TAGS = 'agent-message|teammate-message|task-notification|system-reminder|command-name|command-message|command-args|local-command-stdout|local-command-stderr|local-command-caveat|user-prompt-submit-hook|tool_use_error|tool-use-error|function_results|antml:[a-z_]+';
const tagSummary = (name, inner) => {
  if (/^task-notification$/i.test(name)) {
    const st = /<status>\s*([a-z_]{1,20})\s*<\/status>/i.exec(inner)?.[1];
    return st ? `(タスク通知: ${st.toLowerCase()})` : LABEL.task;
  }
  if (/^system-reminder$/i.test(name)) return LABEL.system;
  if (/^(?:agent|teammate)-message$/i.test(name)) return LABEL.agent; // from="担当ID" を画面に出さない
  return LABEL.tag;
};
const CLOSED_TAG = new RegExp(`<(${KNOWN_TAGS})(?:\\s[^>]*)?>([\\s\\S]*?)</\\1\\s*>`, 'gi');
// 閉じる前に切れたもの(120字・24字などで切った表示用の文)は、開きタグから、閉じ括弧・行末までを要約にする
const OPEN_TAG = new RegExp(`<(${KNOWN_TAGS})\\b[^』」\\n]*(?:\\n[ \\t]*>)?`, 'gi'); // 開きタグの「>」だけが次の行に分かれた形も
// HTML エスケープされた形(&lt;task-notification&gt;)は、既知のタグ名のときだけ元に戻してから伏せる
const ESC_TAG = new RegExp(`&lt;(\\/?(?:${KNOWN_TAGS}))`, 'gi');
const STRAY_CLOSE = new RegExp(`</(?:${KNOWN_TAGS})\\s*>`, 'gi');
// 名前のハイフンやアンダースコア入りの未知のタグ(<some-internal-tag>…</some-internal-tag>)も、対になっていれば伏せる
const GENERIC_PAIR = /<([a-z][a-z0-9]*[-_][a-z0-9_-]*)(?:\s[^>]*)?>([\s\S]*?)<\/\1\s*>/gi;

// 切り詰めで閉じる前に途切れた開きタグ名(<task-notifica)。既知タグ名の先頭と一致するものだけ
const KNOWN_TAG_NAMES = KNOWN_TAGS.split('|').filter((t) => !t.includes('['));
// 切り詰めの「…」が付いた形(<task-notifi…)も同じ扱い
const TAG_FRAGMENT = /<([a-z][a-z_:-]{3,})…?$/i;
const tagFragment = (s) => s.replace(TAG_FRAGMENT, (m, n) => (KNOWN_TAG_NAMES.some((t) => t.toLowerCase().startsWith(n.toLowerCase())) ? LABEL.tag : m));

export function redactTags(input) {
  let s = String(input);
  if (s.includes('&')) { const u = s.replace(ESC_TAG, '<$1'); if (u !== s) s = u.replace(/&gt;/gi, '>'); }
  return tagFragment(s
    .replace(CLOSED_TAG, (_m, name, inner) => tagSummary(name, inner))
    .replace(GENERIC_PAIR, (_m, name, inner) => tagSummary(name, inner))
    .replace(OPEN_TAG, (_m, name) => tagSummary(name, ''))
    .replace(STRAY_CLOSE, ''));
}
// ---- 認証情報 ----
const SECRET_RULES = [
  // Webhook の URL そのものが秘密(Slack・Discord・Teams・Zapier など)。全文を伏せる
  [/\bhttps?:\/\/(?:hooks\.slack\.com\/(?:services|triggers|workflows)|(?:[\w-]+\.)?discord(?:app)?\.com\/api\/webhooks|outlook\.office(?:365)?\.com\/webhook|[\w-]+\.webhook\.office\.com|hooks\.zapier\.com\/hooks|api\.telegram\.org\/bot)[^\s"'`<>)』」]*/gi, MASK],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, MASK],
  // KEY=値 / "token": "値"(名前は残し、値だけ伏せる)
  [/\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE)[A-Za-z0-9_]*)(\s*[=:]\s*)(?!\(伏せ字\))("[^"\n]*"|'[^'\n]*'|[^\s"',;&]{6,})/gi, (_m, k, sep) => `${k}${sep}${MASK}`],
  [/(["'](?:api[_-]?key|token|secret|password|access[_-]?key)["']\s*:\s*)(?!["']\(伏せ字\))("[^"\n]*"|'[^'\n]*')/gi, (_m, k) => `${k}"${MASK}"`],
  [/\b(Bearer|Basic)\s+(?!\(伏せ字\))[A-Za-z0-9._~+/=-]{8,}/gi, (_m, k) => `${k} ${MASK}`],
  // 環境変数の形(大文字の名前)は、値が短くても伏せる
  [/\b([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE)[A-Z0-9_]*)(\s*=\s*)(?!\(伏せ字\))[^\s"',;&]+/g, (_m, k, sep) => `${k}${sep}${MASK}`],
  [/(合言葉)(?!\(伏せ字\))[A-Za-z0-9_-]{3,}/g, (_m, k) => `${k}${MASK}`], // 区切りなしで続く値(合言葉abc)
  // 合言葉(遠隔の URL の ?k= も含む)
  [/([?&](?:k|key|token|access_token)=)(?!\(伏せ字\))[^\s&"'#』」)]+/gi, (_m, k) => `${k}${MASK}`],
  [/(合言葉\s*(?:は|[:：=]|\s)\s*[「『"']?)(?!\(伏せ字\))[^\s」』"'、。,;]{2,}/g, (_m, k) => `${k}${MASK}`],
  [/\bsk-ant-[A-Za-z0-9_-]{2,}/g, MASK], // sk-ant- は切られた短い断片(sk-ant-ap)も伏せる(下の汎用規則は16字以上)
  // 「パスワードは hunter2」「暗証番号: 1234」のような文中の秘密(日本語の値も)
  [/((?:パスワード|パスコード|暗証番号|パスフレーズ|password|passwd)\s*(?:は|が|[:：=]|\s+is\s+)\s*[「『"']?)(?!\(伏せ字\))[^\s」』"'、。,;]{2,}/gi, (_m, k) => `${k}${MASK}`],
  [/\b(?:sk-ant|sk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|glpat|npm|pypi)[-_][A-Za-z0-9_-]{16,}/g, MASK],
  // 長さで切られた断片(ghp_FAKE など)も、先頭を残さない
  [/\b(?:ghp|gho|ghs|ghu|xox[abprs]|glpat)[-_][A-Za-z0-9_-]{2,}/g, MASK],
  [/\bgithub_pat_[A-Za-z0-9_]{2,}/g, MASK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MASK],
  // 長いランダム文字列(英字と数字が混ざる32字以上)。鍵・ハッシュ・トークンらしいもの
  [/(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/g, MASK],
  // 文字数で切られて末尾に鍵の頭だけが残った形(sk-ant・ghp_・github_pat_ など)。切り詰めの「…」・末尾の空白は許す
  [/(?<![A-Za-z0-9_-])(?:sk-(?:a(?:n(?:t(?:-[A-Za-z0-9_-]?)?)?)?)?|(?:gh[opsu]|xox[abprs]|glpat|npm|pypi)[-_][A-Za-z0-9_-]?|github_(?:p(?:a(?:t(?:_[A-Za-z0-9_]?)?)?)?)?)(?=…?\s*$)/g, MASK],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MASK], // JWT
  [/(^|[^A-Za-z0-9_])\.env(?:\.[A-Za-z0-9_.-]+)?(?![A-Za-z0-9_])/gi, (_m, pre) => `${pre}(伏せ字ファイル)`],
];
export const redactSecrets = (s) => SECRET_RULES.reduce((t, [re, to]) => t.replace(re, to), String(s));

// ---- URL ----
// user:pass@ の認証情報とクエリ(署名・トークンが載りやすい)を伏せる。ホストとパスは残す
const URL_USERINFO = /(\b[a-z][a-z0-9+.-]*:\/\/)(?!\(伏せ字\)@)[^\s\/@"'`<>]+@/gi;
const URL_QUERY = /(\bhttps?:\/\/[^\s"'`<>?#)]+)\?((?:\(伏せ字\)|[^\s"'`<>#)])+)/gi;
// 項目名は残し、値だけ伏せる(?k=… と同じ形。何度かけても同じ)
const maskQuery = (q) => q.split('&').map((p) => { const i = p.indexOf('='); return i < 0 ? (p === MASK ? p : MASK) : `${p.slice(0, i + 1)}${MASK}`; }).join('&');
// 共有サイト(GitHub 等)の URL は、ユーザー名・リポジトリ名が入るパス部分を伏せる(ホストだけ残す)。scp 形式(git@github.com:owner/repo.git)も同じ
const GIT_HOSTS = '(?:github\\.com|gitlab\\.com|bitbucket\\.org|codeberg\\.org|dev\\.azure\\.com|[\\w-]+\\.visualstudio\\.com|git\\.sr\\.ht)';
const GIT_URL = new RegExp(`(\\b(?:https?|ssh|git):\\/\\/(?:\\(伏せ字\\)@)?(?:www\\.)?${GIT_HOSTS}(?::\\d+)?)\\/(?!\\(伏せ字\\))[^\\s"'\`<>)』」]+`, 'gi');
const GIT_SCP = new RegExp(`(?<![\\w.-])[\\w.-]+@(${GIT_HOSTS}):(?!\\(伏せ字\\))[^\\s"'\`<>』」]+`, 'gi');
// データベースの接続先(ユーザー・パスワード・ホスト・DB 名)は全部伏せる
const DB_URL = /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqps?|mssql|sqlserver):\/\/)(?!\(伏せ字\)(?![\w@]))[^\s"'`<>)』」]+/gi;
export const redactUrls = (s) => String(s).replace(DB_URL, `$1${MASK}`).replace(URL_USERINFO, `$1${MASK}@`).replace(GIT_SCP, `${MASK}@$1:${MASK}`).replace(GIT_URL, `$1/${MASK}`).replace(URL_QUERY, (_m, base, q) => `${base}?${maskQuery(q)}`);

// ---- メール・Tailscale ----
// 文字数で切られた断片(taro@example / taro@e)も同じ扱い: ドメインの末尾(.com)が無くても、@ の前後に文字があれば伏せる
const MAIL = /[A-Za-z0-9._%+-]+[@＠][A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?:\.[A-Za-z]{2,})?/g;
// 迂回した書き方: taro(at)example.com / taro[at]example.com / taro(アットマーク)example.com
const MAIL_AT = /[A-Za-z0-9._%+-]+\s?[(\[（［]\s?(?:at|AT|アットマーク|＠)\s?[)\]）］]\s?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Tailscale の割り当ては 100.64.0.0/10(100.64〜100.127)と *.ts.net
const TS_IP = /(?<![\d.])100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}(?![\d])/g;
const TS_HOST = /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.ts\.net\b/gi;
// 私設アドレス(10.x / 172.16-31.x / 192.168.x)。社内の機器の位置が分かるので伏せる
const LAN_IP = /(?<![\d.])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d])/g;
export const redactNetwork = (s) => String(s).replace(TS_HOST, LABEL.tailscale).replace(TS_IP, LABEL.tailscale).replace(LAN_IP, LABEL.lan).replace(MAIL_AT, LABEL.mail).replace(MAIL, LABEL.mail);

// ---- OS のユーザー名入りパス → ~/… ----
// Windows(C:\Users\名前、JSON で二重になった \\、C:/ も)・Mac(/Users/名前)・Linux(/home/名前)・file:// URL
// 空白入りの名前(C:\Users\Jiro Suzuki\・OneDrive - 会社名\)は、区切りの手前まで1つの名前にする。区切りが続かない文の空白では切る
const WORD = '[^\\s"\'<>|*?\\\\/:]+';
const SEG = `(?:${WORD}(?: ${WORD}){1,5}(?=[\\\\/])|[^\\s"'<>|*?\\\\/]+)`;
const TAIL = `(?:[\\\\/]+${SEG})*`;
const WIN_PATH = new RegExp(`(?:file:\\/\\/(?:localhost)?\\/?)?\\b[A-Za-z]:(?:\\\\|\\/)+(?:Users|Documents and Settings)(?:\\\\|\\/)+${SEG}(${TAIL})`, 'gi');
const UNIX_PATH = new RegExp(`(?:file:\\/\\/(?:localhost)?|(?<![\\w.~/\\\\-]))\\/(?:Users|home)\\/${SEG}(${TAIL})`, 'g');
const TRAIL_PUNCT = /[.,;:!)\]』」、。…]+$/;
// collapse(撮影しても安全な標準の表示): ~ の下のフォルダ名・ファイル名は出さない(~/…)
const homePath = (m, tail, collapse = false) => {
  const punct = TRAIL_PUNCT.exec(m)?.[0] ?? '';
  const body = punct ? tail.slice(0, Math.max(0, tail.length - punct.length)) : tail;
  let rest = body.replace(/[\\/]+/g, '/').replace(/\/OneDrive - [^/]+/gi, '/OneDrive'); // OneDrive for Business の「- 会社名」は常に伏せる
  if (collapse && rest) rest = '/…'; // ~ の下のフォルダ名・ファイル名は出さない
  return `~${rest}${punct && body.length < tail.length ? punct : ''}`;
};
// Users 以外のドライブ(D:\work\x など)と UNC(\\server\share\x)。ホスト・共有名・途中のフォルダは出さず、最後の名前だけ残す
const NOT_MASKED = '(?!\\()'; // 伏せた結果「(パス)/…」にもう一度かけても変わらないように
const DRIVE_PATH = new RegExp(`(?:file:\\/\\/(?:localhost)?\\/?)?(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\|\\/)+${NOT_MASKED}(?!(?:Program|Windows|ProgramData)(?![^\\s\\\\/]))${SEG}(${TAIL})`, 'g');
const UNC_PATH = new RegExp(`(?<![A-Za-z0-9:\\\\])\\\\{2,}${NOT_MASKED}${SEG}(?:\\\\+${SEG})?(${TAIL})`, 'g');
const otherPath = (m, tail) => {
  const punct = TRAIL_PUNCT.exec(m)?.[0] ?? '';
  const segs = tail.replace(TRAIL_PUNCT, '').split(/[\\/]+/).filter(Boolean);
  return `${PATH_MASK}${segs.length ? `/${segs[segs.length - 1]}` : ''}${punct}`;
};
// 受信時に ~ 形にされた後のパス(~/secret-proj/main.py)。collapse のときだけ、フォルダ名を畳む(冪等)
const TILDE_PATH = new RegExp(`(?<![\\w.~/\\\\-])~((?:[\\\\/]+${SEG})+)`, 'g');
// WSL: /mnt/c/Users/名前/…(Windows のホームと同じ扱い)、\\wsl$\ディストロ\home\名前\… と \\wsl.localhost\…、環境変数で書いたホーム($HOME・%USERPROFILE% 等)
const LEAD = '(?<![\\w.~/\\\\-])';
const WSL_MNT_USER = new RegExp(`${LEAD}\\/mnt\\/[A-Za-z]\\/Users\\/${SEG}(${TAIL})`, 'gi');
const WSL_MNT_OTHER = new RegExp(`${LEAD}\\/mnt\\/[A-Za-z]\\/${NOT_MASKED}${SEG}(${TAIL})`, 'g');
// 先頭の区切りは0個以上(\\wsl$\… も \wsl$\… も wsl$\… も)。区切りは / でも \ でも
const SEP = '[\\\\/]';
const WSL_UNC_HOME = new RegExp(`(?<![A-Za-z0-9:.])${SEP}*wsl(?:\\$|\\.localhost)${SEP}+${SEG}${SEP}+(?:home|Users)${SEP}+${SEG}(${TAIL})`, 'gi');
const WSL_UNC_OTHER = new RegExp(`(?<![A-Za-z0-9:.])${SEP}*wsl(?:\\$|\\.localhost)${SEP}+${NOT_MASKED}${SEG}(${TAIL})`, 'gi');
// ドライブ名の無い Users\名前\… ・ home/名前/…(先頭の区切りは0個以上)。ドライブ付き・語の途中・URL のパスの途中は除く
const BARE_HOME = new RegExp(`(?<![\\w.~$%:/\\\\-])${SEP}*(?:Users|home|Documents and Settings)${SEP}+${SEG}(${TAIL})`, 'gi');
const ENV_HOME = new RegExp(`(?:\\$\\{?HOME\\}?|%(?:USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA)%|\\$env:(?:USERPROFILE|HOME|APPDATA|LOCALAPPDATA))(${TAIL})`, 'gi');
// 文字数で切られて、名前の手前で終わったホームのパス(…\Users や …/home/)。末尾にあるときだけ
const PATH_STUB = new RegExp(`(?<![\\w.~$%/\\\\-])(?:[A-Za-z]:)?${SEP}+(?:Users|home)${SEP}*$`, 'i');
// 全角の区切り(C:¥Users¥名前・C:＼Users＼名前)は、ドライブ付きのパスの中だけ半角にそろえる
const FW_PATH = /(?<![A-Za-z0-9])(?:[A-Za-z]:[¥＼／](?=[A-Za-z_])|[¥＼](?=(?:Users|home|Documents and Settings)[¥＼]))[^\s"'<>|*?]*/g;
const normFw = (s) => (/[¥＼／]/.test(s) ? s.replace(FW_PATH, (m) => m.replace(/[¥＼]/g, '\\').replace(/／/g, '/')) : s);
// URL エンコードしたパス(C%3A%5CUsers%5C名前%5C…)は、ユーザーのパスとして読めるときだけ元に戻す
const ENC_TOKEN = /[A-Za-z0-9._~%+\\/:-]*%(?:2[Ff]|5[Cc]|3[Aa])[A-Za-z0-9._~%+\\/:-]*/g;
const USER_PATH_LIKE = /(?:^|[\\/])(?:Users|home|mnt|Documents and Settings)[\\/]|^[A-Za-z]:[\\/]|^[\\/]?[A-Za-z]:[\\/]Users/i;
export const decodeEncodedPaths = (s) => (s.includes('%') ? s.replace(ENC_TOKEN, (t) => { try { const d = decodeURIComponent(t); return USER_PATH_LIKE.test(d) ? d : t; } catch { return t; } }) : s);
// Claude のプロジェクトフォルダ名の形(C--Users-名前-OneDrive-…・-Users-名前-…)。名前の切れ目が分からないので全体を伏せる
const HYPHEN_PATH = /(?<![A-Za-z0-9])(?:[A-Za-z]--|-)(?:Users|home)-[A-Za-z0-9_.-]+/gi;
// Cygwin・Git Bash(/cygdrive/c/Users/名前・/c/Users/名前)、macOS の外付けディスク(/Volumes/名前/Users/名前)、/root、他のユーザーのホスト(~名前/…)
const CYG_USER = new RegExp(`${LEAD}\\/(?:cygdrive\\/)?[A-Za-z]\\/Users\\/${SEG}(${TAIL})`, 'gi');
const CYG_OTHER = new RegExp(`${LEAD}\\/cygdrive\\/[A-Za-z]\\/${NOT_MASKED}${SEG}(${TAIL})`, 'g');
const VOL_USER = new RegExp(`${LEAD}\\/Volumes\\/${SEG}\\/(?:Users|home)\\/${SEG}(${TAIL})`, 'g');
const VOL_OTHER = new RegExp(`${LEAD}\\/Volumes\\/${NOT_MASKED}${SEG}(?:${TAIL})`, 'g');
const ROOT_HOME = new RegExp(`${LEAD}\\/root(?![A-Za-z0-9_.-])(${TAIL})`, 'g');
const TILDE_USER = new RegExp(`(?<![\\w.~/\\\\-])~[A-Za-z_][\\w.-]*(?=[\\\\/])(${TAIL})`, 'g');
export const redactPaths = (input, { collapse = false } = {}) => normFw(decodeEncodedPaths(String(input)))
  .replace(HYPHEN_PATH, PATH_MASK)
  .replace(WSL_MNT_USER, (m, tail) => homePath(m, tail, collapse))
  .replace(CYG_USER, (m, tail) => homePath(m, tail, collapse))
  .replace(VOL_USER, (m, tail) => homePath(m, tail, collapse))
  .replace(CYG_OTHER, otherPath)
  .replace(VOL_OTHER, PATH_MASK)
  .replace(ROOT_HOME, (m, tail) => homePath(m, tail, collapse))
  .replace(TILDE_USER, (m, tail) => homePath(m, tail, collapse))
  .replace(WSL_UNC_HOME, (m, tail) => homePath(m, tail, collapse))
  .replace(ENV_HOME, (m, tail) => homePath(m, tail, collapse))
  .replace(WSL_MNT_OTHER, otherPath)
  .replace(WSL_UNC_OTHER, otherPath)
  .replace(WIN_PATH, (m, tail) => homePath(m, tail, collapse))
  .replace(UNIX_PATH, (m, tail) => homePath(m, tail, collapse))
  .replace(BARE_HOME, (m, tail) => homePath(m, tail, collapse))
  .replace(TILDE_PATH, (m, tail) => (collapse && !/^[\/]+…(?:[\/]|[.,;:!)\]』」、。…]*$)/.test(tail) ? homePath(m, tail, true) : m))
  .replace(PATH_STUB, '~')
  .replace(DRIVE_PATH, otherPath)
  .replace(UNC_PATH, otherPath);

// ---- 名前(プロジェクト名・フォルダ名・ユーザー名) ----
const escRe = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const labelOf = (i) => `プロジェクト${i < 26 ? String.fromCharCode(65 + i) : i + 1}`;

// names: [{ values:[プロジェクト名, フォルダ名...] }] か文字列の配列。並び順で「プロジェクトA」「B」…を振る(同じ並びなら同じ名前)
// userNames: OS のユーザー名など。(ユーザー)にする。3文字未満は誤爆が多いので対象にしない
const COMMON_WORDS = new Set('app apps web api src lib test tests demo work project projects main office mimamori docs data sample the and new old tmp temp dev prod build dist node npm git server client site shop home user users file files code play'.split(' '));
function nameRules({ projects = [], userNames = [], aliasIds = null } = {}) {
  const rules = [];
  projects.forEach((p, i) => {
    const values = Array.isArray(p) ? p : Array.isArray(p?.values) ? p.values : [p];
    for (const v of values) {
      if (typeof v !== 'string' || v.trim().length < 2) continue;
      rules.push([v.trim(), labelOf(i)]);
      // 名前の一部(taro-secret-proj の taro・secret)も伏せる。名簿の呼び名・役名・席の名前に入りやすい。ありふれた語は除く
      for (const tk of v.split(/[^A-Za-z0-9]+/)) if (tk.length >= 3 && tk !== v.trim() && !/^\d+$/.test(tk) && !COMMON_WORDS.has(tk.toLowerCase())) rules.push([tk, labelOf(i)]);
    }
  });
  for (const u of userNames) if (typeof u === 'string' && u.trim().length >= 3) rules.push([u.trim(), LABEL.user]);
  // 担当の定義ファイル名は、どの項目・どのキー・文中でも同じ別名にする(席・種類の照合は同じ別名で合う)
  for (const n of aliasIds instanceof Map ? aliasIds.keys() : aliasIds ?? []) if (typeof n === 'string' && n.trim().length >= 3) rules.push([n.trim(), aliasName(n, aliasIds), true]);
  rules.sort((a, b) => b[0].length - a[0].length); // 長い名前を先に(「app」より「app-server」)
  return rules.map(([v, to, whole]) => {
    // 英数字だけの名前は、単語の途中(例: 「apple」の中の「app」)では伏せない。日本語は区切りが無いのでそのまま
    // 担当の定義名(whole)は、-・_・. でつながった別の名前の一部(access-auditor の auditor)も伏せない(席の id が壊れるため)
    const ascii = /^[\w.-]+$/.test(v);
    const [lb, la] = whole ? ['(?<![A-Za-z0-9_.-])', '(?![A-Za-z0-9_-])'] : ['(?<![A-Za-z0-9])', '(?![A-Za-z0-9])'];
    return [new RegExp(ascii ? `${lb}${escRe(v)}${la}` : escRe(v), 'gi'), to];
  });
}

// 「名前に当たるか」の照合用の語。名前全体に加え、区切った一部(taro-secret-proj の taro・secret)も入れる。ありふれた語は除く(伏せ字の名前規則と同じ基準)
export function nameCheckTerms(values) {
  const out = new Set();
  for (const v of values ?? []) {
    if (typeof v !== 'string') continue;
    const t = v.trim().toLowerCase();
    if (t.length < 2) continue;
    out.add(t);
    for (const tk of t.split(/[^a-z0-9]+/)) if (tk.length >= 3 && !/^[0-9]+$/.test(tk) && !COMMON_WORDS.has(tk)) out.add(tk);
  }
  return [...out];
}

// 文の途中のコマンド全文(「社長から『rm -rf ~/x』」の中など)。誤爆を避け、フラグ(-x)が続く形だけ
const INLINE_COMMAND = /\b(?:rm|rmdir|del|chmod|chown|kill|taskkill|curl|wget|ssh|scp|sudo|git|npm|npx|docker|Remove-Item)\s+-[\w-]+[^\n』」]*/g;
// ファイルの中身の引用・ソースコードの行・金額(財務情報)
const FILE_BODY = /(ファイルの中身|ファイル内容|本文)[:：]\s*[^\n』」]*/g;
// 文字数で切られた文(「ファイルの中身 def secr…」)はコロンも関数名の「(」も無い。見出しの後にコードらしい語が続く形は、コロン無しでも以降を伏せる
const FILE_BODY_BARE = /(ファイルの中身|ファイル内容|本文|中身)[ \t　]*(?=(?:async\s+)?(?:def|function|class|import|from|return|const|let|var|fn|func|export|public|private)\b|=>|\{)[^\n』」]*/g;
export const redactBodies = (s) => String(s).replace(FILE_BODY, (_m, head) => `${head}: (伏せ字)`).replace(FILE_BODY_BARE, (_m, head) => `${head}: (伏せ字)`);
// 行の途中に現れるコード(「社長から『def f(): …』」「body: def f(): …」)。閉じ括弧・行末まで
const INLINE_CODE_RULES = [
  /\b(?:async\s+)?(?:def|function|class|fn|func)\s+[A-Za-z_$][\w$]*\s*[(:{<][^\n』」]*/g,
  /\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*(?::[^=\n]+)?=[^\n』」]*/g,
  /\breturn\s+(?:["'`{\[(]|\d|[A-Za-z_$][\w$.]*\s*[(.;+*\-\/])[^\n』」]*/g,
  /\bimport\s+[\w{*][^\n』」]*\bfrom\s+['"][^\n』」]*/g,
  /\bfrom\s+[\w.]+\s+import\s+[^\n』」]*/g,
];
const CODE_LINE = /^[ \t]*(?:def|function|class|import|from|const|let|var|return|export|public|private)\b[^\n]*$/gm;
// 円・ドル・USD、$ 付き、カンマ区切りの数(1,234 など)
// 全角の数字・漢数字の金額(一百二十万円)も
const MONEY = /(?:[¥￥$]\s?[\d０-９][\d０-９,]*(?:\.\d+)?|[\d０-９][\d０-９,]*(?:\.\d+)?\s?(?:円|万円|億円|ドル|USD|dollars?)|[〇零一二三四五六七八九十百千万億兆]+\s?円|\b\d{1,3}(?:,\d{3})+\b)/gi;
// 財務の項目名の後ろの数(口座番号 1234567・収支 +12万・回収率 120%)。単位が無くても、項目名があれば伏せる
const FIN_LABEL = /(口座番号|口座|収支|回収率|残高|損益|年収|月収|貯金|預金|給料|給与|売上|利益)(\s*(?:は|が|[:：=]|\s)?\s*[「『(（]?)(?!\(伏せ字\))[+\-−＋－]?[0-9０-９][0-9０-９,.\-]*\s?(?:万|億|千)?\s?(?:円|%|％|ドル)?/g;
// 電話番号(03-1234-5678・090-1234-5678・+81-90-1234-5678・09012345678)。日付(01-02-2026)は除く
const PHONE = /(?<![\w-])(?:(?:\+81-?\d|0\d)\d{0,3}-\d{1,4}-(?!(?:19|20)\d{2}(?!\d))\d{3,4}|0[789]0\d{8})(?![\w-])/g;

// 活動ログの「Read: main.py」。標準の表示では実際のファイル名を出さず (ファイル).拡張子 にする(冪等)
// 吹き出し・通知ログの「main.pyを読んでいます」(describe.mjs の文)。行頭から語尾までがファイル名(空白入りも)。冪等
const READ_WRITE_TEXT = /(^|\n)([^\n]*?)(を読んでいます|を書いています)/g;
const TOOL_FILE = /(^|\n)(Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|LS)[:：]\s*([^\s()=;"'{}<>|]{1,120})(?=\s|$)/g;
export const maskFileName = (x) => `(ファイル)${/\.[A-Za-z0-9]{1,8}$/.exec(x)?.[0] ?? ''}`;

// 部長の発言などの自由文: コードブロック・文中のコマンドは中身を出さず、「何をしたか」だけにする
const FENCE = /(?:```|~~~)([A-Za-z0-9_+-]*)[^\n]*\n?([\s\S]*?)(?:```|~~~|$)/g;
const SHELL_LANG = /^(?:bash|sh|shell|zsh|powershell|ps1|pwsh|cmd|bat|console|terminal)$/i;
const fenceSummary = (_m, lang) => (SHELL_LANG.test(lang) ? '(コマンドを実行しました)' : /^(?:diff|patch)$/i.test(lang) ? '(ファイルを編集しました)' : '(コード・ファイルの中身を省略)');
const INLINE_CODE = /`([^`\n]{3,})`/g;
const INLINE_CMD = /^(?:rm|rmdir|del|mv|cp|git|npm|npx|node|python3?|pip|curl|wget|ssh|scp|cat|sudo|chmod|kill|taskkill|powershell|bash|sh|docker|Remove-Item|Get-Content|Set-Content)\s+\S/;
export const summarizeFreeText = (s) => String(s)
  .replace(FENCE, fenceSummary)
  .replace(INLINE_CODE, (m, c) => (INLINE_CMD.test(c.trim()) ? commandLabel(c) : m));

const BARE_COMMAND = /^(?:rm|rmdir|del|mv|cp|git|npm|npx|node|python3?|pip|curl|wget|ssh|scp|cat|sudo|chmod|kill|taskkill|powershell|bash|sh|docker|Remove-Item|Get-Content|Set-Content)\s+[-\w./~"'$%@][^\n]*$/;

// ---- 受け口の掃除 ----
// 貼り付けの印(<pasted_content id="..">…</pasted_content>)のタグだけ外し、中身は残す。閉じ忘れ・末尾で切れた開きタグも外す。
// redactText の前に呼ぶ(未知のタグの対は redactText が中身ごと要約に置き換えるため)
export const stripPasteMarks = (input) => (typeof input === 'string' && /pasted_content/i.test(input) ? input.replace(/<\/?pasted_content(?:\s[^>]*)?>/gi, '').replace(/<\/?pasted_content\b[^>]*$/i, '') : input);
// 担当からの報告の生タグ(<agent-message from="担当ID">…</agent-message>)は、閉じタグ・中身ごと固定文にする。受け口(指示の保存)と画面の出口(clipRedacted)で使う
const AGENT_MSG_PAIR = /<(agent-message|teammate-message)(?:\s[^>]*)?>[\s\S]*?<\/\1\s*>/gi;
const AGENT_MSG_OPEN = /<\/?(?:agent-message|teammate-message)\b[^>\n』」]*>?/gi;
export const stripAgentTags = (input) => (typeof input === 'string' && /(?:agent|teammate)-message/i.test(input) ? input.replace(AGENT_MSG_PAIR, LABEL.agent).replace(AGENT_MSG_OPEN, LABEL.agent) : input);
// 文字コードの食い違いで出る U+FFFD(�)の連続は「…」にする。読める文字(文字・数字)が残らない文は化けだけとみなす(isGarbageOnly)
export const fixGarble = (input) => (typeof input === 'string' && input.includes('\uFFFD') ? input.replace(/\uFFFD+/g, '…') : input);
export const isGarbageOnly = (input) => typeof input === 'string' && input.includes('\uFFFD') && !/[\p{L}\p{N}]/u.test(input.replace(/\uFFFD+/g, ''));

// ---- 切り詰め ----
// 先に伏せてから文字数で切り、切った後にもう一度伏せる(切れ目に残った鍵の頭・メールの断片・タグの断片を残さない)。
// 末尾の「…」は伏せた後に付ける。サロゲートペアを割らないよう文字単位で切る。
// ここで伏せるのは認証情報とファイルの中身の引用だけ(表示の種類で変わる規則=コマンド・金額・パスは、出口と画面の直前で、従来どおりかける)
export function clipRedacted(input, n, { ellipsis = '' } = {}) {
  const full = [...redactBodies(redactSecrets(stripAgentTags(typeof input === 'string' ? input : String(input ?? ''))))];
  if (full.length <= n) return full.join('');
  return redactBodies(redactSecrets(stripAgentTags(full.slice(0, n).join('')))) + ellipsis;
}

// ---- 入口 ----
// 1つの文字列にすべての規則をかける。順序: タグ → 認証情報 → ネットワーク → パス → 名前(パスを先に ~ にして、名前の二重置換を避ける)
export function redactText(input, opts = {}) {
  if (typeof input !== 'string' || !input) return input;
  let s = input;
  // サーバーが知っている秘密の値(遠隔の合言葉など)。前置きの語が無くても、ほかの規則で形が崩れる前に、値そのものを最初に伏せる
  for (const v of opts.secretValues ?? []) if (typeof v === 'string' && v.length >= 8) s = s.split(v).join(MASK);
  s = redactTags(normFw(decodeEncodedPaths(s))).replace(HYPHEN_PATH, PATH_MASK); // ハイフン形のフォルダ名は、名前の置き換えで崩れる前に全体を伏せる
  if (opts.bareCommands) s = summarizeFreeText(s); // 出口(サーバー)だけ。先に中身を落とすので、後の規則は残りの文にかかる
  // コードの形は名前より先に落とす(名前が先だと、関数名の頭がプロジェクト名の語のとき識別子が日本語に変わり、コードの規則に当たらず残りが漏れる)
  if (opts.bareCommands) for (const re of INLINE_CODE_RULES) s = s.replace(re, '(コード)');
  // 名前(プロジェクト名・ユーザー名・担当名)は、秘密・金額・パスの置き換えで名前の途中が崩れる前に、最初に伏せる
  // (崩れると「名前全体と完全一致」の規則に当たらず、名前の一部が残る)
  s = redactSecrets(s); // 鍵は名前より先(名前が ant・api03 などの語だと sk-ant-… が崩れ、鍵の規則に当たらず本体が残る)。下で再度かけても同じ(冪等)
  s = redactNetwork(redactUrls(s)); // URL の認証情報・メールはユーザー名を含むので、名前の置き換えで崩れる前に伏せる
  const base = opts.rules ?? nameRules(opts);
  const here = new Set();
  pathUsers(s, here);
  const rules = here.size ? nameRules({ userNames: [...here] }).concat(base) : base; // この文のパスから取れたユーザー名は、文の他の所でも伏せる
  for (const [re, to] of rules) s = s.replace(re, to);
  s = redactSecrets(s);
  s = redactPaths(s, { collapse: !!opts.collapsePaths });
  if (opts.collapsePaths) s = s.replace(TOOL_FILE, (_m, pre, tool, file) => `${pre}${tool}: ${maskFileName(file)}`).replace(READ_WRITE_TEXT, (_m, pre, name, verb) => `${pre}${maskFileName(name)}${verb}`);
  // 「コマンド実行: 全文」(活動ログ・吹き出しの文)は、種別だけにする
  s = s.replace(/(コマンド実行)[:：]\s*([^\n』」]*)/g, (_m, head, cmd) => `${head}(${commandKind(cmd)})`);
  s = s.replace(/\b(Bash|PowerShell)[:：]\s*([^\n』」]*)/g, (_m, tool, cmd) => `${tool}(${/^コマンド\(([^)]*)\)/.exec(cmd)?.[1] ?? commandKind(cmd)})`); // 活動ログの「Bash: 全文」。作成済みの「コマンド(git)」はそのまま(冪等)
  // 許可確認などに引用されたコマンド全文(Bashコマンド『…』・コマンド`…`)も種別だけにする。作成済みの「コマンド(git)」はそのまま(冪等)
  s = s.replace(/((?:Bash|PowerShell)?コマンド)([「『`])([^」』`\n]*)([」』`])/g, (_m, head, open, cmd, close) => `${head}${open}${/^コマンド\([^)]*\)$/.test(cmd.trim()) ? cmd : commandLabel(cmd)}${close}`);
  // MCP のツール名(接続先サービスやアカウントの名前が入る)
  s = s.replace(/\bmcp__[A-Za-z0-9_-]+__[A-Za-z0-9_-]+/g, 'mcp__(ツール)');
  // 前置きの無いコマンド全文(判断カードの選択肢など)。よく使う実行ファイルで始まり、引数がある文だけ
  if (opts.bareCommands) for (const re of INLINE_CODE_RULES) s = s.replace(re, '(コード)');
  if (opts.bareCommands) s = s.replace(BARE_COMMAND, (m) => commandLabel(m)).replace(INLINE_COMMAND, (m) => commandLabel(m)).replace(CODE_LINE, '(コード)'); // 出口(サーバー)だけ。単体の文の試験や画面側の整形では使わない
  s = redactBodies(s).replace(FIN_LABEL, (_m, head, sep) => `${head}${sep}${MONEY_LABEL}`).replace(PHONE, MASK).replace(MONEY, '(金額)');
  if (opts.collapsePaths) s = safeKinds(s);
  return s;
}

// ---- 承認カードのコマンド全文 → 「何をするか」の要約(標準の表示) ----
// 実行ファイル名・引数・URL のホスト名・ファイル名は出さない。要約の文言は下の表の固定の語だけ(冪等の判定にも使う)
const WHAT = [
  [/\b(?:rm|rmdir|del|erase|rd|unlink|shred)\b|Remove-Item|\bgit\s+(?:clean|rm)\b/i, 'ファイルを削除'],
  [/\bgit\s+(?:reset\s+--hard|checkout\s+--|restore|stash\s+(?:drop|clear))/i, '変更を破棄'],
  [/\bgit\s+(?:commit|merge|rebase|tag)\b/i, '履歴を変更'],
  [/\b(?:npm|pnpm|yarn)\s+publish\b|\btwine\s+upload\b|\bgh\s+release\b/i, 'パッケージを公開'],
  [/\b(?:npm|pnpm|yarn|pip3?|brew|apt(?:-get)?|choco|winget|scoop|cargo|gem|go)\s+(?:install|i|add|get|upgrade|update|uninstall|remove)\b/i, 'パッケージを導入・更新'],
  [/\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod|irm|scp|rsync|ftp|sftp|nc|ssh)\b/i, 'ネットワークへ接続'],
  [/\b(?:chmod|chown|icacls|takeown|attrib)\b/i, '権限を変更'],
  [/\b(?:kill|killall|pkill|taskkill|Stop-Process|shutdown|reboot)\b/i, 'プロセスを停止'],
  [/\b(?:schtasks|crontab|systemctl|launchctl|New-ScheduledTask)\b/i, '自動実行を設定'],
  [/\b(?:reg|setx|Set-ItemProperty|regedit|netsh)\b/i, 'PCの設定を変更'],
  [/\b(?:mv|move|cp|copy|xcopy|robocopy|ren|rename|Move-Item|Copy-Item)\b/i, 'ファイルを移動・複製'],
  [/\bgit\s+push\b/i, 'push'],
];
const WHAT_PHRASES = WHAT.map(([, p]) => p);
const OTHER_WHAT = 'コマンドを実行';
// 「ファイルを削除して push する」の形。て形でつなぎ、最後だけ「する」
const SUMMARY_FORM = new RegExp(`^(?:(?:${[...WHAT_PHRASES, OTHER_WHAT].map(escRe).join('|')})[ ]?して )*(?:${[...WHAT_PHRASES, OTHER_WHAT].map(escRe).join('|')})[ ]?する$`);
export function summarizeCommandText(cmd) {
  const t = String(cmd ?? '');
  if (SUMMARY_FORM.test(t.trim())) return t.trim(); // 作成済みの要約(冪等)
  // 並び順は表の順ではなく、全文での登場順(削除してから push、など)
  const hits = WHAT.map(([re, p]) => [re.exec(t)?.index ?? -1, p]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
  const uniq = hits.filter((p, i) => hits.indexOf(p) === i);
  if (!uniq.length) uniq.push(OTHER_WHAT);
  const sp = (p) => (/[A-Za-z]$/.test(p) ? ' ' : ''); // 英字で終わる語(push)は後ろに空白を入れる
  return `${uniq.slice(0, -1).map((p) => `${p}${sp(p)}して `).join('')}${uniq[uniq.length - 1]}${sp(uniq[uniq.length - 1])}する`;
}

// 承認カードの対象1行 → 種類だけ(URL・git push の相手・拡張子だけのファイル・その他)。冪等
const TARGET_DONE = /^(?:\(URL\)|git push: \(対象\)|\(対象\)|\(ファイル\)(?:\.[A-Za-z0-9]{1,8})?)$/;
export function targetLabel(line) {
  const t = String(line ?? '').trim();
  if (!t || TARGET_DONE.test(t)) return t;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t) || /^[\w.-]+@[\w.-]+:/.test(t)) return '(URL)';
  if (/^git push:/i.test(t)) return 'git push: (対象)';
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(t)?.[0];
  return ext && !/[\s()]/.test(t) ? `(ファイル)${ext}` : '(対象)';
}
// 伏せ字が途中に入った URL(https://(伏せ字)@host/…)も1つの URL として扱う
const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/(?:\(伏せ字\)|[^\s"'`<>)』」])+/gi;

// 値を触らない項目(識別子・種類・色など。画面が照合に使うので変えない)
const SKIP_KEYS = new Set(['id', 'instrId', 'project', 'kind', 'status', 'column', 'color', 'theme', 'source', 'mode', 'agentId', 'toolName', 'ts', 'since', 'askedAt', 'format', 'sns']);
// 識別子だが担当名・席名にユーザー名や秘密が入りうる項目。画面の照合は同じ関数で伏せたキー(nicknames など)と合うので、値だけ同じ規則で伏せる
// スナップショットの固定キー(lib/state.mjs の snapshot と lib/floor.mjs の snap が組み立てる最上位のキー。nicknames は利用者データなので含めない)。
// プロジェクト名の語(quota・usage・board など)と同じでも、キー名を伏せると画面が読めなくなるため、最上位と {event, snapshot} の snapshot 直下のキーだけ伏せない(nicknames など利用者データの中は対象外)。値の伏せ字は変えない
const STRUCTURAL_KEYS = new Set(['accuracy', 'snsCounts', 'snsError', 'deliverableCount', 'deliverables', 'retiredBosses', 'delegation', 'pendingDecisions', 'waiting', 'activity', 'talk', 'reviewing', 'answers', 'quota', 'members', 'board', 'decisions', 'instructions', 'instruction', 'counters', 'log', 'stats', 'company', 'theme', 'evaluations', 'meetings', 'pcJobs', 'reportFeed', 'snsGraceMs', 'usage', 'remote', 'approvalPending', 'estimates', 'approvals', 'approvalOn', 'showTodayLeft', 'inbox']);
const ID_KEYS = new Set(['agentType', 'targetType', 'seat', 'type']);
// 担当の定義ファイル名(.claude/agents/<名前>.md)は、ブラウザへは別名で送る。同じ名前は同じ別名(席・種類の照合が合う)。aliasIds: 別名にする名前の集合
const hash36 = (str) => { let h = 2166136261; for (const ch of str) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36).padStart(6, '0').slice(0, 6); };
// aliasIds が Map(名前→表示名)のときは、その表示名(「担当1」など通し番号)を使う。Set のときは従来どおり agent-<hash>
const aliasName = (x, ids) => (ids instanceof Map && ids.has(x) ? ids.get(x) : `agent-${hash36(x)}`);
const aliasId = (x, ids) => (ids && ids.has(x) ? aliasName(x, ids) : x);
const SHELL_TOOLS = /^(?:bash|powershell|pwsh|sh|zsh|cmd|shell)$/i;
// 工具名が分かっていてシェルなら種別だけ。工具名が無い・未知なのに空白入りの文なら、コマンド全文とみなして種別だけ(ファイル系は残す)
const isShellEvent = (v) => (typeof v.toolName === 'string' && v.toolName ? SHELL_TOOLS.test(v.toolName) : typeof v.toolArg === 'string' && /\s/.test(v.toolArg.trim()));

// オブジェクト・配列の中の文字列をすべて伏せる(コピーを返す。元は変えない)。Bash の toolArg は種別だけにする
export function redactDeep(v, opts = {}, depth = 0, inSnapshot = false) {
  let o = depth === 0 && !opts.rules ? { ...opts, rules: nameRules(opts) } : opts;
  if (depth === 0) o = withPathUsers(v, o);
  if (typeof v === 'string') return redactText(v, o);
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, o, depth + 1, inSnapshot));
  const shell = isShellEvent(v);
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const ok = typeof k === 'string' && k.length > 1 && !SKIP_KEYS.has(k) && !((depth === 0 || (depth === 1 && inSnapshot)) && STRUCTURAL_KEYS.has(k)) ? redactText(k, o) : k; // キー(nicknames の合言葉入り名前など)も伏せる
    if (ok !== k && Object.hasOwn(out, ok)) { continue; }
    if (k === 'toolName' && typeof x === 'string') out[k] = /^[A-Za-z][\w.-]{0,40}$/.test(x) ? redactText(x, {}) : '(ツール)'; // 名前の形でないもの(パス・文)は出さない。mcp__ 名は接続先を伏せる
    else if (k === 'fileName' && typeof x === 'string' && o.collapsePaths) out[k] = x ? `(ファイル)${/\.[A-Za-z0-9]{1,8}$/.exec(x)?.[0] ?? ''}` : x; // 標準の表示では実際のファイル名を出さない(ファイル一覧の(ファイルN)と同じ扱い)
    else if (SKIP_KEYS.has(k)) out[k] = x;
    else if (ID_KEYS.has(k) && typeof x === 'string') out[k] = redactText(aliasId(x, o.aliasIds), o);
    else if (k === 'toolArg' && typeof x === 'string' && o.collapsePaths && !shell) out[k] = x ? maskFileName(x.startsWith('(ファイル)') ? x.slice(5) : x) : x; // 標準の表示では、ファイル名・検索語を出さない(拡張子だけ)
    else if (shell && k === 'toolArg' && typeof x === 'string') out[k] = (o.collapsePaths ? safeKinds : (z) => z)(x.startsWith('コマンド(') ? x : commandLabel(x));
    else if (o.maskAmounts && (k === 'amount' || k === 'confirmWord') && x !== null && x !== '') out[k] = MONEY_LABEL; // 承認カードの金額・確認の言葉(照合はサーバー側。画面には元の値を渡さない)
    else if (o.collapsePaths && k === 'target' && typeof x === 'string' && 'commandText' in v) out[k] = [...new Set(x.split('\n').map(targetLabel).filter(Boolean))].join('\n'); // 承認カードの対象は、コマンドから拾った語(ファイルの中身・URL・名前が混ざる)。種類だけ出す
    else if (o.collapsePaths && k === 'target' && typeof x === 'string') out[k] = redactDeep(x, o, depth + 1).replace(URL_HOST, '(URL)'); // 標準の表示では、承認カードの対象に出る URL(ホスト名を含む)を出さない
    else if (o.collapsePaths && k === 'commandText' && typeof x === 'string') out[k] = summarizeCommandText(x); // 標準の表示では、承認カードのコマンド全文・URL・ファイル名を出さず「何をするか」だけ(全文は自分用の表示のみ)
    else out[ok] = redactDeep(x, /^command/i.test(k) && o.bareCommands ? { ...o, bareCommands: false } : o, depth + 1, depth === 0 && k === 'snapshot'); // 承認カードの commandText は、確認に要る全文(別途の規則で伏せる)
  }
  return out;
}

// パスから取れたユーザー名(C:\Users\名前・/home/名前・WSL・/mnt/c/Users/名前)。その語は、パスの外に出てきても伏せる
const PATH_USER = new RegExp(`(?<![\\w.~$%/\\\\-])(?:[A-Za-z]:)?${SEP}*(?:(?:(?:mnt|cygdrive)${SEP}+)?[A-Za-z]${SEP}+)?(?:Users|home|Documents and Settings)${SEP}+(${SEG})`, 'gi');
const WSL_USER = new RegExp(`(?<![A-Za-z0-9:.])${SEP}*wsl(?:\\$|\\.localhost)${SEP}+${SEG}${SEP}+(?:home|Users)${SEP}+(${SEG})`, 'gi');
const NOT_USER = /^(?:public|default|shared|all|user|users|home|guest|[(~$%].*)$/i;
function pathUsers(v, out, depth = 0) {
  if (typeof v === 'string') {
    for (const m of [...v.matchAll(PATH_USER), ...v.matchAll(WSL_USER)]) { const n = m[1].replace(/[.,;:!)\]』」、。…]+$/, ''); if (n.length >= 3 && !NOT_USER.test(n)) { out.add(n); if (/\s/.test(n)) for (const w of n.split(/\s+/)) if (w.length >= 3 && !NOT_USER.test(w)) out.add(w); } } // 空白入りの名前(Jiro Suzuki)は、名字・名前だけでも伏せる
    return;
  }
  if (depth > 8 || v === null || typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v)) { pathUsers(k, out, depth + 1); pathUsers(x, out, depth + 1); }
}
const withPathUsers = (v, o) => {
  const found = new Set();
  pathUsers(v, found);
  return found.size ? { ...o, rules: nameRules({ userNames: [...found] }).concat(o.rules) } : o;
};

// ---- 秘密の値だけ(SNS の投稿文用) ----
// 本人が自分で外に出す文なので、名前・パス・メール・URL は伏せない。伏せるのは「秘密の値」だけ:
// SECRET_RULES(鍵・トークン・Bearer・KEY=値・パスワード・合言葉・Webhook・長いランダム文字列・JWT・秘密鍵。最後の .env のファイル名の規則だけは外す)、
// DB の接続先、URL のユーザー情報、クエリの中の秘密らしい名前(code・sid・state・otp・access・refresh なども。安全側)の値、
// Authorization:・Cookie:・Set-Cookie: の値(方式の語に関係なく行末まで)、サーバーが知っている秘密の値(secretValues)
const SECRET_VALUE_RULES = SECRET_RULES.slice(0, -1);
const SECRET_QUERY = /([?&#][\w.-]*(?:token|key|secret|passw|pwd|pass|sig|signature|auth|credential|session|code|sid|state|otp|pin|access|refresh|jwt|bearer|api)[\w.-]*=)(?!\(伏せ字\))[^\s&"'#』」)]+/gi;
const SECRET_HEADER = /\b((?:Proxy-)?Authorization|Set-Cookie|Cookie)(\s*[:=]\s*)(?!\(伏せ字\)\s*$)[^\r\n]+/gim;
export function redactSecretValues(input, { secretValues = [] } = {}) {
  if (typeof input !== 'string' || !input) return input;
  let s = input;
  for (const v of secretValues) if (typeof v === 'string' && v.length >= 8) s = s.split(v).join(MASK);
  s = SECRET_VALUE_RULES.reduce((t, [re, to]) => t.replace(re, to), s);
  return s.replace(DB_URL, `$1${MASK}`).replace(URL_USERINFO, `$1${MASK}@`).replace(SECRET_QUERY, (_m, k) => `${k}${MASK}`).replace(SECRET_HEADER, (_m, k, sep) => `${k}${sep}${MASK}`);
}

// 名前の規則を一度だけ作って使い回す(出力のたびに正規表現を作り直さない)
export function createRedactor(opts = {}) {
  const o = { bareCommands: true, ...opts, rules: nameRules(opts) };
  return { text: (s) => redactText(s, o), deep: (v) => redactDeep(v, o), secrets: (s) => redactSecretValues(s, o) };
}

// 出力の出口(画面・SSE・API 応答・書き出すファイル・シェア画像/動画の文字)は、すべてここを通す。
// 規則を場所ごとに持たない。値を渡すとコピーを返す(文字列・配列・オブジェクト)
export const redactOutput = (v, opts = {}) => redactDeep(v, { bareCommands: true, ...opts });
