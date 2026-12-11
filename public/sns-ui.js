// SNS の欄(右のドロワー)の操作の判定(DOM を使わない純粋な部分。テスト用に分けてある)。

/** 欄の外を押したか。nodes は「中」とみなす要素(欄そのもの・開くボタン)。contains を持つものだけを見る */
export function isOutsideClick(target, nodes) {
  if (!target) return false;
  return !nodes.some((n) => n && typeof n.contains === 'function' && n.contains(target));
}

/**
 * Esc を押したときの動き。
 * 差し戻しの入力欄(textarea)の中なら、まず入力欄だけを閉じる('form')。それ以外で欄が開いていれば欄を閉じる('drawer')。
 * 入力中の文字を、うっかり欄ごと閉じて失わないため。
 */
export function escAction({ drawerOpen, inRejectForm }) {
  if (inRejectForm) return 'form';
  return drawerOpen ? 'drawer' : 'none';
}

/** 却下済みの表示名。SNS で、コメント無しで却下したものは「却下済み」。コメントがあれば差し戻し(直してほしい)なので従来どおり */
export function rejectedLabel(d) {
  if (d?.sns && !d.rejectedHasComment) return '却下済み';
  return d?.rejectedHasComment ? '差し戻し済み(コメントあり)' : '差し戻し済み';
}
