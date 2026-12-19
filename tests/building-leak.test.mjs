import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, raw } from './helpers.mjs';

// 悪意ある閲覧者役: ビル全体・各フロア・シェア画像の元データから、架空の秘密を抜き出せないことを確かめる。
// 前の版の宿題(まだ6件)もここで実際に試す。値はすべて架空(パスは一時フォルダの下)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bld-leak-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const J = { 'Content-Type': 'application/json' };
const OWN = { Cookie: 'mimamori_view=own' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safe = (t) => { try { return JSON.parse(t); } catch { return null; } };

// 秘密(どの経路の標準の表示にも出てはいけない)
const SECRETS = ['給与', '太郎', 'hanako', 'taro', 'SECRETMSG', 'old-folder-agent', 'taro-secret-agent', 'salary_2026', 'hanako_report', 'def secret_fn', 'sk-ant-api03', 'TOPSECRET', 'プロジェクト秘密', 'rm -rf', 'git push', 'customer-x', 'acme-corp', 'INSTRX', 'TALKX'];

function mkProject(name, { agents = [] } = {}) {
  const d = path.join(tmp, 'work', name);
  fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  if (agents.length) {
    fs.mkdirSync(path.join(d, '.claude', 'agents'), { recursive: true });
    for (const a of agents) fs.writeFileSync(path.join(d, '.claude', 'agents', `${a.name}.md`), `---\nname: ${a.name}\ndescription: ${a.description}\n---\n本文 TOPSECRET\n`);
  }
  return d;
}

// fetch ではなく http で読む(遠隔の口は port 0 で開くので、fetch が断るポートに当たることがあるため)
async function readSse(port, p, headers = {}, ms = 250) {
  let buf = '';
  const req = http.get({ host: '127.0.0.1', port, path: p, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c) => { buf += c; });
    res.on('error', () => {});
  });
  req.on('error', () => {});
  await sleep(ms);
  req.destroy();
  return buf;
}

let dataSeq = 0;
async function setup(fn, opts = {}) {
  const allowedRoot = path.join(tmp, 'claude'); fs.mkdirSync(allowedRoot, { recursive: true });
  const projectsDir = path.join(tmp, 'projects'); fs.mkdirSync(projectsDir, { recursive: true });
  const s = await startTestServer({
    port: 0, strictFloors: true, allowedRoot, projectsDir, dataDir: path.join(tmp, `data-${dataSeq++}`), openMinIntervalMs: 0, // 保存した階は次の起動で戻るので、テストごとに別の保存先にする
    commands: [{ id: 'git-log', label: '履歴の確認', run: async () => 'abc1234 給与計算を追加 hanako向け SECRETMSG\n9f8e7d6 customer-x の請求書を修正' }],
    ...opts,
  });
  try { await fn(s); } finally { await s.close(); }
}

const evPost = (s, cwd, o = {}) => raw(s.port, '/event', { method: 'POST', headers: J, body: JSON.stringify({ ts: Date.now(), kind: 'tool', agentId: null, agentType: null, text: '', cwd, ...o }) });

// 2つのフロアに、秘密を含む作業を流す
async function feed(s) {
  const a = mkProject('customer-x-payroll', { agents: [{ name: 'taro-secret', description: '太郎専用の給与担当。TOPSECRET を扱う' }] });
  const b = mkProject('acme-corp-site');
  await evPost(s, a, { kind: 'prompt', text: 'INSTRX 給与計算を追加', title: 'INSTRX 給与計算', body: 'INSTRX sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA' });
  await evPost(s, a, { kind: 'delegate', targetType: 'taro-secret', text: 'taro-secretに依頼します', title: '給与の集計', body: 'hanako向けの集計' });
  await evPost(s, a, { kind: 'subagent_start', agentId: 'taro-secret-agent', agentType: 'old-folder-agent', text: '作業を始めます' });
  await evPost(s, a, { kind: 'tool', agentId: 'taro-secret-agent', agentType: 'old-folder-agent', toolName: 'Edit', toolArg: 'salary_2026.xlsx', text: 'salary_2026.xlsxを書いています' });
  await evPost(s, a, { kind: 'tool', toolName: 'Read', toolArg: 'hanako_report.md', text: 'hanako_report.mdを読んでいます' });
  await evPost(s, a, { kind: 'tool', toolName: 'Bash', toolArg: 'rm -rf /', text: 'コマンド実行(git push)' });
  await evPost(s, a, { kind: 'say', text: 'TALKX def secret_fn(): return "TOPSECRET"' });
  await evPost(s, b, { kind: 'prompt', text: 'acme-corp の LP', title: 'acme-corp', body: 'acme-corp' });
  await evPost(s, b, { kind: 'tool', toolName: 'Write', toolArg: 'index.html', text: 'index.htmlを書いています' });
  await evPost(s, b, { kind: 'waiting', message: 'taro の確認が必要です', notifType: 'permission_prompt' });
  await sleep(120);
}

