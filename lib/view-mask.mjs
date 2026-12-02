// 標準の表示(伏せた表示)で、ファイル一覧とフォルダ選択をブラウザへ返すときの形。
// 実際のフォルダ名・ファイル名は出さず、移動に使う目印(ref)だけを渡す。ref は不透明な乱数で、本物のパスはサーバーの中にだけ持つ。
// 「自分用の表示」では使わない(本物の名前を返す)。
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export function createRefs(max = 3000) {
  const map = new Map();
  return {
    put(value) {
      const t = crypto.randomBytes(9).toString('base64url');
      map.set(t, value);
      if (map.size > max) map.delete(map.keys().next().value);
      return t;
    },
    get: (t) => (typeof t === 'string' && map.has(t) ? map.get(t) : undefined),
  };
}

// 製品が決めた名前(参考資料・成果物・その他)だけは、ふつうの名前ではないのでそのまま見せる
const KEEP = new Set(['参考資料', '成果物', 'その他']);
// 拡張子は、よくある種類の一覧にあるものだけ(名前を拡張子に見せかけて出せないように)
import { extOf } from './public-view.mjs';

// listTree の応答 { path: 相対, entries } -> 伏せた形
export function maskTree(body, refs) {
  const rel = typeof body.path === 'string' ? body.path : '';
  const segs = rel ? rel.split('/') : [];
  const parentRel = segs.slice(0, -1).join('/');
  // 許可リスト方式: 名前・大きさ・更新時刻・階層の深さは送らない(種類と子の有無と目印だけ)
  return {
    masked: true,
    path: segs.length ? '…' : '',
    ref: refs.put(rel),
    parentRef: segs.length ? refs.put(parentRel) : null,
    truncated: body.truncated,
    entries: (body.entries ?? []).map((e, i) => {
      const dir = e.kind === 'dir';
      const name = dir ? (KEEP.has(e.name) ? e.name : `(フォルダ${i + 1})`) : `(ファイル${i + 1})${extOf(e.name)}`;
      return { name, kind: e.kind, hasChildren: e.hasChildren, ...(dir ? { ref: refs.put(rel ? `${rel}/${e.name}` : e.name) } : {}) };
    }),
  };
}

// 画面に出す場所の表記は決まった語だけ(ホームの下か外か、という形も送らない)
const showPlace = (p, isRoot) => (p === '' || p == null ? '' : isRoot ? '(ドライブ直下)' : '(フォルダ)');

// browseDirs の応答(本物の絶対パス) -> 伏せた形
export function maskBrowse(body, refs) {
  const isDrives = body.drives === true;
  // ホームの1つ上(C:\Users など)は他の利用者の名前が並ぶので、中身は出さない(displayBrowse と同じ)
  const lower = (x) => (process.platform === 'win32' ? x.toLowerCase() : x);
  const isUsersDir = typeof body.path === 'string' && body.path !== '' && lower(path.resolve(body.path)) === lower(path.dirname(path.resolve(os.homedir())));
  return {
    masked: true,
    path: showPlace(body.path, body.isRoot),
    ref: body.path ? refs.put(body.path) : '',
    parentRef: body.path ? (body.parent ? refs.put(body.parent) : '') : null,
    isRoot: body.isRoot,
    drives: body.drives,
    truncated: body.truncated,
    entries: (isUsersDir ? [] : body.entries ?? []).map((e, i) => ({ name: isDrives ? `(ドライブ${i + 1})` : `(フォルダ${i + 1})`, ref: refs.put(isDrives ? e.name : path.join(body.path, e.name)) })),
    places: [], // よく使う場所の見出しは、その利用者の環境(どのフォルダがあるか)を表すので送らない
  };
}
