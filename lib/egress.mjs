// サーバーからブラウザへ送り出す出口を、ここ1か所にまとめる。SSE・JSON 応答・ビルの経路は、必ずこの関数のどれかを通す。
// 表示は2種類。標準(撮影・シェアしても安全。許可リストで組み立てた値だけ送る)と、自分用(ローカルかつ Cookie mimamori_view=own。本物の内容)。
// 伏せ字(redactor)は、どちらの表示でもその上に重ねる保険。ビル・シェア・日報・タイムラプスは、自分用でも常に許可リスト版を送る。

import { publicMessage, publicJson } from './public-view.mjs';
import { newTextGuard, tokenizePostText, restoreJsonTexts } from './sns-url.mjs';

// redactorFor(masked): 伏せ字の関数。policyFor(floorId): そのフロアの名簿だけから作った許可名・席の別名。decorate(name, data, floorId, res, own): 社名・フロア名の置き換え
// phoneLabel(v): スマホ用に出してよいと決めた安全なフォルダ名か(設定がオンのときだけ true)。遠隔の接続のフロア名の項目にだけ、プロジェクト名の伏せ字を掛けない
export function createEgress({ redactorFor, policyFor, decorate = (name, data, floorId, res, own) => data, phoneLabel = () => false }) {
  const viewOf = new WeakMap(); // res -> 'own' | 'masked'(要求ごとに決める。SSE の接続はその res のまま)
  // 遠隔(合言葉で通したスマホ等)の接続。送り出すたびにここを見て、遠隔へは自分用の表示を決して送らない(後から setView で切り替えても戻さない)
  const remoteRes = new WeakSet();
  const isOwn = (res) => !remoteRes.has(res) && viewOf.get(res) === 'own';
  const outRedactor = (res) => redactorFor(!isOwn(res));
  const outbound = (v, res) => outRedactor(res).deep(v);
  // 型の決まった値(ビル・日報・設定)は、自由な文字の項目(名前・社名・フォルダ名)の値だけ伏せ字にかける。項目名(キー)や状態・鍵は変えない
  const TEXT_FIELDS = new Set(['name', 'company', 'folderName', 'hint']);
  const maskFields = (v, res) => {
    if (Array.isArray(v)) return v.map((x) => maskFields(x, res));
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === 'string' && TEXT_FIELDS.has(k) ? (k === 'name' && remoteRes.has(res) && phoneLabel(x) ? x : outRedactor(res).text(x)) : maskFields(x, res)]));
  };
  // 自分用の表示だけ: SNS 用の成果物の投稿文は、元の文のまま(秘密の値だけ伏せる)。一般の伏せ字の前に目印にして、文字列にしたあとで戻す(題・一言・ほかの項目は変えない)
  const protectPost = (v, secrets, guard) => {
    if (Array.isArray(v)) return v.map((x) => protectPost(x, secrets, guard));
    if (!v || typeof v !== 'object') return v;
    const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, protectPost(x, secrets, guard)]));
    if (v.sns === true && typeof v.postText === 'string') o.postText = tokenizePostText(v.postText, secrets, guard);
    return o;
  };
  const prepare = (res, data) => {
    if (!isOwn(res)) return { data, finish: (s) => s };
    const guard = newTextGuard();
    return { data: protectPost(data, outRedactor(res).secrets, guard), finish: (s) => restoreJsonTexts(s, guard) };
  };
  const sse = (res, name, str) => res.write(`event: ${name}\ndata: ${str}\n\n`);
  return {
    setView: (res, own, { remote = false } = {}) => { if (remote) remoteRes.add(res); viewOf.set(res, own && !remoteRes.has(res) ? 'own' : 'masked'); },
    isOwn,
    outRedactor,
    outbound,
    // フロアの SSE(snapshot・office・usage)。標準の表示はそのフロアの許可リストを通す
    send(res, name, data, floorId) {
      const p = prepare(res, isOwn(res) ? data : publicMessage(name, data, policyFor(floorId)));
      const dec = decorate(name, p.data, floorId, res, isOwn(res));
      const out = outbound(dec, res);
      if (remoteRes.has(res)) { const d = name === 'office' ? dec?.snapshot : dec; const o = name === 'office' ? out?.snapshot : out; if (d && o && typeof d.title === 'string' && phoneLabel(d.title)) o.title = d.title; }
      sse(res, name, p.finish(JSON.stringify(out)));
    },
    // ビルの SSE('building')。値は lib/building-view.mjs が組み立て済みなので、伏せ字だけ重ねる
    sendBuilding: (res, summary) => sse(res, 'building', JSON.stringify(maskFields(summary, res))),
    json(res, status, obj) {
      const p = prepare(res, isOwn(res) ? obj : publicJson(obj));
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(p.finish(JSON.stringify(outbound(p.data, res))));
    },
    // 画面ではない相手(hook・部長の道具)・設定の画面への応答。伏せ字だけを通す(動作に使う値のため)
    toolJson(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(outbound(obj, res))); },
    // 許可リストで組み立て済みの値(ビル・日報・タイムライン)を、表示にかかわらずそのまま許可リスト版として返す
    allowed(res, status, obj) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(maskFields(obj, res))); },
  };
}