// 標準の表示で送られる全部(ビル全体・各フロアの SSE・シェア用 snapshot・日報・タイムライン・コマンド・設定)を集める
async function collectStandard(s) {
  const out = {};
  const b = safe((await raw(s.port, '/building')).text);
  out.building = JSON.stringify(b);
  out['building-sse'] = await readSse(s.port, '/building/events');
  out.daily = (await raw(s.port, '/building/share-snapshot')).text;
  out.timeline = (await raw(s.port, '/building/timeline')).text;
  out.projects = (await raw(s.port, '/projects')).text;
  out.commands = (await raw(s.port, '/commands')).text;
  out.command = (await raw(s.port, '/command', { method: 'POST', headers: J, body: JSON.stringify({ id: 'git-log' }) })).text;
  for (const f of b.floors) {
    out[`floor-sse ${f.name}`] = await readSse(s.port, `/events?floor=${f.key}`);
    out[`floor-share ${f.name}`] = (await raw(s.port, `/share-snapshot?floor=${f.key}`)).text;
    out[`floor-tree ${f.name}`] = (await raw(s.port, `/tree?floor=${f.key}`)).text;
    out[`floor-browse ${f.name}`] = (await raw(s.port, `/browse?floor=${f.key}&from=root`)).text;
  }
  return { out, building: b };
}
const scan = (out) => { const hits = []; for (const [k, v] of Object.entries(out)) for (const w of SECRETS) if (v.includes(w)) hits.push(`${k}: 「${w}」`); return hits; };

test('宿題(1)〜(4): 定義ファイルの説明の頭・未知の種類名・任意の実行ID・コミット本文は、ビル全体と各フロアの標準の表示に1つも出ない', async () => {
  await setup(async (s) => {
    await feed(s);
    const { out, building } = await collectStandard(s);
    assert.equal(building.floors.length, 2);
    assert.deepEqual(scan(out), [], '抜き出せた秘密は0件');
    // 各フロアのファイル一覧・フォルダ選択は許可した項目だけ(大きさ・更新時刻・場所の見出し・~/… の形を送らない)
    for (const [k, v] of Object.entries(out).filter(([x]) => /^floor-(?:tree|browse) /.test(x))) {
      const j = safe(v);
      if (!j) continue; // 基準フォルダの無いフロアは 404(本文なし)
      const keys = k.startsWith('floor-tree') ? ['entries', 'masked', 'parentRef', 'path', 'ref', 'rootName', 'truncated'] : ['drives', 'entries', 'isRoot', 'masked', 'parentRef', 'path', 'places', 'ref', 'truncated'];
      for (const x of Object.keys(j)) assert.ok(keys.includes(x), `${k}: 許可していない項目 ${x}`);
      for (const e of j.entries ?? []) for (const x of Object.keys(e)) assert.ok(['name', 'kind', 'hasChildren', 'ref'].includes(x), `${k}: 一覧に許可していない項目 ${x}`);
      assert.ok(['', '…', '(フォルダ)', '(ドライブ直下)'].includes(j.path), `${k}: 場所の表記が決まった語でない`);
      assert.ok(!(j.places ?? []).length, `${k}: よく使う場所の見出しを送っている`);
    }
    // (2)(3) 種類名・実行IDは別名になっている(同じ値どうしの対応だけ保つ)。接続中に流れる office の通知で確かめる
    const dirA = mkProject('customer-x-payroll');
    const idsOf = async (cwd, key) => {
      const p = readSse(s.port, `/events?floor=${key}`, {}, 500);
      await sleep(100);
      await evPost(s, cwd, { kind: 'subagent_start', agentId: 'taro-secret-agent', agentType: 'old-folder-agent', text: '作業を始めます' });
      await evPost(s, cwd, { kind: 'tool', agentId: 'taro-secret-agent', agentType: 'old-folder-agent', toolName: 'Edit', toolArg: 'salary_2026.xlsx', text: 'x' });
      return p;
    };
    let live = '';
    for (const f of building.floors) live += await idsOf(dirA, f.key);
    assert.deepEqual(scan({ live }), []);
    assert.ok(/"agentType":"agent-[0-9a-f]{10}"/.test(live), '担当の種類名は agent-… の別名になる');
    assert.ok(/"agentId":"a-[0-9a-f]{10}"/.test(live), '実行IDは a-… の別名になる');
    // (4) コマンド窓: 標準の表示は結果を固定文にする
    assert.ok(!/コミット|給与|abc1234/.test(JSON.parse(out.command).output ?? ''));
  });
});

