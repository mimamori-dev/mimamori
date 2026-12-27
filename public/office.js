import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { fmtK } from './fmt-tokens.js';
import { createCalibration, estimateWindow, fmtMan, todayLeftEnabled, todayLeftLine, TODAY_LEFT_KEY } from './quota-estimate.js';
import { redactPaths, redactText, clipRedacted, stripPasteMarks } from '/shared/redact.mjs'; // サーバーと同じ伏せ字の実装(二重実装しない)
import { createArrivalTracker, ARRIVAL_TEXT, counterText, closingText } from './arrival.js';
import { tagRestText } from './rest-seat.js';
import { tagHead, withRole, groupWorking, mergeSameBubbles, capByPriority, OVERLAY_MAX } from './role-label.js';
import { createScope } from './floor-scope.js';
import { resolveTagLayout } from './tag-layout.js';
import { createTagGate, tagSignature } from './tag-gate.js';
import { planSeats } from './seat-plan.js';
import { progressModel, boardProgressText, boardNameText, breakEta, boardShort } from './progress-view.js';
import { seatPlan } from './meeting-view.js';
import { bubbleText, freshExchange, staffScore, bossCard, fmtScore, listenText, isOwnView } from './exchange-view.js';

// 1つのフロアのオフィス画面を作る(import しただけでは何も接続しない)。戻り値の dispose で、タイマー・イベント・EventSource・WebGL を全部捨てる。
// floor.js が先にフロアの DOM(#stage など)を root の中に作ってから呼ぶ。
export function startOffice(root, { key = null, name: floorName = '', lite = false } = {}) {
  // 見ているフロアへ送る(鍵が無いと既定のフロアへ届き、複数フロアでは別の階に入るか404になる)
  const fp = (p) => (key ? `${p}${p.includes('?') ? '&' : '?'}floor=${encodeURIComponent(key)}` : p);
const S = createScope();
const { window, document, setInterval, setTimeout, requestAnimationFrame } = S.globals;
function nullRenderer() {
  const domElement = document.createElement('canvas');
  return { domElement, shadowMap: {}, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, getSize: (v) => v, getPixelRatio: () => 1, forceContextLoss() {} };
}

// 席の配置と色。色は roster.json と揃える(roster.json は public/ の外なので配信されない)
const DEPTS = [
  // sign は部署名を掲げる壁の位置。床に置くと名札と重なるため、壁の高い所に掛ける
  { name: '会議テーブル', color: '#e9b35a', rug: '#fbe7c6', x: 0, z: 0.4, w: 6.4, d: 5.6, round: true, sign: [0, 4.35, -7.3] },
  { name: '制作部', color: '#6fb3e0', rug: '#d6ebf8', x: -7.5, z: -3.4, w: 7.8, d: 4.6, sign: [-7.5, 4.6, -7.3] },
  { name: '検証部', color: '#5fbf7d', rug: '#d9f1df', x: 6.9, z: -4.05, w: 10.2, d: 7.1, sign: [6.9, 4.6, -7.3] },
  // 開発部・調査部は、会議テーブルの左右の空き(机の列の手前)に置く。部署札は左の壁の高い所/右の床
  { name: '開発部', color: '#ee8f7a', rug: '#fbe0d9', x: -7.3, z: 1.3, w: 8.4, d: 3.0, sign: [-12.3, 4.6, 1.2] },
  { name: 'SNS部', color: '#7fd0d8', rug: '#d8f3f5', x: -8.8, z: 4.3, w: 4.6, d: 2.3, sign: [-8.8, 0.3, 5.6] },
  { name: '調査部', color: '#4fb8c4', rug: '#d6f0f3', x: 7.0, z: 1.3, w: 6.2, d: 3.0, sign: [10.9, 0.3, 1.0] },
  // 環境影響チェック部・アクセス審査部は手前の空き(会議テーブルの左前、会議室の右)に置く。机は各1席(将来は同じ列に足せる)
  { name: '環境影響チェック部', color: '#8fd0c0', rug: '#dcf3ed', x: -2.8, z: 4.55, w: 3.8, d: 2.1, sign: [-2.8, 0.3, 7.1] },
  { name: 'アクセス審査部', color: '#e0b070', rug: '#f8ead2', x: 11.05, z: 4.5, w: 2.7, d: 2.1, sign: [12.2, 0.3, 7.1] },
  // 採点部(名前が scorer- で始まる担当)。部屋を広げず、ほかの部署の敷物・机・名札と重ならない空きの3か所に分けて置く。
  // 机は小さめ(scale 0.7)。札は奥の列の上の壁に1つだけ(手前の2か所は同じ色の敷物だけ)
  { name: '採点部', color: '#d58fc2', rug: '#f6deef', x: -7.425, z: -6.5, w: 7.05, d: 1.5, sign: [-10.8, 4.6, -7.3] }, // 制作部の後ろ(奥の壁ぎわ)
  { name: '採点部', color: '#d58fc2', rug: '#f6deef', x: 5.3, z: 4.585, w: 3.2, d: 1.93, sign: null }, // 調査部の手前(会議テーブルの右前と会議室のあいだ)
  { name: '採点部', color: '#d58fc2', rug: '#f6deef', x: 0.75, z: 4.585, w: 3.2, d: 1.93, sign: null }, // 会議テーブルの手前(環境影響チェック部と会議室のあいだ)
  { name: '採点部', color: '#d58fc2', rug: '#f6deef', x: -5.6, z: 4.225, w: 1.7, d: 2.15, sign: null }, // SNS部と環境影響チェック部のあいだ
];
// 社長室(ガラスで仕切った小部屋)。奥の壁の中央、会議テーブルの真後ろ(制作部と検証部のあいだの空き)に置く。
// 床を広げず、既存の机・名札・カメラ範囲(VIEW_W/VIEW_H)に影響しない。部長は机の列と会議テーブルのあいだから入口へ歩く
const PR = {
  box: { x0: -3.4, x1: 2.0, z0: -7.4, z1: -2.2 },
  door: { wall: 'z1', from: -1.6, to: -0.2 }, // 手前の壁の入口(壁に沿った座標)
  seat: { x: 0.4, z: -6.0 },
  stand: { x: -1.7, z: -4.6 }, // 部長が質問するときの立ち位置
  signAt: [-0.7, 4.6, -7.3], // 部署札と同じく奥の壁の高い所に掛ける
  way: [{ x: -0.9, z: -1.4 }, { x: -0.9, z: -3.2 }], // 席を出て入口へ
};
// 会議テーブルの札は奥の壁だと社長室の真上になるため、テーブルの左の床へ移す
DEPTS[0].sign = [-4.0, 0.3, 0.0];
const SEATS = {
  bucho: { x: 0, z: -0.7, color: '#f2c879', hair: '#5b4636', table: true },
  'report-writer': { x: -9.4, z: -3.9, color: '#8fc7e8', hair: '#3f3530' },
  'video-producer': { x: -5.6, z: -3.9, color: '#b6a4e6', hair: '#7a5236', lift: 1.4 },
  'numbers-checker': { x: 3.4, z: -3.9, color: '#9bd8a8', hair: '#2f2a2a' },
  'domain-reviewer': { x: 6.9, z: -3.9, color: '#f0a6a6', hair: '#8a5a3b', lift: 1.4 },
  'cost-auditor': { x: 10.4, z: -3.9, color: '#e8c0e0', hair: '#4a3a52' },
  // 開発部・調査部の席(seat ID は名簿しだい。dept の並び順で dev-N / research-N に割り当てる)
  'dev-1': { x: -10.3, z: 1.0, color: '#f4a58f', hair: '#4a3a30', bdx: -40 },
  'dev-2': { x: -7.3, z: 1.0, color: '#f7b79f', hair: '#3a3333', lift: 2.0 },
  'dev-3': { x: -4.3, z: 1.0, color: '#ee9a86', hair: '#6b4a33', bdx: 40 },
  'research-1': { x: 5.3, z: 1.0, color: '#7fd0d6', hair: '#2f2a2a', bdx: -30 },
  'research-2': { x: 8.5, z: 1.0, color: '#9ad9c9', hair: '#56483d', lift: 2.0, bdx: 30 },
  // 検証部の増員4席(後列は手前の机のすき間の真後ろ、手前列は通路ぎわ。経路は straight=その場から通路へ直進)
  'privacy-checker': { x: 8.65, z: -6.45, color: '#a9c4f0', hair: '#2f2a2a', lift: 1.4, straight: true },
  'deliverable-reviewer': { x: 2.9, z: -1.6, color: '#f2d49b', hair: '#56483d', straight: true, tagZ: 1.15 },
  'compliance-checker': { x: 11.0, z: -1.6, color: '#c9e3a0', hair: '#3f3530', straight: true, tagZ: 1.15, tagX: -1.7 },
  'sns-writer': { x: -8.8, z: 3.2, color: '#7fd0d8', hair: '#3a3333', straight: true, tagZ: 1.7 }, // SNS部(左手前の空き)
  'pc-impact-checker': { x: -2.8, z: 3.6, color: '#8fd0c0', hair: '#4a3a30', tagZ: 1.7 }, // 環境影響チェック部(会議テーブルの左前)
  'access-auditor': { x: 11.05, z: 3.6, color: '#e0b070', hair: '#3a3333', tagZ: 1.7 }, // アクセス審査部(会議室の右)
  // 採点部の席(dept が score / 採点部 の担当を、並び順で score-N に割り当てる)。scale は机・いす・人形の大きさ。
  // exit: 席から通路(AISLE_Z)までの道。meet: 会議テーブルへ集まるときに通る点(無ければ exit)。奥の4席は制作部の机のすき間(x=-7.45)から出る
  'score-1': { x: -10.08, z: -6.8, color: '#e6a3d2', hair: '#3f3530', scale: 0.7, tagZ: 0.8, exit: [{ x: -10.08, z: -7.25 }, { x: -7.45, z: -7.25 }, { x: -7.45, z: -1.8 }] },
  'score-2': { x: -8.6, z: -6.8, color: '#d9b0e8', hair: '#2f2a2a', scale: 0.7, tagZ: 0.8, lift: 1.4, exit: [{ x: -8.6, z: -7.25 }, { x: -7.45, z: -7.25 }, { x: -7.45, z: -1.8 }] },
  'score-3': { x: -6.3, z: -6.8, color: '#f0b5c8', hair: '#56483d', scale: 0.7, tagZ: 0.8, exit: [{ x: -6.3, z: -7.25 }, { x: -7.45, z: -7.25 }, { x: -7.45, z: -1.8 }] },
  'score-4': { x: -4.8, z: -6.8, color: '#c9a6dc', hair: '#4a3a30', scale: 0.7, tagZ: 0.8, lift: 1.4, exit: [{ x: -4.8, z: -7.25 }, { x: -7.45, z: -7.25 }, { x: -7.45, z: -1.8 }] },
  'score-5': { x: -0.05, z: 4.0, color: '#e8a8c0', hair: '#3a3333', scale: 0.7, tagZ: 1.3, tagX: 0.1, meet: [{ x: -0.05, z: 3.35 }], exit: [{ x: -0.05, z: 3.35 }, { x: 3.4, z: 3.35 }, { x: 3.4, z: -1.8 }] },
  'score-6': { x: 1.6, z: 4.0, color: '#d4a0e0', hair: '#6b4a33', scale: 0.7, tagZ: 1.3, tagX: -0.15, lift: 1.4, meet: [{ x: 1.6, z: 3.35 }], exit: [{ x: 1.6, z: 3.35 }, { x: 3.4, z: 3.35 }, { x: 3.4, z: -1.8 }] },
  'score-7': { x: -5.6, z: 3.6, color: '#efb0d8', hair: '#2f2a2a', scale: 0.7, tagZ: 1.3, meet: [{ x: -5.8, z: 2.95 }, { x: -5.8, z: 2.3 }], exit: [{ x: -5.8, z: 2.95 }, { x: -5.8, z: -1.8 }] },
  'score-8': { x: 4.5, z: 4.0, color: '#e9a9cf', hair: '#4a3a30', scale: 0.7, tagZ: 1.3, tagX: 0.1, meet: [{ x: 4.5, z: 3.35 }], exit: [{ x: 4.5, z: 3.35 }, { x: 3.4, z: 3.35 }, { x: 3.4, z: -1.8 }] },
  'score-9': { x: 6.1, z: 4.0, color: '#d9a3e2', hair: '#3f3530', scale: 0.7, tagZ: 1.3, tagX: -0.15, lift: 1.4, meet: [{ x: 6.1, z: 3.35 }], exit: [{ x: 6.1, z: 3.35 }, { x: 3.4, z: 3.35 }, { x: 3.4, z: -1.8 }] },
  president: { x: PR.seat.x, z: PR.seat.z, color: '#7f8fb0', hair: '#2f2a2a', lift: 0.3 },
};
const DONE_SHOW_MS = 4000;
const QUIET_MS = 8000;
const FEED_MAX = 50;
// ダイオラマを斜め上から見たときの画面上の広さ(ワールド単位)。重ね表示を避けた空き領域に収める
const VIEW_W = 28.5;
const VIEW_H = 13.6;
const mobileMq = window.matchMedia('(max-width: 760px)'); // スマホは縦に並べる配置(CSSと同じ境界)
const AZIMUTH = THREE.MathUtils.degToRad(28);
const ELEVATION = THREE.MathUtils.degToRad(35);

const $ = (s) => document.querySelector(s);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

// 見出し(h1)とタブ題は、フロア名(プロジェクトごとの設定値)にする。フォルダ名・プロジェクト名からは作らない
function setFloorTitle(name) {
  const t = typeof name === 'string' && name.trim() ? clipRedacted(redactText(name.trim()), 40) : '';
  if (!t || document.body.dataset.title === t) return;
  document.body.dataset.title = t;
  $('#company').textContent = t;
  window.dispatchEvent(new Event('office-title'));
}
if (floorName) setFloorTitle(floorName);

// ---------- 3D の土台 ----------
const stage = $('#stage');
// スマホ(lite)では WebGL を作らない。描く先の代わりに、何もしない入れ物を置く(3D の部品はそのまま作れる)
const renderer = lite ? nullRenderer() : new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = !lite;
renderer.shadowMap.type = THREE.PCFShadowMap;
stage.appendChild(renderer.domElement);

const labels = new CSS2DRenderer();
labels.sortObjects = false; // 吹き出しを名札より手前に出すため z-index は自前で付ける
Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' });
stage.appendChild(labels.domElement);

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 300);
const target = new THREE.Vector3(0, 2.4, -0.5);
camera.position.set(
  target.x + Math.sin(AZIMUTH) * Math.cos(ELEVATION) * 60,
  target.y + Math.sin(ELEVATION) * 60,
  target.z + Math.cos(AZIMUTH) * Math.cos(ELEVATION) * 60,
);
camera.lookAt(target);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(target);
controls.enablePan = false;
controls.enableDamping = true;
controls.minAzimuthAngle = AZIMUTH - 0.45;
controls.maxAzimuthAngle = AZIMUTH + 0.45;
controls.minPolarAngle = Math.PI / 2 - ELEVATION - 0.25;
controls.maxPolarAngle = Math.PI / 2 - ELEVATION + 0.2;
controls.minZoom = 0.8;
controls.maxZoom = 2.6;
controls.update();

// 席の詳細: 3D の人形を押す(動かしたときは押したことにしない)。詳細パネルは exchange.js
function openSeatDetail(id) {
  const m = current.members.find((x) => aid(x.seat) === id);
  if (m) window.dispatchEvent(new CustomEvent('mimamori:seat-click', { detail: { seat: m.seat } }));
}
const pickRay = new THREE.Raycaster();
let pickDown = null;
renderer.domElement.addEventListener('pointerdown', (e) => { pickDown = { x: e.clientX, y: e.clientY, t: Date.now() }; });
renderer.domElement.addEventListener('pointerup', (e) => {
  const d = pickDown; pickDown = null;
  if (lite || !d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6 || Date.now() - d.t > 600) return;
  const r = renderer.domElement.getBoundingClientRect();
  if (!r.width || !r.height) return;
  pickRay.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  let best = null;
  for (const [id, a] of avatars) {
    if (id === 'president' || !a.body.visible) continue;
    const hit = pickRay.intersectObject(a.body, true)[0];
    if (hit && (!best || hit.distance < best.dist)) best = { id, dist: hit.distance };
  }
  if (best) openSeatDetail(best.id);
});
renderer.domElement.title = '担当を押すと、やりとりの履歴と評価が見られます';

const hemi = new THREE.HemisphereLight(0xffffff, 0xf3e8d8, 2.6);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff4e6, 2.2);
sun.position.set(9, 20, 12);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -18, right: 18, top: 16, bottom: -16, near: 1, far: 60 });
sun.shadow.bias = -0.0008;
sun.shadow.radius = 4;
scene.add(sun);

const matCache = new Map();
const mat = (color, extra = {}) => {
  const key = color + JSON.stringify(extra);
  if (!matCache.has(key)) matCache.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...extra }));
  return matCache.get(key);
};
const envMeshes = []; // 部屋(床・壁・窓・小物)の部品。テーマで色を変える
let envCapture = false;
function mesh(geo, material, x = 0, y = 0, z = 0, parent = scene) {
  const m = new THREE.Mesh(geo, material);
  if (envCapture) envMeshes.push(m);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
envCapture = true; // ここから「人形と机」の前までが部屋の部品

// ---------- 部屋 ----------
const ROOM = { x0: -12.5, x1: 12.5, z0: -7.5, z1: 5.6 };
const roomW = ROOM.x1 - ROOM.x0;
const roomD = ROOM.z1 - ROOM.z0;
const roomCx = (ROOM.x0 + ROOM.x1) / 2;
const roomCz = (ROOM.z0 + ROOM.z1) / 2;
mesh(box(roomW + 0.6, 0.7, roomD + 0.6), mat('#e8d6c3'), roomCx, -0.36, roomCz);
const floor = mesh(box(roomW, 0.05, roomD), mat('#f7eee3'), roomCx, 0, roomCz);
floor.castShadow = false;
for (let i = 1; i < roomW / 2.5; i++) {
  mesh(box(0.03, 0.06, roomD), mat('#efe2d3'), ROOM.x0 + i * 2.5, 0.005, roomCz).castShadow = false;
}
mesh(box(roomW + 0.6, 5, 0.35), mat('#fbf6ef'), roomCx, 2.5, ROOM.z0 - 0.15);
mesh(box(0.35, 5, roomD + 0.3), mat('#f6efe7'), ROOM.x0 - 0.15, 2.5, roomCz - 0.15);
mesh(box(roomW + 0.6, 0.35, 0.4), mat('#e9d9c6'), roomCx, 0.17, ROOM.z0 + 0.05);
mesh(box(0.4, 0.35, roomD), mat('#e9d9c6'), ROOM.x0 + 0.05, 0.17, roomCz);

for (const wx of [-9.4, -5, 5, 9.4]) {
  mesh(box(3.4, 2.1, 0.1), mat('#ffffff'), wx, 2.8, ROOM.z0 + 0.06);
  mesh(box(3.0, 1.75, 0.1), mat('#cfe7f6', { emissive: '#bfe0f5', emissiveIntensity: 0.25 }), wx, 2.8, ROOM.z0 + 0.1);
  mesh(box(0.08, 1.75, 0.12), mat('#ffffff'), wx, 2.8, ROOM.z0 + 0.12);
}
for (const wz of [-2.5, 4]) {
  mesh(box(0.1, 2.3, 3.4), mat('#ffffff'), ROOM.x0 + 0.06, 3, wz);
  mesh(box(0.1, 1.95, 3.0), mat('#cfe7f6', { emissive: '#bfe0f5', emissiveIntensity: 0.25 }), ROOM.x0 + 0.1, 3, wz);
}
// 時計
const clockFace = mesh(new THREE.CylinderGeometry(0.55, 0.55, 0.1, 20), mat('#ffffff'), 2.75, 3.3, ROOM.z0 + 0.1);
clockFace.rotation.x = Math.PI / 2;
const clockRim = mesh(new THREE.TorusGeometry(0.55, 0.06, 6, 20), mat('#e9b35a'), 2.75, 3.3, ROOM.z0 + 0.14);
clockRim.castShadow = false;
const hand = mesh(box(0.05, 0.38, 0.03), mat('#4a4458'), 2.75, 3.3, ROOM.z0 + 0.18);
hand.geometry.translate(0, 0.15, 0);

function plant(x, z, s = 1) {
  mesh(new THREE.CylinderGeometry(0.38 * s, 0.3 * s, 0.6 * s, 8), mat('#e7a98c'), x, 0.3 * s, z);
  mesh(new THREE.IcosahedronGeometry(0.62 * s, 0), mat('#8fcf9a'), x, 1.05 * s, z);
  mesh(new THREE.IcosahedronGeometry(0.45 * s, 0), mat('#a6dcae'), x + 0.25 * s, 1.5 * s, z + 0.1);
}
plant(ROOM.x0 + 0.9, ROOM.z0 + 0.9, 1.2);
plant(ROOM.x1 - 0.8, ROOM.z0 + 0.9, 1);
plant(ROOM.x0 + 0.9, ROOM.z1 - 0.9, 1);
plant(-2.9, ROOM.z0 + 0.8, 0.8);

// 本棚(左の壁ぎわ)
const shelf = new THREE.Group();
shelf.position.set(ROOM.x0 + 0.55, 0, 4.2); // 開発部の席(z=1付近)と重ならない手前へ置く
scene.add(shelf);
mesh(box(0.8, 2.6, 2.6), mat('#e3c9a8'), 0, 1.3, 0, shelf);
const bookColors = ['#8fc7e8', '#f0a6a6', '#9bd8a8', '#f2c879', '#b6a4e6', '#e8c0e0'];
for (let r = 0; r < 3; r++) {
  for (let i = 0; i < 6; i++) {
    const h = 0.45 + ((i * 7 + r * 3) % 4) * 0.06;
    mesh(box(0.55, h, 0.28), mat(bookColors[(i + r) % 6]), 0.12, 0.35 + r * 0.82 + h / 2, -1.0 + i * 0.36, shelf);
  }
}
// ホワイトボード(会議テーブルの後ろ)
mesh(box(3.6, 1.9, 0.12), mat('#ffffff'), 0, 2.4, ROOM.z0 + 0.25);
mesh(box(3.8, 0.12, 0.25), mat('#c9b8a4'), 0, 1.4, ROOM.z0 + 0.3);
for (const [w, y, c] of [[2.2, 2.9, '#8fc7e8'], [1.6, 2.5, '#f0a6a6'], [2.6, 2.1, '#9bd8a8']]) {
  mesh(box(w, 0.08, 0.02), mat(c), -1.6 + w / 2 + 0.2, y, ROOM.z0 + 0.32).castShadow = false;
}

// ---------- 部署の島 ----------
for (const d of DEPTS) {
  const rug = d.round
    ? mesh(new THREE.CylinderGeometry(d.w / 2, d.w / 2, 0.04, 40), mat(d.rug), d.x, 0.04, d.z)
    : mesh(box(d.w, 0.04, d.d), mat(d.rug), d.x, 0.04, d.z);
  rug.castShadow = false;
  d.rugMesh = rug;
  d.signObj = null;
  if (!d.sign) continue; // 札なしの敷物(採点部の手前の2か所)
  const tag = el('div', 'dept', d.name);
  tag.style.setProperty('--c', d.color);
  const o = new CSS2DObject(tag);
  o.position.set(...d.sign);
  tag.style.zIndex = 58; // 名札(50〜55)の下に隠れて部署名が読めなくならないよう、名札より上
  scene.add(o);
  d.signObj = o; // 席の並べ直し(layoutOffice)で、空の部署の絨毯と札を隠すために持っておく
}

// 会議テーブル
mesh(new THREE.CylinderGeometry(1.7, 1.7, 0.14, 24), mat('#f3dcb5'), 0, 1.0, 0.6);
mesh(new THREE.CylinderGeometry(0.25, 0.4, 0.95, 10), mat('#d8bd96'), 0, 0.48, 0.6);
for (const [x, z, r] of [[-1.15, 1.9, 0.6], [0.5, 1.5, -0.3], [-0.6, 0.3, 0.2]]) {
  mesh(box(0.55, 0.03, 0.75), mat('#ffffff'), x, 1.09, z).rotation.y = r;
}
mesh(new THREE.CylinderGeometry(0.13, 0.11, 0.25, 10), mat('#f0a6a6'), 1.0, 1.2, 0.9);
function chair(x, z, rot, color, parent = scene) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = rot;
  parent.add(g);
  mesh(box(0.95, 0.16, 0.9), mat(color), 0, 0.58, 0, g);
  mesh(box(0.95, 0.85, 0.15), mat(color), 0, 1.05, -0.42, g);
  mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6), mat('#b8adc4'), 0, 0.27, 0, g);
  mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 8), mat('#b8adc4'), 0, 0.03, 0, g);
  return g;
}
chair(-2.05, 0.9, Math.PI / 2 + 0.2, '#f6d9a8');
chair(2.05, 0.9, -Math.PI / 2 - 0.2, '#f6d9a8');

// 部屋の部品は、テーマで色を変えても他と共有しないよう、材質を複製して元の色を覚える
envCapture = false;
for (const m of envMeshes) {
  const base = m.material;
  m.material = base.clone();
  m.userData.base = { color: '#' + base.color.getHexString(), emissive: '#' + base.emissive.getHexString(), emissiveIntensity: base.emissiveIntensity };
}

// ---------- 人形と机 ----------
const SKIN = '#ffe1c9';
const avatars = new Map();

// 作業中のノートPCの背面に重ねる「流れる文字」の板。文字の絵は3種類だけ作って(固定の線)、席ごとに複製し、offset を動かして流す
const screenBases = [3, 5, 7].map((seed) => {
  const c = document.createElement('canvas');
  c.width = 32; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(30,30,50,0.9)';
  g.fillRect(0, 0, 32, 64);
  g.fillStyle = '#ffffff';
  for (let r = 0; r < 16; r++) {
    const ind = ((r * seed) % 3) * 3;
    const w = 6 + ((r * seed * 7) % 18);
    g.fillRect(3 + ind, r * 4 + 1, Math.min(w, 26 - ind), 2);
  }
  const tx = new THREE.CanvasTexture(c);
  tx.wrapT = THREE.RepeatWrapping;
  tx.repeat.set(1, 0.5);
  return tx;
});
let screenSeq = 0;
function addScreen(laptopBack, color) {
  const tx = screenBases[screenSeq++ % screenBases.length].clone();
  tx.needsUpdate = true;
  const m = new THREE.MeshBasicMaterial({ map: tx, color: new THREE.Color(color).lerp(new THREE.Color('#ffffff'), 0.55), transparent: true, opacity: 0.9, depthWrite: false });
  const p = new THREE.Mesh(new THREE.PlaneGeometry(0.64, 0.4), m);
  p.position.set(0, 0, 0.025);
  p.visible = false;
  laptopBack.add(p);
  return p;
}

