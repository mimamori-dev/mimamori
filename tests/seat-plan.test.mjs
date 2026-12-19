import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planSeats } from '../public/seat-plan.js';

const AV = ['bucho', 'president', 'report-writer', 'numbers-checker', 'dev-1', 'dev-2', 'dev-3', 'research-1', 'research-2'];
const M = (seat, status = 'idle', dept = '総務部') => ({ seat, status, dept });

test('席の割り当て: 自分の席がある人はそこへ、開発部・調査部は部署の席へ', () => {
  const p = planSeats([M('bucho', 'working'), M('report-writer'), M('x1', 'idle', '開発部'), M('x2', 'idle', '調査部')], AV);
  assert.equal(p.get('report-writer'), 'report-writer');
  assert.equal(p.get('x1'), 'dev-1');
  assert.equal(p.get('x2'), 'research-1');
});

test('席の割り当て: 自分の席が無い部署(総務部など)の作業中の人も、空いた席に座る', () => {
  const p = planSeats([M('report-writer'), M('guest-x', 'working')], AV);
  assert.ok(p.get('guest-x'), '作業中の人に席がある');
  assert.notEqual(p.get('guest-x'), 'bucho');
});

test('席の割り当て: 席が足りないとき、作業中>確認待ち>待機の順で座り、あふれた待機・休みの人は休み席(空文字)へ', () => {
  const free = ['report-writer', 'numbers-checker', 'dev-1', 'dev-2', 'dev-3', 'research-1', 'research-2']; // 7席
  const ms = [
    ...Array.from({ length: 7 }, (_, i) => M(`idle${i}`, 'idle', '開発部')),
    M('w1', 'working'), M('w2', 'working', '調査部'), M('q1', 'waiting'),
  ];
  const p = planSeats(ms, AV);
  const seated = ms.filter((m) => p.get(m.seat));
  assert.equal(seated.length, free.length, '席の数だけ座る');
  for (const s of ['w1', 'w2', 'q1']) assert.ok(p.get(s), `${s}は座る`);
  assert.equal(new Set(seated.map((m) => p.get(m.seat))).size, seated.length, '同じ席に2人座らない');
  assert.equal(ms.filter((m) => m.status === 'idle' && !p.get(m.seat)).length, 3, '待機の3人があふれて休み席へ');
});

test('席の割り当て: 自分の席に座っていた待機の人も、席が無い作業中の人のために降りる', () => {
  const p = planSeats([M('report-writer'), M('numbers-checker'), M('d1', 'working', '開発部'), M('d2', 'working', '開発部'), M('d3', 'working', '開発部'), M('r1', 'working', '調査部'), M('r2', 'working', '調査部'), M('guest-x', 'working')], AV);
  assert.ok(p.get('guest-x'));
  assert.equal(p.get('report-writer') === '' || p.get('numbers-checker') === '', true);
  for (const s of ['d1', 'd2', 'd3', 'r1', 'r2', 'guest-x']) assert.ok(p.get(s));
});

test('席の割り当て: 全員が作業中で席より多いときは、同じ優先の中で先の人が座る。部長は対象外', () => {
  const ms = [M('bucho', 'working'), ...Array.from({ length: 10 }, (_, i) => M(`w${i}`, 'working'))];
  const p = planSeats(ms, AV);
  assert.equal(p.has('bucho'), false);
  assert.equal([...p.values()].filter(Boolean).length, 7);
  assert.ok(p.get('w0') && !p.get('w9'));
});

test('席の割り当て: 採点部(score / 採点部)の人は score-N の席へ。学校の見立ての「採点・検定科」は採点部に数えない', () => {
  const av = [...AV, 'score-1', 'score-2'];
  const p = planSeats([M('s1', 'idle', '採点部'), M('s2', 'working', 'score'), M('s3', 'idle', '採点部'), M('k1', 'idle', '採点・検定科')], av);
  assert.equal(p.get('s2'), 'score-1', '作業中の人が先に座る');
  assert.equal(p.get('s1'), 'score-2');
  assert.ok(p.get('s3') && !p.get('s3').startsWith('score-'), '採点部があふれた人は、ほかの空き席へ');
  assert.ok(!String(p.get('k1')).startsWith('score-'), '採点・検定科は採点部の席を使わない');
  assert.equal(planSeats([M('x1', 'idle', '開発部')], av).get('x1'), 'dev-1', '開発部の割り当ては変わらない');
});
