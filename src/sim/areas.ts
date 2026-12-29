// Who lives where: the residents of a save added up over squares of 160 m, for the map layers (sim-ui.ts). Built in the
// worker; the page gets the sums, never a citizen's record. Everything is the moment the game saved.
import type { CityNow } from '../parse';
import { ageGroup, education, wealth, CF, type SavePeople } from './citizens';

/** side of a square in metres, and squares per side of the whole map (17,280 m) */
export const AREA_CELL = 160, AREA_RES = 108;
/** shares are shown from this many residents (or people by day and night together) on: a handful of people is no pattern */
export const AREA_MIN = 20;

const COUNTS = ['residents', 'young', 'senior', 'adults', 'graduates', 'wealthy', 'happy', 'day'] as const;
export const AREA_KEYS = ['cell', ...COUNTS] as const;
/** One entry per square with anyone in it. `cell`: z * AREA_RES + x from the south-west corner. */
export interface Areas extends Record<(typeof COUNTS)[number], Uint32Array> {
  // residents: living there, as the building's own panel counts them (no tourists, nobody still moving in). young: children and teens. senior: seniors.
  // adults: young adults and older, of which `graduates` finished all three schools. wealthy: Citizen.Wealth High.
  // happy: sum of their homes' happiness (0-100 each). day: residents of the city who work or study there, or who live
  // there and do neither (an estimate of who is there by day)
  cell: Uint32Array;
}

export type AreaLayer = 'population' | 'young' | 'senior' | 'graduates' | 'wealthy' | 'happy' | 'day';
export const AREA_LAYERS: AreaLayer[] = ['population', 'young', 'senior', 'graduates', 'wealthy', 'happy', 'day'];

/** sums per square, and the square a building is in (null: off the grid, or not on the map) */
function squares(centres: Map<number, [number, number]>, ok: (b: number) => boolean) {
  const slot = new Map<number, number>(), sums: number[][] = [];
  const at = (b: number): number[] | null => {
    const c = ok(b) ? centres.get(b) : undefined;
    if (!c) return null;
    const x = Math.floor(c[0] / AREA_CELL + AREA_RES / 2), z = Math.floor(c[1] / AREA_CELL + AREA_RES / 2);
    if (x < 0 || z < 0 || x >= AREA_RES || z >= AREA_RES) return null;
    const cell = z * AREA_RES + x;
    let i = slot.get(cell);
    if (i === undefined) { slot.set(cell, i = sums.length); sums.push([cell, 0, 0, 0, 0, 0, 0, 0, 0]); }
    return sums[i];
  };
  const done = () => { sums.sort((a, b) => a[0] - b[0]); return Object.fromEntries(AREA_KEYS.map((k, j) => [k, Uint32Array.from(sums, (s) => s[j])])) as unknown as Areas; };
  return { at, done };
}
/** the same from a Cities: Skylines II save (parse.ts CityNow), which has no wealth or finished schools here */
export function areasOfNow({ people, trips }: Pick<CityNow, 'people' | 'trips'>, centres: Map<number, [number, number]>): Areas {
  const { at, done } = squares(centres, () => true);
  for (const b of people) {
    const s = at(b.id);
    if (!s) continue;
    s[1] += b.residents; s[2] += b.young; s[3] += b.senior; s[4] += b.residents - b.young; s[8] += b.residents - b.away;
    if (b.residents) s[7] += b.happy * b.residents;
  }
  for (const r of trips) { const s = at(r.to); if (s) s[8] += r.n; }
  return done();
}
/** `centres`: building centres in metres (people.ts); `ok`: a save building the map matched, the only ones counted */
export function areasOf(p: SavePeople, happiness: Uint8Array, centres: Map<number, [number, number]>, ok: (b: number) => boolean): Areas {
  const { at, done } = squares(centres, ok);
  for (let c = 1; c < p.flags.length; c++) {
    const f = p.flags[c], home = p.home[c];
    if (!f || f & (CF.dead | CF.tourist | CF.movingIn) || !home) continue;
    const s = at(home), age = ageGroup(p.age[c]);
    if (s) {
      s[1]++;
      if (age < 2) s[2]++; else { s[4]++; if (education(f) === 3) s[5]++; }
      if (age === 4) s[3]++;
      if (wealth(f) === 2) s[6]++;
      s[7] += happiness[home];
    }
    const day = at(p.work[c] || p.school[c] || home);
    if (day) day[8]++;
  }
  return done();
}

/** a layer's value: residents for `population`, a share 0-1 otherwise (`day`: 0 = only homes, 0.5 = as many by day as by
 *  night, 1 = only jobs and schools); null where too few people live for a share */
export function areaValue(a: Record<(typeof COUNTS)[number], ArrayLike<number>>, i: number, l: AreaLayer): number | null {
  const n = a.residents[i];
  if (l === 'population') return n || null;
  if (l === 'day') return n + a.day[i] < AREA_MIN ? null : a.day[i] / (n + a.day[i]);
  if (n < AREA_MIN) return null;
  if (l === 'graduates') return a.adults[i] ? a.graduates[i] / a.adults[i] : null;
  return l === 'happy' ? a.happy[i] / n / 100 : a[l][i] / n;
}

/** the same value over the whole city */
export function areaAverage(a: Areas, l: AreaLayer): number | null {
  const sum = Object.fromEntries(COUNTS.map((k) => [k, [a[k].reduce((x, y) => x + y, 0)]])) as unknown as Record<(typeof COUNTS)[number], number[]>;
  return areaValue(sum, 0, l);
}
