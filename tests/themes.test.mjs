import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProject } from '../tools/new-project.mjs';
import { THEMES, COMPANY_THEME_IDS, applyTheme } from '../lib/themes.mjs';

const ROSTER = {
  company: 'example-secret-project',
  members: [
    { type: 'bucho', nickname: 'example-secret-project', name: '部長', dept: 'example-secret-project', color: '#f2c879' },
    { type: 'implementer', nickname: 'example-secret-project', name: '実装担当', dept: 'dev', color: '#f4a58f' },
    { type: 'ui-builder', nickname: 'ui', name: '画面', dept: 'dev', color: '#7fd0d6' },
    { type: 'qa-tester', nickname: 'qa', name: '確認', dept: 'dev', color: '#9ad9c9' },
    { type: 'privacy-checker', nickname: 'pc', name: '点検', dept: '制作部', color: '#b6a4e6' },
    { type: 'researcher', nickname: 'r', name: '調査', dept: 'research', color: '#8fc7e8' },
    { type: 'report-writer', nickname: 'w', name: '制作', dept: '制作部', color: '#9bd8a8' },
  ],
};

test('4テーマの定義: 架空名が16個以上', () => {
  assert.deepEqual(COMPANY_THEME_IDS, ['it', 'idol', 'school', 'factory']);
  for (const t of Object.values(THEMES)) assert.ok(t.nicknames.length >= 16 && new Set(t.nicknames).size === t.nicknames.length);
});

test('applyTheme: 席数・type・color・順序を保ち、決定的で、固有名が残らない', () => {
  for (const id of COMPANY_THEME_IDS) {
    const a = applyTheme(ROSTER, id, { seed: 's1' });
    assert.equal(a.members.length, ROSTER.members.length);
    assert.deepEqual(a.members.map((m) => [m.type, m.color]), ROSTER.members.map((m) => [m.type, m.color]));
    assert.deepEqual(applyTheme(ROSTER, id, { seed: 's1' }), a);
    assert.equal(a.company, THEMES[id].company);
    assert.ok(!JSON.stringify(a).includes('example-secret-project'));
    assert.equal(a.members[0].nickname.endsWith(THEMES[id].managerTitle), true);
    assert.equal(new Set(a.members.map((m) => m.nickname)).size, a.members.length);
    // 開発・調査の席の区分は保たれる(画面は dept の先頭で席を決める)
    const kinds = (r) => r.members.map((m) => (/^(dev|開発)/.test(m.dept) ? 'dev' : /^(research|調査)/.test(m.dept) ? 'research' : null));
    assert.deepEqual(kinds(a), kinds(ROSTER));
  }
  assert.notDeepEqual(applyTheme(ROSTER, 'idol', { seed: 'a' }).members.map((m) => m.nickname), applyTheme(ROSTER, 'idol', { seed: 'b' }).members.map((m) => m.nickname));
});

test('applyTheme: 未知のIDは名簿をそのまま返す', () => {
  assert.equal(applyTheme(ROSTER, 'nope', { seed: 'x' }), ROSTER);
  assert.equal(applyTheme(ROSTER, '__proto__', { seed: 'x' }), ROSTER);
});

test('new-project --theme idol: roster.json に theme と適用済みの名前が入る', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-theme-'));
  try {
    fs.mkdirSync(path.join(dir, '_template'));
    fs.writeFileSync(path.join(dir, '_template', 'project.json'), JSON.stringify({ name: 't', color: '' }));
    fs.writeFileSync(path.join(dir, '_template', 'roster.json'), JSON.stringify(ROSTER));
    const dest = createProject('demo-idol', dir, { theme: 'idol' });
    const r = JSON.parse(fs.readFileSync(path.join(dest, 'roster.json'), 'utf8'));
    assert.equal(r.theme, 'idol');
    assert.equal(r.company, THEMES.idol.company);
    assert.ok(!JSON.stringify(r).includes('example-secret-project'));
    assert.throws(() => createProject('demo-x', dir, { theme: 'bad' }), /--theme/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