function buildSeat(seatId, cfg) {
  const root = new THREE.Group();
  root.position.set(cfg.x, 0, cfg.z);
  scene.add(root);
  const tint = new THREE.Color(cfg.color);
  const chairColor = '#' + tint.clone().lerp(new THREE.Color('#ffffff'), 0.35).getHexString();
  // scale: 小さい机の席(採点部)。root は縮めない(歩く道・名札の位置は世界の長さのまま)。いす・机・人形だけ縮める
  const seatScale = cfg.scale ?? 1;
  chair(0, 0, 0, chairColor, root).scale.setScalar(seatScale);

  let laptopBack = null;
  if (!cfg.table) {
    const desk = new THREE.Group();
    desk.position.set(0, 0, 0.95 * seatScale);
    desk.scale.setScalar(seatScale);
    root.add(desk);
    mesh(box(2.1, 0.12, 1.0), mat('#f3e3cc'), 0, 1.0, 0, desk);
    mesh(box(2.0, 0.9, 0.08), mat('#ead6bb'), 0, 0.5, 0.42, desk);
    for (const sx of [-0.98, 0.98]) mesh(box(0.1, 0.95, 0.9), mat('#e2ccb0'), sx, 0.48, 0, desk);
    mesh(box(0.75, 0.04, 0.5), mat('#d9d4e2'), 0, 1.08, -0.05, desk);
    laptopBack = mesh(box(0.75, 0.5, 0.04), new THREE.MeshStandardMaterial({ color: '#e6e1ee', roughness: 0.6, flatShading: true }), 0, 1.32, 0.2, desk);
    laptopBack.rotation.x = -0.25;
    laptopBack.userData.screen = addScreen(laptopBack, cfg.color);
    const mugColor = bookColors[Math.abs(seatId.length * 7) % bookColors.length];
    mesh(new THREE.CylinderGeometry(0.11, 0.1, 0.22, 10), mat(mugColor), 0.72, 1.17, 0.1, desk);
    mesh(box(0.42, 0.03, 0.56), mat('#ffffff'), -0.68, 1.07, 0.05, desk).rotation.y = 0.25;
  } else {
    const lap = new THREE.Group();
    lap.position.set(0, 0, 0.55);
    root.add(lap);
    mesh(box(0.75, 0.04, 0.5), mat('#d9d4e2'), 0, 1.1, 0, lap);
    laptopBack = mesh(box(0.75, 0.5, 0.04), new THREE.MeshStandardMaterial({ color: '#e6e1ee', roughness: 0.6, flatShading: true }), 0, 1.36, 0.24, lap);
    laptopBack.rotation.x = -0.25;
    laptopBack.userData.screen = addScreen(laptopBack, cfg.color);
  }

  const body = new THREE.Group();
  root.add(body);
  body.scale.setScalar(seatScale);
  const tintMeshes = []; // 部長の色が変わったとき(自動交代)に塗り直す部品
  tintMeshes.push(mesh(new THREE.CylinderGeometry(0.3, 0.42, 0.75, 10), mat(cfg.color), 0, 1.0, 0, body));
  const dome = mesh(new THREE.SphereGeometry(0.42, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(cfg.color), 0, 1.36, 0, body);
  dome.scale.y = 0.35;
  tintMeshes.push(dome);
  const head = new THREE.Group();
  head.position.set(0, 1.82, 0);
  body.add(head);
  mesh(new THREE.SphereGeometry(0.38, 14, 10), mat(SKIN), 0, 0, 0, head);
  const hair = mesh(new THREE.SphereGeometry(0.41, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2.1), mat(cfg.hair), 0, 0.04, -0.04, head);
  hair.rotation.x = -0.35;
  for (const sx of [-0.13, 0.13]) {
    mesh(new THREE.SphereGeometry(0.065, 8, 6), mat('#3b3340'), sx, -0.03, 0.34, head).castShadow = false;
    const cheek = mesh(new THREE.SphereGeometry(0.07, 8, 6), mat('#ffb7c2'), sx * 1.7, -0.12, 0.3, head);
    cheek.scale.set(1, 0.6, 0.4);
    cheek.castShadow = false;
  }
  const smile = mesh(new THREE.TorusGeometry(0.07, 0.018, 4, 10, Math.PI), mat('#c96b7a'), 0, -0.13, 0.36, head);
  smile.rotation.z = Math.PI;
  smile.castShadow = false;
  if (seatId === 'president') {
    mesh(box(0.1, 0.45, 0.05), mat('#b5483f'), 0, 1.12, 0.36, body).rotation.x = -0.18;
  }
  if (seatId === 'bucho') {
    mesh(box(0.1, 0.4, 0.05), mat('#5a6fb0'), 0, 1.12, 0.36, body).rotation.x = -0.18;
    mesh(new THREE.TorusGeometry(0.2, 0.05, 6, 16), mat('#f2c879', { metalness: 0.3 }), 0, 0.43, -0.02, head).rotation.x = Math.PI / 2;
  }
  const arms = [-1, 1].map((sx) => {
    const pivot = new THREE.Group();
    pivot.position.set(sx * 0.4, 1.2, 0.05);
    body.add(pivot);
    tintMeshes.push(mesh(box(0.16, 0.16, 0.6), mat(cfg.color), 0, -0.12, 0.28, pivot));
    mesh(new THREE.SphereGeometry(0.1, 8, 6), mat(SKIN), 0, -0.12, 0.6, pivot);
    pivot.rotation.x = 0.35;
    return pivot;
  });

  // 吹き出し(頭の上)
  const bubbleWrap = el('div', 'bubble-anchor');
  bubbleWrap.style.zIndex = 100;
  const bubbleObj = new CSS2DObject(bubbleWrap);
  bubbleObj.center.set(0.5, 1);
  bubbleObj.position.set(0, 2.55 + (cfg.lift ?? 0), 0);
  body.add(bubbleObj);
  // 部長と担当のやりとりの吹き出し(いつもの吹き出しの上に重ねる。数秒で消える)
  const xWrap = el('div', 'bubble-anchor xchg-anchor');
  xWrap.style.zIndex = 120;
  const xObj = new CSS2DObject(xWrap);
  xObj.center.set(0.5, 1);
  xObj.position.set(0, 2.55 + (cfg.lift ?? 0), 0);
  body.add(xObj);

  // 名札(机の前の床)
  const tag = el('div', 'tag');
  tag.style.setProperty('--c', cfg.color);
  const name = el('span', 'n');
  const sc = el('span', 'sc'); // 最新の評価の点(評価があるときだけ)
  sc.hidden = true;
  const tok = el('span', 'tok');
  const role = el('span', 'r');
  const rest = el('span', 'rs'); // 動いていない席の「お休み中・次の出番:…」
  const pg = el('span', 'pg');
  pg.hidden = true;
  const pgBar = el('i', 'pg-bar');
  const pgTxt = el('b', 'pg-pct');
  const pgEta = el('em', 'pg-eta');
  const pgNow = el('em', 'pg-now');
  pg.append(pgBar, pgTxt, pgEta, pgNow);
  const hd = el('span', 'hd'); // 1行目「名前（担当）」(作業中の札)。待機の札は CSS で名前と担当を2行に戻す
  hd.append(name, role, sc);
  tag.append(hd, rest, tok, pg);
  tag.style.zIndex = 50;
  if (seatId !== 'president') { // 名札を押すと詳細(やりとりの履歴・評価)が開く
    tag.classList.add('clickable');
    tag.addEventListener('click', () => openSeatDetail(seatId));
  }
  const tagObj = new CSS2DObject(tag);
  tagObj.position.set(cfg.tagX ?? 0, 0.1, cfg.tagZ ?? (cfg.table ? 2.95 : 1.85));
  root.add(tagObj);

  avatars.set(seatId, {
    cfg, tintMeshes, root, body, head, arms, laptopBack, bubbleWrap, xWrap, sc, tagObj, name, role, rest, tok, pg, pgBar, pgTxt, pgEta, pgNow,
    phase: Math.random() * Math.PI * 2, stand: 0, lean: 0, kataAt: Math.random() * 4,
    shown: { kind: null, text: null },
  });
}
for (const [id, cfg] of Object.entries(SEATS)) buildSeat(id, cfg);
for (const a of avatars.values()) a.baseCfg = { ...a.cfg }; // 元の席の位置(席の並べ直しで元に戻せるように)
// 作業中の人の足元に、担当色の光の輪を出す(3D の中でパッと見で分かるように)
for (const [id, a] of avatars) {
  if (id === 'president') continue;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1.4, 40), new THREE.MeshBasicMaterial({ color: a.cfg.color, transparent: true, opacity: 1, side: THREE.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  ring.visible = false;
  a.body.add(ring);
  a.ring = ring;
}

// 作業中の手元に、ときどき「カタカタ」と小さな文字を出す。要素は3つだけ作って使い回す(固定の言葉だけ。作業の中身は出さない)
const KATA_WORDS = ['カタ', 'カタカタ', 'タタッ', 'カタッ'];
const KATA_LIFE = 1.2; // 秒(style.css の kata-a/kata-b と合わせる)
const kataPool = [0, 1, 2].map(() => {
  const e = el('div', 'kata');
  e.append(el('span'));
  e.style.zIndex = 70;
  const o = new CSS2DObject(e);
  o.visible = false;
  scene.add(o);
  return { o, e, sp: e.firstElementChild, until: 0, flip: false };
});
let kataNext = 0;
let kataSeq = 0;
function spawnKata(a, t) {
  const slot = kataPool.find((k) => k.until === 0);
  if (!slot) return;
  slot.until = t + KATA_LIFE;
  slot.flip = !slot.flip;
  slot.e.classList.toggle('b', slot.flip); // アニメーション名を替えて、読み取りなしで頭から再生し直す
  slot.e.style.setProperty('--c', a.cfg.color);
  slot.sp.textContent = KATA_WORDS[kataSeq++ % KATA_WORDS.length];
  slot.o.position.set(a.root.position.x + (kataSeq % 2 ? 0.35 : -0.35), 1.75 + a.stand, a.root.position.z + 0.85);
  slot.o.visible = true;
}

// ---------- 社長室(ガラス壁の小部屋と、机に座る社長) ----------
const GLASS_H = 2.6;
const glassMat = new THREE.MeshStandardMaterial({ color: '#bfe0f5', transparent: true, opacity: 0.26, roughness: 0.15, depthWrite: false });
const frameMat = mat('#dbe7f4');
/** 壁に沿った [from, to] の隙間(入口)を空けて、ガラス板と枠を並べる */
function glassWall(axis, fixed, a, b, gap) {
  const spans = gap ? [[a, gap.from], [gap.to, b]] : [[a, b]];
  const at = (u, y) => (axis === 'x' ? [u, y, fixed] : [fixed, y, u]);
  const dims = (len, h, t) => (axis === 'x' ? box(len, h, t) : box(t, h, len));
  for (const [u0, u1] of spans) {
    const len = u1 - u0;
    const c = (u0 + u1) / 2;
    const pane = mesh(dims(len, GLASS_H - 0.2, 0.05), glassMat, ...at(c, GLASS_H / 2 + 0.05));
    pane.castShadow = false;
    pane.receiveShadow = false;
    pane.renderOrder = 2;
    mesh(dims(len, 0.1, 0.14), frameMat, ...at(c, GLASS_H)).castShadow = false;
    mesh(dims(len, 0.12, 0.14), frameMat, ...at(c, 0.08)).castShadow = false;
  }
  for (const u of new Set(spans.flat())) mesh(dims(0.14, GLASS_H, 0.14), frameMat, ...at(u, GLASS_H / 2)).castShadow = false;
}
function buildPresidentRoom() {
  const { x0, x1, z0, z1 } = PR.box;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const rug = mesh(box(x1 - x0, 0.04, z1 - z0), mat('#e3ecf8'), cx, 0.04, cz);
  rug.castShadow = false;
  const door = PR.door;
  glassWall('x', z1, x0, x1, door);
  glassWall('z', x0, z0, z1, null);
  glassWall('z', x1, z0, z1, null);
  plant(x1 - 0.7, z0 + 0.7, 0.9);
  plant(x1 - 0.7, z1 - 0.7, 0.8);
  const sign = el('div', 'dept', '社長室');
  sign.style.setProperty('--c', '#7f95c4');
  sign.style.zIndex = 58;
  const o = new CSS2DObject(sign);
  o.position.set(...PR.signAt);
  scene.add(o);
}
buildPresidentRoom();

// ---------- 会議室(ガラス壁の小部屋。レビューのとき部長と担当が集まる) ----------
// 会議テーブルの右前、調査部の机の手前の空きに置く(撮影で比べて決めた。理由は報告)
const MR = { x0: 2.4, x1: 9.6, z0: 3.7, z1: 5.5, door: { from: 2.8, to: 4.0 }, table: { x: 6.0, z: 4.6, w: 3.2, d: 0.8 } };
function buildMeetingRoom() {
  const { x0, x1, z0, z1, door, table } = MR;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  mesh(box(x1 - x0, 0.04, z1 - z0), mat('#efe6f8'), cx, 0.04, cz).castShadow = false;
  glassWall('x', z0, x0, x1, door); // 奥側(オフィス側)の壁に出入口
  glassWall('x', z1, x0, x1, null);
  glassWall('z', x0, z0, z1, null);
  glassWall('z', x1, z0, z1, null);
  mesh(box(table.w, 0.12, table.d), mat('#f3dcb5'), table.x, 1.0, table.z);
  mesh(box(0.3, 0.95, 0.3), mat('#d8bd96'), table.x, 0.48, table.z);
  for (const [x, z, r] of [[table.x - 0.8, table.z - 0.1, 0.2], [table.x + 0.6, table.z + 0.1, -0.3]]) {
    mesh(box(0.5, 0.03, 0.35), mat('#ffffff'), x, 1.08, z).rotation.y = r;
  }
  const sign = el('div', 'dept', '会議室');
  sign.style.setProperty('--c', '#9a7fe0');
  sign.style.zIndex = 58;
  sign.style.translate = '-22px 2px'; // 手前の担当の名札と重なりにくいよう少し左へ
  const o = new CSS2DObject(sign);
  o.position.set(x1 - 0.2, 0.3, z1 + 0.6);
  scene.add(o);
}
buildMeetingRoom();
{
  const p = avatars.get('president');
  p.name.textContent = '社長';
  p.role.textContent = '';
}

// ---------- 会議(社長から依頼を受けたとき、担当が会議テーブルへ集まる) ----------
const MEETING_MS = 3500;
const MEETING_MAX_MS = 10000; // 誰かが席に戻れず集まりきらなくても会議を終わらせる上限
const WALK_SPEED = 6; // ワールド単位/秒
const AISLE_Z = -1.8; // 机の列と会議テーブルの間の通路
const TAG_OUT = 1.0; // 会議中、名札を立ち位置よりテーブルの外側へ出す距離
const RING_RX = 6.4; // 会議の立ち位置は、テーブルを囲む横長の楕円(席にいる全員が集まっても重ならない)
const RING_RZ = 3.0;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const TABLE = { x: DEPTS[0].x, z: 0.6 };
/** @typedef {{ x: number, z: number }} Pt */
// 楕円は角度が等間隔だと両端が混み合うので、円周の長さで等分した「度」(0-360)で位置を表す
const RING_N = 720;
const ringLen = [0];
for (let i = 1; i <= RING_N; i++) {
  const t0 = ((i - 1) / RING_N) * Math.PI * 2;
  const t1 = (i / RING_N) * Math.PI * 2;
  ringLen.push(ringLen[i - 1] + Math.hypot(RING_RX * (Math.sin(t1) - Math.sin(t0)), RING_RZ * (Math.cos(t1) - Math.cos(t0))));
}
/** @param {number} deg @returns {Pt} */
const ringPt = (deg) => {
  const want = ((((deg % 360) + 360) % 360) / 360) * ringLen[RING_N];
  let i = 1;
  while (i < RING_N && ringLen[i] < want) i++;
  const f = (want - ringLen[i - 1]) / Math.max(1e-9, ringLen[i] - ringLen[i - 1]);
  const t = (((i - 1 + f) / RING_N)) * Math.PI * 2;
  return { x: TABLE.x + RING_RX * Math.sin(t), z: TABLE.z + RING_RZ * Math.cos(t) };
};
/** @param {Pt} p */
const ringAngle = (p) => {
  const t = (Math.atan2((p.x - TABLE.x) / RING_RX, (p.z - TABLE.z) / RING_RZ) + Math.PI * 2) % (Math.PI * 2);
  const i = Math.min(RING_N, Math.round((t / (Math.PI * 2)) * RING_N));
  return (ringLen[i] / ringLen[RING_N]) * 360;
};
const AISLE_SEATS = new Set(['report-writer', 'video-producer', 'numbers-checker', 'domain-reviewer', 'cost-auditor', 'privacy-checker', 'deliverable-reviewer', 'compliance-checker', 'sns-writer']); // 奥の列(通路から回り込む)

// 席 -> 会議の立ち位置までの折れ線。奥の列は、隣の机との隙間から通路へ出る。それ以外の席は、椅子の後ろへ出てから円周へ向かう。
// 席にいる人は全員(開発部・調査部も)集まる
function planMeetingPaths() {
  const guests = [...avatars.entries()].filter(([id, a]) => id !== 'bucho' && id !== 'president' && a.root.visible); // 名簿にない(隠れている)席は集まらない
  const step = 360 / (guests.length + 1);
  const slots = Array.from({ length: guests.length + 1 }, (_, j) => j * step);
  let far = 0; // 部長の向かい側(180度)に最も近い1つは部長用に空ける
  slots.forEach((v, i) => { if (Math.abs(v - 180) < Math.abs(slots[far] - 180)) far = i; });
  slots.splice(far, 1);
  const sideOf = (a) => a.cfg.x + (a.cfg.x < 0 ? 1.9 : -1.9);
  const wayOf = (a) => a.cfg.meet ?? a.cfg.exit; // 決まった道のある席(採点部)は、その道の最後の点から円周へ
  const entryOf = (id, a) => (wayOf(a) ? wayOf(a).at(-1) : AISLE_SEATS.has(id) ? { x: sideOf(a), z: AISLE_Z } : { x: a.cfg.x, z: a.cfg.z - 1.3 });
  // 円周上で追い越し・すれ違いが起きないよう、入口の角度の順に立ち位置を割り当てる
  const sorted = guests
    .map(([id, a]) => ({ id, a, ang: ringAngle(entryOf(id, a)) }))
    .sort((p, q) => p.ang - q.ang);
  sorted.forEach(({ id, a, ang }, i) => {
    /** @type {Pt[]} */
    const pts = [{ x: a.cfg.x, z: a.cfg.z }];
    const e = entryOf(id, a);
    if (wayOf(a)) pts.push(...wayOf(a));
    else if (AISLE_SEATS.has(id)) pts.push({ x: e.x, z: a.cfg.z }, e);
    else pts.push(e);
    pts.push(ringPt(ang));
    const goal = slots[i];
    const dir = goal >= ang ? 1 : -1;
    for (let d = ang + dir * 15; dir > 0 ? d < goal : d > goal; d += dir * 15) pts.push(ringPt(d));
    pts.push(ringPt(goal));
    setChain(avatars.get(id), pts, TABLE);
    avatars.get(id).tagOut = TAG_OUT + (i % 3) * 0.85; // 隣どうしの名札が重ならないよう、外側へ交互にずらす
  });
}
function setChain(a, pts, focus) {
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
  Object.assign(a, { chain: pts, cum, len: cum[cum.length - 1], s: 0, sTarget: 0, facing: 0, focus });
}
planMeetingPaths();

// 部長が質問を持って社長室へ行く道。会議と同じ仕組み(折れ線に沿って歩く・名札が追従)で動かす。
// 机の列と会議テーブルのあいだの通路から回り込み、社長室の入口を通って社長の机の前へ
const SEAT_PRES = { x: PR.seat.x, z: PR.seat.z };
{
  const b = avatars.get('bucho');
  setChain(b, [{ x: b.cfg.x, z: b.cfg.z }, ...PR.way, { x: PR.stand.x, z: PR.stand.z }], SEAT_PRES);
}

// ---------- レビューを受ける担当が、部長の席の横へ歩いて見せに行く(会議と同じ折れ線・名札追従の仕組みを使う) ----------
// 指示を受ける担当が立つ、部長の席の周りの立ち位置(最大3人。4人目以降は歩かず表示のみ)
const RV_SLOTS = [{ x: -1.9, z: -1.0 }, { x: 1.9, z: -1.0 }, { x: 0.0, z: -2.0 }];
const BUCHO_SEAT = { x: SEATS.bucho.x, z: SEATS.bucho.z };
// 会議室(レビュー用のガラスの部屋)。会議テーブルの右前、研究席の手前の空きに置く(撮影で比べて決めた。理由は報告)
const MR_LANE_X = 3.4; // 会議テーブルと調査部の机のあいだを南へ下る通路
const MR_DOOR = { x: 3.4, z: 4.1 };
const MR_FOCUS = { x: MR.table.x, z: MR.table.z };
const MR_BUCHO = { x: 3.4, z: 4.9 };
const MR_SLOTS = [{ x: 5.2, z: 4.1 }, { x: 6.8, z: 4.1 }, { x: 6.0, z: 5.2 }, { x: 7.4, z: 5.2 }]; // 会議室でレビューを受ける・役員会議に出る担当の立ち位置(4つ目は役員会議の出席者用)
const rvSlot = new Map(); // avatar id -> 立ち位置の番号(歩いている・待っている間だけ持つ)
let rvWanted = new Set(); // いま部長の席の横/会議室へ行くべき avatar id(最大3)
let roomFresh = false; // 画面を開き直したとき、すでにレビュー中なら部長は最初から会議室にいる
let lastDoneId = null; // 直近に完了した担当(対象が特定できないときの候補)
const ASSIGN_MS = 2500; // 指示を受ける間、部長の席の横に立つ時間
const ASSIGN_MAX_MS = 15000;
let lastDelegSeq = 0; // 画面が見た最新の委任番号(再接続・再読み込みでは歩かず、番号だけ合わせる)
const lastAssignAt = new Map(); // avatar id -> 最後に指示を受けに歩いた時刻
const asHold = new Map(); // 指示を受けに来る担当 avatar id -> { startedAt, arrivedAt }
const NO_ASSIGN_WALK = true; // 仕事を振られた担当は席を立たず、その場で作業のしぐさに変わる(部長の席まで歩く動きは使わない)
const visiting = (id) => rvWanted.has(id); // レビューを受ける担当は、検証系(qa-tester など)だと作業中の表示でも会議室へ入る
const useChain = (a, c) => Object.assign(a, { chain: c.chain, cum: c.cum, len: c.len, focus: c.focus });
const chainOf = (pts, focus) => {
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k].x - pts[k - 1].x, pts[k].z - pts[k - 1].z));
  return { chain: pts, cum, len: cum[cum.length - 1], focus };
};
// 自席 -> 通路 までの共通の道(会議の経路と同じ。奥の列は隣の机の隙間から通路へ出る)
function toAisle(id, a) {
  const pts = [{ x: a.cfg.x, z: a.cfg.z }];
  if (a.cfg.straight) { pts.push({ x: a.cfg.x, z: AISLE_Z }); return pts; }
  if (a.cfg.exit) { pts.push(...a.cfg.exit); return pts; } // 決まった道のある席(採点部)
  const side = a.cfg.x + (a.cfg.x < 0 ? 1.9 : -1.9);
  if (AISLE_SEATS.has(id)) pts.push({ x: side, z: a.cfg.z }, { x: side, z: AISLE_Z });
  else pts.push({ x: a.cfg.x, z: a.cfg.z - 1.3 }, { x: a.cfg.x, z: AISLE_Z });
  return pts;
}
// 指示を受けに部長の席の横へ行く道
function seatChain(id, a, slot) {
  const pts = toAisle(id, a);
  if (Math.abs(slot.x - pts[pts.length - 1].x) > 0.01) pts.push({ x: slot.x, z: AISLE_Z });
  pts.push(slot);
  return chainOf(pts, BUCHO_SEAT);
}
// レビューのために会議室へ行く道(通路 -> 南へ下る通路 -> 会議室の出入口 -> 立ち位置)
function roomChain(id, a, slot) {
  const pts = toAisle(id, a);
  pts.push({ x: MR_LANE_X, z: AISLE_Z }, { x: MR_LANE_X, z: 3.4 }, { x: MR_DOOR.x, z: 3.4 }, MR_DOOR);
  if (slot.z > MR.table.z) pts.push({ x: 4.2, z: slot.z });
  pts.push(slot);
  return chainOf(pts, MR_FOCUS);
}
function buchoRoomChain() {
  const b = avatars.get('bucho');
  return chainOf([{ x: b.cfg.x, z: b.cfg.z }, { x: MR_LANE_X, z: b.cfg.z }, { x: MR_LANE_X, z: 3.4 }, { x: MR_DOOR.x, z: 3.4 }, MR_DOOR, MR_BUCHO], MR_FOCUS);
}
// 役員会議・株主総会の上演(meeting.js が mimamori:meeting-frame で送る場面)。あるあいだは会議が先で、レビューの集まりは待たせる
let stageFrame = null;
const stageLive = () => !!stageFrame;
const stagePlan = () => (stageFrame ? seatPlan(stageFrame.turns, current.members) : null);
const stageSpeaker = () => (stageFrame?.phase === 'speak' ? stagePlan()?.byTurn[stageFrame.i] ?? null : null);
const reviewActive = () => stageLive() || !!current.reviewing;
// レビュー対象の担当を求める。レビュー中の案件カードの担当と、reviewing.target に合う担当。特定できなければ直近に完了した担当
function resolveReviewees() {
  if (stageLive()) return (stagePlan()?.room ?? []).map((s) => aid(s)).filter((id) => avatars.get(id)?.chain);
  const rv = current.reviewing;
  const ids = [];
  const add = (m) => { const id = m && aid(m.seat); if (id && id !== 'bucho' && id !== 'president' && avatars.get(id)?.chain && !ids.includes(id)) ids.push(id); };
  const byName = (n) => { const q = String(n ?? '').trim(); if (!q) return null; const ms = current.members.filter((m) => m.seat !== 'bucho' && (m.nickname === q || seatRole(m) === q || m.name === q)); return ms.find((m) => m.status !== 'idle') ?? ms[0] ?? null; };
  for (const c of current.board) if (c.status === 'reviewing' || c.column === 'reviewing') add(byName(c.owner));
  if (rv) {
    const t = String(rv.target ?? '');
    const hit = current.members.find((m) => m.seat !== 'bucho' && [seatNick(m), seatRole(m), m.name].some((n) => n && t.includes(n)));
    add(hit);
    if (!ids.length && lastDoneId) add(current.members.find((m) => aid(m.seat) === lastDoneId));
  }
  return rv || ids.length ? ids : [];
}
function updateReview(fresh) {
  const want = reviewActive() ? resolveReviewees() : []; // 会議室に入るのは reviewing が入ったときだけ(案件カードだけでは入らない)
  const next = new Set();
  const roomIds = new Set();
  for (const id of want) {
    const a = avatars.get(id);
    if (!rvSlot.has(id)) {
      const used = new Set([...rvSlot].filter(([k]) => avatars.get(k)?.rvKind === 'room').map(([, v]) => v));
      const free = MR_SLOTS.findIndex((_, i) => !used.has(i));
      if (free < 0) continue; // 5人目以降は歩かず表示のみ
      rvSlot.set(id, free);
      a.rvC = roomChain(id, a, MR_SLOTS[free]);
      a.rvKind = 'room';
      if (fresh && a.s <= 0.01) a.rvStartFresh = true;
    }
    next.add(id); roomIds.add(id);
  }
  // 指示を受ける担当(部長が会議室にいる間は、戻ってから)
  if (!reviewActive()) {
    for (const id of asHold.keys()) {
      if (roomIds.has(id)) continue; // レビューを優先
      const a = avatars.get(id);
      if (!rvSlot.has(id)) {
        const used = new Set([...rvSlot].filter(([k]) => avatars.get(k)?.rvKind === 'seat').map(([, v]) => v));
        const free = [0, 1, 2].find((i) => !used.has(i));
        if (free == null) continue;
        rvSlot.set(id, free);
        a.rvC = seatChain(id, a, RV_SLOTS[free]);
        a.rvKind = 'seat';
      }
      next.add(id);
    }
  }
  rvWanted = next;
}