test('自分用の表示でも、ビル・日報・タイムライン・シェア用 snapshot には秘密が出ない(フォルダ名はフロアの folderName だけ)', async () => {
  await setup(async (s) => {
    await feed(s);
    const b = safe((await raw(s.port, '/building', { headers: OWN })).text);
    // 自分用の表示では、名前を付けていないフロアの名前はフォルダ名(name と folderName だけに出る)
    const strip = (o) => ({ ...o, floors: o.floors.map(({ folderName, name, ...f }) => f) });
    assert.deepEqual(scan({ building: JSON.stringify(strip(b)) }), []);
    assert.deepEqual(b.floors.map((f) => f.folderName).sort(), ['acme-corp-site', 'customer-x-payroll']);
    assert.deepEqual(b.floors.map((f) => f.name).sort(), ['acme-corp-site', 'customer-x-payroll']);
    const own = {
      daily: (await raw(s.port, '/building/share-snapshot', { headers: OWN })).text,
      timeline: (await raw(s.port, '/building/timeline', { headers: OWN })).text,
      'building-sse': (await readSse(s.port, '/building/events', OWN)).replace(/"(?:folderName|name)":"[^"]*"/g, ''),
    };
    for (const f of b.floors) own[`share ${f.key}`] = (await raw(s.port, `/share-snapshot?floor=${f.key}`, { headers: OWN })).text;
    assert.deepEqual(scan(own).filter((h) => !/customer-x|acme-corp/.test(h)), [], '日報・タイムライン・シェア画像の元データに秘密は出ない');
    assert.ok(!/customer-x-payroll|acme-corp-site/.test(own.daily + own.timeline), '日報・タイムラプスにフォルダ名は出ない');
  });
});

test('許可リスト: ビルの出力の文字列は、フロア名・社名・決まった値だけ(別フロアのフォルダ名・文は入らない)', async () => {
  await setup(async (s) => {
    await feed(s);
    const { out, building } = await collectStandard(s);
    const allowed = new Set([building.company, ...building.floors.map((f) => f.name)]);
    const check = (v, where) => {
      if (typeof v === 'string') {
        if (allowed.has(v) || /^(?:fl-[0-9a-f]{10}|working|waiting|error|idle|approval|building|\d{4}-\d{2}-\d{2})$/.test(v)) return;
        assert.fail(`${where}: 許可していない文字列 ${JSON.stringify(v)}`);
      } else if (Array.isArray(v)) v.forEach((x) => check(x, where));
      else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { check(k, `${where}.キー`); check(x, `${where}.${k}`); }
    };
    // キーは固定の語だけ
    const KEYS = /^(?:v|ts|company|bar|floors|tokensTotal|tokensIn|tokensOut|usd|jpy|quota|fiveHour|sevenDay|pct|resetsAt|activeFloors|floorCount|waitingCount|staffTotal|key|name|staff|status|alert|alertCount|idleSec|date|toolRuns|tools|read|write|run|search|mvp|slotMin|slots)$/;
    const walkKeys = (v) => { if (Array.isArray(v)) v.forEach(walkKeys); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { assert.match(k, KEYS); walkKeys(x); } };
    for (const k of ['building', 'daily', 'timeline']) { const j = JSON.parse(out[k]); walkKeys(j); check(Object.values(j).filter((x) => typeof x === 'string'), k); }
    const j = JSON.parse(out.building);
    for (const f of j.floors) for (const [k, v] of Object.entries(f)) if (typeof v === 'string' && k !== 'key') assert.ok(allowed.has(v) || /^(working|waiting|error|idle|approval)$/.test(v), `${k}=${v}`);
  });
});

