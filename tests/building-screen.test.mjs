// ビルの画面(断面図・帯・設定欄・経路)の確認。DOM を使わない純粋な部分と、ファイルの中身で確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPANY_NOTICE, FLOOR_NAME_NOTICE, settingNameShapeOk } from '../lib/building-contract.mjs';
import { planRows, fmtTokens, fmtMoney, quotaText, FOLD_THRESHOLD, WINDOWS, litWindows, describeFloor, buildingTexts, floorHeight } from '../public/building.js';
import { publicBuilding } from '../lib/building-view.mjs';
import { nameProblem, COMPANY_NOTICE as C2, FLOOR_NAME_NOTICE as F2 } from '../public/settings-building.js';

const dir = path.dirname(fileURLToPath(import.meta.url));
const pub = (n) => fs.readFileSync(path.join(dir, '..', 'public', n), 'utf8');
const fx = (n) => JSON.parse(fs.readFileSync(path.join(dir, 'fixtures', n), 'utf8'));
const tile = (key, status, alert = null, staff = 1) => ({ key, name: key, staff, status, alert, alertCount: alert ? 1 : 0, idleSec: 0 });

test('並び順: 状態が変わってもフロアの並び順を入れ替えない(サーバーの送り出しも画面も)', () => {
  const a = [tile('fl-0000000001', 'idle'), tile('fl-0000000002', 'working'), tile('fl-0000000003', 'working'), tile('fl-0000000004', 'idle', 'error')];
  const keys = (fl) => fl.map((f) => f.key);
  const order = keys(a);
  assert.deepEqual(planRows(a, false).rows.map((r) => r.f.key), order);
  // 状態を入れ替えても同じ並び
  const b = a.map((f, i) => ({ ...f, status: ['working', 'idle', 'waiting', 'error'][i], alert: i === 2 ? 'waiting' : null }));
  assert.deepEqual(planRows(b, false).rows.map((r) => r.f.key), order);
  // サーバーの許可リスト(publicBuilding)も、集計から来た順のまま送る
  for (const fl of [a, b]) assert.deepEqual(keys(publicBuilding({ company: 'x', floors: fl }).floors), order);
  const s = fx('building-summary.json');
  assert.deepEqual(keys(publicBuilding({ company: 'x', floors: s.floors }).floors), ['demo-1', 'demo-2', 'demo-3']);
  // 画面は第1開発部(最初)を一番下の階にする(DOM では逆順に積む)
  assert.match(pub('building.js'), /nodes\.reverse\(\)/);
  assert.doesNotMatch(pub('building.js'), /\.sort\(\(a, b\) => rank/);
});

test('7フロア以上では休みのフロアを細くたたむ。フロアは抜かず、並び順も変えない。呼び出しのある休みはたたまない', () => {
  const fl = [];
  for (let i = 0; i < FOLD_THRESHOLD; i++) fl.push(tile(`fl-00000000${String(i).padStart(2, '0')}`, i < 2 ? 'working' : 'idle', i === 6 ? 'error' : null));
  const closed = planRows(fl, false);
  assert.equal(closed.fold, true);
  assert.equal(closed.folded, 4); // 休み5のうち、エラーの1つはたたまない
  assert.equal(closed.rows.length, FOLD_THRESHOLD);
  assert.deepEqual(closed.rows.map((r) => r.f.key), fl.map((f) => f.key));
  assert.deepEqual(closed.rows.map((r) => r.compact), [false, false, true, true, true, true, false]);
  assert.ok(planRows(fl, true).rows.every((r) => !r.compact));
  assert.equal(planRows(fl.slice(0, 6), false).fold, false);
});

test('窓の明かり: 働いている担当の数だけ灯り、休みのフロアは全部消える', () => {
  assert.equal(litWindows(tile('k', 'working', null, 3)).length, 3);
  assert.equal(litWindows(tile('k', 'waiting', 'waiting', 1)).length, 1);
  assert.equal(litWindows(tile('k', 'working', null, 30)).length, WINDOWS);
  assert.equal(litWindows(tile('k', 'idle', null, 0)).length, 0);
  assert.equal(litWindows(tile('k', 'idle', null, 2)).length, 0);
  for (const i of litWindows(tile('k', 'working', null, 8))) assert.ok(i >= 0 && i < WINDOWS);
});

test('ビルの大きさ: 3フロアでも画面に収まり、下半分が空かない高さ。フロアが多いと最小の高さになる', () => {
  const h3 = floorHeight(856, 3, 0);
  assert.ok(h3 * 3 + 230 >= 856 * 0.6 && h3 * 3 + 230 <= 856, String(h3));
  assert.equal(floorHeight(856, 30, 0), 56);
  assert.ok(floorHeight(700, 3, 0, true) <= 112);
});

test('ビルの絵は標準の表示の許可リストの項目だけで描く(余計な項目が混ざっても描かない)', () => {
  const s = fx('building-summary.json');
  // サーバーが誤って余計な値を足したとしても、画面の文字には出ない
  const junk = 'C:/Users/example/secret-project';
  const dirty = { ...s, path: junk, floors: s.floors.map((f) => ({ ...f, folderName: junk, cwd: junk, sessionId: 'sess-123', lastText: 'ファイルを直しました' })) };
  const texts = buildingTexts(dirty);
  const blob = texts.join(' | ');
  for (const bad of ['example', 'secret', 'sess-123', 'ファイルを直しました', 'C:/']) assert.ok(!blob.includes(bad), bad);
  // 描く文字は、社名・フロア名・決まった言葉・数字だけで組み立てられる
  const allowedWords = new Set([s.company, ...s.floors.map((f) => f.name)]);
  const fixed = /^(?:\d+F|(?:いま)?\d+人|作業中|確認待ち|エラー|休み|承認待ち|確認待ち \d+件|承認待ち \d+件|エラー \d+件|[\d.]+[KM]?|約[\d,]+円|約\$[\d.]+|—|\d+%|\d+ \/ \d+ フロア(?:\(休み \d+\))?|\d+ 件)$/;
  for (const t of texts) {
    if (allowedWords.has(t) || fixed.test(t)) continue;
    // 読み上げ用の文(aria-label)は、階・フロア名・人数・状態をつないだ決まった形
    const m = /^(\d+)階 (.+?)、いま(\d+)人、(作業中|確認待ち|エラー|休み)(?:、(確認待ち|承認待ち|エラー))?$/.exec(t);
    assert.ok(m && allowedWords.has(m[2]), t);
  }
  // 自分用の表示のときだけフォルダ名が付く
  assert.equal(describeFloor(dirty.floors[0], 1).folder, undefined);
  assert.equal(describeFloor(dirty.floors[0], 1, true).folder, junk);
  // 描く部分は describeFloor の結果だけを textContent に入れる
  const src = pub('building.js');
  const paint = /function paintTile[\s\S]*?\n\}/.exec(src)[0];
  for (const m of paint.matchAll(/textContent = ([^;]+);/g)) assert.match(m[1], /^d\.\w+$/, m[1]);
});

