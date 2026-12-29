// The real outline and height of each building type of the first game, seen from above: src/building-shapes.json, made by
// tools/building-shapes.ts from the game's files. A map file only has each building's lot, a rectangle, and its type.
import { ringArea, type XY } from './geo';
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