test('宿題(5)(6): 社名の初期値は架空で、フロア名・社名の入力欄の注意書きがある。利用者が入れた表示名は仕様として表示される', async () => {
  await setup(async (s) => {
    await feed(s);
    const b = safe((await raw(s.port, '/building')).text);
    assert.equal(b.company, 'ミマモリ・サンプル商事');
    assert.ok(b.floors.every((f) => /^第\d+開発部$/.test(f.name)), 'フロア名の初期値はフォルダ名・プロジェクト名由来でない');
    const r0 = await fetch(`http://127.0.0.1:${s.port}/`); await r0.arrayBuffer();
    const cookie = /office_local=[^;]+/.exec(r0.headers.get('set-cookie') ?? '')?.[0];
    const co = await (await fetch(`http://127.0.0.1:${s.port}/building-settings`, { headers: { Cookie: cookie } })).json();
    assert.equal(co.hint, 'スクショやシェア画像に表示されます。実在の会社名は入れないでください');
    const fl = await (await fetch(`http://127.0.0.1:${s.port}/floor-settings?floor=${b.floors[0].key}`, { headers: { Cookie: cookie } })).json();
    assert.equal(fl.hint, 'スクショやシェア画像に表示されます。実在の名前は入れないでください');
    // 利用者が入れた表示名は、仕様として許容(標準の表示にそのまま出る)。フォルダ名・ユーザー名に当たるものは断る
    const base = `http://127.0.0.1:${s.port}`;
    const same = { ...J, Cookie: cookie, Origin: base, 'Sec-Fetch-Site': 'same-origin' };
    const ok = await fetch(`${base}/floor-settings?floor=${b.floors[0].key}`, { method: 'POST', headers: same, body: JSON.stringify({ name: '企画チーム' }) });
    assert.equal(ok.status, 200);
    assert.match(safe((await raw(s.port, '/building')).text).floors.find((f) => f.key === b.floors[0].key).name, /^第\d+開発部$/, '撮影モード(Cookie なし)は架空の名前');
    assert.equal(safe((await raw(s.port, '/building', { headers: { Cookie: 'mimamori_view=own' } })).text).floors.find((f) => f.key === b.floors[0].key).name, '企画チーム');
    const ng = await fetch(`${base}/floor-settings?floor=${b.floors[0].key}`, { method: 'POST', headers: same, body: JSON.stringify({ name: 'customer-x' }) });
    assert.equal(ng.status, 400);
  });
});

test('許可リスト方式でコミット本文は標準の表示に送られない(stash の途中の変更は不要)。自分用の表示だけ本物の結果', async () => {
  await setup(async (s) => {
    const std = await raw(s.port, '/command', { method: 'POST', headers: J, body: JSON.stringify({ id: 'git-log' }) });
    assert.equal(std.status, 200);
    assert.ok(!/給与|hanako|SECRETMSG|customer-x|abc1234/.test(std.text));
    const own = await raw(s.port, '/command', { method: 'POST', headers: { ...J, ...OWN }, body: JSON.stringify({ id: 'git-log' }) });
    assert.ok(/abc1234/.test(own.text), '自分用の表示だけ本物の内容を送る');
  });
});

test('直した項目の再確認(複数フロア): ファイル名・コードの頭・鍵の頭・担当の種類名が、どのフロアの標準の表示にも出ない', async () => {
  await setup(async (s) => {
    await feed(s);
    const { out } = await collectStandard(s);
    for (const w of ['salary_2026', 'hanako_report', 'def secret_fn', 'sk-ant', 'taro-secret', 'index.html', 'acme-corp', 'customer-x']) {
      for (const [k, v] of Object.entries(out)) assert.ok(!v.includes(w), `${k} に ${w}`);
    }
  });
});

