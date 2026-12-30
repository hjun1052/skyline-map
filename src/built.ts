// The order a city was built in, from one save: the game numbers every road and building as it is placed, from one counter
// (Cities: Skylines) or one for its networks (Cities: Skylines II). The numbers give an order, not dates; what was demolished
// is gone from the save.
import type { CityData } from './parse';

/** when each road, building and line of a map came, in the order of the map's own lists: 1 = first … `last`; 0 = not known */
export interface Built { segs: Int32Array; blds: Int32Array; lines: Int32Array }

/** `seg` and `bld`: the game's number of the i-th road and building, NaN where there is none */
export function builtOrder(city: Pick<CityData, 'segs' | 'buildings' | 'transports'>, seg: (i: number) => number, bld: (i: number) => number): Built {
  const s = Float64Array.from(city.segs, (_, i) => seg(i)), b = Float64Array.from(city.buildings, (_, i) => bld(i));
  // (a line's pieces between two stops are numbered too, but nobody sees one being built)
  const marks = Float64Array.from(new Set([...s.filter((v, i) => v === v && !city.segs[i].path), ...b.filter((v) => v === v)])).sort();
  /** how many of the marks were there by then */
  const place = (v: number) => { if (v !== v) return 0; let lo = 0, hi = marks.length; while (lo < hi) { const m = (lo + hi) >> 1; if (marks[m] <= v) lo = m + 1; else hi = m; } return Math.max(1, lo); };
  const segs = Int32Array.from(s, place), at = new Map(city.segs.map((x, i) => [x.id, i])), leg = new Map(city.segs.flatMap((x, i) => (x.path ? [[x.sn + ',' + x.en, i] as const] : [])));
  const lines = Int32Array.from(city.transports, ({ stops }) => {
    const legs = stops.flatMap((n, i) => leg.get(n + ',' + stops[(i + 1) % stops.length]) ?? []), own = legs.map((i) => segs[i]).filter(Boolean);
    // its first piece; without numbers of its own it can't be older than the newest road it runs on
    return own.length ? own.reduce((a, v) => Math.min(a, v)) : legs.reduce((m, i) => city.segs[i].path!.reduce((a, id) => Math.max(a, segs[at.get(id) ?? -1] ?? 0), m), 0);
  });
  return { segs, blds: Int32Array.from(b, place), lines };
}

const FULL = 2 ** 24;
/** whether this is an order for this map (a file can come from anyone) */
export const isBuilt = (x: any, city: Pick<CityData, 'segs' | 'buildings' | 'transports'>): x is Built => !!x
  && ([['segs', city.segs], ['blds', city.buildings], ['lines', city.transports]] as const).every(([k, l]) => x[k] instanceof Int32Array && x[k].length === l.length && x[k].every((v: number) => v >= 0 && v < FULL));

/** by id, for the page: where nothing is known, a thing comes last */
export function builtById(city: CityData, o: Built) {
  const last = [o.segs, o.blds].reduce((m, l) => l.reduce((a, v) => Math.max(a, v), m), 0), by = (l: { id: number }[], p: Int32Array) => l.map((x, i): [number, number] => [x.id, p[i] || last]);
  return { last, seg: by(city.segs, o.segs), bld: by(city.buildings, o.blds), line: by(city.transports, o.lines) };
}
