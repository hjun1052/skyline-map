// Which of the building outlines that came along with shared cities go into the site's own list (tools/building-shapes.ts --shared).
import type { CBuilding } from '../src/parse';
import { standing, type Outlines, type Shape } from '../src/shapes';

export interface Sent { by: string; outlines: Outlines; buildings: CBuilding[] }

/** Workshop types only (the name starts with the item's number): others are one player's own. Where cities differ, what most
 *  owners say counts, and nothing when they are even; an outline that reaches far beyond its lot is left out. */
export function agreed(sent: Sent[], has: (name: string) => boolean): Map<string, { shape: Shape | 0; owners: number; note: string }> {
  const votes = new Map<string, Map<string, Set<string>>>(), out = new Map<string, { shape: Shape | 0; owners: number; note: string }>();
  for (const { by, outlines, buildings } of sent) {
    const lots = new Map(buildings.map((b) => [b.name, b]));
    for (const [name, shape] of outlines) {
      const lot = lots.get(name);
      if (has(name) || !lot || !/^\d{6,12}\.[^<>\p{C}]{1,120}$/u.test(name) || !fits(lot, shape)) continue;
      const v = votes.get(name) ?? votes.set(name, new Map()).get(name)!, k = JSON.stringify(shape);
      (v.get(k) ?? v.set(k, new Set()).get(k)!).add(by);
    }
  }
  for (const [name, v] of votes) {
    const [a, b] = [...v].sort((x, y) => y[1].size - x[1].size);
    if (!b || a[1].size > b[1].size) out.set(name, { shape: JSON.parse(a[0]), owners: a[1].size, note: b ? `, others say otherwise (${v.size - 1})` : '' });
  }
  return out;
}
/** no further beyond the lot than it is wide or deep, or 24 m */
function fits(lot: CBuilding, shape: Shape | 0): boolean {
  const s = standing(lot, shape);
  if (!s) return false;
  const [a, b, c] = lot.pts, x = (a.x + c.x) / 2, z = (a.z + c.z) / 2, half = Math.hypot(a.x - c.x, a.z - c.z) / 2, far = half + Math.max(24, Math.hypot(a.x - b.x, a.z - b.z), Math.hypot(b.x - c.x, b.z - c.z));
  return s.every((q) => q.polygons.every((p) => p[0].every(([px, pz]) => Math.hypot(px - x, pz - z) <= far)));
}
