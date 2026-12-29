// Builds src/building-shapes.json: what each building type of the first game looks like from above (outline and height), for
// drawing the map's buildings in their own shape (src/shapes.ts). Read from the game and the Workshop items on this computer,
// for the game's own types and the Workshop types that src/asset-names.json already names. Only outlines and heights go in,
// rounded to 20 cm: no models, no textures. A type in the list that isn't on this computer keeps what it has.
// With --shared, also the Workshop types whose outline came along with a shared city of the site, one line each to look over
// before the list is committed: anyone can send anything. The files are read and dropped, never kept.
//   npm run building-shapes [-- --shared]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { findFolders, nodeDisk } from '../local/folders';
import { Library } from '../local/library';
import { unpackMesh, type Building } from '../src/street/assets';
import type { AssetNames } from '../src/savemap';
import { outlineOf } from '../src/outline';
import { shapeOf, type Shape, type Shapes } from '../src/shapes';
import { unpackCity, unpackMap } from '../src/skycity';
import { agreed, type Sent } from './shared-shapes';

const at = findFolders();
if (!at) throw new Error('Cities: Skylines is not installed here');
const LIST = 'src/building-shapes.json', before: Shapes = existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : { v: 1, shapes: [], at: {} };
const library = new Library(nodeDisk, at);
const known = JSON.parse(readFileSync('src/asset-names.json', 'utf8')) as AssetNames;
const names = new Set([...library.game.prefabs.get('BuildingInfo')!.keys(), ...Object.values(known.buildings).flat(), ...Object.keys(before.at)]);
const mesh = (key: string) => { const d = library.data(key); return d && unpackMesh(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer); };

const all = new Map<string, Shape | 0>(), n = { types: names.size, notHere: 0, noModel: 0, flat: 0, towers: 0, shared: 0 };
for (const name of names) {
  const b = library.prefab('building', name) as Building | null, s = b ? await outlineOf(b, mesh) : shapeOf(before, name);
  if (s === undefined) { if (b) n.noModel++; else n.notHere++; continue; }
  all.set(name, s);
}

if (process.argv.includes('--shared')) {
  const SITE = 'https://skylinemap.app/city/', cities = new Map<string, string>(), sent: Sent[] = [];
  for (let page: number | null = 0, k = 0; page !== null && k < 200; k++) { const d = await (await fetch(`${SITE}gallery${page ? `/${page}` : ''}`)).json() as { cities: { rev: string; by: string }[]; more: number | null }; for (const c of d.cities) cities.set(c.rev, c.by); page = d.more; }
  for (const [rev, by] of cities) {
    const u = await unpackCity(new Uint8Array(await (await fetch(`${SITE}file/${rev}`)).arrayBuffer())).catch(() => null);
    if (u?.outlines) sent.push({ by, outlines: u.outlines, buildings: (await unpackMap(u.map)).buildings });
  }
  for (const [name, { shape, owners, note }] of agreed(sent, (k) => all.has(k))) { all.set(name, shape); n.shared++; console.log(`+ ${name}: ${shape ? `${shape[3] ?? shape[1]} m high` : 'nothing stands'}, from ${owners}${note}`); }
}

const shapes: Shapes = { v: 1, shapes: [], at: {} }, seen = new Map<string, number>();
for (const [name, s] of [...all].sort(([a], [b]) => (a < b ? -1 : 1))) {
  const key = JSON.stringify(s);
  if (!s) n.flat++; else if (s[3]) n.towers++;
  let i = seen.get(key);
  if (i === undefined) seen.set(key, i = shapes.shapes.push(s) - 1);
  shapes.at[name] = i;
}
const text = JSON.stringify(shapes);
writeFileSync(LIST, text + '\n');
console.log({ ...n, known: all.size, shapes: shapes.shapes.length, KB: Math.round(text.length / 1024), gzKB: Math.round(gzipSync(text).length / 1024) });