/** @type {{ until: number, released: Set<string>, delegated: boolean, gathered: boolean } | null} */
let meeting = null;
// 指示で全員が会議テーブルに集まる動きはやめた(委任された担当だけが部長の席へ来る)。会議の状態は常に無し
const newMeeting = () => null;
const asking = () => (current.decisions ?? []).some((d) => d?.status === 'pending');
const meetingOn = () => meeting != null && Date.now() < meeting.until;
const instructing = () => meetingOn() && !meeting.delegated;

// 新しい指示が始まったとき、会議より先に部長が社長室へ指示を聞きに行く。
// phase: walk(歩いて向かう)-> listen(社長の前で聞く)-> back(席へ戻る)。戻ったら、必要なら会議を始める
const HEAR_MS = 2800;
const HEAR_MAX_MS = 25000;
/** @type {{ phase: 'walk' | 'listen' | 'back', until: number, text: string, delegated: boolean, startedAt: number } | null} */
let hearing = null;
// 部長の stop(作業完了)で、社長室へ報告に行く動き。walk -> listen(社長がうなずく約3秒)-> back
const REPORT_MS = 3000;
const REPORT_MAX_MS = 25000;
/** @type {{ phase: 'walk' | 'listen' | 'back', until: number, text: string, startedAt: number } | null} */
let reporting = null;
const clipHead = (t, n = 24) => clipRedacted(String(t ?? '').replace(/\s+/g, ' ').trim(), n, { ellipsis: '…' });

// ---------- 画面サイズと視点 ----------
// 手前の部署名の札(アクセス審査部・会議室など)は、視点の枠(VIEW_H)の下端より約2単位下に付き、札の文字の高さもある。
// 枠の下に、世界の長さ LABEL_BELOW と画面の長さ LABEL_PAD を空ける(30px だけでは札の下半分が指示欄に隠れていた)
const LABEL_BELOW = 2.2;
const LABEL_PAD = 14;
function layout() {
  const mobile = mobileMq.matches;
  // スマホは画面上部の固定枠(#stage)いっぱいに、PC は全画面に描く
  const w = mobile ? stage.clientWidth : window.innerWidth;
  const h = mobile ? stage.clientHeight : window.innerHeight;
  renderer.setSize(w, h);
  labels.setSize(w, h);
  controls.enablePan = mobile; // 指2本で動かして、一部を拡大して見られるように
  if (mobile) {
    const zoomed = stage.classList.contains('zoomed'); // タップで拡大した表示(下の mobile.js が切り替える)
    const sm = Math.min(w / VIEW_W, h / VIEW_H) * (zoomed ? 2.2 : 1);
    Object.assign(camera, { left: -w / 2 / sm, right: w / 2 / sm, top: h / 2 / sm, bottom: -h / 2 / sm });
    camera.clearViewOffset();
    camera.updateProjectionMatrix();
    return;
  }
  const hud = $('#hud').getBoundingClientRect();
  const board = $('#board').getBoundingClientRect();
  const feed = $('#feed').getBoundingClientRect();
  const picOnly = document.body.classList.contains('stage-only'); // 「絵だけ表示」: 表と数字を隠して、空いた画面いっぱいに映す
  let x0 = picOnly ? 60 : hud.right + 6;
  let x1 = picOnly ? w - 60 : feed.left - 6;
  if (x1 - x0 < 360) { x0 = 0; x1 = w; }
  const barB = document.getElementById('building-bar')?.getBoundingClientRect().bottom ?? 0;
  const y0 = picOnly ? barB + 100 : board.bottom + 6; // 上の「今働いている人」の札の分を空ける
  const ib = $('#inbox');
  const y1 = (picOnly || ib.hidden ? h - 4 : Math.min(h - 4, ib.getBoundingClientRect().top - 4)) - LABEL_PAD;
  const s = Math.min((x1 - x0) / VIEW_W, (y1 - y0) / (VIEW_H + LABEL_BELOW));
  // 枠の中心は、下に札の分を残した空き領域の中央(横幅で大きさが決まって縦に余りがあっても、札が下にはみ出さない)
  const cy = (y0 + y1 - LABEL_BELOW * s) / 2;
  Object.assign(camera, { left: -w / 2 / s, right: w / 2 / s, top: h / 2 / s, bottom: -h / 2 / s });
  // 重ね表示に隠れない空き領域の中心へ、画面上の中心をずらす
  // 左の指示パネルの下に部屋の左の壁・床の端が潜りやすいので、右の余白(部屋の右奥は何も無い)があるぶんだけ右へ寄せる
  const bias = THREE.MathUtils.clamp((x1 - x0) / 2 / s - 14.5, 0, 2.2) * s;
  camera.setViewOffset(w, h, -((x0 + x1) / 2 + bias - w / 2), -(cy - h / 2), w, h);
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', layout);
window.addEventListener('mimamori:stage-zoom', () => { controls.reset(); layout(); }); // 拡大を出入りするとき、視点を初期位置へ戻す
mobileMq.addEventListener('change', layout);
layout();
// 窓の大きさが変わらなくても空き領域は変わる(指示欄に状態の行が増える・確認待ちの赤い帯 has-attn が出る)。
// 取り直さないと、部屋の下端の部署名が指示欄の裏に入っていた
if (!lite && typeof ResizeObserver === 'function') {
  const ro = new ResizeObserver(() => layout());
  for (const sel of ['#inbox', '#board', '#hud', '#feed']) { const e = $(sel); if (e) ro.observe(e); }
  const mo = new MutationObserver(() => layout());
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  S.onDispose(() => { ro.disconnect(); mo.disconnect(); });
}

// ---------- 状態 ----------
let current = { members: [], nicknames: {}, board: [], counters: { tools: 0, delegates: 0, startedAt: null }, log: [] };
let usage = null;
const seen = new Map(); // seat -> 前回の status
const doneUntil = new Map();
let lastFeedKey = null;
let bubbleSeq = 0;

// 役割名 -> 「ミナトくん」。部長のように愛称に役割が含まれるときは重ねない
const nickOf = (role) => current.nicknames?.[role] ?? role;
// who は役割名でも愛称でも来る(撮影モードの整形では最初から愛称)。名簿から席を引いて「愛称(役職)」にする
const labelOf = (who) => {
  const ms = current.members.filter((m) => m.nickname === who || seatRole(m) === who || m.name === who);
  if (!ms.length) return nickOf(who);
  const m = ms.find((x) => x.nickname === who) ?? ms.find((x) => x.status !== 'idle') ?? ms[0];
  return withRole(seatNick(m), seatRole(m)); // 「名前（担当）」。担当が二重に付かない(role-label.js)
};
// 席の ID -> 3D の人形の ID。名簿の席(制作部など)はそのまま。開発部・調査部は dept ごとに名簿の並び順で dev-N / research-N に座らせる
const slotMap = new Map();
function mapSeats(members) {
  slotMap.clear();
  // 作業中の人は必ず席へ。席が足りないときは待機・休みの人を降ろす(seat-plan.js)
  for (const [seat, id] of planSeats(members, [...avatars.keys()])) slotMap.set(seat, id);
}
const aid = (seat) => (slotMap.has(seat) ? slotMap.get(seat) : seat);
// 席の nickname。無い古い形は、役割名 -> 愛称の対応表(nicknames)に頼る
function seatNick(m) {
  return m.nickname || current.nicknames?.[m.name] || m.name;
}
const seatRole = (m) => m.role ?? m.name ?? '';
const countOf = (m) => (Number.isFinite(m?.count) && m.count > 1 ? Math.floor(m.count) : 1);
// ボード・通知は「役割名」で担当を指す。席の nickname で呼ぶため、その役割の担当(動いている席を優先)から引く
function nickForRole(role) {
  const ms = current.members.filter((m) => m.nickname === role || seatRole(m) === role || m.name === role);
  if (!ms.length) return nickOf(role);
  const exact = ms.find((m) => m.nickname === role);
  if (exact) return seatNick(exact);
  return seatNick(ms.find((m) => m.status !== 'idle') ?? ms[0]);
}
const STATUS_WORD = { working: '作業中', reviewing: 'レビュー中', waiting: '確認待ち', done: '完了' };
const colorOfSeat = (seat) => SEATS[aid(seat)]?.color ?? '#c9c1e0';
function colorOfName(name) {
  const ms = current.members.filter((x) => x.name === name || seatRole(x) === name || x.nickname === name);
  const m = ms.find((x) => x.status !== 'idle') ?? ms[0];
  return m ? colorOfSeat(m.seat) : '#c9c1e0';
}
const doneFrom = new Map(); // 完了のハートを全員同時に出さないよう、1人ずつ時間をずらして出す
let nextDoneAt = 0; // 次の完了を見せてよい時刻(全担当をまたいで1人ずつ)
const doneGap = () => (mobileMq.matches ? 2000 : 900);
// 裏で長い作業(テストなど)を待っている間も作業中の動きにする。進み具合が途中(done < total)で、サーバーがまだ新しいとみなしている
// (30分以内)うちは「作業中」として描く。一覧の無い人・終わった進み具合は今までどおり
const unfinishedProgress = (m) => Number.isInteger(m.progress?.total) && Number.isInteger(m.progress?.done) && m.progress.total > 0 && m.progress.done < m.progress.total;
// 部長は、指示の待ち受けが動いていれば、手が空いていても席にいる
const buchoStandby = (m, st) => m.seat === 'bucho' && st === 'idle' && ibInfo?.listening === true;
const shownStatus = (m) => (m.status !== 'working' && unfinishedProgress(m) ? 'working' : m.status === 'done' && (Date.now() > (doneUntil.get(m.seat) ?? 0) || Date.now() < (doneFrom.get(m.seat) ?? 0)) ? 'idle' : m.status);

// 名簿にない席(人形・机・名札)は隠す。プロジェクトやフォルダを変えると、社員の構成が変わって見える。社長室は常に出す
function showRosterSeats(members) {
  if (!members.length) return; // 名簿がまだ届いていない間は、何も隠さない
  const present = new Set(members.map((m) => aid(m.seat)));
  for (const [id, a] of avatars) {
    const on = present.has(id) || id === 'president';
    a.root.visible = on;
    a.onRoster = on;
    a.tagObj.visible = on;
    a.bubbleWrap.style.display = on ? '' : 'none';
  }
}

// 席の並べ方。部長以外が15人までの名簿は、机を3つの列(会議テーブルの左右・奥・手前)にそろえて並べ直し、
// 空の部署の絨毯・札は隠す。奥の列は通路へ出る席(AISLE_SEATS)、テーブル横と手前の列は椅子の後ろへ出る席。
// 席が増えすぎる名簿(15人より多い)だけは、元の部署ごとの配置のまま
const FULL_LAYOUT_MIN = 16; // 部長以外がこの人数以上なら、元の配置
const MID_SLOTS = [-4.3, 5.3, -7.3, 8.5, -10.3, 11.4]; // z=1.0。会議テーブルの左右(内側から)
const BACK_SLOTS = [-5.6, 3.4, -9.4, 6.9, 10.4]; // z=-4.5。社長室の左右(内側から)
const FRONT_SLOTS = [-2.8, 11.05, -5.8, -8.8]; // z=3.7。手前の列(会議室のガラスと本棚を避ける。内側から)
const AISLE_BASE = new Set(AISLE_SEATS);
const rowRugs = [];
let layoutSig = '';
// 席の位置が変わったので、席から会議・レビューへ歩く道を作り直す(作り置きの道は元の席が起点)
function replanWalks() {
  for (const [id, a] of avatars) {
    if (id === 'bucho' || id === 'president') continue;
    a.mtC = null; a.rvC = null; a.rvOn = false; a.rvKind = null; a.rvStartFresh = false;
  }
  rvSlot.clear();
  planMeetingPaths();
}
function layoutOffice(ids, hasRoster) {
  const sig = `${hasRoster}|${ids.join(',')}`;
  if (sig === layoutSig) return;
  layoutSig = sig;
  for (const r of rowRugs.splice(0)) { scene.remove(r); r.geometry.dispose(); }
  const compact = hasRoster && ids.length < FULL_LAYOUT_MIN; // 名簿がまだ届いていない間は、元のまま
  // 元の位置へ戻す
  AISLE_SEATS.clear();
  for (const s of AISLE_BASE) AISLE_SEATS.add(s);
  for (const a of avatars.values()) { a.cfg = { ...a.baseCfg }; a.root.position.set(a.cfg.x, 0, a.cfg.z); }
  DEPTS.forEach((d, i) => { const on = !compact || i === 0; d.rugMesh.visible = on; if (d.signObj) d.signObj.visible = on; });
  if (!compact) { replanWalks(); return; }
  const nMid = ids.length <= 4 ? ids.length : ids.length <= 8 ? 4 : 6;
  const nBack = Math.min(BACK_SLOTS.length, ids.length - nMid);
  const nFront = Math.min(FRONT_SLOTS.length, ids.length - nMid - nBack);
  const mid = MID_SLOTS.slice(0, nMid).sort((p, q) => p - q).map((x) => ({ x, z: 0.5, aisle: false }));
  const back = BACK_SLOTS.slice(0, nBack).sort((p, q) => p - q).map((x) => ({ x, z: -4.5, aisle: true }));
  const front = FRONT_SLOTS.slice(0, nFront).sort((p, q) => p - q).map((x) => ({ x, z: 4.0, aisle: false, tagZ: 1.45 }));
  const slots = [...mid, ...back, ...front];
  ids.forEach((id, i) => {
    const a = avatars.get(id);
    const s = slots[i];
    if (!a || !s) return;
    const { x, z, aisle } = a.cfg.table ? { x: a.cfg.x, z: a.cfg.z, aisle: false } : s;
    a.cfg = { ...a.baseCfg, x, z, straight: false, exit: undefined, meet: undefined, lift: (i % 2) * 1.6, tagX: undefined, tagZ: s.tagZ, bdx: undefined }; // 隣どうしの吹き出しが重ならないよう、交互に高さをずらす
    a.root.position.set(x, 0, z);
    if (aisle) AISLE_SEATS.add(id); else AISLE_SEATS.delete(id);
  });
  replanWalks();
  // 列ごとの絨毯(テーブルの左右で分ける。会議テーブルの丸い絨毯と重ねない)
  for (const [row, depth, dz] of [[mid, 3.0, 0.3], [back, 3.6, 0.5], [front, 2.4, 0.3]]) {
    for (const side of [row.filter((s) => s.x < 0), row.filter((s) => s.x > 0)]) {
      if (!side.length) continue;
      const x0 = Math.min(...side.map((s) => s.x)) - 1.8;
      const x1 = Math.max(...side.map((s) => s.x)) + 1.8;
      const r = mesh(box(x1 - x0, 0.04, depth), new THREE.MeshStandardMaterial({ color: rugColor(), roughness: 0.85, flatShading: true }), (x0 + x1) / 2, 0.03, side[0].z + dz);
      r.castShadow = false;
      rowRugs.push(r);
    }
  }
}

// ---------- オフィスの雰囲気(テーマ) ----------
// フォルダごとに床・壁・窓・小物の色と照明を変え、別の会社に見せる。元から設定された既定のフォルダは 'default'(従来のまま)。
// どのテーマも明るい昼のパステル調にする(id 'night' は名簿・許可リストとの互換のため名前だけ残し、色は明るいラベンダー)。社名はオフィスの絵に重ねず、上の帯に出す
// 色は、部屋を作った時点の元の色(userData.base)から計算する。人形・机の色は変えない
const ROLE_BY_COLOR = { '#e8d6c3': 'floorBase', '#f7eee3': 'floor', '#efe2d3': 'floorLine', '#fbf6ef': 'wall', '#f6efe7': 'wallSide', '#e9d9c6': 'trim', '#cfe7f6': 'glass' };
const THEMES = {
  wood: { floorBase: '#c99a6a', floor: '#f2dcbc', floorLine: '#e6c9a0', wall: '#fbeedb', trim: '#d9ab7a', glass: '#ffeccf', glassE: 0.25, grade: { h: 6, s: 1.0, l: 1.0, dl: 0 }, hemi: ['#fff6e6', '#e8cda8', 2.4], sun: ['#ffe8c4', 2.3] },
  night: { floorBase: '#b8a9e0', floor: '#f1ecfb', floorLine: '#e2d9f5', wall: '#f6f1ff', trim: '#c2b2ec', glass: '#d9ecff', glassE: 0.35, grade: { h: -12, s: 1.0, l: 1.0, dl: 0 }, hemi: ['#ffffff', '#e6dcf6', 2.5], sun: ['#fff4ea', 2.2] },
  sea: { floorBase: '#c6b184', floor: '#f4e8cc', floorLine: '#e6d8b4', wall: '#d5eff4', trim: '#5fb7cc', glass: '#b4ecff', glassE: 0.35, grade: { h: 20, s: 1.0, l: 1.0, dl: 0 }, hemi: ['#f2fcff', '#a9d4de', 2.2], sun: ['#fff8e6', 2.3] },
  washitsu: { floorBase: '#b08a62', floor: '#d8d19f', floorLine: '#c4bb85', wall: '#efe5cf', trim: '#a07a52', glass: '#f4ecd2', glassE: 0.15, grade: { h: 15, s: 0.6, l: 1.0, dl: 0 }, hemi: ['#fff3dd', '#c8b58f', 2.0], sun: ['#ffeccc', 2.1] },
  forest: { floorBase: '#6f8f5e', floor: '#dfe9d0', floorLine: '#cddcbb', wall: '#c8dec1', trim: '#6f9a63', glass: '#d9f7d0', glassE: 0.3, grade: { h: -10, s: 1.1, l: 1.0, dl: 0 }, hemi: ['#effff0', '#a7c79a', 2.1], sun: ['#f4ffd9', 2.1] },
  sunset: { floorBase: '#b4694b', floor: '#f1d5c4', floorLine: '#e3bfa9', wall: '#f8cdb3', trim: '#c9704f', glass: '#ffd0a0', glassE: 0.55, grade: { h: -20, s: 1.1, l: 1.0, dl: 0 }, hemi: ['#ffd9c0', '#c98a74', 1.9], sun: ['#ff9d5c', 2.6] },
};
const DEFAULT_LIGHTS = { hemi: [hemi.color.clone(), hemi.groundColor.clone(), hemi.intensity], sun: [sun.color.clone(), sun.intensity] };
function gradeColor(hex, g) {
  const c = new THREE.Color(hex);
  const hsl = c.getHSL({});
  return c.setHSL((hsl.h + g.h / 360 + 1) % 1, Math.min(1, hsl.s * g.s), Math.max(0, Math.min(1, hsl.l * g.l + g.dl)));
}
let themeId = 'default';
const PREVIEW_THEME = new URLSearchParams(location.search).get('theme'); // ?theme=night のように付けると、そのテーマを確認用に固定する
const rugColor = () => (THEMES[themeId] ? gradeColor('#ece6f7', THEMES[themeId].grade) : new THREE.Color('#ece6f7'));
function applyTheme(id) {
  const t = THEMES[id] ?? null;
  const key = t ? id : 'default';
  if (key === themeId) return;
  themeId = key;
  document.documentElement.dataset.theme = key;
  for (const m of envMeshes) {
    const b = m.userData.base;
    if (!b) continue;
    const role = ROLE_BY_COLOR[b.color];
    let c = b.color;
    if (t) c = role === 'wallSide' ? gradeColor(t.wall, { h: 0, s: 1, l: 0.97, dl: 0 }) : role && t[role] ? t[role] : gradeColor(b.color, t.grade);
    m.material.color.set(c);
    if (role === 'glass') { m.material.emissive.set(t ? t.glass : b.emissive); m.material.emissiveIntensity = t ? t.glassE : b.emissiveIntensity; }
  }
  const L = t ? { hemi: [new THREE.Color(t.hemi[0]), new THREE.Color(t.hemi[1]), t.hemi[2]], sun: [new THREE.Color(t.sun[0]), t.sun[1]] } : DEFAULT_LIGHTS;
  hemi.color.copy(L.hemi[0]); hemi.groundColor.copy(L.hemi[1]); hemi.intensity = L.hemi[2];
  sun.color.copy(L.sun[0]); sun.intensity = L.sun[1];
  for (const r of rowRugs) r.material.color.copy(rugColor());
}

// ---------- 今働いている人・出社ラッシュ(判定は arrival.js。ここは人形・机・画面の見た目への差し込みだけ) ----------
// 名簿の社員は最初から全員が自分の席に座っている。仕事を振られたら、その場で作業のしぐさに変わる(入口から歩いて現れない)
// 画面に出す文字は、固定文言・人数・名簿の愛称(伏せ字を通す)だけ。パス・コマンド・指示文は出さない
const FX_KEY = 'mimamori.arrivalFx';
let fxMode = 'standard'; // 'standard'(標準) | 'calm'(控えめ: 帯・紙吹雪・カメラ移動なし)
try { if (localStorage.getItem(FX_KEY) === 'calm') fxMode = 'calm'; } catch { /* 保存できなくても動く */ }
const fxFull = () => fxMode === 'standard' && !REDUCED_MOTION;
const LAMP_OFF = '#8f8a9c';
const LAMP_ON = '#ffd36b';
const FLAG_MS = 2500;

const arrCss = document.createElement('style');
arrCss.textContent = `
.arr-hud{position:absolute;top:8px;left:50%;transform:translateX(-50%);z-index:70;display:flex;flex-direction:column;align-items:center;gap:4px;pointer-events:none;max-width:calc(100% - 16px);}
.arr-row{position:relative;display:flex;align-items:center;gap:8px;padding:3px 12px;border-radius:999px;background:rgba(255,255,255,.93);border:1px solid rgba(120,100,160,.25);box-shadow:0 2px 8px rgba(80,60,120,.15);font-size:13px;font-weight:bold;color:#4a4360;white-space:nowrap;}
.more-row{position:absolute;z-index:130;top:8px;left:50%;display:flex;gap:6px;pointer-events:auto;white-space:nowrap;}.more-row[hidden]{display:none;}.more-row button{font:inherit;font-size:12px;font-weight:bold;color:#5b49a8;background:rgba(255,255,255,.95);border:1px solid rgba(120,100,160,.35);border-radius:999px;padding:2px 10px;cursor:pointer;}.more-row button:hover,.more-row button:focus-visible{background:#ece6f8;outline:none;}
.arr-row.hint{font-weight:normal;font-size:12px;color:#6f6880;}
.arr-dots{display:flex;gap:3px;}
.arr-dot{width:9px;height:9px;border-radius:50%;background:#d8d3e2;transition:background .3s;}
.arr-dot.on{background:var(--c,#f2c879);}
.arr-dots.small{gap:2px;}.arr-dots.small .arr-dot{width:6px;height:6px;}
.arr-plus{position:absolute;right:8px;top:-12px;font-weight:bold;color:#e0803a;animation:arr-pop 1s ease-out forwards;}
@keyframes arr-pop{0%{transform:translateY(8px) scale(.5);opacity:0}25%{transform:translateY(-4px) scale(1.4);opacity:1}55%{transform:translateY(0) scale(1)}100%{transform:translateY(-10px);opacity:0}}
.arr-sub{display:flex;align-items:center;gap:6px;font-size:11px;color:#6f6880;}
.arr-end{background:rgba(255,255,255,.93);padding:2px 10px;border-radius:999px;border:1px solid rgba(120,100,160,.2);font-weight:bold;color:#4a4360;}
.arr-mode{pointer-events:auto;font:inherit;font-size:10px;padding:1px 7px;border-radius:999px;border:1px solid rgba(120,100,160,.35);background:rgba(255,255,255,.85);color:#6f6880;cursor:pointer;}
.arr-band{padding:5px 22px;border-radius:12px;font-size:20px;font-weight:bold;letter-spacing:.08em;color:#fff;background:linear-gradient(90deg,#e0803a,#f2a65a);box-shadow:0 4px 14px rgba(224,128,58,.45);animation:arr-band 2.4s ease-out forwards;white-space:nowrap;}
.arr-band.full{background:linear-gradient(90deg,#c9a227,#f2d36b);color:#4a3a10;}
@keyframes arr-band{0%{transform:scale(.6);opacity:0}12%{transform:scale(1.08);opacity:1}20%{transform:scale(1)}85%{opacity:1}100%{opacity:0}}
.arr-confetti{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:75;}
.arr-confetti i{position:absolute;top:-12px;width:8px;height:12px;opacity:0;animation:arr-fall 2s ease-in forwards;}
@keyframes arr-fall{0%{transform:translateY(0) rotate(0);opacity:1}100%{transform:translateY(105vh) rotate(540deg);opacity:.9}}
.arr-flag{display:none;padding:2px 9px;border-radius:10px;background:#fff6dc;border:2px solid #f2c879;color:#8a5a10;font-size:13px;font-weight:bold;white-space:nowrap;z-index:140;box-shadow:0 2px 6px rgba(80,60,20,.25);transform:translateY(-6px);}
.arr-flag.on{display:block;}
@media (prefers-reduced-motion: reduce){.arr-plus,.arr-band,.arr-confetti i{animation:none}.arr-confetti{display:none}}
`;
document.head.append(arrCss);

const arrHud = el('div', 'arr-hud');
const arrRow = el('div', 'arr-row');
const arrSub = el('div', 'arr-sub');
const arrBandBox = el('div');
const arrModeBtn = el('button', 'arr-mode');
arrModeBtn.type = 'button';
arrModeBtn.addEventListener('click', () => {
  fxMode = fxMode === 'standard' ? 'calm' : 'standard';
  try { localStorage.setItem(FX_KEY, fxMode); } catch { /* 保存できなくても動く */ }
  paintArrivalHud();
});
const moreRow = el('div', 'more-row');
moreRow.hidden = true;
arrHud.append(arrRow, arrBandBox, arrSub);
stage.append(moreRow); // 吹き出し(z-index 100〜)より手前に出す
// 札・吹き出しが上限(6枚)を超えて出せない分を「ほか N 件」の小さなボタンにする。押すと詳細パネルに一覧が出る
let moreKey = '';
function paintMore(tagSeats, bubbleSeats) {
  const key = JSON.stringify([tagSeats, bubbleSeats]);
  if (key === moreKey) return;
  moreKey = key;
  moreRow.replaceChildren();
  moreRow.hidden = lite || (!tagSeats.length && !bubbleSeats.length); // スマホ・遠隔は3Dが無く担当リストに全員出る
  for (const [label, seats] of [['札', tagSeats], ['吹き出し', bubbleSeats]]) {
    if (!seats.length) continue;
    const b = el('button', null, `${label} ほか ${seats.length} 件`);
    b.type = 'button';
    b.title = '押すと、出しきれない分の一覧が見られます';
    b.addEventListener('click', () => window.dispatchEvent(new CustomEvent('mimamori:overflow-click', { detail: { title: `${label} ほか ${seats.length} 件`, seats } })));
    moreRow.append(b);
  }
}
stage.append(arrHud);

// 席ごとの仕掛け: 机のランプ(働いている間だけ点く)と「作業開始!」の札を付ける
const lampGeo = new THREE.SphereGeometry(0.11, 10, 8);
const glowGeo = new THREE.CircleGeometry(0.6, 20);
for (const [id, a] of avatars) {
  if (id === 'bucho' || id === 'president') continue;
  Object.assign(a, { staff: true, flagUntil: 0, lampOn: null });
  const lx = 0.55;
  const lz = a.cfg.table ? 0.75 : 1.2;
  a.lampMat = new THREE.MeshBasicMaterial({ color: LAMP_OFF });
  const lamp = new THREE.Mesh(lampGeo, a.lampMat);
  lamp.position.set(lx, 1.2, lz);
  a.root.add(lamp);
  const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: LAMP_ON, transparent: true, opacity: 0.28, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2;
  glow.position.set(lx, 1.075, lz);
  glow.visible = false;
  a.root.add(glow);
  a.lampGlow = glow;
  a.flag = el('div', 'arr-flag', ARRIVAL_TEXT.flag);
  const fo = new CSS2DObject(a.flag);
  fo.center.set(0.5, 1);
  fo.position.set(0, 2.55 + (a.cfg.lift ?? 0), 0);
  a.body.add(fo);
}
// 毎フレーム: 机のランプ(席で働いている間だけ)・「作業開始!」の札
function stepPresence(a) {
  const st = a.status ?? 'idle';
  const on = (st !== 'idle' || a.standby === true) && st !== 'done' && (!a.chain || a.s <= 0.01);
  if (on !== a.lampOn) {
    a.lampOn = on;
    a.lampMat.color.set(on ? LAMP_ON : LAMP_OFF);
    a.lampGlow.visible = on;
  }
  a.flag.classList.toggle('on', performance.now() < a.flagUntil); // style.display は CSS2DRenderer が毎回書き換えるので、表示はクラスで切り替える
}
function startFlag(a, text) {
  if (!a?.staff) return;
  a.flag.textContent = text;
  a.flagUntil = performance.now() + FLAG_MS;
}

let arrTracker = null;
let arrTotal = -1;
let arrServerN = 0;
let arrSilentNext = true;
let arrLastSnap = null;
let arrOrder = []; // 今働いている席(●の色と愛称)
let rushShownDay = ''; // 出社ラッシュを見せた日(同じ日に画面のセッションが変わっても二度出さない)
const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
let arrRes = null; // 直近の判定結果
let camFx = null;
let bandTimer = null;
let hudKey = '';

// PC は上の案件ボードの下・左右パネルの間の空き領域の上端中央に置く(layout() と同じ基準)。スマホは3D枠の上端中央
function placeArrivalHud() {
  if (mobileMq.matches) { Object.assign(arrHud.style, { top: '6px', left: '50%' }); Object.assign(moreRow.style, { top: '34px', left: '50%', transform: 'translateX(-50%)' }); return; }
  const bd = $('#board').getBoundingClientRect();
  const hd = $('#hud').getBoundingClientRect();
  const fd = $('#feed').getBoundingClientRect();
  let x0 = hd.right + 6;
  let x1 = fd.left - 6;
  if (x1 - x0 < 360) { x0 = 0; x1 = window.innerWidth; }
  Object.assign(arrHud.style, { top: `${Math.round(bd.bottom + 4)}px`, left: `${Math.round((x0 + x1) / 2)}px` });
  Object.assign(moreRow.style, { top: `${Math.round(bd.bottom + 4)}px`, left: `${Math.round((x0 + x1) / 2 + 200)}px`, transform: '' }); // 「今働いている人」の帯の右どなり
}
window.addEventListener('resize', placeArrivalHud);
function paintArrivalHud() {
  placeArrivalHud();
  arrModeBtn.textContent = fxMode === 'standard' ? '演出: 標準' : '演出: 控えめ';
  arrModeBtn.title = '出社ラッシュなどの演出を切り替えます(標準 / 控えめ)';
  const n = arrRes?.working ?? 0;
  const total = arrRes?.total ?? 0;
  const key = `${n}/${total}/${arrOrder.join(',')}`;
  if (hudKey !== key) {
    hudKey = key;
    arrRow.replaceChildren();
    arrRow.classList.toggle('hint', n === 0 || total === 0);
    if (n === 0 || total === 0) arrRow.append(el('span', null, ARRIVAL_TEXT.idleHint));
    else {
      arrRow.append(el('span', null, counterText(n, total)));
      const dots = el('span', `arr-dots${total > 16 ? ' small' : ''}`);
      for (let i = 0; i < total; i++) {
        const d = el('i', i < n ? 'arr-dot on' : 'arr-dot');
        const seat = arrOrder[i];
        if (i < n && seat) {
          d.style.setProperty('--c', colorOfSeat(seat));
          const m = current.members.find((x) => x.seat === seat);
          if (m) d.title = redactText(seatNick(m));
        }
        dots.append(d);
      }
      arrRow.append(dots);
    }
  }
  const closing = !!arrRes?.closing;
  arrSub.replaceChildren(...(closing ? [el('span', 'arr-end', closingText(arrRes.workedTotal))] : []), arrModeBtn);
}
function popPlus() {
  const p = el('span', 'arr-plus', '+1');
  arrRow.append(p);
  setTimeout(() => p.remove(), 1100);
}
function showBand(text, kind) {
  arrBandBox.replaceChildren(el('div', `arr-band ${kind}`, text));
  clearTimeout(bandTimer);
  bandTimer = setTimeout(() => arrBandBox.replaceChildren(), 2500);
}
function confetti() {
  const box = el('div', 'arr-confetti');
  const colors = ['#f2c879', '#6fb3e0', '#5fbf7d', '#ee8f7a', '#b6a4e6', '#7fd0d8'];
  for (let i = 0; i < 40; i++) {
    const c = el('i');
    c.style.left = `${Math.round(Math.random() * 100)}%`;
    c.style.background = colors[i % colors.length];
    c.style.animationDelay = `${(Math.random() * 0.5).toFixed(2)}s`;
    c.style.animationDuration = `${(1.4 + Math.random() * 0.6).toFixed(2)}s`;
    box.append(c);
  }
  stage.append(box);
  setTimeout(() => box.remove(), 2300);
}
function resetArrivalVisuals() {
  arrOrder = []; arrRes = null; hudKey = '';
  for (const a of avatars.values()) if (a.staff) a.flagUntil = 0;
}
// 席の状態(snap.members / snap.stats)から今働いている人を数え、見た目へ反映する。applySnapshot と、時間で業務終了を判定する定期処理から呼ぶ
function arrivalSync(snap, fresh) {
  const members = (snap.members ?? []).filter((m) => m.seat !== 'bucho');
  const total = members.length;
  const stats = snap.stats && typeof snap.stats === 'object' ? snap.stats : null;
  const srvN = Number.isFinite(stats?.arrivals) ? stats.arrivals : 0;
  if (!arrTracker || total !== arrTotal || srvN < arrServerN) { // 名簿が変わった・新しいセッション
    resetArrivalVisuals();
    arrTotal = total;
    arrSilentNext = true;
    arrTracker = createArrivalTracker({ rosterSize: total });
  }
  arrServerN = srvN;
  const served = new Set(Array.isArray(stats?.arrivedSeats) ? stats.arrivedSeats.filter((x) => typeof x === 'string') : []);
  const silent = fresh || arrSilentNext;
  arrSilentNext = false;
  const seats = members.map((m) => {
    const id = aid(m.seat);
    return { id: m.seat, state: m.status, meeting: atMeeting(id), reviewing: rvWanted.has(id), hold: asHold.has(id), arrived: served.has(m.seat) };
  });
  // 出社ラッシュはサーバーが「その日に最初に Claude Code が動いた直後」と言っている間だけ(同じ日の2回目以降は出さない)
  const rushDay = stats?.rush === true && rushShownDay !== todayKey();
  const res = arrTracker.onSnapshot(seats, Date.now(), { silent, rushDay });
  arrRes = res;
  if (res.rush) rushShownDay = todayKey();
  arrOrder = members.filter((m) => arrTracker.isWorking(m.seat)).map((m) => m.seat);
  for (const seat of res.started) {
    startFlag(avatars.get(aid(seat)), res.rush ? ARRIVAL_TEXT.rushFlag : ARRIVAL_TEXT.flag);
    popPlus();
  }
  if (res.rush && fxFull()) {
    showBand(ARRIVAL_TEXT.rush, 'rush');
    camFx = { t0: performance.now(), z1: camFx ? camFx.z1 : camera.zoom };
    camera.zoom = camFx.z1 * 0.9;
    camera.updateProjectionMatrix();
  }
  if (res.full && fxFull()) { showBand(ARRIVAL_TEXT.full, 'full'); confetti(); }
  paintArrivalHud();
}
function arrivalTick() {
  if (arrLastSnap) arrivalSync(arrLastSnap, false);
}
// 他の施策(動画・SNS用の画像など)が使う口: 吹き出し・名札・看板を一時的に隠し、いまの3Dを画像(data URL)にする
window.mimamori = {
  capture3D({ width, height } = {}) {
    const hidden = [];
    scene.traverse((o) => { if (o instanceof CSS2DObject && o.visible) { o.visible = false; hidden.push(o); } });
    const prevSize = renderer.getSize(new THREE.Vector2());
    const pr = renderer.getPixelRatio();
    const saved = { left: camera.left, right: camera.right, top: camera.top, bottom: camera.bottom };
    try {
      if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
        const hC = camera.top - camera.bottom;
        const wC = camera.right - camera.left;
        const cx = (camera.left + camera.right) / 2;
        const cy = (camera.top + camera.bottom) / 2;
        const [nw, nh] = width / height > wC / hC ? [hC * (width / height), hC] : [wC, wC / (width / height)];
        Object.assign(camera, { left: cx - nw / 2, right: cx + nw / 2, top: cy + nh / 2, bottom: cy - nh / 2 });
        camera.clearViewOffset();
        renderer.setPixelRatio(1);
        renderer.setSize(width, height, false);
      }
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      return renderer.domElement.toDataURL('image/png');
    } finally {
      for (const o of hidden) o.visible = true;
      renderer.setPixelRatio(pr);
      Object.assign(camera, saved);
      renderer.setSize(prevSize.x, prevSize.y);
      layout();
    }
  },
};

