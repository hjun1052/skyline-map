// The real outline and height of each building type of the first game, seen from above: src/building-shapes.json, made by
// tools/building-shapes.ts from the game's files. A map file only has each building's lot, a rectangle, and its type.
import { ringArea, toLngLat, type XY } from './geo';
import type { CBuilding } from './parse';

/** a polygon's rings, each ring x, z, then the steps from corner to corner, in STEP metres from the model's origin */
export type Packed = number[][][];
/** `at` tells whether the type's outline is known by its place in `shapes`; 0 = nothing stands there (a square, a field).
 *  A shape: the type's own lot depth in cells (negative where extra cells go to the front), height in metres, outline, and
 *  for a tower on a wide base the tower's height and outline */
export type Shape = [cells: number, height: number, outline: Packed, towerHeight?: number, tower?: Packed];
export interface Shapes { v: 1; shapes: (Shape | 0)[]; at: Record<string, number> }
export const STEP = 0.2;

export interface Standing { height: number; polygons: XY[][][] }
/** outlines that aren't in the list, by name: from the player's own game files, or sent along with a shared city */
export type Outlines = [name: string, shape: Shape | 0][];
/** a type's outline; undefined = not known */
export type ShapeOf = (name: string) => Shape | 0 | undefined;
/** The outlines of a type, by name. No prototype is looked at: a name in a stranger's file may be "constructor" */
export function shapeOf(s: Shapes, name: string): Shape | 0 | undefined { return Object.hasOwn(s.at, name) ? s.shapes[s.at[name]] : undefined; }

/** Where a building's outline lies on the map: its corners are in the order the game's exports have, front left first.
 *  [] = nothing stands on the lot; null = not known, or the lot isn't a rectangle */
export function standing(b: CBuilding, shape: Shape | 0 | undefined): Standing[] | null {
  if (shape === undefined || b.pts.length !== 4) return null;
  if (shape === 0) return [];
  const [a, r, c, l] = b.pts, w = Math.hypot(r.x - a.x, r.z - a.z), d = Math.hypot(l.x - a.x, l.z - a.z);
  if (!(w > 1 && d > 1)) return null;
  const cos = (r.x - a.x) / w, sin = (r.z - a.z) / w;
  // the same as in the game (Building.CalculateMeshPosition): a lot deeper than the type's own moves the model
  const shift = (d / 8 - Math.abs(shape[0])) * (shape[0] < 0 ? -4 : 4);
  const x0 = (a.x + c.x) / 2 - sin * shift, z0 = (a.z + c.z) / 2 + cos * shift;
  const place = (p: Packed) => p.map((rings) => rings.map((ring, k) => {
    const out: XY[] = [];
    let x = 0, z = 0;
    for (let i = 0; i < ring.length; i += 2) { x += ring[i] * STEP; z += ring[i + 1] * STEP; out.push([x0 + cos * x - sin * z, z0 + sin * x + cos * z]); }
    out.push(out[0]);
    return ringArea(out) > 0 === (k === 0) ? out : out.reverse();
  }));
  const all = [{ height: shape[1], polygons: place(shape[2]) }];
  if (shape[3] && shape[4]) all.push({ height: shape[3], polygons: place(shape[4]) });
  return all;
}

/** a building as the map draws it: the height and the MultiPolygon of each of its blocks, the one on the ground first; null as for `standing` */
export const blocksOf = (b: CBuilding, shape: Shape | 0 | undefined) => standing(b, shape)?.map((s) => ({ h: s.height, coordinates: s.polygons.map((p) => p.map((r) => r.map(([x, z]) => toLngLat(x, z)))) })) ?? null;
export type Blocks = NonNullable<ReturnType<typeof blocksOf>>;

/** corners of one type: the most in the list has 1,985 */
const CORNERS = 3000;
export const cornersOf = (s: Shape | 0) => (s ? [...s[2], ...(s[4] ?? [])].reduce((n, p) => n + p.reduce((m, r) => m + r.length / 2, 0), 0) : 0);
/** whether something from a stranger's file is an outline that can be drawn */
export function isShape(s: unknown): s is Shape | 0 {
  if (s === 0) return true;
  const tall = (h: unknown) => Number.isInteger(h) && (h as number) >= 1 && (h as number) <= 1500;
  const ring = (r: unknown) => { if (!Array.isArray(r) || r.length < 6 || r.length % 2 || r.length > 2 * CORNERS) return false; const at = [0, 0]; return r.every((v, i) => Number.isInteger(v) && Math.abs(at[i % 2] += v) * STEP <= 1500); };
  const outline = (p: unknown) => Array.isArray(p) && p.length > 0 && p.every((rings) => Array.isArray(rings) && rings.length > 0 && rings.every(ring));
  if (!Array.isArray(s) || (s.length !== 3 && s.length !== 5) || !Number.isInteger(s[0]) || Math.abs(s[0]) > 200 || !tall(s[1]) || !outline(s[2])) return false;
  return (s.length === 3 || (tall(s[3]) && s[3] > s[1] && outline(s[4]))) && cornersOf(s as Shape) <= CORNERS;
}
const isOutline = ([name, shape]: unknown[]) => typeof name === 'string' && name.length <= 300 && isShape(shape);
export const MAX_OUTLINES = 20_000;
/** outlines sent along with a city; anything that is none makes them all void */
export function readOutlines(v: unknown): Outlines {
  if (!Array.isArray(v) || v.length > MAX_OUTLINES || !v.every((o) => Array.isArray(o) && o.length === 2 && isOutline(o))) throw new Error('bad outlines');
  return v as Outlines;
}
/** most a shared city's file may hold of them, as text */
export const OUTLINES_SIZE = 8 << 20;
/** those of them that `readOutlines` takes: one huge model must not make a city's link unreadable */
export function sendable(l: Outlines): Outlines {
  const fine = l.filter(isOutline).slice(0, MAX_OUTLINES);
  let size = 2;
  return fine.filter((o) => (size += JSON.stringify(o).length * 3 + 1) <= OUTLINES_SIZE); // up to three bytes a letter
}