test('別名の鍵はフロアごとに別: 同じ実行IDでも、フロアをまたいで突き合わせられない', async () => {
  await setup(async (s) => {
    const a = mkProject('floor-one'); const b = mkProject('floor-two');
    await evPost(s, a, { kind: 'prompt', text: 'p', title: 'p', body: 'p' });
    await evPost(s, b, { kind: 'prompt', text: 'p', title: 'p', body: 'p' });
    await sleep(60);
    const floors = safe((await raw(s.port, '/building')).text).floors;
    const aliasOn = async (cwd, key) => {
      const p = readSse(s.port, `/events?floor=${key}`, {}, 400);
      await sleep(80);
      await evPost(s, cwd, { kind: 'subagent_start', agentId: 'shared-agent-id', agentType: 'shared-type', text: 'x' });
      const txt = await p;
      return { id: /"agentId":"(a-[0-9a-f]{10})"/.exec(txt)?.[1], type: /"agentType":"(agent-[0-9a-f]{10})"/.exec(txt)?.[1] };
    };
    const x = await aliasOn(a, floors[0].key);
    const y = await aliasOn(b, floors[1].key);
    assert.ok(x.id && y.id && x.type && y.type, '別名が付く');
    assert.notEqual(x.id, y.id);
    assert.notEqual(x.type, y.type);
  });
});