// 部長の色: snapshot の部長の color(#rrggbb)に従う。無い・不正なら従来色。名札・輪・やりとりの色も SEATS.bucho.color を読むので一緒に変わる
const BUCHO_COLOR_DEFAULT = SEATS.bucho.color;
function applyBossColor(members) {
  const c = (members ?? []).find((m) => m.seat === 'bucho')?.color;
  const next = typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : BUCHO_COLOR_DEFAULT;
  if (next === SEATS.bucho.color) return;
  SEATS.bucho.color = next;
  const b = avatars.get('bucho');
  if (!b) return;
  for (const m of b.tintMeshes) m.material = mat(next);
  b.tagObj.element.style.setProperty('--c', next);
}

function applySnapshot(snap, fresh) {
  if (!snap) return;
  serverTodayLeft = snap.showTodayLeft === true; // 起動設定の既定。このブラウザの設定があればそちらが優先
  if (fresh) seen.clear();
  applyBossColor(snap.members);
  mapSeats(snap.members ?? []);
  showRosterSeats(snap.members ?? []);
  applyTheme(PREVIEW_THEME && THEMES[PREVIEW_THEME] ? PREVIEW_THEME : snap.theme);
  layoutOffice((snap.members ?? []).filter((m) => m.seat !== 'bucho').map((m) => aid(m.seat)).filter((id) => avatars.has(id) && id !== 'president'), (snap.members ?? []).length > 0);
  for (const m of snap.members ?? []) {
    const prev = seen.get(m.seat);
    if (m.status === 'done' && prev?.status !== 'done') { let at = Date.now(); if (m.seat !== 'bucho') { at = Math.max(at, nextDoneAt); nextDoneAt = at + doneGap(); } doneFrom.set(m.seat, at); doneUntil.set(m.seat, at + DONE_SHOW_MS); if (m.seat !== 'bucho') lastDoneId = aid(m.seat); }
    seen.set(m.seat, { status: m.status });
  }
  current = { members: snap.members ?? [], nicknames: snap.nicknames ?? {}, board: snap.board ?? [], counters: snap.counters ?? {}, log: snap.log ?? [], quota: snap.quota ?? null, answers: Array.isArray(snap.answers) ? snap.answers.filter((x) => x && typeof x === 'object') : null, decisions: Array.isArray(snap.decisions) ? snap.decisions : [], instructions: Array.isArray(snap.instructions) ? snap.instructions.filter((x) => x && typeof x === 'object') : [], reviewing: snap.reviewing && typeof snap.reviewing === 'object' ? snap.reviewing : null, waiting: normWaiting(snap.waiting), activity: Array.isArray(snap.activity) ? snap.activity.filter((x) => x && typeof x === 'object').slice(0, 200) : null, evals: snap.evaluations && typeof snap.evaluations === 'object' ? snap.evaluations : null };
  if (snap.usage) usage = snap.usage;
  if (fresh && current.reviewing) roomFresh = true;
  updateReview(fresh);
  renderInbox(snap.inbox);
  renderInstructions(snap);
  renderAvatars();
  exchangeSync();
  renderBoard();
  renderFeed(fresh);
  renderCounters();
  renderUsage();
  renderQuota();
  renderAnswers();
  renderWaitbar();
  renderDecision();
  renderActivity();
  if (asking()) {
    reporting = null; // 質問が最優先
    meeting = null; // 会議中でも質問が来たら会議を打ち切って社長室へ向かう
    hearing = null; // 質問と指示が同時なら質問を優先する
    const b = avatars.get('bucho');
    if (fresh && b.chain) b.s = b.len; // 画面を開き直したときは、歩かず最初から社長室にいる
  }
  renderPresident();
  arrLastSnap = snap;
  arrivalSync(snap, fresh);
}

// ---------- 社長の指示(一覧。最新が上。instructions が無い古いサーバーは instruction 1件の表示) ----------
const IN_BADGE = { queued: '部長の受け取り待ち', assigning: '受付済み', working: '作業中', done: '作業完了' };
let inSig = '';
function renderInstructions(snap) {
  let list = Array.isArray(snap.instructions) ? snap.instructions.filter((x) => x && typeof x === 'object') : null;
  const one = snap.instruction && typeof snap.instruction === 'object' ? snap.instruction : null;
  if (!list) list = one ? [{ id: 'single', ...one }] : [];
  const rows = [...list].reverse(); // 最新を上に
  const curIdx = rows.findIndex((r) => r.status !== 'queued'); // 受け取り済みの最新が「現在の指示」(全文を出す)
  const sig = JSON.stringify([rows, one?.text, one?.ts, curIdx]);
  if (sig === inSig) return;
  inSig = sig;
  const waiting = rows.filter((r) => r.status === 'queued').length;
  const w = $('#in-wait');
  w.hidden = waiting === 0;
  w.textContent = `受け取り待ち ${waiting} 件`;
  const ul = $('#in-list');
  if (!rows.length) { ul.replaceChildren(el('li', 'in-empty', 'まだ指示はありません。ターミナルで部長に指示すると、ここに出ます')); return; }
  ul.replaceChildren(...rows.map((r, i) => {
    const cur = i === curIdx;
    const li = el('li', `in-item${cur ? ' cur' : ''}${r.status === 'done' ? ' done' : ''}`);
    li.dataset.s = IN_BADGE[r.status] ? r.status : 'working';
    const meta = el('div', 'in-meta');
    meta.append(el('span', 'in-badge', IN_BADGE[r.status] ?? '作業中'), el('span', '', `${fmtTime(r.ts)} ${r.source === 'office' ? '画面から' : 'ターミナル'}`.trim()));
    let text = stripPasteMarks(String(r.text ?? '')); // 貼り付けの印(古いデータにも残りうる)は、タグだけ外す
    if (cur && one?.text && (one.ts === r.ts || list.length === 1)) text = stripPasteMarks(one.text);
    else text = clipRedacted(text, 100);
    li.append(meta, el('p', 'in-text', text));
    return li;
  }));
}

// ---------- 部長への指示入力(待ち受け方式。inbox が無い・canSend が false なら出さない) ----------
const ibForm = $('#inbox');
const ibText = $('#ib-text');
const ibSend = $('#ib-send');
const ibError = $('#ib-error');
let ibBusy = false;
let ibInfo = null;
const IB_ERRORS = {
  400: '送れませんでした。空か長すぎます',
  403: 'この画面からは送れません',
  413: '文章が長すぎます。短くしてください',
  415: '送れませんでした(形式エラー)',
  429: '部長が受け取り待ちの指示がいっぱいです。しばらくしてからもう一度送ってください',
};
function renderInbox(inbox) {
  ibInfo = inbox && typeof inbox === 'object' ? inbox : null;
  const pcShow = !!ibInfo && ibInfo.canSend === true && !mobileMq.matches;
  const instrOnly = !!ibInfo && ibInfo.canSend !== true && ibInfo.canInstruct === true; // 遠隔(スマホ)は指示の送信だけ。判断カード・コマンド等は出さない
  const show = pcShow || instrOnly;
  const was = !ibForm.hidden;
  ibForm.hidden = !show;
  ibForm.classList.toggle('instr-only', instrOnly);
  $('#ib-mnote').hidden = !instrOnly;
  ibText.placeholder = instrOnly ? '部長への指示を入力' : '部長への指示を入力(Enterで送信・Shift+Enterで改行)';
  if (show) {
    const st = $('#ib-status');
    st.className = `ib-status${ibInfo.listening ? ' on' : ''}`;
    const msg = listenText(ibInfo); // 止まっていても受け付ける(溜めて、部長が戻ったら渡す)
    st.innerHTML = '<i></i><span></span>';
    st.querySelector('span').textContent = msg;
    if (!ibInfo.listening) {
      const how = '指示を送るには、ターミナルで部長の待ち受けを開始してください(wait-instruction)。待ち受け中は「部長は待ち受け中」に変わります';
      const h = el('button', 'ib-help', '?');
      h.type = 'button'; h.title = how; h.setAttribute('aria-label', `説明: ${how}`);
      const note = el('span', 'ib-howto', how); note.hidden = true;
      h.addEventListener('click', () => { note.hidden = !note.hidden; });
      st.append(h, note);
      st.append(el('span', 'ib-keep', '部長が待ち受けを再開するまで、送った指示は溜まります(50件まで。あふれたら古い順に捨てます)'));
    }
    if (ibInfo.listening && ibInfo.pending > 0) st.append(el('span', 'sent', `送信済み(部長の受け取り待ち ${ibInfo.pending} 件)`));
  }
  if (show !== was) layout();
}
function ibShowError(msg) { ibError.textContent = msg; ibError.hidden = !msg; layout(); }
function ibResize() {
  ibText.style.height = 'auto';
  const lh = parseFloat(getComputedStyle(ibText).lineHeight) || 21;
  ibText.style.height = `${Math.min(ibText.scrollHeight, lh * 6 + 10)}px`;
  layout();
}
async function ibSubmit() {
  if (micState !== 'idle' && srRec) { vdbg('送る(録音中)'); srSendAfterStop = true; srStop(true); return; } // 録音中は即止めて、仮表示を取り込んだ文字をその場で送る
  const text = ibText.value;
  if (ibBusy || micState !== 'idle' || !text.trim()) return; // 起動中は送らない
  ibBusy = true; ibSend.disabled = true; ibShowError('');
  try {
    const r = await fetch(fp('/instruction'), { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
    if (r.status === 202) { ibText.value = ''; ibResize(); }
    else if (r.status === 403 && ibInfo?.canInstruct === true) ibShowError('合言葉が切れました。PCのQRを読み取り直してください');
    else if (r.status === 429 && r.headers.get('Retry-After')) ibShowError('送りすぎです。1分ほど待ってからもう一度送ってください');
    else ibShowError(IB_ERRORS[r.status] ?? `送れませんでした(エラー ${r.status})`);
  } catch {
    ibShowError('送れませんでした。サーバーに繋がっていません');
  } finally {
    ibBusy = false; ibSend.disabled = false;
  }
}
ibSend.addEventListener('pointerdown', () => { vdbg('送る pointerdown'); if (micState !== 'idle' && srRec) ibSubmit(); }); // クリックを待たず押した瞬間に止める
ibForm.addEventListener('submit', (e) => { e.preventDefault(); ibSubmit(); });
ibText.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); ibSubmit(); }
});
// コマンドのひな形ボタン: 入力欄へ文字を入れるだけ(送信は社長が「送る」を押す。送信の仕組みは変えない)
$('#ib-slash').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cmd]');
  if (!b) return;
  ibText.value = b.dataset.cmd;
  ibResize();
  ibText.focus();
  ibText.setSelectionRange(ibText.value.length, ibText.value.length);
  if (!ibError.hidden) ibShowError('');
});
ibText.addEventListener('input', () => { ibResize(); if (!ibError.hidden) ibShowError(''); });
mobileMq.addEventListener('change', () => renderInbox(ibInfo));
// スマホのキーボードで入力欄が隠れないよう、見えている範囲の下端に合わせる
if (window.visualViewport) {
  const vv = S.wrap(window.visualViewport);
  const kb = () => document.documentElement.style.setProperty('--kb', `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`);
  vv.addEventListener('resize', kb); vv.addEventListener('scroll', kb);
}

function heartSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 32 29');
  svg.setAttribute('class', 'heart');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M16 28C6 20 0 14 0 8 0 3.5 3.5 0 8 0c3.5 0 6.5 2 8 5 1.5-3 4.5-5 8-5 4.5 0 8 3.5 8 8 0 6-6 12-16 20z');
  svg.append(p);
  return svg;
}

// ---------- やりとりの吹き出し(部長→担当は部長の席、担当→部長は担当の席に出す) ----------
const XCHG_MS = 7000;
const xBase = new Map(); // 席 -> 最後に吹き出しにした履歴の時刻
function exchangeSync() {
  const own = isOwnView(document.cookie);
  const bossM = current.members.find((m) => m.seat === 'bucho');
  const bossNick = bossM ? redactText(seatNick(bossM)) : '部長';
  for (const m of current.members) {
    if (m.seat === 'bucho') continue;
    const h = freshExchange(m.history, xBase.get(m.seat) ?? 0, Date.now());
    if (!h) continue;
    xBase.set(m.seat, h.t);
    const dir = h.dir === 'back' ? 'back' : 'to';
    const a = avatars.get(dir === 'to' ? 'bucho' : aid(m.seat));
    if (!a) continue;
    const other = redactText(dir === 'to' ? seatNick(m) : bossNick);
    const b = el('div', `bubble xchg ${dir}`);
    b.style.setProperty('--c', colorOfSeat(dir === 'to' ? 'bucho' : m.seat));
    if (a.shown?.kind) b.style.translate = '0 -62px'; // いつもの吹き出しが出ているときは、その上に出す
    b.append(el('span', 'xi', dir === 'to' ? '✉→' : '✉←'), el('span', 't', redactText(bubbleText(h, { own, other }))));
    a.xWrap.replaceChildren(b);
    a.xWrap.style.zIndex = 120 + ++bubbleSeq;
    const mine = ++a.xSeq || (a.xSeq = 1);
    setTimeout(() => { if (a.xSeq === mine) a.xWrap.replaceChildren(); }, XCHG_MS);
  }
}

