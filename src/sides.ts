// Which way along each piece of track "left" and "right" are meant, where several lines run side by side.
// The map draws a line beside the middle of the track, to the left or right as seen along the piece; but the game's pieces
// point either way, so that lines would change places from one to the next. Pieces that meet, and tracks right beside each
// other, are made to agree here, the longest first: where not all of them can, it shows on a short piece (a crossover).
import type { CSeg } from './parse';

/** `users`: the lines on each piece. Returns the pieces on which the sides are to be swapped */
export function swappedSides(segs: CSeg[], users: Map<number, number[]>): Set<number> {
  const all = segs.filter((s) => s.pts.length > 1 && (users.get(s.id)?.length ?? 0) > 1).map((s) => {
    const a = s.pts[0], b = s.pts[s.pts.length - 1], len = Math.hypot(b.x - a.x, b.z - a.z) || 1e-6;
    return { s, len, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len, x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, lines: new Set(users.get(s.id)) };
  });
  type P = (typeof all)[number];
  const pairs: { a: number; b: number; swap: boolean; w: number }[] = [];
  const pair = (a: number, b: number, swap: boolean) => {
    const shared = [...all[a].lines].filter((l) => all[b].lines.has(l)).length;
    if (shared > 1) pairs.push({ a, b, swap, w: shared * Math.min(all[a].len, all[b].len) });
  };
  const group = (at: (p: P) => (string | number)[]) => { const m = new Map<string | number, number[]>(); all.forEach((p, i) => { for (const k of at(p)) { const l = m.get(k); if (l) l.push(i); else m.set(k, [i]); } }); return m; };
  for (const [n, l] of group((p) => [p.s.sn, p.s.en])) for (let i = 0; i < l.length; i++) for (let j = 0; j < i; j++) {
    // the way out of the node: a line goes on from one piece to the other unless both leave on the same side
    const a = all[l[i]], b = all[l[j]], out = a.s.sn === n, too = b.s.sn === n;
    if ((a.dx * b.dx + a.dz * b.dz) * (out === too ? 1 : -1) < 0) pair(l[i], l[j], out === too);
  }
  const BESIDE = 24, cells = group((p) => [Math.floor(p.x / 64) + ',' + Math.floor(p.z / 64)]);
  all.forEach((a, i) => {
    const cx = Math.floor(a.x / 64), cz = Math.floor(a.z / 64);
    for (let u = -1; u < 2; u++) for (let v = -1; v < 2; v++) for (const j of cells.get(cx + u + ',' + (cz + v)) ?? []) {
      const b = all[j], along = a.dx * b.dx + a.dz * b.dz;
      if (j < i && Math.abs(along) > 0.9 && Math.abs((b.x - a.x) * a.dz - (b.z - a.z) * a.dx) < BESIDE) pair(i, j, along < 0);
    }
  });
  const up = all.map((_, i) => i), odd = all.map(() => false);
  const root = (i: number): [number, boolean] => { let o = false; while (up[i] !== i) { o = o !== odd[i]; i = up[i]; } return [i, o]; };
  const size = all.map(() => 1);
  for (const { a, b, swap } of pairs.sort((p, q) => q.w - p.w)) {
    let [ra, oa] = root(a), [rb, ob] = root(b);
    if (ra === rb) continue;
    if (size[ra] > size[rb]) [ra, rb, oa, ob] = [rb, ra, ob, oa];
    up[ra] = rb; odd[ra] = (oa !== ob) !== swap; size[rb] += size[ra];
  }
  return new Set(all.filter((_, i) => root(i)[1]).map((p) => p.s.id));
}