test('遠隔(合言葉を通したスマホ等)の応答には、自分用の表示に切り替えようとしても自分用の中身が入らない。本物のIDでは引けない', { timeout: 60_000 }, async () => {
  await setup(async (s) => {
    await feed(s);
    const TOKEN = 'test-token-0123456789abcdef'; // 架空の合言葉
    assert.equal(await s.enableRemote({ host: '127.0.0.1', token: TOKEN, port: 0 }), true);
    const rp = s.remotePort();
    // 対照: 同じデータを PC の自分用の表示で取ると本物の中身(秘密)が入っている(空の走査で合格にしない)
    const realIds = safe((await raw(s.port, '/projects', { headers: OWN })).text).map((x) => x.id).filter((id) => id !== 'demo');
    assert.equal(realIds.length, 2);
    let ownFloors = '';
    for (const id of realIds) ownFloors += await readSse(s.port, `/events?floor=${encodeURIComponent(id)}`, OWN);
    assert.ok(scan({ ownFloors }).length > 0, '自分用の表示には本物の中身が届く(対照)');
    // PC の画面の Cookie(office_local)も手に入れて、遠隔の要求に付け足す
    const ui = /office_local=([^;]+)/.exec((await fetch(`http://127.0.0.1:${s.port}/`)).headers.get('set-cookie') ?? '')?.[1];
    assert.ok(ui);
    const key = `office_key=${TOKEN}`;
    // 自分用の表示へ切り替えようとする試し(Cookie・PC の Cookie の付け足し・ヘッダーの偽装・URL の指定)
    const tries = [
      { label: '合言葉だけ', headers: { Cookie: key }, q: '' },
      { label: 'mimamori_view=own', headers: { Cookie: `${key}; mimamori_view=own` }, q: '' },
      { label: 'office_local も付ける', headers: { Cookie: `${key}; mimamori_view=own; office_local=${ui}` }, q: '' },
      { label: 'ヘッダーの偽装', headers: { Cookie: `${key}; mimamori_view=own`, 'X-Forwarded-For': '127.0.0.1', 'X-Forwarded-Host': `127.0.0.1:${s.port}`, Origin: `http://127.0.0.1:${s.port}`, 'Sec-Fetch-Site': 'same-origin' }, q: '' },
      { label: '?view=own', headers: { Cookie: `${key}; mimamori_view=own` }, q: 'view=own&own=1' },
    ];
    const withQ = (p, q) => (q ? `${p}${p.includes('?') ? '&' : '?'}${q}` : p);
    const out = {};
    let floorsSeen = 0;
    for (const t of tries) {
      const get = async (p) => { const r = await raw(rp, withQ(p, t.q), { headers: t.headers }); assert.equal(r.status, 200, `${t.label} ${p}`); return r.text; };
      const b = safe(await get('/building'));
      out[`${t.label} building`] = JSON.stringify(b);
      assert.ok(b.floors.length >= 2 && b.floors.every((f) => !('folderName' in f)), `${t.label}: 遠隔のビルにフォルダ名の項目がある`);
      out[`${t.label} daily`] = await get('/building/share-snapshot');
      out[`${t.label} timeline`] = await get('/building/timeline');
      out[`${t.label} projects`] = await get('/projects');
      out[`${t.label} building-sse`] = await readSse(rp, withQ('/building/events', t.q), t.headers);
      for (const f of b.floors) {
        floorsSeen++;
        // 接続中に秘密入りの作業を流し、送り出す時点(後から届く通知)でも遠隔には標準の表示しか出ないことを見る
        const p = readSse(rp, withQ(`/events?floor=${f.key}`, t.q), t.headers, 500);
        await sleep(100);
        await evPost(s, mkProject('customer-x-payroll'), { kind: 'say', text: 'TALKX def secret_fn(): return "TOPSECRET"' });
        await evPost(s, mkProject('acme-corp-site'), { kind: 'tool', toolName: 'Read', toolArg: 'hanako_report.md', text: 'hanako_report.mdを読んでいます' });
        const txt = await p;
        assert.ok(txt.includes('event: snapshot'), `${t.label}: フロアの SSE が届いていない`);
        out[`${t.label} floor-sse ${f.name}`] = txt;
        out[`${t.label} floor-share ${f.name}`] = await get(`/share-snapshot?floor=${f.key}`);
      }
    }
    assert.ok(floorsSeen >= 2 * tries.length);
    assert.deepEqual(scan(out), [], '遠隔の応答に自分用の中身(秘密)は0件');
    // 本物のID・鍵なしで計算できる別名(以前の FNV 32bit)は、遠隔のどの応答にも入らない(推測した名前・パスと手元で照合できない)
    const fnvAlias = (id) => { let h = 2166136261; for (const ch of `project:${id}`) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return `project-${h.toString(36).padStart(6, '0').slice(0, 6)}`; };
    const idHits = Object.entries(out).flatMap(([k, v]) => realIds.flatMap((id) => [id, fnvAlias(id)]).filter((w) => v.includes(w)).map(() => k));
    assert.deepEqual(idHits, [], '遠隔の応答に本物のID・鍵なしの別名は0件');
    const remoteIds = safe(out['合言葉だけ projects']).map((x) => x.id).filter((id) => id !== 'demo');
    assert.equal(remoteIds.length, 2);
    for (const al of remoteIds) {
      assert.match(al, /^project-[0-9a-f]{10}$/);
      const sse = await readSse(rp, `/events?project=${al}`, { Cookie: key });
      assert.ok(sse.includes('event: snapshot'), '別名でフロアを引ける');
      assert.deepEqual(scan({ sse }), [], '別名で引いたフロアも標準の表示だけ');
    }
    // 指示の送信は、画面が付けるキー・別名なら受け付け(RM-05)、本物のIDで既定以外のフロアを指したら 403
    const b0 = safe(out['合言葉だけ building']);
    const postI = (q) => raw(rp, `/instruction${q ? `?${q}` : ''}`, { method: 'POST', headers: { ...J, Cookie: key, Origin: `http://127.0.0.1:${rp}` }, body: JSON.stringify({ text: 'テスト' }) });
    assert.equal((await postI('')).status, 409, '階の決まり: 階キーの無い指示は断る(既定の階には入れない)');
    assert.equal((await postI(`floor=${b0.floors[0].key}`)).status, 202, 'キー宛て');
    assert.equal((await postI(`project=${remoteIds[0]}`)).status, 202, '別名宛て');
    for (const q of [`project=${encodeURIComponent(realIds[0])}`, `floor=${encodeURIComponent(realIds[0])}`]) {
      assert.equal((await postI(q)).status, 403, q.replace(/=.*/, '=(…)'));
    }
    // 本物のプロジェクトIDでは引けない(無いIDと同じ 404。名前を当てずっぽうに入れて実在を確かめられない)
    for (const id of [...realIds, 'no-such-project']) {
      for (const p of [`/events?project=${encodeURIComponent(id)}`, `/events?floor=${encodeURIComponent(id)}`, `/share-snapshot?floor=${encodeURIComponent(id)}`]) {
        assert.equal((await raw(rp, p, { headers: { Cookie: key } })).status, 404, p.replace(id, id === 'no-such-project' ? id : '(本物のID)'));
      }
    }
    // PC 側は本物のIDのまま引ける(見える範囲は変えない)
    assert.equal((await raw(s.port, `/share-snapshot?floor=${encodeURIComponent(realIds[0])}`)).status, 200);
  }, { remoteAllowed: true });
});
