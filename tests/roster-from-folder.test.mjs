import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../office-server.mjs';
import { createState, replaceRoster, snapshot as snapshotAny } from '../lib/state.mjs';
// 既定は遠隔向け(本文を出さない)。このテストは PC の画面に出る内容を見るので local にする
const snapshot = (s, n = Date.now(), o = {}) => snapshotAny(s, n, { local: true, ...o });
import { ROLE_MAX, THEME_IDS, parseFrontmatter, readAgentDefs, rosterFromFolder, nameMembers, sameFolder } from '../lib/roster-from-folder.mjs';

const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'office-roster-'));
const agent = (root, file, fm, body = '本文は読まない') => {
  const dir = path.join(root, '.claude', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, file), `---\n${fm}\n---\n${body}\n`);
};
const BASE = {
  company: 'base',
  members: [
    { type: 'bucho', nickname: 'ムサシ部長', name: '部長', dept: '会議テーブル', color: '#f2c879' },
    { type: 'report-writer', nickname: 'ミナトくん', name: 'レポート作成担当', dept: '制作部', color: '#8fc7e8' },
    { type: 'implementer', nickname: 'ツバサくん', name: '実装担当', dept: 'dev', color: '#f4a58f' },
    { type: 'general-purpose', nickname: '万能', name: '万能担当', dept: 'research', color: '#9ad9c9' },
  ],
};

test('parseFrontmatter: 先頭の name / description だけ読む(本文・コメント行は読まない)', () => {
  const t = '---\nname: qa-tester\ndescription: "動作確認担当。細かい説明"\nmodel: sonnet\n---\n# 本文\nname: ほか\n';
  assert.deepEqual(parseFrontmatter(t), { name: 'qa-tester', description: '動作確認担当。細かい説明', model: 'sonnet' });
  assert.deepEqual(parseFrontmatter('見出しだけ'), {});
});

