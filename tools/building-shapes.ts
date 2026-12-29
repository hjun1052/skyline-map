// Builds src/building-shapes.json: what each building type of the first game looks like from above (outline and height), for
// drawing the map's buildings in their own shape (src/shapes.ts). Read from the game and the Workshop items on this computer,
// for the game's own types and the Workshop types that src/asset-names.json already names. Only outlines and heights go in,
// rounded to 20 cm: no models, no textures.
//   npm run building-shapes
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { findFolders, nodeDisk } from '../local/folders';
import { Library } from '../local/library';
import { unpackMesh, type Building, type MeshData } from '../src/street/assets';
import { passes } from '../src/street/roads';
import type { AssetNames } from '../src/savemap';
import type { Shapes } from '../src/shapes';
import { shapeOfModel } from './outline';

/** a finished building in use: Created, Active, Completed */
const FLAGS = 0x30001;

const at = findFolders();
if (!at) throw new Error('Cities: Skylines is not installed here');
const library = new Library(nodeDisk, at);
const known = JSON.parse(readFileSync('src/asset-names.json', 'utf8')) as AssetNames;
const names = [...new Set([...library.game.prefabs.get('BuildingInfo')!.keys(), ...Object.values(known.buildings).flat()])].sort();

function mesh(key: string): MeshData | null {
  const d = library.data(key);
  return d && unpackMesh(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer);
}

/** the triangles of a building's model, nine numbers each; null where a mesh can't be read */
function triangles(b: Building, all: boolean): number[][] | null {
  const out: number[][] = [];
  const add = (key: string, [px, py, pz]: number[], angle: number) => {
    const m = mesh(key);
    if (!m) return false;
    const c = Math.cos(angle), s = Math.sin(angle), p = m.pos;
    const v = (i: number) => [px + c * p[i * 3] - s * p[i * 3 + 2], py + p[i * 3 + 1], pz + s * p[i * 3] + c * p[i * 3 + 2]];
    for (let i = 0; i < m.index.length; i += 3) out.push([...v(m.index[i]), ...v(m.index[i + 1]), ...v(m.index[i + 2])]);
    return true;
  };
  if (!b.main || !add(b.main.mesh, [0, 0, 0], 0)) return null;
  for (const p of b.parts) if ((all || passes(p.flags, FLAGS, 0)) && !add(p.model.mesh, p.pos, p.angle * Math.PI / 180)) return null;
  return out;
}

const shapes: Shapes = { v: 1, shapes: [], at: {} }, seen = new Map<string, number>();
const n = { types: names.length, notHere: 0, noModel: 0, flat: 0, towers: 0, corners: 0 };
for (const name of names) {
  const b = library.prefab('building', name) as Building | null;
  if (!b) { n.notHere++; continue; }
  // where nothing stands without the parts shown only at times (a building that is one such part), those count too
  let s: Shapes['shapes'][number] | undefined;
  for (const all of b.parts.length ? [false, true] : [false]) {
    let tri: number[][] | null = null;
    try { tri = triangles(b, all); } catch { /* a damaged mesh: not known */ }
    s = tri ? shapeOfModel(tri, b.expandFront ? -b.length : b.length) : undefined;
    if (s) break;
  }
  if (s === undefined) { n.noModel++; continue; }
  const key = JSON.stringify(s);
  if (!s) n.flat++; else { if (s[3]) n.towers++; n.corners += [...s[2], ...(s[4] ?? [])].flat().reduce((k, r) => k + r.length / 2, 0); }
  let i = seen.get(key);
  if (i === undefined) seen.set(key, i = shapes.shapes.push(s) - 1);
  shapes.at[name] = i;
}
const text = JSON.stringify(shapes);
writeFileSync('src/building-shapes.json', text + '\n');
console.log({ ...n, known: Object.keys(shapes.at).length, shapes: shapes.shapes.length, KB: Math.round(text.length / 1024), gzKB: Math.round(gzipSync(text).length / 1024) });