test('帯の数字の表記', () => {
  assert.equal(fmtTokens(1834200), '1.83M');
  assert.equal(fmtTokens(950), '950');
  assert.equal(fmtMoney({ jpy: 1850, usd: 12.3 }), '約1,850円');
  assert.equal(fmtMoney({ jpy: null, usd: null }), '—');
  assert.equal(quotaText({ pct: 41.6 }), '42%');
  assert.equal(quotaText(null), '—');
});

test('設定欄の注意書きは契約と同じ文で、入力欄の検証は契約と同じ形', () => {
  assert.equal(C2, COMPANY_NOTICE);
  assert.equal(F2, FLOOR_NAME_NOTICE);
  assert.match(pub('settings-building.js'), /bs-notice/);
  for (const v of ['第1開発部', 'a'.repeat(20), '', ' x', 'x'.repeat(21), 'a/b', 'a\b', 'a:b', 'a\nb']) {
    assert.equal(nameProblem(v) === null, settingNameShapeOk(v), JSON.stringify(v));
  }
});

test('index.html: 帯・ビルに戻る・ビルの絵があり、WebGL の読み込みをビルの画面で持たない', () => {
  const h = pub('index.html');
  for (const id of ['building-bar', 'back-building', 'building-view', 'building-settings', 'floor-host']) assert.match(h, new RegExp(`id="${id}"`), id);
  assert.match(h, /src="\/static\/app\.js"/);
  assert.doesNotMatch(h, /src="\/static\/office\.js"/); // 3D は floor.js が、入ったときに初めて読み込む
  assert.equal((h.match(/id="building-bar"/g) || []).length, 1); // 帯は1本だけ
});

