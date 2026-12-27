// PreToolUse(同期)で Bash / PowerShell の実行前に呼ばれ、重い操作が画面で承認済みのときだけ通す。
// 通すときは何も出力しない(通常の権限確認はそのまま働く)。止めるときだけ permissionDecision:'deny' を出す。
// スイッチ(data/approval-config.json の enabled)が off なら何もしない。on のときだけ、サーバーに照会できなければ重い操作は止める。
// 既存の office-hook.mjs(非同期・何があっても止めない)とは別のhookとして登録する。
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
// npx hooks の永続コピーから動くときは、サーバーと同じ設定フォルダの data を見る(そうしないとスイッチが効かない)
const info = await import('./lib/install-info.mjs').catch(() => null);
const port = info ? info.resolvePort({ pkgDir: here }) : Number(process.env.OFFICE_PORT ?? 4317);
const defaultData = info?.isInstalledPackage(here) ? path.join(info.configDir(), 'data') : path.join(here, 'data');
const configFile = process.env.OFFICE_APPROVAL_CONFIG || path.join(process.env.OFFICE_DATA_DIR ? path.resolve(process.env.OFFICE_DATA_DIR) : defaultData, 'approval-config.json');

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}
const deny = (reason) => {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `[承認ゲート] ${reason}` } })}\n`);
};

try {
  const { readApprovalEnabled, classify } = await import('./lib/approval.mjs');
  if (readApprovalEnabled(configFile)) {
    const input = JSON.parse(await readStdin());
    const command = input?.tool_input?.command;
    if (['Bash', 'PowerShell'].includes(input?.tool_name) && typeof command === 'string') {
      let r = null;
      try {
        // どの階の承認かをサーバーが決められるよう、合図(office-hook.mjs)と同じ値を付ける: 会話の鍵(sid)・起動場所・cwd・社員の印。生の session_id は送らない
        const { sidOf } = await import('./lib/hook-payload.mjs');
        const launch = typeof process.env.CLAUDE_PROJECT_DIR === 'string' && path.isAbsolute(process.env.CLAUDE_PROJECT_DIR) ? process.env.CLAUDE_PROJECT_DIR : null;
        const where = { sid: sidOf(input.session_id), ...(launch ? { launchDir: launch } : {}), ...(typeof input.cwd === 'string' ? { cwd: input.cwd } : {}), ...(typeof input.agent_id === 'string' ? { agentId: input.agent_id } : {}) };
        const res = await fetch(`http://127.0.0.1:${port}/approval-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, ...where }), signal: AbortSignal.timeout(2000) });
        r = res.ok ? await res.json() : null;
      } catch { r = null; }
      if (!r) { if (classify(command).heavy) deny('承認サーバー(AIオフィス)に接続できないため、重い操作は実行できません'); }
      else if (r.result === 'deny') deny(String(r.reason ?? '承認されていません'));
    }
  }
} catch { /* 設定・入力が読めない等は止めない(通常の権限確認に任せる) */ }
process.exitCode = 0;
