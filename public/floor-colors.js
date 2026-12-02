// フロアの色のプリセット(ビルの画面)。どれも明るい色で、文字は濃い紺(#2a2748)を載せて読める濃さを保つ。
// bg は札の地、edge は枠(窓まわりの縁取り)。保存側が floor.color に id を入れれば、その色になる。
export const FLOOR_INK = '#2a2748';
export const FLOOR_COLORS = [
  { id: 'mint', name: 'ミント', bg: '#bff0dc', edge: '#7fd6b4' },
  { id: 'sky', name: 'そら', bg: '#c4e4ff', edge: '#84c0f2' },
  { id: 'peach', name: 'もも', bg: '#ffd5c6', edge: '#f5a98f' },
  { id: 'lemon', name: 'レモン', bg: '#fff1a8', edge: '#eed160' },
  { id: 'lavender', name: 'ラベンダー', bg: '#e0d4ff', edge: '#b9a4f2' },
  { id: 'sakura', name: 'さくら', bg: '#ffc9dd', edge: '#f59ab9' },
  { id: 'melon', name: 'メロン', bg: '#d9f2aa', edge: '#aedb68' },
  { id: 'mikan', name: 'みかん', bg: '#ffdba3', edge: '#f2b660' },
];
/** color が既知の id ならそのプリセット、なければ階の順(0 始まり)で順に割り当てる */
export function floorColor(color, index) {
  const hit = FLOOR_COLORS.find((c) => c.id === color);
  if (hit) return hit;
  const n = FLOOR_COLORS.length;
  return FLOOR_COLORS[((Number.isInteger(index) ? index : 0) % n + n) % n];
}