test('ビルの画面のコードは three を読まず、rAF・innerHTML を使わない', () => {
  for (const f of ['app.js', 'building.js', 'settings-building.js']) {
    const src = pub(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // コメントは除く
    assert.doesNotMatch(src, /from ['"]three|WebGL|requestAnimationFrame|innerHTML|insertAdjacentHTML|localStorage/, f);
  }
  assert.match(pub('app.js'), /document\.hidden/);
  assert.match(pub('building.css'), /\.tab-hidden[^{]*\{[^}]*animation-play-state:\s*paused/);
});

test('経路: ハッシュの読み取りと不正な鍵の拒否', async () => {
  // app.js は import した時点で document に触るので、parseRoute の本体だけ取り出して確かめる
  const src = pub('app.js');
  const re = /const FLOOR_KEY_RE = (\/.*\/);[\s\S]*?export function parseRoute\(hash\) \{([\s\S]*?)\n\}/.exec(src);
  assert.ok(re);
  const parse = new Function('FLOOR_KEY_RE', `return function(hash){${re[2]}}`)(eval(re[1]));
  assert.deepEqual(parse('#/'), { view: 'building' });
  assert.deepEqual(parse(''), { view: 'building' });
  assert.deepEqual(parse('#/floor/fl-0123456789'), { view: 'floor', key: 'fl-0123456789', seat: null });
  assert.deepEqual(parse('#/floor/demo-2/seat/dev'), { view: 'floor', key: 'demo-2', seat: 'dev' });
  assert.deepEqual(parse('#/floor/C:/Users/x'), { view: 'building' });
  assert.deepEqual(parse('#/floor/fl-ZZZ'), { view: 'building' });
});

test('ビルの絵に使う FloorTile の項目は許可リストのキーだけ', () => {
  const src = pub('building.js');
  // タイルへ入れる値は FloorTile のキー(name/staff/status/alert/alertCount)と pc(run/stale の2語だけ)と folderName(自分用のみ)だけ
  const used = new Set([...src.matchAll(/\bf\.(\w+)/g)].map((m) => m[1]));
  for (const k of used) assert.ok(['key', 'name', 'staff', 'status', 'alert', 'alertCount', 'folderName', 'pc'].includes(k), k);
  assert.match(src, /own && f\.folderName/);
  assert.doesNotMatch(src, /f\.(?:idleSec)/); // 経過は窓の明かりで見せ、秒は出さない
});

test('ビルの画面で部品を隠す規則は、body の直下に足す日報カード(.rc-modal)を隠さない。フロアではデモの帯を上の帯の下に出す', () => {
  const css = pub('building.css');
  const rule = css.match(/body\.view-building > \*([^{]*)\{[^}]*display:\s*none/);
  assert.ok(rule, '隠す規則がある');
  assert.match(rule[1], /:not\(\.rc-modal\)/);
  assert.match(css, /body\.view-floor \.rc-demo\s*\{[^}]*top:\s*var\(--bar-h\)/);
  // 動画ボタンは書き出し中と結果を文字で知らせる
  assert.match(pub('app.js'), /作成中/);
  assert.match(pub('app.js'), /動画を作れませんでした/);
});

test('フロアの画面の重なり: 赤い帯の分を下げ幅から消さない・日報カードは上の帯より手前・スマホの帯は1行・視点は空き領域の変化で取り直す', () => {
  const css = pub('building.css');
  // body で --attn-h を上書きすると :root.in-floor.has-attn(帯の分を足す)が効かず、判断待ちのカードが赤い帯に隠れていた
  const outside = css.replace(/@media[^{]*\{[\s\S]*?\n\}/g, '');
  assert.doesNotMatch(outside, /body\.view-floor\s*\{[^}]*--attn-h/);
  assert.match(pub('style.css'), /:root\.in-floor\.has-attn\s*\{[^}]*--attn-h:\s*calc\(var\(--bar-h/);
  const modalZ = Number(/\.rc-modal\s*\{[^}]*z-index:\s*(\d+)/.exec(pub('report-card.css'))?.[1]);
  const barZ = Number(/\.building-bar\s*\{[^}]*z-index:\s*(\d+)/.exec(css)?.[1]);
  assert.ok(modalZ > barZ, `日報カード(${modalZ})は上の帯(${barZ})より手前`);
  assert.match(css, /body\.view-floor \.bb-main\s*\{\s*display:\s*none/);
  const office = pub('office.js');
  assert.match(office, /new ResizeObserver\(\(\) => layout\(\)\)/);
  assert.match(office, /attributeFilter:\s*\['class'\]/);
  assert.match(office, /VIEW_H \+ LABEL_BELOW/);
});

test('フロアに入る間はエレベーターの演出を出し、フロアの最初のデータで扉を開ける。上の帯は狭い幅で飾りから省く', () => {
  const app = pub('app.js');
  assert.match(app, /エレベーターで移動中…/);
  assert.match(app, /liftShow\(key\);[\s\S]*?await import\('\.\/floor\.js'\)/); // 3D の読み込みより先に出す
  assert.match(app, /addEventListener\('mimamori:snapshot', l\.off/);
  assert.match(app, /function leaveFloor\(\) \{\s*liftHide\(\);/);
  const css = pub('building.css');
  assert.match(css, /@media \(min-width: 761px\) and \(max-width: 1060px\)[\s\S]*?\.bb-co \{ display: none; \}/);
  assert.doesNotMatch(css, /three/);
});

test('画面の整理(v0.3.0 第1回): 日報カードと設定欄は同時に開かない・文字ラベル・1F表記・休みの言葉・確認待ちへ直接移る', async () => {
  const { activeText } = await import('../public/building.js');
  assert.equal(activeText({ activeFloors: 2, floorCount: 3 }), '2 / 3 フロア(休み 1)');
  assert.equal(activeText({ activeFloors: 3, floorCount: 3 }), '3 / 3 フロア');
  const app = pub('app.js');
  assert.match(app, /closeCards\(\);\s*\n\s*const \{ openSettings \}/);
  assert.match(app, /closeSettings\(\);\s*\n\s*\(await import\('\.\/building-card\.js'\)\)/);
  assert.match(app, /al-\(waiting\|approval\)/);
  assert.match(pub('settings-building.js'), /ビルの画面では「\$\{i \+ 1\}F \$\{f\.name\}」/); // 設定の各行に、画面での階と名前を並べる
  assert.doesNotMatch(pub('settings-building.js'), /段目/);
  const html = pub('index.html');
  for (const t of ['日報カード</button>', 'タイムラプス動画を保存</button>', '⚙ 設定</button>']) assert.ok(html.includes(t), t);
});

test('人数の表示は目標へ1人ずつ近づく(デモで3→1→7と跳ねて見えない)', async () => {
  const { easeStaff, STAFF_STEP_MS } = await import('../public/building.js');
  let s = easeStaff(undefined, 3, 0);
  assert.equal(s.n, 3);
  s = easeStaff(s, 7, 100); assert.equal(s.n, 3); // 間隔が足りない間は動かない
  s = easeStaff(s, 7, STAFF_STEP_MS); assert.equal(s.n, 4);
  s = easeStaff(s, 1, STAFF_STEP_MS * 2); assert.equal(s.n, 3);
  s = easeStaff(s, 3, STAFF_STEP_MS * 3); assert.equal(s.n, 3);
});

test('スマホ幅は常に縦リスト・社名に株式会社を勝手に足さない・動画は空なら成功にしない', async () => {
  assert.match(pub('building.js'), /classList\.toggle\('bld-list', narrow\)/);
  for (const f of ['building-card.js', 'report-card.js']) assert.doesNotMatch(pub(f), /株式会社\$\{/, f);
  const { saveBlob } = await import('../public/timelapse.js');
  assert.throws(() => saveBlob(new Blob([]), 'a.webm'), /empty/);
  let clicked = 0; const kids = [];
  const doc = { createElement: () => ({ click() { clicked++; }, remove() {} }), body: { append: (n) => kids.push(n) } };
  const msg = saveBlob(new Blob(['x']), 'a.webm', { doc, url: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } });
  assert.equal(clicked, 1); assert.equal(kids.length, 1); assert.match(msg, /ダウンロード/);
});

test('休みのフロアの開閉ボタンは「広げる/畳む」の対。確認待ち・エラーのあるフロアは畳まない', async () => {
  const { foldLabel, planRows } = await import('../public/building.js');
  assert.equal(foldLabel(3, false), '休みのフロア 3 を広げる');
  assert.equal(foldLabel(3, true), '休みのフロア 3 を畳む');
  const floors = Array.from({ length: 7 }, (_, i) => ({ key: `k${i}`, status: 'idle', alert: null }));
  floors[2].alert = 'waiting';
  floors[4].alert = 'error';
  const p = planRows(floors, false);
  assert.deepEqual(p.rows.filter((r) => r.compact).map((r) => r.f.key), ['k0', 'k1', 'k3', 'k5', 'k6']);
});

test('画面の整理(v0.3.0 第3回): 帯は「今」と書く・フロア名を帯に出す・設定欄は自分用の切り替えで開き直す・動画の結果は確かめた範囲だけ・完了一覧も畳む', async () => {
  const bld = pub('building.js');
  assert.match(bld, /今 動いているフロア/);
  const html = pub('index.html');
  assert.ok(html.includes('id="bb-floor"') && html.includes('id="building-toast"'));
  assert.match(pub('app.js'), /--bar-real/);
  assert.match(pub('app.js'), /mimamori.settings.reopen/);
  assert.match(pub('settings-building.js'), /mimamori.settings.reopen/);
  // 動画・画像の保存の文は、作ってダウンロードを始めたところまで。「保存しました」と言い切らない
  for (const f of ['timelapse.js', 'report-card.js']) assert.doesNotMatch(pub(f), /保存しました/, f);
  assert.match(pub('building-card.js'), /タイムラプス動画を保存/);
  assert.match(pub('mobile.js'), /idle.*done/);
  const { saveBlob } = await import('../public/timelapse.js');
  const doc = { createElement: () => ({ click() {}, remove() {} }), body: { append() {} } };
  const msg = saveBlob(new Blob(['x']), 'a.webm', { doc, url: { createObjectURL: () => 'blob:x', revokeObjectURL() {} } });
  assert.match(msg, /a.webm/); assert.match(msg, /ダウンロード欄/); assert.match(msg, /ダウンロード」フォルダ/); assert.doesNotMatch(msg, /保存されません/);
});

test('帯の「確認待ち」の行き先: 確認待ち・承認待ちのフロアだけを、階と名前と件数で返す', async () => {
  const { waitingFloors } = await import('../public/building.js');
  const floors = [
    { key: 'demo-1', name: '第1開発部', staff: 2, status: 'working', alert: null, alertCount: 0 },
    { key: 'demo-2', name: '第2開発部', staff: 1, status: 'waiting', alert: 'waiting', alertCount: 2 },
    { key: 'demo-3', name: '第3開発部', staff: 1, status: 'error', alert: 'error', alertCount: 1 },
    { key: 'demo-4', name: '第4開発部', staff: 1, status: 'waiting', alert: 'approval', alertCount: 0 },
  ];
  assert.deepEqual(waitingFloors({ floors }), [
    { key: 'demo-2', label: '2F 第2開発部', count: 2 },
    { key: 'demo-4', label: '4F 第4開発部', count: 1 },
  ]);
  assert.deepEqual(waitingFloors({ floors: [] }), []);
});