function renderAvatars() {
  // スマホ幅は吹き出し・ハートが混むので、完了は同時に最大2件(レビュー中の吹き出しがあるぶんは減らす)、ハートは1件だけ
  let doneLeft = mobileMq.matches ? Math.max(0, Math.min(2, 3 - rvWanted.size)) : Infinity;
  let heartLeft = mobileMq.matches ? 1 : Infinity;
  // 同じ名前・同じ担当の作業中が2席以上: 札は先頭の1枚にまとめる(「ハルトくん（実装担当）×5」。進み具合はいちばん遅い人)
  const grp = groupWorking(current.members, (m) => shownStatus(m) === 'working', (m) => !!avatars.get(aid(m.seat)));
  // 絵の上の大きな札は6枚まで(部長は必ず残す。ほかは新しく動き出した順)。出さない札は「ほか N 件」から一覧で見る
  const tagUnits = current.members.filter((m) => avatars.get(aid(m.seat)) && shownStatus(m) === 'working' && grp.get(m.seat)?.leader !== false);
  const tagHidden = capByPriority(tagUnits.map((m) => ({ id: m.seat, prio: m.seat === 'bucho' ? 9 : 1, at: -(m.workedMin ?? 0) })), OVERLAY_MAX);
  const plan = [];
  for (const m of current.members) {
    const a = avatars.get(aid(m.seat));
    if (!a) continue;
    const g = grp.get(m.seat) ?? null;
    a.tagMerged = !!g && !g.leader; // まとめられた席の札は出さない(押す先は先頭の札)
    a.tagCapped = tagHidden.has(m.seat);
    a.tagObj.visible = a.onRoster !== false && !a.tagMerged && !a.tagCapped;
    const st = shownStatus(m);
    a.status = st;
    a.standby = buchoStandby(m, st);
    const tg = a.tagObj.element.classList;
    tg.toggle('is-working', st === 'working');
    tg.toggle('is-idle', st === 'idle' && !a.standby);
    tg.toggle('rv-dim', st === 'idle' && reviewActive() && m.seat !== 'bucho' && !rvWanted.has(aid(m.seat))); // レビュー中は、待機の名札を薄くして会議室の名札を読みやすくする
    if (a.pg) { // 推測で%は作らない。一覧が無い作業は「進行中」だけ(バーなし)
      const pSrc = g?.leader ? g.slow : m; // まとめた札の進み具合は、いちばん遅い人のもの
      const pm = progressModel(pSrc.progress, { own: isOwnView(document.cookie), working: st === 'working', state: pSrc.progressState, workedMin: pSrc.workedMin, estimate: pSrc.etaEstimate, doing: pSrc.doing });
      a.pg.hidden = pm.kind === 'none';
      if (pm.kind !== 'none') {
        a.pgBar.hidden = pm.kind !== 'pct';
        if (pm.kind === 'pct') a.pgBar.style.setProperty('--pct', `${pm.pct}%`);
        a.pgTxt.textContent = breakEta(pm.tagLine);
        a.pgEta.textContent = pm.agentsNote;
        a.pgEta.hidden = !pm.agentsNote;
        a.pgNow.textContent = pm.current ? `いま: ${clip(pm.current, 12)}` : '';
        a.pgNow.hidden = !pm.current;
      }
    }
    const nick = seatNick(m);
    const role = seatRole(m);
    const head = tagHead(g?.leader ? { ...m, count: g.total } : m, nick);
    const mergedTail = g?.leader && head.role ? head.times : ''; // 「名前（担当）×5」
    a.name.textContent = mergedTail ? head.nameOnly : head.name;
    a.role.textContent = st === 'working' ? `${head.role}${mergedTail}` : role; // 担当(役職名)は必ず出す。作業中の札は1行目に「名前（担当）」、待機の札は名前の下の行に担当だけ
    a.tagObj.element.title = st === 'working' ? (g?.leader ? `${head.title}。押すと1人ずつの作業が見られます` : head.title) : ''; // 省略した担当の全文
    a.rest.textContent = tagRestText(m, st);
    const score = m.seat === 'bucho' ? bossCard(current.evals) : staffScore(current.evals, m.seat);
    if (score) { // 評価があるときだけ小さな点数を出す。低いときは色だけでなく印(⚠)も付ける
      a.sc.hidden = false;
      a.sc.className = `sc${score.low ? ' low' : ''}`;
      a.sc.textContent = `${score.low ? '⚠' : '★'}${fmtScore(score.total)}${score.auto ? '(目安)' : ''}`; // 自動の分は、判断の評価と取り違えないよう「(目安)」を付ける
      a.sc.title = `${score.auto ? '自動(目安)の評価' : '最新の評価'} ${fmtScore(score.total)}点${score.low ? '(6点未満)' : ''}`;
    } else a.sc.hidden = true;
    let kind = null;
    let text = '';
    let quietBranch = false;
    let heart = true;
    if (m.seat === 'bucho' && asking()) { kind = 'waiting'; text = askHeader(); }
    else if (m.seat === 'bucho' && reporting && reporting.phase === 'listen') { kind = 'report'; text = 'ご報告します'; }
    else if (m.seat === 'bucho' && hearing && hearing.phase !== 'back') { kind = 'quiet'; text = '承ります'; }
    else if (m.seat === 'bucho' && instructing()) { kind = 'quiet'; text = '指示を出します'; }
    else if (stageLive() && stageSpeaker() === m.seat) { kind = 'meet'; text = clip(stageFrame.turn.text, 44); } // 役員会議・株主総会: 話している1人だけ吹き出し(4秒ずつ。全文は画面の上演カード)
    else if (stageLive() && (m.seat === 'bucho' || rvWanted.has(aid(m.seat)))) { /* 会議中は話していない出席者の吹き出しを出さない */ }
    else if (m.seat === 'bucho' && current.reviewing) { kind = 'review'; text = reviewText(current.reviewing); } // 解除されるまで残す(8秒で消える待機の吹き出しとは別枠)
    else if (m.seat !== 'bucho' && a.rvOn && rvWanted.has(aid(m.seat)) && a.s >= a.len - 0.01) { kind = 'show'; text = a.rvKind === 'seat' ? 'はい' : '見てください'; }
    else if (st === 'working' && isReviewer(m)) { kind = 'review'; text = reviewText(current.reviewing); }
    else if (st === 'working') { if (m.seat === 'bucho') { kind = 'working'; text = m.bubble || '作業中'; } } // 担当は名札(進捗付き)が出るので、頭上の「作業中」吹き出しは出さない
    else if (st === 'done') { if (m.seat === 'bucho' || doneLeft-- > 0) { kind = 'done'; text = 'できました'; heart = m.seat === 'bucho' || heartLeft-- > 0; } }
    else if (st === 'waiting' && m.seat === 'bucho' && current.waiting?.kind === 'idle') { kind = 'quiet'; text = '社長の次の指示待ち'; }
    else if (a.standby) { kind = 'quiet'; text = '指示を待っています'; }
    else if (st === 'waiting' && m.seat === 'bucho' && current.waiting?.text) { kind = 'waiting'; text = clip(current.waiting.text, 44); }
    else if (st === 'waiting') { kind = 'waiting'; text = m.bubble || '確認待ち'; }
    else if (m.seat === 'bucho' && m.bubble) {
      // 待機中の吹き出し(「社長に報告」など)は出しっぱなしにせず、表示から約8秒で消す。内容が変わればまた8秒
      quietBranch = true;
      if (a.quiet?.text !== m.bubble) a.quiet = { text: m.bubble, since: Date.now() };
      if (Date.now() - a.quiet.since < QUIET_MS) { kind = 'quiet'; text = m.bubble; }
    }
    if (!quietBranch) a.quiet = null; // 待機中の吹き出しの時計は、その吹き出しが続いている間だけ持つ
    plan.push({ m, a, kind, text, heart });
  }
  // 同じ内容の吹き出し(レビュー中・確認待ち)が何人もいるときは、先頭の1枚にまとめて「×5」と出す
  mergeSameBubbles(plan.map((p) => ({ seat: p.m.seat, kind: p.kind, text: p.text, p })), ['review', 'waiting']).forEach((x) => { x.p.kind = x.kind; x.p.text = x.text; });
  // 吹き出しも6枚まで。優先は 部長 > 確認待ち > レビュー中 > 動いている、同じなら新しく出たもの。会議・会議室の「見てください」は数えない
  const bNow = Date.now();
  const cand = plan.filter((p) => p.kind && p.kind !== 'meet' && p.kind !== 'show');
  for (const p of cand) { const k = `${p.kind}|${p.text}`; if (p.a.bSeen?.key !== k) p.a.bSeen = { key: k, at: bNow }; }
  const bHidden = capByPriority(cand.map((p) => ({ id: p.m.seat, prio: p.m.seat === 'bucho' ? 9 : p.kind === 'waiting' ? 3 : p.kind === 'review' ? 2 : 1, at: p.a.bSeen.at })), OVERLAY_MAX);
  for (const p of plan) if (bHidden.has(p.m.seat)) { p.kind = null; p.text = ''; }
  paintMore(tagUnits.filter((m) => tagHidden.has(m.seat)).map((m) => m.seat), plan.filter((p) => bHidden.has(p.m.seat)).map((p) => p.m.seat));
  for (const { m, a, kind, text, heart } of plan) {
    if (a.shown.kind === kind && a.shown.text === text && a.shown.rv === !!a.rvOn && a.shown.hr === heart) continue;
    a.shown = { kind, text, rv: !!a.rvOn, hr: heart };
    a.bubbleWrap.replaceChildren();
    if (!kind) continue;
    const b = el('div', `bubble ${kind}`);
    if (a.cfg.bdx) { b.style.translate = `${a.cfg.bdx}px 0`; b.style.setProperty('--tail', `${-a.cfg.bdx}px`); }
    if ((kind === 'review' || kind === 'meet') && m.seat === 'bucho' && a.rvOn) b.style.translate = '0 -44px'; // 会議室では、担当の「見てください」と重ならないよう上へ上げる
    if (kind === 'show' || (kind === 'meet' && m.seat !== 'bucho')) { // 部長の「レビュー中」の吹き出しと重ならないよう、立ち位置ごとに横へずらす
      const sl = rvSlot.get(aid(m.seat));
      const room = a.rvKind === 'room';
      const dx = (room ? [-30, 30, 0, 30] : mobileMq.matches ? [-70, 70, 0] : [-100, 100, 0])[sl] ?? 0;
      b.style.translate = `${dx}px ${sl >= 2 ? (room ? 8 : mobileMq.matches ? -46 : -26) : 0}px`;
      b.style.setProperty('--tail', `${-dx}px`);
    }
    b.style.setProperty('--c', colorOfSeat(m.seat));
    if (kind === 'done' && heart) a.bubbleWrap.append(heartSvg());
    if (kind === 'waiting') b.append(el('span', 'q', '?'));
    if (kind === 'review') b.append(el('span', 'rv-h', '🔍レビュー中'));
    if (kind === 'meet') b.append(el('span', 'rv-h', stageFrame.turn.role));
    const t = el('span', 't', text);
    if (kind === 'waiting') t.style.display = 'inline';
    b.append(t);
    if (kind === 'working') {
      const dots = el('span', 'dots');
      dots.append(el('i'), el('i'), el('i'));
      b.append(dots);
    }
    a.bubbleWrap.append(b);
    // 新しく変わった吹き出しを一番上に重ねる(隣どうしで隠れても最新の動きは見える)
    a.bubbleWrap.style.zIndex = 100 + ++bubbleSeq;
  }
}

const reviewText = (rv) => {
  const t = String(rv?.target ?? '').trim();
  if (t && mobileMq.matches && rvWanted.size) return `${clipHead(t, 5)}を確認中`; // スマホ幅は担当の吹き出しと重ならないよう短くする
  return t ? `${t}を確認中` : '確認中';
};
// 部長以外の担当(動作確認担当など)が確認する側のとき、その担当の頭上にも対象を出す
const isReviewer = (m) => {
  const by = String(current.reviewing?.by ?? '');
  return !!by && m.seat !== 'bucho' && (by === seatNick(m) || by === seatRole(m) || by === m.name);
};
function askHeader() {
  const d = current.decisions.find((x) => x?.status === 'pending');
  const h = String(d?.header || d?.question || '').trim() || 'ご質問があります';
  return h.length > 22 ? clipRedacted(h, 21, { ellipsis: '…' }) : h;
}
// 社長は質問が来ると顔を上げ、頭上に「?」を出す
function renderPresident() {
  const a = avatars.get('president');
  const ask = asking();
  const hear = !ask && hearing != null && hearing.phase === 'listen'; // 部長が目の前に来て、指示を話している間
  const rep = !ask && reporting != null && reporting.phase === 'listen'; // 部長が報告している間(うなずく)
  const mt = !ask && stageFrame?.phase === 'speak' && stageFrame.turn?.who === 'president' ? stageFrame.turn.text : ''; // 株主総会: 社長(株主)の結論
  const key = ask ? 'ask' : mt ? `meet:${mt}` : rep ? `rep:${reporting.text}` : hear ? `hear:${hearing.text}` : '';
  a.asking = ask || hear || rep; // 顔を上げる
  a.nodding = rep;
  if (a.bubbleKey === key) return;
  a.bubbleKey = key;
  a.bubbleWrap.replaceChildren();
  if (!key) return;
  const b = el('div', ask ? 'bubble waiting mark' : 'bubble quiet say');
  b.style.setProperty('--c', colorOfSeat('president'));
  if (ask) b.append(el('span', 'q', '?'));
  else if (mt) b.append(el('span', 't', mt));
  else if (rep) { b.classList.add('report-sum'); b.append(el('span', 't', reporting.text)); }
  else b.append(el('span', 't', `『${hearing.text}』`));
  a.bubbleWrap.append(b);
  a.bubbleWrap.style.zIndex = 100 + ++bubbleSeq;
}

const clip = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return [...s].length > n ? clipRedacted(s, n - 1, { ellipsis: '…' }) : clipRedacted(s, n); };
// ---------- 確認待ちの内容(snapshot.waiting。無い・null の古いサーバーは欄を出さない) ----------
const WAIT_KIND = { permission: '許可待ち', question: '質問', idle: '次の指示待ち', other: '確認待ち' };
function normWaiting(w) {
  if (!w || typeof w !== 'object') return null;
  const text = String(w.text ?? '').trim();
  const kind = WAIT_KIND[w.kind] ? w.kind : 'other';
  if (!text && kind !== 'idle') return null;
  return { kind, text, detail: String(w.detail ?? '').trim(), since: w.since ?? null };
}
const fmtSince = (since) => {
  const t = since == null ? NaN : new Date(since).getTime();
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (s < 60) return `${s}秒`;
  if (s < 3600) return `${Math.floor(s / 60)}分`;
  return `${Math.floor(s / 3600)}時間${Math.floor((s % 3600) / 60)}分`;
};
function renderWaitbar() {
  const box = $('#waitbar');
  const w = current.waiting;
  const pend = (current.decisions ?? []).some((d) => d?.status === 'pending') || !$('#decision').hidden; // ご判断の帯が出ているときは重ねない
  const show = !!w && !pend;
  box.hidden = !show;
  if (!show) return;
  box.dataset.kind = w.kind;
  $('#wb-kind').textContent = WAIT_KIND[w.kind];
  $('#wb-text').textContent = w.kind === 'idle' ? (w.text && w.text !== WAIT_KIND.idle ? w.text : '社長の次の指示をお待ちしています') : w.text;
  const d = $('#wb-detail');
  d.textContent = w.detail ?? '';
  d.hidden = !w.detail;
  tickWaitbar();
}
function tickWaitbar() {
  const w = current.waiting;
  if (!w) return;
  const e = fmtSince(w.since);
  $('#wb-since').textContent = e ? `${e}前から` : '';
}
setInterval(tickWaitbar, 1000);
let dcH = 0;
const dcMode = (d) => (d.source === 'office' ? (['choice', 'open', 'terminal'].includes(d.mode) ? d.mode : 'choice') : 'terminal'); // hook 由来は答えを返せないので terminal 扱い
const dcTermClosed = new Map(); // ターミナルの入力で自動で閉じた確認カード id -> { header, until }(履歴として約30秒見せる)
const dcAnsweredShow = new Map(); // 確定した判断 id -> { label, until }(「回答済み」を少し見せる)
const dcSeenPending = new Set();
let dcBusy = false;
async function dcPost(path, body) {
  if (dcBusy) return;
  dcBusy = true;
  try {
    const r = await fetch(fp(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) $('#dc-note').textContent = r.status === 409 ? 'すでに選択済みか、回答済みです' : `送れませんでした(エラー ${r.status})`;
  } catch { $('#dc-note').textContent = '送れませんでした(通信エラー)'; }
  dcBusy = false;
}
// ---------- 「その他(自由に入力)」(入力文は画面のメモリだけ。console・保存・ログ・innerHTML には出さない) ----------
const OTHER_MAX = 500;
const otherDraft = new Map(); // 判断 id -> 入力中の文字(カードごとに独立)
const otherSent = new Map(); // 送って、サーバーの確定待ち(取り消し猶予中)の判断 id
let otherShownId = null;
const otherConfirming = (d) => d.pickedOther === true || (d.pickedOther === undefined && (d.otherPending === true || otherSent.has(d.id))); // サーバーは猶予中 pickedOther:true(無い古い版は送信済みの記憶で代用)
const otherLen = (v) => Array.from(String(v).trim()).length; // サーバーと同じ: 前後の空白を除いたコードポイント数
function otherCheck() {
  const ta = $('#dc-other-text');
  const t = otherLen(ta.value);
  const over = t > OTHER_MAX;
  $('#dc-other-count').textContent = `${t}/${OTHER_MAX}`;
  $('#dc-other-count').classList.toggle('over', over);
  $('#dc-other-send').disabled = ta.disabled || t === 0 || over || dcBusy;
}
async function otherSend() {
  const id = otherShownId;
  const ta = $('#dc-other-text');
  const text = ta.value.trim();
  if (id == null || !text || otherLen(text) > OTHER_MAX || dcBusy) return;
  dcBusy = true;
  $('#dc-other-send').disabled = true;
  let ok = false;
  try {
    const r = await fetch(fp('/answer'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, other: text }) });
    ok = r.ok;
    if (!ok) $('#dc-note').textContent = r.status === 409 ? 'すでに選択済みか、回答済みです' : `送れませんでした(エラー ${r.status})`;
  } catch { $('#dc-note').textContent = '送れませんでした(通信エラー)'; }
  dcBusy = false;
  if (ok) otherSent.set(id, Date.now());
  renderDecision();
}
$('#dc-other-text').addEventListener('input', () => { if (otherShownId != null) otherDraft.set(otherShownId, $('#dc-other-text').value); otherCheck(); });
$('#dc-other-send').addEventListener('click', otherSend);
function renderOther(d, show, confirming) {
  const box = $('#dc-other');
  const ta = $('#dc-other-text');
  box.hidden = !show;
  if (!show) { otherShownId = null; return; }
  if (otherShownId !== d.id) { otherShownId = d.id; ta.value = otherDraft.get(d.id) ?? ''; } // 別のカードに替わったときだけ値を入れ替える(同じカードの再描画では触らない)
  ta.disabled = confirming;
  otherCheck();
}
function otherCleanup(all) {
  const live = new Set(all.filter((d) => d?.status === 'pending').map((d) => d.id));
  for (const k of [...otherDraft.keys()]) if (!live.has(k)) otherDraft.delete(k);
  for (const k of [...otherSent.keys()]) if (!live.has(k)) otherSent.delete(k);
}
function renderDecision() {
  const box = $('#decision');
  const all = current.decisions ?? [];
  const pend = all.filter((d) => d?.status === 'pending');
  // 確定した(pending だったものが answered になった)判断は、約6秒「回答済み」を見せる
  for (const d of all) {
    if (d.status === 'pending') dcSeenPending.add(d.id);
    else if (dcSeenPending.has(d.id)) {
      dcSeenPending.delete(d.id);
      if (d.source === 'office' && d.closedByTerminal === true) dcTermClosed.set(d.id, { header: d.header ?? '', until: Date.now() + 30000 });
      else if (d.source === 'office' && d.answeredOther === true) dcAnsweredShow.set(d.id, { label: 'その他', until: Date.now() + 6000 });
      else if (d.source === 'office' && Number.isInteger(d.choice)) dcAnsweredShow.set(d.id, { label: d.options?.[d.choice]?.label ?? '', until: Date.now() + 6000 });
      else if (d.source === 'office' && dcMode(d) === 'open') dcAnsweredShow.set(d.id, { open: true, until: Date.now() + 6000 }); // 自由記入は選択肢が無い
    }
  }
  for (const [k, v] of dcAnsweredShow) if (v.until < Date.now()) dcAnsweredShow.delete(k);
  for (const [k, v] of dcTermClosed) if (v.until < Date.now()) dcTermClosed.delete(k);
  const done = [...dcAnsweredShow.values()].pop() ?? ([...dcTermClosed.values()].pop() ? { term: true, header: [...dcTermClosed.values()].pop().header } : undefined);
  const appeared = box.hidden && (pend.length > 0 || !!done);
  box.hidden = pend.length === 0 && !done;
  const note = $('#dc-note');
  otherCleanup(all);
  const confirmBar = $('#dc-confirm');
  const others = $('#dc-others');
  if (!pend.length && done) {
    $('#dc-header').textContent = '';
    $('#dc-question').textContent = done.term ? `ターミナルの入力で閉じました${done.header ? `(${done.header})` : ''}` : done.open ? 'ご回答を受け取りました。部長が確認します' : `回答済み: ${done.label}`;
    $('#dc-more').hidden = true;
    $('#dc-options').replaceChildren();
    confirmBar.hidden = true; others.hidden = true; renderOther(null, false, false);
    note.textContent = done.term ? '' : done.open ? '' : '部長が受け取って、作業を再開します';
    note.hidden = !note.textContent;
  } else if (pend.length) {
    const d = pend[0];
    const mode = dcMode(d);
    $('#dc-header').textContent = d.header ?? '';
    $('#dc-question').textContent = d.question ?? '';
    const more = $('#dc-more');
    more.hidden = false;
    more.textContent = `未回答 ${pend.length} 件`;
    const picked = Number.isInteger(d.choice) ? d.choice : null;
    // 標準の表示では選択肢の中身が届かない(許可リスト)。中身を見ずに選ばないよう、選ぶのは「自分用の表示」でだけ
    const ownView = document.cookie.split(';').some((c) => c.trim() === 'mimamori_view=own');
    const canClick = mode === 'choice' && !mobileMq.matches && ibInfo?.canSend === true && ownView;
    const ul = $('#dc-options');
    ul.className = `dc-options${canClick ? ' click' : ''}`;
    ul.replaceChildren(...(d.options ?? []).map((o, idx) => {
      const li = el('li');
      const btn = el('button', `dc-opt${picked === idx ? ' picked' : ''}`);
      btn.type = 'button';
      btn.disabled = !canClick || picked !== null;
      btn.append(el('span', 'l', o.label ?? ''));
      if (o.description) btn.append(el('span', 'd', o.description));
      if (canClick && picked === null) btn.addEventListener('click', () => dcPost('/answer', { id: d.id, choice: idx }));
      li.append(btn);
      return li;
    }));
    // 「その他」入力欄(選択肢カードをPCでクリックできるときだけ。allowOther が false なら出さない)
    const oc = otherConfirming(d);
    renderOther(d, canClick && d.allowOther !== false && (picked === null || oc), oc);
    // 取り消しバー(選択中だけ。残り秒は confirmAt から出す)
    confirmBar.hidden = picked === null && !oc;
    if (picked !== null || oc) {
      $('#dc-chosen').textContent = oc && picked === null ? 'その他の内容を送りました。' : `「${d.options?.[picked]?.label ?? ''}」を選びました。`;
      const cancel = $('#dc-cancel');
      cancel.onclick = async () => { await dcPost('/answer-cancel', { id: d.id }); otherSent.delete(d.id); renderDecision(); };
      cancel.disabled = !canClick;
      updateCancelLabel(); // tickDecision を呼ぶと、回答済みの表示が残っている間は renderDecision と呼び合って止まらなくなる(NT-06)
    }
    const noSend = mobileMq.matches || ibInfo?.canSend !== true;
    note.textContent = mode === 'open' ? (noSend ? 'PCの画面でお答えください' : '下の「社長の指示」入力欄に書いて送ってください(部長が受け取ります)')
      : mode === 'terminal' ? (d.source === 'office' ? 'ターミナルでお答えください(ターミナルで答えると自動で閉じます)' : 'ターミナルでお答えください')
      : canClick ? (picked === null && !oc ? '選択肢をクリックするか、下の欄に書いてください(5秒以内なら取り消せます)' : '')
      : mobileMq.matches ? 'PCでお答えください(スマホは閲覧のみ)' : !ownView ? '内容は標準の表示では出していません。「⚙ 通知・読み上げの設定」の「👁 自分用の表示」をONにして、確かめてからお答えください' : '判断待ち(PCの画面でお答えください)';
    note.hidden = !note.textContent;
    const rest = pend.slice(1);
    others.hidden = !rest.length;
    others.textContent = rest.length ? `次の確認: ${rest.slice(0, 3).map((x) => clip(x.header || x.question, 16)).join(' / ')}${rest.length > 3 ? ' ほか' : ''}` : '';
  }
  if (appeared && mobileMq.matches && window.scrollY < 30) {
    // スマホは帯が画面の下にあり見落としやすい。まだ下へスクロールしていないときだけ、3Dの下に帯が見える位置まで送る
    requestAnimationFrame(() => {
      const top = box.getBoundingClientRect().top + window.scrollY - $('#stage').offsetHeight - 8;
      if (top > 0 && window.scrollY < 30) window.scrollTo({ top, behavior: REDUCED_MOTION ? 'auto' : 'smooth' });
    });
  }
  // PC では案件ボードを帯の高さだけ下げ、3D の空き領域も取り直す
  const wb = $('#waitbar');
  const h = mobileMq.matches ? 0 : !box.hidden ? box.offsetHeight + 10 : !wb.hidden ? wb.offsetHeight + 10 : 0;
  if (h !== dcH) { dcH = h; document.documentElement.style.setProperty('--dc-h', `${h}px`); layout(); }
}
function tickDecision() {
  updateCancelLabel();
  if (dcAnsweredShow.size || dcTermClosed.size) renderDecision();
}
function updateCancelLabel() {
  const d = (current.decisions ?? []).find((x) => x.status === 'pending' && (Number.isInteger(x.choice) || otherConfirming(x)));
  const until = d ? (d.confirmAt != null ? Number(d.confirmAt) : otherSent.has(d.id) ? otherSent.get(d.id) + 5000 : null) : null;
  if (d && until != null) {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    $('#dc-cancel').textContent = `取り消す(あと${left}秒)`;
  }
}
setInterval(tickDecision, 250);