test('rosterFromFolder: 元の名簿にある種類はそのまま、知らない種類は開発部・調査部の空き席へ。組み込みと部長は常に残る', () => {
  const d = mk();
  try {
    agent(d, 'report-writer.md', 'name: report-writer\ndescription: x');
    agent(d, 'tool-a.md', 'name: tool-a\ndescription: 道具Aの担当。詳しい説明');
    agent(d, 'tool-b.md', 'name: tool-b\ndescription: 道具B');
    agent(d, 'bad.md', 'name: ../evil\ndescription: x'); // 規則に合わない名前は読まない
    const r = rosterFromFolder(d, BASE, { keepNames: true });
    const types = r.members.map((m) => m.type);
    assert.deepEqual(types, ['bucho', 'report-writer', 'general-purpose', 'tool-a', 'tool-b']);
    assert.equal(r.members.find((m) => m.type === 'report-writer').nickname, 'ミナトくん'); // keepNames のときは元の愛称を使う
    assert.notEqual(rosterFromFolder(d, BASE).members.find((m) => m.type === 'report-writer').nickname, 'ミナトくん'); // 既定は、フォルダごとの名前
    assert.equal(r.members.find((m) => m.type === 'tool-a').name, '道具Aの担当'); // description の最初の句
    assert.equal(r.members.find((m) => m.type === 'tool-a').dept, 'dev');
    assert.equal(r.company, path.basename(d));
    assert.equal(types.includes('implementer'), false); // このフォルダに無い担当は出ない
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('rosterFromFolder: 席が足りない分は座らせない。担当が1つも無いフォルダは部長と組み込みだけ', () => {
  const d = mk();
  const e = mk();
  try {
    for (let i = 0; i < 9; i++) agent(d, `a${i}.md`, `name: a${i}\ndescription: 担当${i}`);
    const r = rosterFromFolder(d, BASE);
    assert.equal(r.members.filter((m) => /^(dev|開発)/.test(m.dept)).length, 3); // 開発部は3席まで
    assert.equal(r.members.filter((m) => /^(research|調査)/.test(m.dept)).length, 2); // 調査部は2席まで(組み込みの1席を含む)
    assert.deepEqual(rosterFromFolder(e, BASE).members.map((m) => m.type), ['bucho', 'general-purpose']);
    assert.deepEqual(readAgentDefs(path.join(e, 'none')), []);
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(e, { recursive: true, force: true }); }
});

test('replaceRoster: 席が入れ替わり、途中経過は消えるが、看板・指示は残る', () => {
  const st = createState(BASE);
  st.board.push({ id: 'c1', title: '残る', owner: '部長', column: 'done' });
  st.bindings.set('ag1', 'implementer');
  replaceRoster(st, { company: 'next', members: [BASE.members[0]] });
  assert.deepEqual([...st.seats.keys()], ['bucho']);
  assert.equal(st.bindings.size, 0);
  assert.equal(st.board.length, 1);
  assert.deepEqual(snapshot(st, 0).members.map((m) => m.seat), ['bucho']);
});

test('POST /project-root で、フォルダの .claude/agents に合わせて名簿が変わり、見ている画面へ snapshot が届く', async () => {
  const d = mk();
  const dataDir = mk();
  const pick = path.join(d, '別のプロジェクト');
  agent(pick, 'my-tool.md', 'name: my-tool\ndescription: 専用ツール担当。説明');
  const s = await startServer({ port: 0, rootsFile: path.join(dataDir, 'roots.json'), snsFile: path.join(dataDir, 'sns.json'), estimatesFile: path.join(dataDir, 'e.jsonl') });
  const ac = new AbortController();
  try {
    // 本物の席・役割名は自分用の表示で見る(標準の表示は許可リストで別名・決まった名前になる。下で確かめる)
    const res = await fetch(`http://127.0.0.1:${s.port}/events`, { signal: ac.signal, headers: { Cookie: 'mimamori_view=own' } });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const nextSnapshot = async () => {
      for (;;) {
        const i = buf.indexOf('\n\n');
        if (i >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          if (/^event: snapshot/m.test(block)) return JSON.parse(/^data: (.*)$/m.exec(block)[1]);
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('closed');
        buf += dec.decode(value);
      }
    };
    const first = await nextSnapshot();
    assert.ok(first.members.length > 3); // 最初は元の名簿
    const r = await fetch(`http://127.0.0.1:${s.port}/project-root`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ root: pick }) });
    assert.equal(r.status, 200);
    const next = await nextSnapshot();
    assert.deepEqual(next.members.map((m) => m.seat).sort(), ['bucho', 'general-purpose', 'my-tool'].sort());
    assert.equal(next.members.find((m) => m.seat === 'my-tool').name, '専用ツール担当'); // 役割名
    assert.match(next.members.find((m) => m.seat === 'my-tool').nickname, /(くん|さん)$/); // 名前はフォルダごとに自動で付く
    assert.match(next.members.find((m) => m.seat === 'bucho').nickname, /部長$/);
    assert.notEqual(next.members.find((m) => m.seat === 'bucho').nickname, 'ムサシ部長');
    // 標準の表示: 元の名簿に無い定義名は別名に、説明文の役割名は決まった名前に(愛称はツールが作った名前なのでそのまま)
    const ac2 = new AbortController();
    try {
      const r2 = await fetch(`http://127.0.0.1:${s.port}/events`, { signal: ac2.signal });
      const rd = r2.body.getReader();
      let b2 = '';
      while (!/\n\n/.test(b2)) b2 += new TextDecoder().decode((await rd.read()).value);
      const std = JSON.parse(/^data: (.*)$/m.exec(b2)[1]);
      const mine = std.members.find((m) => !['bucho', 'general-purpose'].includes(m.seat));
      assert.match(mine.seat, /^agent-[0-9a-f]{10}$/);
      assert.equal(mine.name, '担当');
      assert.equal(mine.nickname, next.members.find((m) => m.seat === 'my-tool').nickname);
      assert.ok(!/my-tool|専用ツール/.test(JSON.stringify(std)));
    } finally { ac2.abort(); }
  } finally { ac.abort(); await s.close(); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('resetWorkState: 前のフォルダの看板・ログ・集計・活動・部長の発言は空に戻り、指示・回答・成果物・答え待ちの質問は残る', async () => {
  const { resetWorkState } = await import('../lib/state.mjs');
  const st = createState(BASE);
  st.board.push({ id: 'c1', title: '前の作業', owner: '部長', column: 'done' });
  st.log.push({ ts: 1, text: 'x' });
  st.activity.push({ ts: 1 });
  st.talk.push({ ts: 1, text: 'x' });
  st.counters.tools = 5; st.counters.startedAt = 123;
  st.decisions.push({ id: 'd1', status: 'answered' }, { id: 'd2', status: 'pending' });
  st.instructions.push({ id: 'i1', text: '指示', status: 'queued' });
  st.answers.push({ id: 'a1' });
  st.deliverables.push({ id: 'v1' });
  st.delegateSeq = 7;
  resetWorkState(st);
  assert.deepEqual([st.board, st.log, st.activity, st.talk], [[], [], [], []]);
  assert.deepEqual(st.counters, { tools: 0, delegates: 0, startedAt: null });
  assert.deepEqual(st.decisions.map((d) => d.id), ['d2']); // 答え待ちは残す
  assert.equal(st.instructions.length, 1);
  assert.equal(st.answers.length, 1);
  assert.equal(st.deliverables.length, 1);
  assert.equal(st.delegateSeq, 7); // 増え続ける値は戻さない
});

test('nameMembers: 同じフォルダなら同じ名前、別のフォルダなら別の名前。部長は〜部長で、重複しない', () => {
  const a = mk();
  const b = mk();
  try {
    const many = { members: [BASE.members[0], ...Array.from({ length: 12 }, (_, i) => ({ type: `t${i}`, name: `担当${i}`, nickname: 'x', dept: 'dev' }))] };
    const n1 = nameMembers(many.members, a);
    assert.deepEqual(nameMembers(many.members, a).map((m) => m.nickname), n1.map((m) => m.nickname)); // 同じフォルダ→同じ
    assert.notDeepEqual(nameMembers(many.members, b).map((m) => m.nickname), n1.map((m) => m.nickname)); // 別フォルダ→別
    assert.match(n1[0].nickname, /^.+部長$/);
    const names = n1.slice(1).map((m) => m.nickname.replace(/(くん|さん)$/, ''));
    assert.equal(new Set(names).size, names.length); // 重ならない
    assert.equal(sameFolder(a, a), true);
    assert.equal(sameFolder(a, b), false);
    assert.equal(sameFolder(null, a), false);
  } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});

test('テーマ: フォルダごとに6種類から自動で決まり(同じフォルダなら同じ)、元の既定のフォルダは default。snapshot に会社名とテーマが載る', async () => {
  const { THEME_IDS, themeOf } = await import('../lib/roster-from-folder.mjs');
  const a = mk();
  const b = mk();
  try {
    assert.equal(THEME_IDS.length, 6);
    assert.equal(themeOf(a), themeOf(a));
    assert.ok(THEME_IDS.includes(rosterFromFolder(a, BASE).theme));
    assert.equal(rosterFromFolder(a, BASE).theme, themeOf(a));
    assert.equal(rosterFromFolder(a, BASE, { keepNames: true }).theme, 'default');
    const seen = new Set(Array.from({ length: 40 }, (_, i) => themeOf(`${a}-${i}`)));
    assert.ok(seen.size >= 4); // 偏らず、いろいろなテーマに割り当たる
    const r = rosterFromFolder(b, BASE);
    const snap = snapshot(createState(r), 0);
    assert.equal(snap.theme, r.theme);
    assert.equal(snap.company, '株式会社AIオフィス'); // 既定は 'it' の見立て(フォルダ名は看板に出さない)
    assert.equal(snapshot(createState(BASE), 0).theme, 'default'); // 名簿に指定が無ければ default
  } finally { fs.rmSync(a, { recursive: true, force: true }); fs.rmSync(b, { recursive: true, force: true }); }
});

test('見立て: 既定は it。引数 > OFFICE_THEME > 名簿の theme の順で選び、エージェント名・フォルダ名は画面の名前に残らない', () => {
  const d = mk();
  try {
    agent(d, 'example-secret-project.md', 'name: example-secret-project\ndescription: 秘密の担当');
    const def = rosterFromFolder(d, BASE);
    assert.equal(def.companyTheme, 'it');
    assert.equal(def.company, '株式会社AIオフィス');
    assert.ok(!JSON.stringify([def.company, def.members.map((m) => [m.nickname, m.dept])]).includes('example-secret-project')); // type は席の識別なので変えない
    assert.ok(THEME_IDS.includes(def.theme)); // theme は画面の雰囲気のまま
    assert.equal(rosterFromFolder(d, { ...BASE, theme: 'school' }).company, 'AI学園');
    assert.equal(rosterFromFolder(d, { ...BASE, theme: 'school' }, { theme: 'factory' }).company, 'AI製作所');
    assert.equal(rosterFromFolder(d, BASE, { keepNames: true }).companyTheme, undefined); // 元の既定のフォルダは明示が無ければそのまま
    assert.equal(rosterFromFolder(d, BASE, { keepNames: true, theme: 'idol' }).company, 'AIプロダクション');
    const prev = process.env.OFFICE_THEME;
    process.env.OFFICE_THEME = 'idol';
    try { assert.equal(rosterFromFolder(d, BASE).company, 'AIプロダクション'); } finally { if (prev === undefined) delete process.env.OFFICE_THEME; else process.env.OFFICE_THEME = prev; }
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('ユーザー全体の担当(userAgentsDir)の name・description だけを名簿に入れる。長い役職名は省略記号で切り、本文は読まない', () => {
  const d = mk();
  const u = mk();
  try {
    fs.writeFileSync(path.join(u, 'user-a.md'), '---\nname: user-a\ndescription: とてもとてもとても長い役職名の担当。説明\n---\nSECRET-BODY\n');
    fs.writeFileSync(path.join(u, 'tool-a.md'), '---\nname: tool-a\ndescription: ユーザー側の別説明\n---\n');
    agent(d, 'tool-a.md', 'name: tool-a\ndescription: 道具Aの担当。詳しい説明');
    const r = rosterFromFolder(d, BASE, { keepNames: true, userAgentsDir: u });
    const a = r.members.find((m) => m.type === 'user-a');
    assert.ok(a, 'ユーザー全体の担当が入る');
    assert.equal([...a.name].length, ROLE_MAX);
    assert.ok(a.name.endsWith('…'));
    assert.equal(r.members.find((m) => m.type === 'tool-a').name, '道具Aの担当', '同じ名前はプロジェクトの定義が先');
    assert.ok(!JSON.stringify(r).includes('SECRET-BODY'));
    assert.equal(rosterFromFolder(d, BASE, { keepNames: true }).members.some((m) => m.type === 'user-a'), false, '指定が無ければ読まない');
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(u, { recursive: true, force: true }); }
});

test('開発部・調査部があふれたら、使われていない別の部署の席(seat は元のまま)へ入れる。それも無ければ座らせない', () => {
  const d = mk();
  try {
    const base = { company: 'b', members: [...BASE.members, { type: 'v1', nickname: 'x', name: 'v1', dept: '検証部', color: '#111' }, { type: 'v2', nickname: 'y', name: 'v2', dept: '検証部', color: '#222' }] };
    for (let i = 1; i <= 8; i++) agent(d, `t${i}.md`, `name: t${i}\ndescription: 担当${i}`);
    const r = rosterFromFolder(d, base, { keepNames: true });
    const t = (n) => r.members.find((m) => m.type === n);
    for (const n of ['t1', 't2', 't3', 't4']) assert.ok(t(n)?.dept === 'dev' || t(n)?.dept === 'research', n); // 席が dev3 + research(general-purpose 込みで1)
    const moved = r.members.filter((m) => m.seat);
    assert.ok(moved.length >= 1);
    for (const m of moved) assert.ok(['report-writer', 'v1', 'v2'].includes(m.seat), '元の席の id');
    assert.equal(new Set(moved.map((m) => m.seat)).size, moved.length, '席は重ならない');
    assert.ok(r.members.length < 1 + 1 + 8 + 1, '入りきらない分は座らせない');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('CR-6 担当が32人を超えても、階の中の愛称は重ならず数字を含まない', () => {
  const members = [{ type: 'bucho', name: '部長', nickname: '部長' }, ...Array.from({ length: 50 }, () => ({ type: 'implementer', name: '実装担当', nickname: 'x' }))];
  const out = nameMembers(members, path.join(os.tmpdir(), 'cr6-架空')).map((m) => m.nickname);
  assert.equal(new Set(out).size, out.length);
  assert.ok(out.every((n) => !/[0-9０-９]/.test(n)));
});

test('採点役(name が scorer- で始まる)は採点部の席へ(SCORE_MAX まで)。開発部・調査部の席は使わず、ほかの種類の割り当ては変わらない', async () => {
  const { SCORE_MAX } = await import('../lib/roster-from-folder.mjs');
  const d = mk();
  try {
    agent(d, 'tool-a.md', 'name: tool-a\ndescription: 道具A');
    agent(d, 'tool-z.md', 'name: tool-z\ndescription: 道具Z');
    const without = rosterFromFolder(d, BASE, { keepNames: true }).members.map((m) => [m.type, m.dept]);
    for (let i = 0; i < SCORE_MAX; i++) agent(d, `scorer-${i}.md`, `name: scorer-${i}\ndescription: 採点役${i}`);
    const r = rosterFromFolder(d, BASE, { keepNames: true });
    assert.deepEqual(r.members.filter((m) => !m.type.startsWith('scorer-')).map((m) => [m.type, m.dept]), without, '採点役が増えても、ほかの種類の席は同じ');
    assert.deepEqual(r.members.filter((m) => m.type.startsWith('scorer-')).map((m) => m.dept), Array(SCORE_MAX).fill('score'));
    assert.equal(rosterFromFolder(d, BASE).members.filter((m) => m.dept === '採点部').length, SCORE_MAX, '見立て(it)でも採点部の名前は同じ');
    // 採点部があふれた分は、ほかの種類と同じ順で開発部→調査部の空きへ
    for (let i = SCORE_MAX; i < SCORE_MAX + 2; i++) agent(d, `scorer-${i}.md`, `name: scorer-${i}\ndescription: 採点役${i}`);
    const over = rosterFromFolder(d, BASE, { keepNames: true }).members;
    assert.equal(over.filter((m) => m.dept === 'score').length, SCORE_MAX);
    assert.deepEqual(over.filter((m) => m.type.startsWith('scorer-') && m.dept !== 'score').map((m) => m.dept), ['dev', 'dev']);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});
