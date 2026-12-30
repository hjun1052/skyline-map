// Cities: Skylines II keeps a road's curve and the junction it leads to apart, and the curve may end well before the junction
// (100 m between two halves of a motorway in one shared city). Drawn as they are, such roads have holes.
import type { CityData, CNode, CSeg, Vec3 } from './parse';

const FAR = 80; // metres; more than that is something else than a junction
const LINES = /Path|Wire|Pipe|Line/; // power lines, ship routes and footpaths (which end at a kerb) stay as they are

/** where the straight line from a to b crosses c-d, as a part of a-b; null: it doesn't */
function crossing(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number | null {
  const x = b.x - a.x, z = b.z - a.z, u = d.x - c.x, v = d.z - c.z, by = x * v - z * u;
  if (Math.abs(by) < 1e-6) return null;
  const s = ((c.x - a.x) * v - (c.z - a.z) * u) / by, t = ((c.x - a.x) * z - (c.z - a.z) * x) / by;
  return s >= 0 && s <= 1 && t >= 0 && t <= 1 ? s : null;
}

/** the roads and tracks, each going on in its own direction until it is level with its junction, or meets another one that is part
 *  of it. One that joins from the side stays beside the middle. Done again it changes next to nothing, so a map that is shared may have it done already */
export function joinEnds(city: CityData): CSeg[] {
  const at = new Map<number, CSeg[]>();
  for (const s of city.segs) if (!LINES.test(s.icls) && s.pts.length > 1) for (const n of [s.sn, s.en]) { const l = at.get(n); if (l) l.push(s); else at.set(n, [s]); }
  const on = (s: CSeg, n: CNode | undefined, end: Vec3, prev: Vec3): Vec3 | null => {
    if (!n) return null;
    const l = Math.hypot(end.x - prev.x, end.z - prev.z);
    if (l < 0.01) return null;
    const x = (end.x - prev.x) / l, z = (end.z - prev.z) / l, more = (n.x - end.x) * x + (n.z - end.z) * z;
    if (more < 1 || more > FAR) return null;
    const to = { x: end.x + x * more, y: n.y, z: end.z + z * more };
    let part = 1;
    for (const o of at.get(n.id)!) if (o !== s) for (let i = 1; i < o.pts.length; i++) part = Math.min(part, crossing(end, to, o.pts[i - 1], o.pts[i]) ?? 1);
    return part * more < 1 ? null : { x: end.x + x * more * part, y: end.y + (n.y - end.y) * part, z: end.z + z * more * part };
  };
  return city.segs.map((s) => {
    if (LINES.test(s.icls) || s.pts.length < 2) return s;
    const p = s.pts, a = on(s, city.nodes.get(s.sn), p[0], p[1]), b = on(s, city.nodes.get(s.en), p[p.length - 1], p[p.length - 2]);
    return a || b ? { ...s, pts: [...(a ? [a] : []), ...p, ...(b ? [b] : [])] } : s;
  });
}