// 案件カードの担当の席の進み具合(席に無く、カードに % だけあるときは % だけで作る)
function cardProgress(c) {
  const m = current.members.find((x) => (x.nickname === c.owner || seatRole(x) === c.owner || x.name === c.owner) && x.status === 'working' && x.progress);
  if (m) return m.progress;
  return Number.isFinite(c.pct) ? { pct: c.pct } : null;
}
function roleTitleOf(owner, nick) {
  const m = current.members.find((x) => x.nickname === owner || seatRole(x) === owner || x.name === owner);
  const r = m ? String(m.roleFull ?? seatRole(m) ?? '').trim() : '';
  return r && r !== nick ? r : nick;
}
function cardDoing(c) {
  const m = current.members.find((x) => (x.nickname === c.owner || seatRole(x) === c.owner || x.name === c.owner) && x.status === 'working' && x.doing);
  return m?.doing ?? '';
}
function cardWorked(c) {
  const m = current.members.find((x) => (x.nickname === c.owner || seatRole(x) === c.owner || x.name === c.owner) && x.status === 'working' && x.progressState);
  return m?.workedMin ?? null;
}
function cardEstimate(c) {
  const m = current.members.find((x) => (x.nickname === c.owner || seatRole(x) === c.owner || x.name === c.owner) && x.status === 'working' && x.progressState);
  return m?.etaEstimate ?? null;
}
function cardState(c) {
  const m = current.members.find((x) => (x.nickname === c.owner || seatRole(x) === c.owner || x.name === c.owner) && x.status === 'working' && x.progressState);
  return m?.progressState ?? null;
}
function ownerCount(role) {
  const ms = current.members.filter((m) => (m.nickname === role || seatRole(m) === role || m.name === role) && m.status !== 'idle');
  return ms.reduce((mx, m) => Math.max(mx, countOf(m)), 1);
}
// レビュー中の列: レビューを受ける担当の名前だけ(担当を特定できなければ target の名前部分)
const rvName = (rv) => {
  const t = String(rv?.target ?? '');
  const m = current.members.find((x) => x.seat !== 'bucho' && [seatNick(x), seatRole(x), x.name].some((n) => n && t.includes(n)));
  return m ? seatNick(m) : clip(t.replace(/『.*$/, ''), 10) || 'レビュー中';
};
function renderBoard() {
  const cols = { idle: [], working: [], reviewing: [], waiting: [], done: [] };
  // 「タスク振り待ち」は案件ではなく、まだ担当に振られていない社長の指示(受け取り待ち・振り中)。古い順に 1,2,3…
  const queue = (current.instructions ?? []).filter((r) => r.status === 'queued' || r.status === 'assigning');
  for (const c of current.board) {
    const k = c.status === 'reviewing' ? 'reviewing' : c.column;
    (cols[k] ?? cols.working).push(c);
  }
  const rv = current.reviewing;
  const idleNames = new Map(); // 席ごとの nickname(同じ名前は無いので ×N にはならない)
  for (const m of current.members) {
    if (shownStatus(m) !== 'idle' || buchoStandby(m, 'idle')) continue; // 待ち受け中の部長は「待機」に並べない(席にいる)
    idleNames.set(seatNick(m), { n: 1, c: colorOfSeat(m.seat), role: m.roleFull ?? seatRole(m) });
  }
  for (const col of document.querySelectorAll('#board .col')) {
    const key = col.dataset.col;
    const ul = col.querySelector('ul');
    const items = [];
    if (key === 'queue') {
      queue.forEach((r, i) => {
        const li = el('li', 'card q');
        li.dataset.id = `q${r.id ?? i}:${r.status}:${i}`;
        li.style.setProperty('--c', r.status === 'assigning' ? '#e8962e' : '#8a8399');
        li.append(el('span', 't', clipRedacted(String(r.text ?? '').replace(/\s+/g, ' ').trim(), 100) || '(指示)'), el('span', 'o', `${i + 1}番目 ${r.status === 'assigning' ? '受付済み' : '受け取り待ち'}`));
        items.push(li);
      });
      col.querySelector('.count').textContent = queue.length;
    } else if (key === 'idle') {
      for (const [name, { n, c, role }] of idleNames) {
        const li = el('li', 'chip', n > 1 ? `${name} ×${n}` : name);
        if (role && role !== name) li.title = role; // 名前に乗せると役職名
        li.style.setProperty('--c', c);
        items.push(li);
      }
      col.querySelector('.count').textContent = [...idleNames.values()].reduce((s, v) => s + v.n, 0);
    } else {
      const list = key === 'done' ? [...cols.done].reverse() : cols[key];
      for (const [ci, c] of list.entries()) {
        const li = el('li', key === 'reviewing' ? 'card rv' : 'card');
        li.dataset.id = `${c.id}:${Number.isFinite(c.pct) ? c.pct : ''}:${ownerCount(c.owner)}`;
        li.style.setProperty('--c', colorOfName(c.owner));
        // 作業内容(件名・説明)は出さず、担当の名前だけ(同じ席が×2なら「ノリさん ×2」)
        li.classList.add('nm');
        const cl = boardNameText(nickForRole(c.owner), ownerCount(c.owner)); // 上の欄は名前だけ(役職名は右下の通知側)
        li.title = roleTitleOf(c.owner, cl); // 名前に乗せると役職名(ふだんは名前だけ)
        li.append(el('span', 't', cl));
        if (key === 'working') { // 作業の欄: 名前の横に %(または「進行中」)だけ
          const pm = progressModel(cardProgress(c), { own: isOwnView(document.cookie), state: cardState(c), workedMin: cardWorked(c), estimate: cardEstimate(c), doing: cardDoing(c) });
          const txt = breakEta(boardShort(boardProgressText(pm)));
          if (pm.kind === 'pct') {
            const bar = el('i', 'card-pg');
            bar.style.setProperty('--pct', `${pm.pct}%`);
            li.append(el('b', 'card-pct', txt), bar);
          } else li.append(el('b', 'card-pct busy', txt));
          if (pm.current) li.append(el('span', 'card-doing', clip(pm.current, 24))); // 自分用だけ。撮影・スマホ・標準は文を出さない
          li.dataset.id += `:${txt}`;
        }
        if (key === 'reviewing') {
          // 確認している人・いま見ているファイル(契約は snapshot.reviewing。1件だけなので、先頭のカードに付ける)
          const own = ci === 0 && rv ? rv : null;
          li.dataset.id = `${c.id}:rv`;
        } else if (key === 'waiting' && c.waitText) {
          li.dataset.id = `${c.id}:${c.waitText}`;
          li.append(el('span', 'wt', clip(String(c.waitText), 80)));
        } else if (key === 'working' && (c.sentBack || c.returned)) {
          li.append(el('span', 'back', '差し戻し'));
        }
        items.push(li);
      }
      if (key === 'reviewing' && !list.length && rv) {
        // 案件カードが無くても、レビュー中の対象は列に出す
        const li = el('li', 'card rv');
        li.dataset.id = `rv:${rv.target}|${rv.by}|${rv.file}`;
        li.style.setProperty('--c', '#9a7fe0');
        li.classList.add('nm');
        li.append(el('span', 't', rvName(rv)));
        items.push(li);
      }
      col.querySelector('.count').textContent = Math.max(list.length, key === 'reviewing' && rv ? 1 : 0);
    }
    // 変わっていないカードは作り直さない(出現アニメーションを毎回走らせないため)
    const sig = items.map((i) => i.dataset.id ?? i.textContent).join('|');
    if (ul.dataset.sig === sig) continue;
    const before = new Set([...ul.children].map((li) => li.dataset.id).filter(Boolean));
    for (const li of items) if (li.dataset.id && before.has(li.dataset.id)) li.style.animation = 'none';
    ul.dataset.sig = sig;
    ul.replaceChildren(...(items.length ? items : [el('li', 'empty', 'なし')]));
  }
}

const fmtTime = (ts) => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('ja-JP', { hour12: false });
};

function renderFeed(fresh) {
  const rows = current.log.slice(-FEED_MAX).reverse();
  const key = rows.length ? `${rows[0].ts}|${rows[0].who}|${rows[0].text}|${rows[0].n ?? 1}|${current.log.length}` : '';
  if (key === lastFeedKey) return;
  const oldTop = lastFeedKey;
  lastFeedKey = key;
  const list = $('#feed-list');
  let newCount = 0;
  if (!fresh && oldTop != null) {
    const prevLen = Number(oldTop.split('|').pop()) || 0;
    newCount = Math.max(0, current.log.length - prevLen);
  }
  list.replaceChildren(...rows.map((r, i) => {
    const li = el('li', i < newCount ? 'new' : '');
    li.style.setProperty('--c', colorOfName(r.who));
    const lb = labelOf(r.who);
    const who = el('span', 'who');
    who.title = lb;
    who.append(el('span', 'nm', lb)); // 名前だけ縮める(::before の点と時刻・本文は崩さない)
    li.append(el('span', 'time', fmtTime(r.ts)), who, el('span', 'text', r.n > 1 ? `${r.text} ×${r.n}` : r.text));
    return li;
  }));
  if (!rows.length) list.replaceChildren(el('li', 'empty', 'まだ通知はありません。作業が始まると、ここに新しい順で出ます'));
}

function fmtElapsed(startedAt) {
  if (startedAt == null) return '—';
  const start = new Date(startedAt).getTime();
  if (Number.isNaN(start)) return '—';
  const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
  const hh = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return hh ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

function renderCounters() {
  const c = current.counters ?? {};
  $('#st-tools').textContent = c.tools ?? 0;
  $('#st-delegates').textContent = c.delegates ?? 0;
  $('#st-elapsed').textContent = fmtElapsed(c.startedAt);
}

// ---------- 回答掲示板(snapshot.answers。無い古いサーバーは欄ごと隠す) ----------
const ANSWER_NEW_MS = 30000;
const answerSeen = new Map(); // id -> 初めて画面に出た時刻
let anSig = '';
function renderAnswers() {
  const sec = $('#answers');
  const list = current.answers;
  if (!list) { sec.hidden = true; return; }
  sec.hidden = false;
  const canRead = ibInfo?.canSend !== false && !mobileMq.matches;
  const now = Date.now();
  for (const a of list) if (!answerSeen.has(a.id)) answerSeen.set(a.id, now);
  const rows = list.map((a) => ({ a, hot: a.status === 'new' && now - answerSeen.get(a.id) < ANSWER_NEW_MS }));
  const sig = JSON.stringify([rows.map((r) => [r.a, r.hot]), canRead]);
  if (sig === anSig) return;
  anSig = sig;
  const ul = $('#an-list');
  if (!rows.length) { ul.replaceChildren(el('li', 'an-empty', 'まだ回答はありません')); return; }
  ul.replaceChildren(...rows.map(({ a, hot }) => {
    const li = el('li', `an-card${hot ? ' hot' : ''}`);
    const t = Number.isFinite(a.askedAt) ? new Date(a.askedAt) : null;
    const hm = t ? `${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}` : '';
    const head = el('div', 'an-head');
    head.append(el('span', 'an-q', String(a.question ?? '')), el('span', 'an-time', hm));
    const body = el('div', 'an-a', String(a.answer ?? ''));
    const foot = el('div', 'an-foot');
    foot.append(el('span', 'an-by', a.by ? `答えた人: ${a.by}` : ''));
    if (hot) foot.append(el('span', 'an-new', '新着'));
    if (canRead && a.status === 'new') {
      const b = el('button', 'an-read', '既読');
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try { await fetch(fp('/answer-read'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id }) }); } catch { b.disabled = false; }
      });
      foot.append(b);
    }
    li.append(head, body, foot);
    return li;
  }));
}
setInterval(() => { if (current.answers) renderAnswers(); }, 1000);

// サーバーの起動設定(OFFICE_SHOW_TODAY_LEFT)による「今日の残り」の既定。snapshot の真偽値だけを受ける
let serverTodayLeft = false;
// ---------- 利用枠(snapshot.quota。無い・欠けは「取得できません」。数字は推測しない) ----------
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const okWin = (w) => w && Number.isFinite(w.pct) && Number.isFinite(w.resetsAt);
function quotaRow(label, w, kind) {
  const row = el('div', 'q-row');
  const head = el('div', 'q-head');
  head.append(el('span', 'q-l', label));
  if (!okWin(w)) {
    head.append(el('b', 'q-pct', '—'));
    row.append(head, el('p', 'q-sub', '取得できません'));
    return row;
  }
  const pct = Math.max(0, Math.min(100, w.pct));
  const left = 100 - pct;
  head.append(el('b', 'q-pct', `${Math.round(pct)}%使用`));
  const bar = el('div', 'q-bar');
  const fill = el('i');
  fill.style.width = `${pct}%`;
  bar.append(fill);
  row.dataset.lv = left < 10 ? 'red' : left < 20 ? 'orange' : 'ok';
  const at = new Date(w.resetsAt * 1000);
  const hm = `${at.getHours()}時${String(at.getMinutes()).padStart(2, '0')}分`;
  let sub;
  if (kind === 'five') {
    const ms = Math.max(0, at.getTime() - Date.now());
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    sub = ms <= 0 ? '回復の時刻を過ぎました' : `あと${h ? `${h}時間` : ''}${m}分で回復(${hm})`;
  } else {
    sub = `${WD[at.getDay()]}曜${hm}に回復`;
  }
  row.append(head, bar, el('p', 'q-sub', sub));
  const est = estimateWindow({ win: w, kind: kind === 'five' ? 'five' : 'week', nowMs: Date.now(), calib: calib.get(kind === 'five' ? 'five' : 'week', w) });
  if (est.ok) {
    row.append(el('p', 'q-est', est.remainingTokens != null ? `残り 約${fmtMan(est.remainingTokens)}トークン(目安)` : '残りトークン: 計測中(使い進めると出ます)'));
    const pc = est.pace;
    let paceText = 'ペース: 計測中';
    if (pc) {
      const r = new Date(pc.reachAtMs ?? 0);
      const when = kind === 'five' ? `${r.getHours()}時${String(r.getMinutes()).padStart(2, '0')}分` : `${WD[r.getDay()]}曜${r.getHours()}時`;
      paceText = pc.willReach ? `このペースだと${when}に上限に届く見込み` : '戻る日時まで持ちます';
    }
    const pe = el('p', 'q-est', paceText);
    if (pc?.willReach) pe.dataset.warn = '1';
    row.append(pe);
    const tl = todayLeftLine(est, todayLeftEnabled(globalThis.localStorage, serverTodayLeft));
    if (tl) row.append(el('p', 'q-est', tl));
  }
  return row;
}
// 目安の計算に使う、使ったトークンと%の記録(画面を開いてから見えた分。保存して次回に引き継ぐ)
const CALIB_KEY = 'mimamori.quotaCalib.v1';
const calib = (() => { try { return createCalibration(JSON.parse(localStorage.getItem(CALIB_KEY) || 'null')); } catch { return createCalibration(null); } })();
let calibSaved = '';
function feedCalib(q) {
  if (!q || !usage?.tokens) return;
  calib.update('five', q.fiveHour, usage.tokens);
  calib.update('week', q.sevenDay, usage.tokens);
  const dump = JSON.stringify(calib.dump());
  if (dump !== calibSaved) { calibSaved = dump; try { localStorage.setItem(CALIB_KEY, dump); } catch { /* 保存できなくても表示は続ける */ } }
}
let howOpen = false;
const NOTICE_KEY = 'mimamori.quotaNoticeSeen';
function showQuotaNotice() {
  try { if (localStorage.getItem(NOTICE_KEY)) return; } catch { return; }
  if (document.getElementById('quota-notice')) return;
  const n = el('div', 'quota-notice');
  n.id = 'quota-notice';
  n.setAttribute('role', 'status');
  const b = el('button', 'qn-close', '閉じる');
  b.type = 'button';
  b.addEventListener('click', () => { try { localStorage.setItem(NOTICE_KEY, '1'); } catch { /* 同上 */ } n.remove(); });
  n.append(el('span', 'qn-main', '利用枠の目安を足しました'), b);
  document.body.append(n);
}
// 上の帯(ビル全体)と同じ利用枠を出す。フロアの snapshot は、ほかのフロアで枠が更新されても届かず、帯と数字が食い違っていた
let barQuota = null;
window.addEventListener('mimamori:building-quota', (e) => {
  const q = e.detail;
  barQuota = q && (okWin(q.fiveHour) || okWin(q.sevenDay)) ? q : null;
  renderQuota();
});
function renderQuota() {
  const q = barQuota ? { ...barQuota, updatedAt: current.quota?.updatedAt } : current.quota;
  const box = $('#quota');
  const bothMissing = !q || (!okWin(q.fiveHour) && !okWin(q.sevenDay));
  const kids = [el('div', 'q-title', '利用枠')];
  if (bothMissing) {
    kids.push(el('p', 'q-none', '取得できません(プランやバージョンにより出ない場合があります)'));
  } else {
    feedCalib(q);
    kids.push(quotaRow('5時間枠', q.fiveHour, 'five'), quotaRow('週間枠', q.sevenDay, 'week'));
    kids.push(el('p', 'q-note', '目安です。モデルによって枠の減り方が違うため、ぶれます。複数の階や画面の外の作業は数えないため、少なめに出ます。'));
    const how = el('details', 'q-how');
    how.open = howOpen;
    how.addEventListener('toggle', () => { howOpen = how.open; });
    how.append(el('summary', '', '計算のしかた'), el('p', '', '残りトークン: 画面を開いてから使った分を、入力1・出力5・書き込み1.25・読み込み0.1の重みで足し、進んだ%で割って、残り%を掛けます。前に読んだ内容の使い回し(読み込み)は枠をほとんど減らさないので、ほぼ数えません。'), el('p', '', 'ペース: 枠の開始から今までの使用%が同じ速さで続くと見て、上限に届く日時を出します。今日の残り: 戻る日時から1日ずつ数え、毎日同じ量(週の7分の1)ずつ使う場合の目安です。'), el('p', '', '詳しくは docs/quota-estimate.md。'));
    kids.push(how);
    showQuotaNotice();
    const age = Number.isFinite(q.updatedAt) ? Math.floor((Date.now() - q.updatedAt) / 60000) : 0;
    if (age >= 10) kids.push(el('p', 'q-old', `${age}分前の値`));
  }
  box.replaceChildren(...kids);
}
setInterval(() => { if (current.quota || barQuota) renderQuota(); }, 1000);


function renderUsage() {
  const u = usage;
  const total = u?.tokens?.total;
  $('#st-tokens').textContent = typeof total === 'number' ? fmtK(total) : '—';
  if (current.quota || barQuota) renderQuota();
  let cost = '—';
  if (typeof u?.usd === 'number') {
    cost = `$${u.usd.toFixed(2)}`;
    if (typeof u.jpy === 'number') cost += `(約¥${Math.round(u.jpy).toLocaleString('ja-JP')})`;
  }
  $('#st-cost').textContent = cost;
  // 撮影モード・スマホには金額を送らない(サーバーが null にする)。欄ごと隠す
  const hasCost = typeof u?.usd === 'number';
  $('#st-cost').closest('.cost-row').hidden = !hasCost;
  $('#st-rate').hidden = !hasCost;
  $('#st-rate').textContent = typeof u?.usdJpy === 'number' ? `1ドル=${u.usdJpy}円(仮)` : '為替は仮のレート';
  $('#st-unpriced').hidden = !(u?.unpricedModels?.length > 0);
  const bySeat = u?.bySeat ?? {};
  for (const [seat, a] of avatars) {
    const n = Object.entries(bySeat).reduce((t, [k, v]) => (aid(k) === seat ? t + v : t), 0);
    a.tok.textContent = n > 0 ? fmtK(n) : '';
  }
}

// ---------- 接続(切れたら3秒ごとに再接続し、snapshot で描き直す) ----------
let es = null;
let retryTimer = null;
function setConn(ok) {
  const c = $('#conn');
  c.className = `conn ${ok ? 'on' : 'off'}`;
  c.textContent = ok ? '接続中' : '再接続しています…';
}
function connect() {
  es = S.eventSource(key ? `/events?floor=${encodeURIComponent(key)}` : '/events');
  es.addEventListener('snapshot', (e) => { setConn(true); const sn = JSON.parse(e.data); if (typeof sn?.title === 'string') setFloorTitle(sn.title); if (Number.isFinite(sn?.delegation?.seq)) lastDelegSeq = Math.max(lastDelegSeq, sn.delegation.seq); applySnapshot(sn, true); window.dispatchEvent(new CustomEvent('mimamori:snapshot', { detail: sn })); }); // attention.js が接続を増やさず使う
  es.addEventListener('office', (e) => {
    const d = JSON.parse(e.data);
    if (d.snapshot) window.dispatchEvent(new CustomEvent('mimamori:snapshot', { detail: d.snapshot }));
    const kind = d.event?.kind;
    if (kind === 'prompt') {
      meeting = null;
      if (d.event?.agentId) meeting = newMeeting();
      else {
        reporting = null; // 次の指示が来たら報告を打ち切って、聞きに行く動きへ
        // 会議より先に、部長が社長室へ指示を聞きに行く(質問が出ているときは applySnapshot が打ち切る)
        const txt = d.snapshot?.instruction?.text ?? d.event?.body ?? d.event?.title ?? '';
        hearing = { phase: 'walk', until: 0, text: clipHead(txt), delegated: false, startedAt: Date.now() };
      }
    } else if (kind === 'stop') {
      meeting = null; hearing = null;
      if (!d.event?.agentId) reporting = { phase: 'walk', until: 0, text: reportSummary(d.snapshot, d.event), startedAt: Date.now() };
    }
    else if (kind === 'delegate') { if (meeting) meeting.delegated = true; if (hearing) hearing.delegated = true; }
    // 指示を受けに来る担当は、席の status/count に頼らず「委任イベントの対象の種類」で決める(hook は async で、SubagentStart が先に着くことがあるため)。
    // delegate: targetType の席。subagent_start が先に来た場合: その担当の席(agentType)。どちらも直近に歩いた席は二重に歩かせない
    const evType = kind === 'delegate' && !d.event?.agentId ? d.event?.targetType : kind === 'subagent_start' ? d.event?.agentType : null;
    const newcomers = [];
    // サーバーの委任番号(delegation.seq)が前回より大きければ新しい委任。hook の到着順に依存しない(主の判定)
    const dg = d.event?.delegation ?? d.snapshot?.delegation ?? null;
    let seqHandled = false;
    if (dg && Number.isFinite(dg.seq)) {
      seqHandled = true;
      if (dg.seq > lastDelegSeq) {
        lastDelegSeq = dg.seq;
        const m = dg.seat ? (d.snapshot?.members ?? []).find((x) => x.seat === dg.seat) : null;
        if (m && m.seat !== 'bucho') newcomers.push(aid(m.seat));
      }
    }
    if (!seqHandled && evType) {
      const ms = (d.snapshot?.members ?? []).filter((m) => m.seat !== 'bucho' && (m.seat === evType || m.type === evType));
      const m = ms.find((x) => x.status === 'working') ?? ms[0];
      if (m) newcomers.push(aid(m.seat));
    }
    if (!seqHandled && kind === 'delegate' && !d.event?.agentId && !newcomers.length) { // 種類から席が分からない古い形: 作業を始めた席・件数が増えた席
      for (const m of d.snapshot?.members ?? []) {
        const o = current.members.find((x) => x.seat === m.seat);
        if (m.seat !== 'bucho' && m.status === 'working' && (o?.status !== 'working' || countOf(m) > countOf(o))) newcomers.push(aid(m.seat));
      }
    }
    applySnapshot(d.snapshot, false);
    const nowMs = Date.now();
    for (const id of newcomers) {
      if (NO_ASSIGN_WALK || asHold.has(id) || !avatars.get(id)?.chain) continue;
      if (!seqHandled && kind === 'subagent_start' && nowMs - (lastAssignAt.get(id) ?? 0) < 15000) continue; // 直前の委任で歩いた席
      if (!seqHandled && kind === 'delegate' && nowMs - (lastAssignAt.get(id) ?? 0) < 4000) continue; // subagent_start が先に着いて歩いた直後
      lastAssignAt.set(id, nowMs);
      asHold.set(id, { startedAt: nowMs, arrivedAt: null });
    }
    if (newcomers.length) updateReview(false);
    // 呼ばれた(働き始めた)担当から順に、会議を抜けて自席へ戻る
    if (meeting) for (const m of current.members) if (m.status !== 'idle' && m.seat !== 'bucho') meeting.released.add(aid(m.seat));
  });
  es.addEventListener('usage', (e) => { usage = JSON.parse(e.data); renderUsage(); });
  es.onerror = () => {
    es.close();
    if (S.disposed) return;
    setConn(false);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, 3000);
  };
}
connect();

function reportSummary(snap, ev) {
  const b = (snap?.members ?? []).find((m) => m.seat === 'bucho');
  let t = String(b?.bubble || ev?.text || '').replace(/。?\s*社長に報告します$/, '').replace(/\s+/g, ' ').trim();
  t = [...t].length > 36 ? clipRedacted(t, 35, { ellipsis: '…' }) : t;
  const done = (snap?.board ?? []).filter((c) => c.column === 'done' || c.status === 'done').length;
  return `${t || '作業が終わりました'}${done ? `(完了 ${done} 件)` : ''}`;
}
// 役員会議・株主総会の場面が変わったら、会議室への集まりと吹き出しを作り直す
window.addEventListener('mimamori:meeting-frame', (e) => {
  stageFrame = e.detail && typeof e.detail === 'object' ? e.detail : null;
  updateReview(false);
  renderAvatars();
  renderPresident();
  renderBoard();
});
let wasInstructing = false;
setInterval(() => {
  renderCounters();
  // 「できました」を4秒出したあと着席表示へ戻す
  const expired = current.members.some((m) => m.status === 'done' && (avatars.get(aid(m.seat))?.status === 'done') && shownStatus(m) !== 'done');
  const instr = instructing();
  if (expired || instr !== wasInstructing) { wasInstructing = instr; renderAvatars(); renderBoard(); }
  else renderAvatars(); // 部長の待機中の吹き出しを時間で消すため(内容が同じなら何も作り直さない)
  arrivalTick(); // 退勤は時間で決まるので、イベントが来なくても見直す
}, 500);

// ---------- アニメーション ----------
// 会議に出ている間は立ち、呼ばれたり会議が終わったら自席へ戻る
const atMeeting = (id) => meeting != null && meetingOn() && id !== 'bucho' && id !== 'president' && !meeting.released.has(id);
function tickAssign() {
  if (!asHold.size) return;
  const now = Date.now();
  let changed = false;
  for (const [id, h] of asHold) {
    const a = avatars.get(id);
    if (reviewActive()) { h.startedAt = now; continue; } // 部長が会議室にいる間は待つ(時間切れにしない)
    if (a.rvOn && a.s >= a.len - 0.01 && h.arrivedAt == null) { h.arrivedAt = now; changed = true; }
    if ((h.arrivedAt != null && now - h.arrivedAt > ASSIGN_MS) || now - h.startedAt > ASSIGN_MAX_MS) { asHold.delete(id); changed = true; }
  }
  if (changed) { updateReview(false); renderAvatars(); }
}
function tickHearing() {
  if (!hearing) return;
  const b = avatars.get('bucho');
  const now = Date.now();
  if (now - hearing.startedAt > HEAR_MAX_MS) { hearing = null; renderAvatars(); renderPresident(); return; }
  if (hearing.phase === 'walk' && b.s >= b.len - 0.01) {
    Object.assign(hearing, { phase: 'listen', until: now + HEAR_MS });
    renderAvatars(); renderPresident();
  } else if (hearing.phase === 'listen' && now >= hearing.until) {
    hearing.phase = 'back';
    renderAvatars(); renderPresident();
  } else if (hearing.phase === 'back' && b.s <= 0.01) {
    // 席へ戻ったので、そこから会議を始める(聞いている間にもう担当へ依頼が出ていたら、集まる必要は無い)
    const skip = hearing.delegated;
    hearing = null;
    if (!skip) meeting = newMeeting();
    renderAvatars(); renderPresident();
  }
}
function tickReporting() {
  if (!reporting) return;
  const b = avatars.get('bucho');
  const now = Date.now();
  if (now - reporting.startedAt > REPORT_MAX_MS) { reporting = null; renderAvatars(); renderPresident(); return; }
  if (reporting.phase === 'walk' && b.s >= b.len - 0.01) {
    Object.assign(reporting, { phase: 'listen', until: now + REPORT_MS });
    renderAvatars(); renderPresident();
  } else if (reporting.phase === 'listen' && now >= reporting.until) {
    reporting.phase = 'back';
    renderAvatars(); renderPresident();
  } else if (reporting.phase === 'back' && b.s <= 0.01) {
    reporting = null;
    renderAvatars(); renderPresident();
  }
}
// スマホは3D領域が小さいので、名札が画面の左右からはみ出さないよう、はみ出した分だけ横へ戻す
function clampTags() {
  if (!mobileMq.matches) return;
  const sr = stage.getBoundingClientRect();
  for (const [, a] of avatars) {
    const e = a.tagObj.element;
    const r = e.getBoundingClientRect();
    if (!r.width) continue;
    const cur = parseFloat(e.style.marginLeft) || 0;
    let dx = 0;
    if (r.left < sr.left + 2) dx = sr.left + 2 - r.left;
    else if (r.right > sr.right - 2) dx = sr.right - 2 - r.right;
    if (dx) e.style.marginLeft = `${cur + dx}px`;
  }
}
// 頭の上の名札が、ほかの人の吹き出しや上の帯に重なるかを 0.3 秒に1回だけ予測して、重なる人は床に置く(a.tagBlock)。
// 予測は頭の上の位置を画面へ投影して出すので、床にいる間も同じ式で判定でき、ちらつかない(戻すのは余白 12px ぶん空いてから)
const _tv = new THREE.Vector3();
let tagChkAt = -1e9;
const chkGate = createTagGate();
const CHK_WALLS = ['building-bar', 'board', 'decision', 'waitbar', 'leftcol', 'feed', 'inbox', 'approval'];
const LAY_WALLS = ['building-bar', 'board', 'leftcol', 'feed', 'inbox', 'decision', 'waitbar', 'approval', 'm-zoom', 'shoot-mark'];
// 札・吹き出し・欄・窓・カメラが前回と同じなら、全アバター・全欄の getBoundingClientRect を取り直さない(結果が同じため)
const tagSig = (ids, extra = []) => tagSignature({ stage, walls: [...ids.map((i) => document.getElementById(i)), ...extra], avatars, camera, win: window });
function checkTagOverhead(nowMs) {
  if (nowMs - tagChkAt < 300) return;
  tagChkAt = nowMs;
  if (!chkGate.changed(tagSig(CHK_WALLS), nowMs)) return;
  const sr = stage.getBoundingClientRect();
  if (!sr.width) return;
  const walls = []; // 画面の上に重なる帯・欄(名札が隠れる場所)
  for (const id of CHK_WALLS) {
    const w = document.getElementById(id);
    if (!w) continue;
    const r = w.getBoundingClientRect();
    if (r.width && r.height) walls.push(r);
  }
  const bubbles = [];
  for (const [, o] of avatars) {
    const b = o.bubbleWrap.firstElementChild;
    if (!b || o.bubbleWrap.style.display === 'none') continue;
    const r = b.getBoundingClientRect();
    if (r.width) bubbles.push({ o, r });
  }
  const mt = mobileMq.matches ? -20 : -28; // style.css の .tag.is-working.overhead の margin-top
  for (const [, a] of avatars) {
    if (!a.tagWant) { a.tagBlock = false; continue; }
    const e = a.tagObj.element;
    const w = e.offsetWidth;
    const h = e.offsetHeight;
    if (!w) continue;
    a.root.localToWorld(_tv.set(0, TAG_UP_Y + a.stand, 0));
    _tv.project(camera);
    const cx = sr.left + (_tv.x * 0.5 + 0.5) * sr.width;
    const cy = sr.top + (-_tv.y * 0.5 + 0.5) * sr.height + mt;
    const pad = a.tagBlock ? 12 : 0;
    const L = cx - w / 2 - pad, R = cx + w / 2 + pad, T = cy - h / 2 - pad, B = cy + h / 2 + pad;
    let hit = T < sr.top;
    for (const r of walls) if (!hit && L < r.right && R > r.left && T < r.bottom && B > r.top) hit = true;
    for (const { o, r } of bubbles) {
      if (o === a || hit) continue;
      if (L < r.right && R > r.left && T < r.bottom && B > r.top) hit = true;
    }
    a.tagBlock = hit;
  }
}
// 名札どうしが重ならないよう、0.3秒に1回、画面に投影された四角で並べ直す(重なる札を上下左右へずらし、元の席と細い線でつなぐ)。
// 札の元の位置は「いまの四角 − いまのずらし量」で出すので、ずらしても元の位置は動かない。作業中の札を先に置き、ほかの札がよける。
let tagLinks = null;
let tagLayAt = -1e9;
const layGate = createTagGate();
function layoutTags(nowMs) {
  if (nowMs - tagLayAt < 300) return;
  tagLayAt = nowMs;
  if (!layGate.changed(tagSig(LAY_WALLS, [arrHud]), nowMs)) return;
  const sr = stage.getBoundingClientRect();
  if (!sr.width) return;
  { // 作業中が多い(11人〜)ときは、札の「いま: …」の行を省いて低くする(札の幅は縮めない)。人数で決めるので、位置の結果でゆれない
    let working = 0;
    for (const [, a] of avatars) { const e = a.tagObj.element; if (e.offsetWidth && e.style.display !== 'none' && e.classList.contains('is-working')) working++; }
    stage.classList.toggle('tags-dense', working >= 11);
    // 札1枚あたりの画面の広さが足りない(1280×720 で十数人など)ときは、札を2行(名前+状態1行)に低くして並べる余地を作る。人数と画面の大きさだけで決める(位置の結果でゆれない)
    stage.classList.toggle('tags-tight', working >= 11 && (sr.width * sr.height) / working < 60000);
  }
  const items = [];
  for (const [id, a] of avatars) {
    const e = a.tagObj.element;
    if (!e.offsetWidth || e.style.display === 'none') { if (e.style.translate) e.style.translate = ''; a.tagD = null; continue; }
    const r = e.getBoundingClientRect();
    const d = a.tagD ?? { dx: 0, dy: 0 };
    items.push({ id, a, e, x: r.left - sr.left - d.dx, y: r.top - sr.top - d.dy, w: r.width, h: r.height, prio: a.tagObj.element.classList.contains('is-working') ? 2 : 0 });
  }
  for (const wid of LAY_WALLS) { // 動かさない欄(札が隠れる所)。札はそこを避ける
    const w = document.getElementById(wid);
    const r = w?.getBoundingClientRect();
    if (r && r.width && r.height) items.push({ id: `#${wid}`, x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height, fixed: true });
  }
  { // 「今働いている人 N/M人」の表示も動かさない障害物にする(1280幅で札が隠れた)
    const r = arrHud.getBoundingClientRect();
    if (r.width && r.height) items.push({ id: '#arr-row', x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height, fixed: true });
  }
  for (const [id, o] of avatars) { // 頭の上の吹き出しも動かさない障害物にする(札が吹き出しに隠れない)
    const b = o.bubbleWrap.firstElementChild;
    if (!b || o.bubbleWrap.style.display === 'none') continue;
    const r = b.getBoundingClientRect();
    if (r.width && r.height) items.push({ id: `bubble:${id}`, x: r.left - sr.left, y: r.top - sr.top, w: r.width, h: r.height, fixed: true });
  }
  const prevD = new Map(items.filter((it) => !it.fixed).map((it) => [it.id, it.a.tagD]));
  const m = resolveTagLayout(items, { bounds: { x: 0, y: 0, w: sr.width, h: sr.height }, gap: 3, prev: prevD });
  if (!tagLinks) {
    tagLinks = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    tagLinks.setAttribute('class', 'tag-links');
    stage.appendChild(tagLinks);
  }
  const lines = [];
  for (const it of items) {
    if (it.fixed) continue;
    const v = m.get(it.id) ?? { dx: 0, dy: 0 };
    const moved = Math.abs(v.dx) > 0.5 || Math.abs(v.dy) > 0.5;
    it.a.tagD = moved ? { dx: v.dx, dy: v.dy } : null;
    it.e.style.translate = moved ? `${v.dx}px ${v.dy}px` : '';
    if (moved) {
      const ln = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      ln.setAttribute('x1', it.x + it.w / 2); ln.setAttribute('y1', it.y + it.h / 2);
      ln.setAttribute('x2', it.x + v.dx + it.w / 2); ln.setAttribute('y2', it.y + v.dy + it.h / 2);
      ln.style.stroke = it.a.cfg.color;
      lines.push(ln);
    }
  }
  tagLinks.replaceChildren(...lines);
}
let lastNow = 0;
const TAG_UP_Y = 2.3; // 頭のてっぺん(約2.24)の少し上。立ち上がりぶん(a.stand)は別に足す
let rafId = 0;
function animate(now = 0) {
  rafId = 0;
  // タブが裏にある・スマホ(lite)・フロアを出たあとは描かない(再開は visibilitychange)
  if (S.disposed || lite || document.hidden) return;
  const t = now / 1000;
  const dt = Math.min(0.25, t - lastNow);
  lastNow = t;
  for (const [id, a] of avatars) {
    let walking = false;
    if (a.staff) stepPresence(a);
    if (a.chain && id === 'bucho') {
      // レビュー中は部長も会議室へ歩く。質問・報告・指示を聞く動きが来たら、席へ戻ってから社長室へ向かう
      if (!a.mtC) a.mtC = { chain: a.chain, cum: a.cum, len: a.len, focus: a.focus, tagOut: a.tagOut };
      const busy = asking() || (hearing != null && hearing.phase !== 'back') || (reporting != null && reporting.phase !== 'back');
      const wantRoom = reviewActive() && !busy;
      if (!a.rvOn && wantRoom && a.s <= 0.01) {
        useChain(a, a.rvC ??= buchoRoomChain()); a.tagOut = TAG_OUT; a.rvOn = true;
        if (roomFresh) { a.s = a.len; roomFresh = false; }
      } else if (a.rvOn && !wantRoom && a.s <= 0.01) {
        useChain(a, a.mtC); a.tagOut = a.mtC.tagOut; a.rvOn = false;
      }
    }
    if (a.chain && id !== 'bucho' && id !== 'president') {
      // レビューで部長の席へ歩く担当は、会議用とは別の折れ線を使う(切り替えは席にいるときだけ)
      if (!a.mtC) a.mtC = { chain: a.chain, cum: a.cum, len: a.len, focus: a.focus, tagOut: a.tagOut };
      const wantRv = visiting(id);
      if (!a.rvOn && wantRv && a.s <= 0.01 && !atMeeting(id) && a.rvC) {
        useChain(a, a.rvC); a.tagOut = a.rvKind === 'room' ? 0.3 : TAG_OUT; a.rvOn = true;
        if (a.rvStartFresh) { a.s = a.len; a.rvStartFresh = false; }
      } else if (a.rvOn && !wantRv && a.s <= 0.01) {
        useChain(a, a.mtC); a.tagOut = a.mtC.tagOut; a.rvOn = false; rvSlot.delete(id);
      }
    }
    if (a.chain) {
      const buchoBusy = asking() || (hearing != null && hearing.phase !== 'back') || (reporting != null && reporting.phase !== 'back');
      a.sTarget = (id === 'bucho' ? (a.rvOn ? reviewActive() && !buchoBusy : buchoBusy) : a.rvOn ? visiting(id) : atMeeting(id)) ? a.len : 0;
      const diff = a.sTarget - a.s;
      walking = !REDUCED_MOTION && Math.abs(diff) > 0.01;
      a.s = REDUCED_MOTION ? a.sTarget : a.s + Math.sign(diff) * Math.min(Math.abs(diff), WALK_SPEED * dt);
      let k = 1;
      while (k < a.cum.length - 1 && a.cum[k] < a.s) k++;
      const p0 = a.chain[k - 1];
      const p1 = a.chain[k];
      const f = THREE.MathUtils.clamp((a.s - a.cum[k - 1]) / Math.max(1e-6, a.cum[k] - a.cum[k - 1]), 0, 1);
      let x = p0.x + (p1.x - p0.x) * f;
      let z = p0.z + (p1.z - p0.z) * f;
      a.body.position.x = x - a.cfg.x;
      a.body.position.z = z - a.cfg.z;
      // 名札は席の前の床から、歩き出したらキャラの足元へ移ってついていく
      const seatZ = a.cfg.tagZ ?? (a.cfg.table ? 2.95 : 1.85);
      const m = Math.min(1, a.s / 1.5);
      // 会議では全員がテーブルを囲むので、名札はテーブルの外側へずらして重ならないようにする
      const ox = x - a.focus.x;
      const oz = z - a.focus.z;
      const od = Math.max(1e-6, Math.hypot(ox, oz));
      const out = a.tagOut ?? TAG_OUT;
      const tx = x + (ox / od) * out;
      const tz = z + (oz / od) * out;
      a.tagObj.element.classList.toggle('away', m > 0.05); // 歩いている間は役割・トークンを隠して幅を詰める
      a.tagObj.element.style.zIndex = m > 0 ? 60 : a.status === 'working' ? 55 : 50; // 動いている名札は、座っている人の名札の上に出す
      a.tagObj.position.set((tx - a.cfg.x) * m + (a.cfg.tagX ?? 0) * (1 - m), 0.1, seatZ * (1 - m) + (tz - a.cfg.z) * m);
      let face = 0; // 席では正面、会議の立ち位置ではテーブルの中心を向く
      if (walking) face = Math.atan2((p1.x - p0.x) * Math.sign(diff), (p1.z - p0.z) * Math.sign(diff));
      else if (a.s > 0.01) face = Math.atan2(a.focus.x - x, a.focus.z - z);
      let dr = face - a.facing;
      dr = Math.atan2(Math.sin(dr), Math.cos(dr));
      a.facing += REDUCED_MOTION ? dr : dr * 0.2;
      a.body.rotation.y = a.facing;
    }
    const away = a.chain && a.s > 0.01;
    const st = a.status ?? 'idle';
    // 作業中の名札は本人の頭の上に出す(机の前の床だと、前の席の人が作業しているように見えるため)。
    // 頭の上に吹き出しが出る人(部長・レビュー役など)と、歩いている間は、今までどおり床に置く
    a.tagWant = st === 'working' && id !== 'bucho' && id !== 'president' && !away && !a.shown.kind && !a.tagMerged && !a.tagCapped;
    const up = a.tagWant && !a.tagBlock; // 他人の吹き出し・上の帯と重なる人(a.tagBlock)も床に置く
    if (up !== !!a.tagUp) {
      a.tagUp = up;
      a.tagObj.element.classList.toggle('overhead', up);
      if (!up) a.tagObj.position.set(a.cfg.tagX ?? 0, 0.1, a.cfg.tagZ ?? (a.cfg.table ? 2.95 : 1.85));
    }
    if (up) a.tagObj.position.set(0, TAG_UP_Y * (a.cfg.scale ?? 1) + a.stand, 0); // 小さい人形(採点部)は頭の高さも低い
    const want = st === 'working' || st === 'done' || away ? 0.32 : 0;
    a.stand += (want - a.stand) * 0.08;
    let y = a.stand;
    let tilt = 0;
    let look = 0;
    let leanT = 0;
    let shoulder = 0;
    if (walking) {
      y += Math.abs(Math.sin(t * 11 + a.phase)) * 0.1;
      a.arms[0].rotation.x = 0.2 + Math.sin(t * 11 + a.phase) * 0.5;
      a.arms[1].rotation.x = 0.2 - Math.sin(t * 11 + a.phase) * 0.5;
      a.head.rotation.x = 0;
    } else if (away && st !== 'done' && st !== 'waiting') {
      a.arms[0].rotation.x = a.arms[1].rotation.x = 0.2;
      a.head.rotation.x = 0;
    } else if (st === 'working') {
      // 作業中: 体を前に傾け、両手を交互に素早く打つ。ときどき勢いが強まる(打鍵のまとまり)。頭と肩は小さく揺れる
      leanT = 0.08;
      if (REDUCED_MOTION) {
        a.arms[0].rotation.x = a.arms[1].rotation.x = 0.55;
        a.head.rotation.x = 0.2;
      } else {
        const burst = 0.8 + Math.sin(t * 2.3 + a.phase) * 0.2;
        const tp = t * 30 + a.phase;
        y += Math.abs(Math.sin(t * 9 + a.phase)) * 0.03;
        a.arms[0].rotation.x = 0.55 + Math.sin(tp) * 0.3 * burst;
        a.arms[1].rotation.x = 0.55 - Math.sin(tp) * 0.3 * burst;
        a.head.rotation.x = 0.2 + Math.sin(t * 9 + a.phase) * 0.05;
        tilt = Math.sin(t * 7.3 + a.phase) * 0.05;
        shoulder = Math.sin(t * 6 + a.phase) * 0.03;
        look = Math.sin(t * 3.1 + a.phase) * 0.06;
      }
    } else if (st === 'done') {
      y += Math.abs(Math.sin(t * 5 + a.phase)) * 0.18;
      a.arms[0].rotation.x = a.arms[1].rotation.x = -2.4;
      a.head.rotation.x = -0.1;
    } else if (st === 'waiting') {
      tilt = Math.sin(t * 2 + a.phase) * 0.18;
      a.arms[0].rotation.x = a.arms[1].rotation.x = 0.2;
      a.head.rotation.x = 0;
    } else if (a.staff && !away && !REDUCED_MOTION) {
      // 待機: 席で体を軽く揺らし、ゆっくり周りを見回す。人ごとにずらした周期で、ときどき伸びをする
      y += Math.sin(t * 1.8 + a.phase) * 0.025;
      look = Math.sin(t * 0.45 + a.phase * 2) * 0.6; // ゆっくり周りを見る(作業中の小刻みな揺れと対照的に、大きくゆっくり)
      tilt = Math.sin(t * 0.9 + a.phase) * 0.07;
      const cyc = (t + a.phase * 7) % 8;
      const up = cyc < 2.4 ? Math.sin((Math.PI * cyc) / 2.4) : 0;
      a.arms[0].rotation.x = a.arms[1].rotation.x = 0.2 - up * 2.5;
      a.head.rotation.x = -up * 0.3;
      leanT = -up * 0.07;
      shoulder = Math.sin(t * 1.3 + a.phase) * 0.02;
    } else {
      y += Math.sin(t * 1.8 + a.phase) * 0.012;
      a.arms[0].rotation.x = a.arms[1].rotation.x = 0.35;
      a.head.rotation.x = 0;
    }
    if (id === 'president' && a.asking) a.head.rotation.x = a.nodding && !REDUCED_MOTION ? -0.12 + Math.sin(t * 6) * 0.2 : -0.3; // 顔を上げて部長を見る。報告のときはうなずく
    a.body.position.y = y;
    a.lean += (leanT - a.lean) * 0.1;
    a.body.rotation.x = a.lean;
    a.body.rotation.z = shoulder;
    if (a.ring) { a.ring.visible = st === 'working'; a.ring.position.y = 0.06 - y; a.ring.scale.setScalar(1 + Math.sin(t * 4 + a.phase) * 0.06); }
    a.head.rotation.z = tilt;
    a.head.rotation.y = look;
    const busy = st === 'working' && !away;
    const glow = busy ? (REDUCED_MOTION ? 0.9 : 0.95 + Math.sin(t * 7 + a.phase) * 0.25) : 0;
    a.laptopBack.material.emissive.set(a.cfg.color);
    a.laptopBack.material.emissiveIntensity = glow;
    const scr = a.laptopBack.userData.screen;
    if (scr) {
      if (scr.visible !== busy) scr.visible = busy;
      if (busy && !REDUCED_MOTION) scr.material.map.offset.y = (t * 0.9 + a.phase) % 1; // 文字が流れる
    }
    if (busy && fxFull() && t >= a.kataAt) { // 1人あたり4〜7秒に1回まで・画面全体で0.7秒に1回まで・同時3個まで
      a.kataAt = t + 4 + Math.random() * 3;
      if (t >= kataNext) { kataNext = t + 0.7; spawnKata(a, t); }
    }
  }
  for (const k of kataPool) if (k.until && t > k.until) { k.until = 0; k.o.visible = false; }
  tickHearing();
  tickReporting();
  tickAssign();
  // 会議の長さは「全員が集まってから」数える(歩く時間で会議が削られないように)
  if (meeting && !meeting.gathered && meetingOn()) {
    const guests = [...avatars].filter(([id, a]) => a.chain && atMeeting(id));
    if (guests.every(([, a]) => a.s >= a.len - 0.01)) { meeting.gathered = true; meeting.until = Date.now() + MEETING_MS; }
  }
  hand.rotation.z = -t * 0.5;
  if (camFx) { // 出社ラッシュ: 少し引いた画角から1.2秒で元へ寄せ戻す
    const p = (performance.now() - camFx.t0) / 1200;
    camera.zoom = camFx.z1 * (p >= 1 ? 1 : 0.9 + 0.1 * (1 - (1 - p) ** 3));
    if (p >= 1) camFx = null;
    camera.updateProjectionMatrix();
  }
  controls.update();
  renderer.render(scene, camera);
  labels.render(scene, camera);
  clampTags();
  checkTagOverhead(now);
  layoutTags(now);
  rafId = requestAnimationFrame(animate);
}
const kick = () => { if (!rafId && !S.disposed && !lite && !document.hidden) rafId = requestAnimationFrame(animate); };
const pauseCss = () => { root.classList.toggle('paused', document.hidden); if (!document.hidden) kick(); };
document.addEventListener('visibilitychange', pauseCss);
pauseCss();
kick();

// ---------- PC の画面だけで使う部品(エクスプローラー・コマンド窓・活動ログ)。遠隔・スマホ幅では出さない ----------
const pcOnly = () => ibInfo?.canSend === true && !mobileMq.matches;
function syncPcParts() {
  const on = pcOnly();
  $('#explorer').hidden = !on;
  if (on) cmdInit();
  $('#ib-cmd').hidden = !(on && cmdList.length);
  syncMic();
  if (!on) $('#cmd').hidden = true;
  renderActivity();
  layout();
}
mobileMq.addEventListener('change', syncPcParts);
// ---------- 音声入力(PC のみ。ブラウザ認識(Web Speech API)だけ。話すと同時に入力欄へ文字が入る。自動送信はしない) ----------
const micBtn = $('#ib-mic');
const micLocal = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname); // サーバーの判定(ループバックのみ)と合わせる
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition; // 音声はブラウザ提供元のサーバーへ送られる
const MIC_UNSUPPORTED = 'このブラウザは音声認識に対応していません(Chrome または Edge で開いてください)';
const VM_CONSENT_KEY = 'office.voiceBrowserConsent';
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 保存できなくても動く */ } };
let voiceConsent = lsGet(VM_CONSENT_KEY) === '1';
let srRec = null; // SpeechRecognition
let srFinish = null; // 録音中の終了処理(onend が来ないときの保険用)
let srSendAfterStop = false; // 録音中に「送る」「Enter」が押された
let micState = 'idle'; // idle | starting | rec
function micSetState(st) {
  micState = st;
  micBtn.classList.toggle('rec', st === 'rec');
  micBtn.setAttribute('aria-pressed', st === 'rec' ? 'true' : 'false');
  micBtn.disabled = !SpeechRec || st === 'starting';
  micBtn.querySelector('.mic-label').textContent = st === 'rec' ? '聞き取り中(押して停止)' : '🎤 音声';
}
const SR_ERRORS = {
  'not-allowed': 'マイクの使用が許可されていません。アドレスバー左の鍵マークからマイクを許可してください',
  'service-not-allowed': 'このブラウザでは音声認識サービスが許可されていません。文字で入力してください',
  network: 'ネットワークに繋がらず、音声認識を使えませんでした。繋がってからもう一度押すか、文字で入力してください',
  'no-speech': '音声が聞こえませんでした。マイクに近づいて、もう一度押してください',
  'audio-capture': 'マイクが見つかりません。マイクの接続と、他のアプリが使っていないかを確認してください',
};
const SR_FALLBACK = '音声認識を使えませんでした。もう一度押すか、文字で入力してください';
const vNote = $('#ib-vnote');
// 末尾が「音声入力 終了」(空白・句読点・「修了」「終わり」・ひらがな/カタカナ・「します」等の揺れを許す)なら、その語句を除いた文字と stop=true を返す。文中にあるだけなら止めない
const VP = String.raw`[\s、,。.．，､・!！?？]*`;
const VOICE_STOP_RE = new RegExp(String.raw`${VP}(?:音\s*声|おんせい|オンセイ)\s*(?:入\s*力|にゅうりょく|ニュウリョク)${VP}(?:終\s*了|修\s*了|終わり|終り|おわり|しゅうりょう|シュウリョウ)(?:します|しました|する|です|でーす)?${VP}$`);
function voiceStopCheck(text) {
  const m = VOICE_STOP_RE.exec(text);
  return m ? { stop: true, text: text.slice(0, m.index) } : { stop: false, text };
}
// ?voicedebug=1 のときだけ出す診断表示(直近の認識文字列・状態遷移・押下の時刻)
const VDEBUG = new URLSearchParams(location.search).get('voicedebug') === '1';
const vdbgLines = [];
function vdbg(msg) {
  if (!VDEBUG) return;
  const d = new Date(), pad = (n, w = 2) => String(n).padStart(w, '0');
  vdbgLines.push(`${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)} ${msg}`);
  if (vdbgLines.length > 12) vdbgLines.shift();
  let pre = $('#ib-vdebug');
  if (!pre) { pre = el('pre', null, ''); pre.id = 'ib-vdebug'; pre.style.cssText = 'margin:4px 0 0;font:11px/1.35 monospace;white-space:pre-wrap;max-height:9em;overflow:auto;opacity:.85'; $('#ib-voice').append(pre); }
  pre.textContent = vdbgLines.join('\n');
  $('#ib-voice').hidden = false;
}
function srStart() {
  if (micState !== 'idle') return;
  ibShowError('');
  let rec;
  try { rec = new SpeechRec(); } catch { ibShowError(SR_FALLBACK); return; }
  rec.lang = 'ja-JP'; rec.continuous = true; rec.interimResults = true;
  const base = ibText.value;
  let fin = '', interim = '', got = false, err = null, byVoice = false, ended = false;
  const join = (extra) => { const t = fin + extra; return !t ? base : base && !/\s$/.test(base) ? `${base} ${t}` : base + t; };
  const show = (extra) => { ibText.value = join(extra); ibResize(); ibText.scrollTop = ibText.scrollHeight; }; // 話している最新の部分が見えるよう、いちばん下へ自動でスクロールする
  srRec = rec;
  for (const n of ['audiostart', 'soundstart', 'speechstart', 'speechend', 'soundend', 'audioend', 'nomatch']) rec[`on${n}`] = () => vdbg(n);
  rec.onstart = () => { vdbg('start'); micSetState('rec'); vNote.textContent = '話している途中の文字は仮表示です。話し終えると確定します'; $('#ib-voice').hidden = false; };
  rec.onresult = (e) => {
    if (byVoice || ended) return; // 「音声入力 終了」で止めた後に届く確定結果は取り込まない
    fin = ''; interim = ''; // 取りこぼし防止のため毎回、全結果から作り直す
    for (let i = 0; i < e.results.length; i++) {
      const r = e.results[i], t = r[0]?.transcript ?? '';
      if (r.isFinal) fin += t; else interim += t;
    }
    vdbg(`result idx=${e.resultIndex} fin="${fin}" int="${interim}"`);
    // 確定+仮表示の末尾で判定(本物の Chrome は確定まで数秒遅れるため)。文中にあるだけなら止めない
    const v = voiceStopCheck(fin + interim);
    if (v.stop) { byVoice = true; fin = v.text; interim = ''; got = true; show(''); srStop(); return; }
    if (fin || interim) got = true;
    show(interim);
  };
  rec.onerror = (e) => { vdbg(`error ${e.error}`); err = e.error || 'unknown'; };
  const finish = () => { // onend、または stop() 後に onend が来ないときの保険から1回だけ呼ぶ
    if (ended) return;
    ended = true; vdbg('finish');
    if (srRec === rec) srRec = null;
    if (interim && !byVoice) { fin += interim; interim = ''; } // 仮のまま終わった分も捨てない
    show('');
    vNote.textContent = '';
    micSetState('idle');
    syncVoiceUi();
    if (byVoice) { vNote.textContent = '「音声入力 終了」で録音を止めました'; $('#ib-voice').hidden = false; }
    ibText.focus();
    const sendNow = srSendAfterStop; srSendAfterStop = false;
    if (sendNow && ibText.value.trim()) { ibSubmit(); return; } // 仮表示は上で入力欄へ取り込み済み
    if (err && err !== 'aborted') ibShowError(SR_ERRORS[err] ?? SR_FALLBACK);
    else if (!err && !got) ibShowError('聞き取れませんでした。もう一度話すか、文字で入力してください');
  };
  rec.onend = () => { vdbg('end'); finish(); };
  srFinish = finish;
  micSetState('starting');
  try { rec.start(); } catch { srRec = null; micSetState('idle'); ibShowError(SR_FALLBACK); }
}
function srStop(now = false) {
  const rec = srRec;
  if (!rec) return;
  vdbg(now ? 'stop(即時)' : 'stop');
  try { rec.stop(); } catch { /* ignore */ }
  if (now) { try { rec.abort(); } catch { /* ignore */ } srFinish?.(); return; } // 送る: onend を待たず、取り込み済みの文字で終了処理へ
  // 実機で stop() の後に onend が来ないことがある。1秒待って来なければ abort して強制的に終了処理へ進む
  setTimeout(() => { if (srRec === rec && micState !== 'idle') { try { rec.abort(); } catch { /* ignore */ } srFinish?.(); } }, 1000);
}
const consentBox = $('#ib-consent');
let consentThen = null;
function askConsent(then) { consentThen = then; consentBox.hidden = false; layout(); }
function closeConsent() { consentBox.hidden = true; consentThen = null; layout(); }
$('#ib-consent-yes').addEventListener('click', () => { voiceConsent = true; lsSet(VM_CONSENT_KEY, '1'); const f = consentThen; closeConsent(); f?.(); });
$('#ib-consent-no').addEventListener('click', () => closeConsent());
function syncVoiceUi() {
  if (micState === 'idle') vNote.textContent = SpeechRec ? '' : MIC_UNSUPPORTED;
  $('#ib-voice').hidden = !vNote.textContent;
}
micBtn.addEventListener('click', () => {
  vdbg('マイク押下');
  if (!SpeechRec) return;
  if (micState === 'idle') { if (!voiceConsent) askConsent(() => srStart()); else srStart(); }
  else if (micState === 'rec') srStop();
});
function syncMic() {
  const on = pcOnly() && micLocal;
  micBtn.hidden = !on;
  if (on) { micSetState(micState); syncVoiceUi(); }
  else $('#ib-voice').hidden = true;
  if (!on && srRec) { try { srRec.abort(); } catch { /* ignore */ } }
}

let pcShown = null;
// 家具の札(部署名・会議テーブルなど)が担当の名札と重なって読めないとき、名札を優先して家具の札だけ隠す(隠れたままでも位置は測れるので、離れたら戻る)
setInterval(() => {
  if (document.hidden) return;
  const tags = [];
  for (const t of document.querySelectorAll('.tag')) { const r = t.getBoundingClientRect(); if (r.width > 0 && r.height > 0) tags.push(r); }
  for (const d of document.querySelectorAll('.dept')) {
    const r = d.getBoundingClientRect();
    if (!(r.width > 0)) continue;
    d.classList.toggle('dept-ovl', tags.some((q) => q.left < r.right - 2 && q.right > r.left + 2 && q.top < r.bottom - 2 && q.bottom > r.top + 2));
  }
}, 500);
setInterval(() => { const on = pcOnly(); if (on !== pcShown) { pcShown = on; syncPcParts(); } }, 400);

// --- 活動ログ ---
const KIND_LABEL = { prompt: '指示', tool: '作業', delegate: '依頼', subagent_start: '開始', subagent_done: '完了', ask: '質問', stop: '報告', waiting: '待ち', review: 'レビュー', error: '異常', session_start: '出社' };
const KIND_COLOR = { prompt: '#8c78d0', tool: '#6fb3e0', delegate: '#e8962e', subagent_start: '#4fa56d', subagent_done: '#4fa56d', ask: '#d9473f', stop: '#5a6fb0', waiting: '#e0a52e', review: '#9a7fe0', error: '#d9473f', session_start: '#9c92b3' };
let acSig = '';
function renderActivity() {
  const box = $('#activity');
  const list = current.activity;
  const show = pcOnly() && Array.isArray(list);
  box.hidden = !show;
  if (!show) { acSig = ''; return; }
  const sig = `${list.length}|${list[0]?.ts}|${list[0]?.text}|${list[list.length - 1]?.ts}`;
  if (sig === acSig) return;
  acSig = sig;
  $('#ac-count').textContent = `${list.length}件`;
  const ul = $('#ac-list');
  if (!list.length) { ul.replaceChildren(el('li', 'ac-row', 'まだ活動はありません')); return; }
  ul.replaceChildren(...list.slice(0, 200).map((r) => {
    const li = el('li', 'ac-row');
    li.style.setProperty('--kc', KIND_COLOR[r.kind] ?? '#9c92b3');
    const text = el('span', 'ac-text');
    text.append(el('i', '', KIND_LABEL[r.kind] ?? String(r.kind ?? '')), document.createTextNode(String(r.text ?? '')));
    const lb = labelOf(String(r.who ?? ''));
    const who = el('span', 'ac-who', lb);
    who.title = lb;
    li.append(el('span', 'ac-time', fmtTime(r.ts)), who, text);
    return li;
  }));
}

// --- コマンド窓(許可リスト方式。GET /commands -> [{id,label}]、POST /command {id} -> {ok,output,truncated}) ---
let cmdList = [];
let cmdTried = false;
let cmdRunning = false;
const cmdBtn = $('#ib-cmd');
async function cmdInit() {
  if (cmdTried) return;
  cmdTried = true;
  try {
    const r = await fetch(fp('/commands'), { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const j = await r.json();
    cmdList = (Array.isArray(j) ? j : j?.commands ?? []).filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id, label: String(c.label ?? c.id) }));
  } catch { cmdList = []; }
  cmdBtn.hidden = !(pcOnly() && cmdList.length);
  $('#cmd-list').replaceChildren(...cmdList.map((c) => {
    const li = el('li');
    const b = el('button', '', c.label);
    b.type = 'button';
    b.dataset.id = c.id;
    b.addEventListener('click', () => cmdRun(c, b));
    li.append(b);
    return li;
  }));
  layout();
}
cmdBtn.addEventListener('click', () => {
  const pop = $('#cmd');
  pop.hidden = !pop.hidden;
  cmdBtn.setAttribute('aria-expanded', String(!pop.hidden));
});
$('#cmd-close').addEventListener('click', () => { $('#cmd').hidden = true; cmdBtn.setAttribute('aria-expanded', 'false'); cmdBtn.focus(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#cmd').hidden) $('#cmd-close').click(); });
async function cmdRun(c, btn) {
  if (cmdRunning) return;
  cmdRunning = true;
  const buttons = [...document.querySelectorAll('#cmd-list button')];
  for (const b of buttons) { b.disabled = true; b.classList.toggle('on', b === btn); }
  $('#cmd-result').hidden = false;
  $('#cmd-title').textContent = `${c.label}を実行しています…`;
  $('#cmd-out').textContent = '';
  try {
    const r = await fetch(fp('/command'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: c.id }) });
    let j = null;
    try { j = await r.json(); } catch { /* 本文が無い・壊れている */ }
    if (!r.ok || !j) {
      $('#cmd-title').textContent = `${c.label}: 実行できませんでした(${r.status === 403 ? 'この画面からは実行できません' : r.status === 409 ? '別のコマンドを実行中です' : `エラー ${r.status}`})`;
    } else {
      const lines = String(j.output ?? '').replace(/\r\n/g, '\n').split('\n');
      const cut = lines.length > 200;
      $('#cmd-out').textContent = lines.slice(0, 200).join('\n') || '(出力なし)';
      $('#cmd-title').textContent = `${c.label}: ${j.ok ? '完了' : '失敗または異常終了'}${cut || j.truncated ? '(長いため途中まで表示)' : ''}`;
    }
  } catch {
    $('#cmd-title').textContent = `${c.label}: サーバーに繋がっていません`;
  } finally {
    cmdRunning = false;
    for (const b of buttons) b.disabled = false;
  }
}

// --- エクスプローラー(GET /tree?path= -> {path, entries:[{name,type:'dir'|'file'}]}。名前だけ。中身は見せない) ---
const exBtn = $('#ex-toggle');
let exPath = '';
let exLoaded = false;
const exKindOf = (n) => (n === '参考資料' ? ['参考資料', 'ex-k-ref'] : n === '成果物' ? ['成果物', 'ex-k-out'] : n === 'その他' ? ['その他', 'ex-k-etc'] : null);
// 左の欄は入りきらないときスクロールする。開いた・中身が増えたときに、フォルダ構成(と「フォルダを選ぶ」)が見える所まで自動でスクロールする
const exReveal = () => requestAnimationFrame(() => { try { $('#explorer').scrollIntoView({ block: 'nearest' }); } catch { /* 無視 */ } });
exBtn.addEventListener('click', () => {
  const open = exBtn.getAttribute('aria-expanded') !== 'true';
  exBtn.setAttribute('aria-expanded', String(open));
  $('#ex-body').hidden = !open;
  if (open && !exLoaded) exLoad('');
  if (open) exReveal();
});
// target: 本物の相対パス(自分用の表示)か { ref }(標準の表示。サーバーが覚えている目印。名前は画面に渡らない)
async function exLoad(target) {
  const ul = $('#ex-list');
  const byRef = typeof target === 'object' && target !== null;
  const path = byRef ? '' : target;
  $('#ex-path').textContent = `/${path}`;
  ul.replaceChildren(el('li', 'ex-msg', '読み込み中…'));
  try {
    const r = await fetch(fp(byRef ? `/tree?ref=${encodeURIComponent(target.ref)}` : `/tree?path=${encodeURIComponent(path)}`), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 403 ? 'この画面からは見られません' : r.status === 404 && !path ? '読み込めませんでした。フォルダが未設定か、見つかりません。「フォルダを選ぶ」で選んでください' : `読み込めませんでした(エラー ${r.status})`);
    const j = await r.json();
    exLoaded = true;
    $('#ex-root-name').textContent = typeof j.rootName === 'string' ? `📁 ${j.rootName}` : '';
    exPath = typeof j.path === 'string' ? j.path : path;
    $('#ex-path').textContent = `/${exPath}`;
    const rows = [];
    if (exPath || (j.masked && j.parentRef)) {
      const up = el('button', 'ex-row ex-up');
      up.type = 'button';
      up.append(el('span', 'ex-ico'), el('span', 'ex-name', '上のフォルダへ'));
      up.addEventListener('click', () => exLoad(j.masked ? { ref: j.parentRef } : exPath.split('/').slice(0, -1).join('/')));
      rows.push(up);
    }
    for (const e of Array.isArray(j.entries) ? j.entries : []) {
      const isDir = (e.type ?? e.kind) === 'dir';
      const name = String(e.name ?? '');
      const row = el(isDir ? 'button' : 'div', `ex-row ${isDir ? 'ex-dir' : 'ex-file'}`);
      if (isDir) { row.type = 'button'; row.addEventListener('click', () => exLoad(j.masked ? { ref: e.ref } : exPath ? `${exPath}/${name}` : name)); }
      row.title = name;
      row.append(el('span', 'ex-ico'), el('span', 'ex-name', name));
      const k = isDir ? exKindOf(name) : null;
      if (k) row.append(el('span', `ex-kind ${k[1]}`, k[0]));
      rows.push(row);
    }
    if (rows.length === (rows[0]?.classList.contains('ex-up') ? 1 : 0)) rows.push(el('div', 'ex-msg', '中身はありません'));
    ul.replaceChildren(...rows.map((r) => { const li = el('li'); li.append(r); return li; }));
    if (exBtn.getAttribute('aria-expanded') === 'true') exReveal();
  } catch (err) {
    ul.replaceChildren(el('li', 'ex-msg err', err instanceof Error && /見られません|読み込めません/.test(err.message) ? err.message : 'サーバーに繋がっていません'));
  }
}

// --- フォルダを選ぶ(GET /browse?path=<絶対パス> -> {path, parent, entries:[{name}], isRoot, drives?} / POST /project-root {root})。フォルダ名だけ。PC の画面だけ ---
const BS = String.fromCharCode(92); // バックスラッシュ(Windows の区切り)
let pkPath = '';
let pkParent = null;
let pkRef = null; // 標準の表示で、いま開いている場所の目印(本物のパスは画面に渡らない)
let pkBusy = false;
$('#ex-pk-up').addEventListener('click', () => { if (pkParent !== null) pkLoad(pkParent); });
// よく使う場所(デスクトップなど)とドライブ一覧へのボタン。いま居る場所のボタンは目印をつける
function pkRenderPlaces(places, here) {
  const btns = [];
  for (const pl of Array.isArray(places) ? places : []) {
    if (typeof pl?.label !== 'string' || (typeof pl.path !== 'string' && typeof pl.ref !== 'string')) continue;
    const b = el('button', 'ex-pick' + (pl.ref !== undefined ? (pl.ref === pkRef ? ' ex-pick-on' : '') : pl.path === here ? ' ex-pick-on' : ''), pl.label);
    b.type = 'button';
    if (typeof pl.path === 'string') b.title = redactPaths(pl.path);
    b.addEventListener('click', () => pkLoad(pl.ref !== undefined ? { ref: pl.ref } : pl.path));
    btns.push(b);
  }
  const drives = el('button', 'ex-pick' + (here === '' ? ' ex-pick-on' : ''), 'ドライブ一覧');
  drives.type = 'button';
  drives.addEventListener('click', () => pkLoad(''));
  btns.push(drives);
  $('#ex-pk-places').replaceChildren(...btns);
}
$('#ex-pick').addEventListener('click', () => {
  const open = $('#ex-picker').hidden;
  $('#ex-picker').hidden = !open;
  if (open) { pkLoad('', true); exReveal(); } // いまのフォルダの1つ上から(兄弟のフォルダに移りやすい)。現在の場所は絶対パスを画面に持たないので、サーバーに決めてもらう
});
$('#ex-pk-cancel').addEventListener('click', () => { $('#ex-picker').hidden = true; });
// target: 本物の絶対パス(自分用の表示)か { ref }(標準の表示)。'' は一番上
async function pkLoad(target, fromRoot = false) {
  const byRef = typeof target === 'object' && target !== null;
  const path = byRef ? '' : target;
  const ul = $('#ex-pk-list');
  $('#ex-pk-note').textContent = '';
  ul.replaceChildren(el('li', 'ex-msg', '読み込み中…'));
  try {
    const r = await fetch(fp(byRef ? `/browse?ref=${encodeURIComponent(target.ref)}` : `/browse?path=${encodeURIComponent(path)}${fromRoot ? '&from=root' : ''}`), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 403 ? 'このフォルダは開けません' : `読み込めませんでした(エラー ${r.status})`);
    const j = await r.json();
    pkPath = typeof j.path === 'string' ? j.path : '';
    $('#ex-pk-path').textContent = pkPath ? redactPaths(pkPath) : 'ドライブ一覧'; // 画面にはユーザー名入りの絶対パスを出さない(選択に使う実際の値は pkPath のまま)
    $('#ex-pk-ok').disabled = !pkPath || j.isRoot === true; // ドライブ直下・一覧は選べない
    pkRef = j.masked ? (j.ref ?? '') : null;
    pkParent = j.masked ? (j.parentRef === null || j.parentRef === undefined ? null : j.parentRef === '' ? '' : { ref: j.parentRef }) : pkPath ? (j.parent ?? '') : null; // null = これ以上上がない(ドライブ一覧)
    $('#ex-pk-up').disabled = pkParent === null;
    $('#ex-pk-up').title = pkParent === '' ? 'ドライブ一覧へ' : pkParent === null ? '一番上です' : '1つ上のフォルダへ';
    pkRenderPlaces(j.places, j.masked ? pkRef : pkPath);
    const rows = [];
    const sep = pkPath.includes(BS) ? BS : '/';
    for (const e of Array.isArray(j.entries) ? j.entries : []) {
      const name = String(e.name ?? '');
      const row = el('button', 'ex-row ex-dir');
      row.type = 'button';
      row.title = name;
      row.append(el('span', 'ex-ico'), el('span', 'ex-name', name));
      row.addEventListener('click', () => pkLoad(j.masked ? { ref: e.ref } : j.drives ? name : pkPath.endsWith(sep) ? pkPath + name : pkPath + sep + name));
      rows.push(row);
    }
    if (!rows.length) rows.push(el('div', 'ex-msg', '中にフォルダはありません'));
    ul.replaceChildren(...rows.map((x) => { const li = el('li'); li.append(x); return li; }));
    exReveal();
  } catch (err) {
    pkPath = '';
    pkRef = null;
    pkParent = null;
    $('#ex-pk-up').disabled = true;
    $('#ex-pk-ok').disabled = true;
    ul.replaceChildren(el('li', 'ex-msg err', err instanceof Error && /開けません|読み込めません/.test(err.message) ? err.message : 'サーバーに繋がっていません'));
    // 開けないフォルダに入ってしまっても戻れるよう、一番上へ戻る行を出す
    const top = el('button', 'ex-row ex-up');
    top.type = 'button';
    top.append(el('span', 'ex-ico'), el('span', 'ex-name', '一番上へ戻る'));
    top.addEventListener('click', () => pkLoad(''));
    const li = el('li'); li.append(top); ul.append(li);
  }
}
$('#ex-pk-ok').addEventListener('click', async () => {
  if (pkBusy || !pkPath) return;
  pkBusy = true;
  $('#ex-pk-ok').disabled = true;
  try {
    const r = await fetch(fp('/project-root'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(pkRef ? { ref: pkRef } : { root: pkPath }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) { $('#ex-pk-note').textContent = j.reason ?? `変えられませんでした(エラー ${r.status})`; return; }
    $('#ex-picker').hidden = true;
    // 見出しとタブ題はフロア名(設定値)で、フォルダ名からは作らない。右パネルのフォルダ名は exLoad が更新する
    exLoad('');
    if (!j.saved) $('#ex-path').textContent += '(保存できなかったため、再起動すると元に戻ります)';
  } catch { $('#ex-pk-note').textContent = 'サーバーに繋がっていません'; } finally { pkBusy = false; $('#ex-pk-ok').disabled = !pkPath; }
});

// --- 自分用の表示(この PC で開くと最初は ON。OFF は撮影モード=標準の表示。上の帯の「撮影モード」と同じ Cookie) ---
(() => {
  const btn = document.getElementById('view-own');
  if (!btn) return;
  const KEY = 'mimamori_view';
  const own = () => document.cookie.split(';').some((c) => c.trim() === `${KEY}=own`);
  const paint = () => { const on = own(); btn.setAttribute('aria-checked', String(on)); btn.classList.toggle('on', on); btn.querySelector('b').textContent = on ? 'ON' : 'OFF'; document.body.classList.toggle('view-own', on); };
  btn.addEventListener('click', () => {
    document.cookie = `${KEY}=${own() ? 'std' : 'own'}; Path=/; Max-Age=31536000; SameSite=Strict`;
    location.reload(); // 見せる内容はサーバーが決める。読み込み直して、表示を切り替える
  });
  paint();
})();

// --- 「今日の残り」の表示(既定はオフ。このブラウザだけに保存) ---
(() => {
  const btn = document.getElementById('today-left-sw');
  if (!btn) return;
  const paint = () => { const on = todayLeftEnabled(globalThis.localStorage, serverTodayLeft); btn.setAttribute('aria-checked', String(on)); btn.classList.toggle('on', on); btn.querySelector('b').textContent = on ? 'ON' : 'OFF'; };
  btn.addEventListener('click', () => {
    try { localStorage.setItem(TODAY_LEFT_KEY, todayLeftEnabled(globalThis.localStorage, serverTodayLeft) ? '0' : '1'); } catch { /* 保存できなければ切り替わらない */ }
    paint();
    renderQuota();
  });
  window.addEventListener('mimamori:snapshot', paint); // 起動設定の既定は最初の snapshot で届くので、届いたら表示を合わせる
  paint();
})();

// ---------- 後片付け(フロアを出るとき) ----------
return function dispose() {
  S.dispose(); // タイマー・rAF・window/document のイベント・EventSource
  clearTimeout(retryTimer);
  try { window.speechSynthesis?.cancel(); } catch { /* 無視 */ }
  try { delete window.mimamori; } catch { /* 無視 */ }
  try { srRec?.abort(); } catch { /* 無視 */ }
  scene.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) { for (const v of Object.values(m)) if (v && v.isTexture) v.dispose(); m.dispose(); }
  });
  controls.dispose();
  labels.domElement.remove();
  renderer.dispose();
  renderer.forceContextLoss?.();
  renderer.domElement.remove();
};
}
