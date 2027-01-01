// Reader for Cities: Skylines II saves (.cok): the city straight from the save, no mod needed. Experimental.
//
// A .cok is a zip with <city>.SaveGameData. That holds the game's entities as Zstandard blocks: the component types, the
// systems, the archetypes (which components a group of entities has, and how many entities), then one block per archetype
// with a column per component, then one block per system. An entity's id is its place in that order. Details, and how each
// part was checked against a real save: docs/research/cs2-save.md. Ids here are one more than the save's, whose first entity is
// 0 and whose "none" is -1: 0 means none in our data.
//
// What the map gets: roads, paths and tracks with their real lanes, directions and speed limits; buildings with their lots and
// heights; terrain, water and trees; districts; bus, tram, train and subway lines with the way they drive; and the city at that
// moment (`now`): traffic, zoned land, passengers. Not in a save, so
// not on the map: the game's own (translated) names of streets, districts and buildings the player didn't name.
import { DIRT, MAX_HALF, MAX_SIDE, type CGarden, type CGround, type CArea, type CBuilding, type CityData, type CityNow, type CLane, type CNode, type CSeg, type CSegType, type CTransport, type RoadNow, type Vec3 } from './parse';
import type { OneWayResult } from './oneway';
import { builtOrder } from './built';
import { STEP, type Shape } from './shapes';
import { FormatError, inflate, isZip, zipEntries, areaAt, type Entry, type StopInfo } from './vellummap';
import { USUAL_HALF } from './geo';

// i18n-keys: reading errors, shown translated by the page
void ["This Cities: Skylines II save couldn't be read ({detail}). It may be damaged, or from a newer version of the game."];
// end i18n-keys
const BROKEN = "This Cities: Skylines II save couldn't be read ({detail}). It may be damaged, or from a newer version of the game.";
/** `cs2` is what the player can send us: the save's format number and what went wrong, nothing of the city */
const damaged = (detail: string, cs2 = detail) => new FormatError(BROKEN, { detail, cs2 });

/** a zip with a .SaveGameData in it; one that is cut off is recognised by its first name */
export function isCok(b: Uint8Array): boolean {
  if (!isZip(b)) return false;
  try { return zipEntries(b).some((e) => e.name.endsWith('.SaveGameData')); } catch { return /\.SaveGame/.test(new TextDecoder().decode(b.subarray(30, 286))); }
}

// ------------------------------------------------------------------ the save's tables

/** most bytes one block, and the blocks a map needs together, may unpack to */
const LIMIT = { block: 256 << 20, all: 1024 << 20, blocks: 100_000 }; // (a large city has 1,200 blocks)
const COMPONENT = { tag: 1, enableable: 16, packed: 32 };
interface Archetype { index: number; count: number; /** id of its first entity */ base: number; types: number[]; names: Set<string> }
interface Table { count: number; base: number; has(name: string): boolean; /** a component of `size` bytes, packed `unit` bytes at a time */ col(name: string, size: number, unit?: number): DataView | null; raw(name: string): Uint8Array | null }

/** bytes stored as steps from the one before, all first bytes of the `size`-byte items, then all second bytes, … */
export function unpackColumn(b: Uint8Array, size: number, sum = 0): Uint8Array {
  const n = Math.floor(b.length / size), out = new Uint8Array(n * size);
  for (let k = 0, i = 0; k < size; k++) for (let j = 0; j < n; j++, i++) { sum = (sum + b[i]) & 255; out[j * size + k] = sum; }
  return out;
}
/** a component of exactly this size, or null: for what the map can do without */
const maybe = (t: Table, name: string, size: number) => {
  const n = t.raw(name)?.length;
  if (n !== undefined && n !== t.count * size) missed(name);
  return n === t.count * size ? t.col(name, size) : null;
};
/** what this save has in a layout other than the one known here (one save is read at a time) */
const unread = new Set<string>();
const missed = (what: string, e?: unknown) => { if (!unread.has(what)) console.warn('[atlas] not read: ' + what, e ?? ''); unread.add(what); };
/** the entity a component points to, as our id */
const ref = (v: DataView, at: number) => v.getInt32(at, true) + 1;
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

class Save {
  private blocks: { at: number; packed: number; size: number }[] = [];
  private flags = new Map<string, number>();
  private types: string[] = [];
  private systems: string[] = [];
  archetypes: Archetype[] = [];
  /** number of the save format, which grew with the game's versions */
  readonly format: number;
  private spent = 0;

  constructor(private data: Uint8Array, private unzip: (b: Uint8Array, size: number) => Uint8Array) {
    const v = view(data);
    this.format = v.getUint32(0, true);
    // before 2025 there is no list of tags: the first block follows at once, known by the mark of its Zstandard frame
    let p = 18;
    if (v.getUint32(26, true) !== 0xfd2fb528) { p = 20; for (let tags = v.getUint16(18, true); tags--;) p += 4 + v.getUint32(p, true); }
    while (p < data.length) {
      const size = v.getUint32(p, true), packed = v.getUint32(p + 4, true);
      if (p + 8 + packed > data.length) throw damaged('it ends too early');
      if (this.blocks.push({ at: p + 8, packed, size }) > LIMIT.blocks) throw damaged('it has too many parts');
      p += 8 + packed;
    }
    const names = (b: Uint8Array, flagged: boolean) => {
      const t = view(b), out: string[] = [];
      for (let i = t.getUint32(0, true), q = 4; i--; q += 4 + t.getUint32(q, true)) {
        const at = q + 4 + (flagged ? 1 : 0), full = new TextDecoder().decode(b.subarray(at + 4, at + 4 + t.getUint32(at, true)));
        const name = full.split(',')[0].replace(/^Game\./, '');
        out.push(name); if (flagged) this.flags.set(name, b[q + 4]);
      }
      return out;
    };
    this.types = names(this.block(0), true);
    this.systems = names(this.block(1), false);
    const a = view(this.block(2));
    let base = 1;
    for (let i = 0, q = 4, n = a.getUint32(0, true); i < n; i++) {
      const count = a.getUint32(q + 4, true), types: number[] = [];
      for (let k = a.getUint32(q + 8, true), at = q + 12; k--; at += 4) types.push(a.getUint32(at, true));
      this.archetypes.push({ index: i, count, base, types, names: new Set(types.map((t) => this.types[t])) });
      q += 12 + types.length * 4; base += count;
    }
  }

  private block(i: number): Uint8Array {
    const b = this.blocks[i];
    if (!b) throw damaged('a part is missing');
    if (!b.packed) return new Uint8Array(0);
    if (b.size > LIMIT.block || (this.spent += b.size) > LIMIT.all) throw damaged('it unpacks to too much');
    const out = this.unzip(this.data.subarray(b.at, b.at + b.packed), b.size);
    if (out.length !== b.size) throw damaged('a part has the wrong size');
    return out;
  }

  /** what comes next may unpack as much again: the map is done, and its blocks are gone */
  afresh() { this.spent = 0; }

  /** the block of a system, null when the save has none */
  system(name: string): Uint8Array | null { const i = this.systems.indexOf(name); return i < 0 ? null : this.block(3 + this.archetypes.length + i); }

  /** the entities with all these components, one table per archetype */
  *with(...need: string[]): Generator<Table> {
    for (const a of this.archetypes) if (a.count && need.every((n) => a.names.has(n))) {
      const b = this.block(3 + a.index), v = view(b), cols = new Map<string, Uint8Array>();
      let p = 0;
      for (const t of a.types) {
        const name = this.types[t], f = this.flags.get(name)!;
        if ((f & COMPONENT.tag) && !(f & COMPONENT.enableable)) continue;
        const l = v.getUint32(p, true);
        cols.set(name, b.subarray(p + 4, p + 4 + l)); p += 4 + l;
      }
      if (p !== b.length) throw damaged('a part has the wrong layout');
      yield {
        count: a.count, base: a.base, has: (n) => a.names.has(n), raw: (n) => cols.get(n) ?? null,
        col: (n, size, unit = size) => {
          const c = cols.get(n);
          if (!c) return null;
          if (c.length !== a.count * size) throw damaged(`${n} has an unknown layout`);
          return view(this.flags.get(n)! & COMPONENT.packed ? unpackColumn(c, unit) : c);
        },
      };
    }
  }
  packed(name: string) { return !!((this.flags.get(name) ?? 0) & COMPONENT.packed); }

  /** prefab (asset) name and kind by the entity that stands for it */
  prefabs(): Map<number, { kind: string; name: string }> {
    const b = this.system('Prefabs.PrefabSystem');
    if (!b) throw damaged('no asset list');
    const v = view(b), n = v.getUint32(4, true), out = new Map<number, { kind: string; name: string }>();
    let list: { kind: string; name: string }[] = [];
    for (const id of [16, 0]) try { // newer saves have a 16-byte id after each name
      list = []; let p = 12;
      const text = () => { const [s, end] = textAt(b, p); if (!s || s.length > 1000) throw new RangeError(); p = end; return s; };
      for (let i = 0; i < n; i++) { list.push({ kind: text().split(',')[0].split('.').pop()!, name: text() }); p += id; }
      if (p > b.length) throw new RangeError();
      break;
    } catch (e) { if (!(e instanceof RangeError) || !id) throw damaged('the asset list has an unknown layout'); }
    for (const t of this.with('Prefabs.PrefabData')) { const c = t.col('Prefabs.PrefabData', 4)!; for (let j = 0; j < t.count; j++) { const p = list[c.getInt32(j * 4, true)]; if (p) out.set(t.base + j, p); } }
    return out;
  }

  /** the names the player gave, by entity */
  names(): Map<number, string> {
    const b = this.system('UI.NameSystem'), out = new Map<number, string>();
    if (!b || b.length < 8) return out;
    const v = view(b);
    for (let i = v.getUint32(4, true), p = 8; i-- && p + 8 <= b.length;) {
      const id = ref(v, p);
      const [name, end] = textAt(b, p + 4);
      out.set(id, name.trim());
      p = end;
    }
    return out;
  }
}

// ------------------------------------------------------------------ the map

const PLAYED = 7168; // metres from the middle to the edge of the game's own playable area
/** cells a side of the height maps and of the water */
const SIDE = 4096, WET = 2048;

/** Heights and water depths on a grid of 16 m. The game's own map shows some of the land around it, up to 8640 m; one made larger by a mod shows as much
 *  land around it, and squares of 32 m, 64 m … keep its grid no longer than MAX_SIDE */
function ground(save: Save): { height: Float32Array; water: Float32Array; sea: number; T: number; HALF: number; STEP: number } {
  const t = save.system('Simulation.TerrainSystem'), w = save.system('Simulation.WaterSystem'), bytes = SIDE * SIDE * 2;
  // the world's heights, which not every map has, and the playable map's, each after its width and height. Older saves have a 16-byte id before them
  const layout = t && [20, 4].flatMap((p) => {
    const v = view(t), size = (at: number) => (at + 8 > t.length ? -1 : v.getUint32(at, true) === SIDE && v.getUint32(at + 4, true) === SIDE ? bytes : v.getUint32(at, true) || v.getUint32(at + 4, true) ? -1 : 0);
    const world = size(p), near = p + 8 + world, end = near + 8 + bytes;
    return world >= 0 && size(near) === bytes && end + 40 <= t.length ? [{ wide: world ? view(unpackColumn(t.subarray(p + 8, near), 2)) : null, near: view(unpackColumn(t.subarray(near + 8, end), 2)), end }] : [];
  })[0];
  if (!layout) throw damaged('unknown terrain');
  // then metres of the highest value, and of the lowest; where the playable map begins, how far it goes, and the same of the world
  const { wide, near, end } = layout, f = (k: number) => view(t!).getFloat32(end + k * 4, true), scale = f(0) || 4096, low = f(1), PLAY = f(4) / 2, WORLD = f(8) / 2;
  if (!(PLAY >= 1000 && PLAY < MAX_HALF && WORLD >= PLAY && WORLD < 1e6 && scale > 0 && Math.abs(low) < 1e5)) throw damaged('unknown terrain');
  let STEP_M = 16, HALF = USUAL_HALF;
  if (PLAY > PLAYED) { while (2 * (PLAY + USUAL_HALF - PLAYED) / STEP_M + 3 > MAX_SIDE) STEP_M *= 2; HALF = Math.ceil((PLAY + USUAL_HALF - PLAYED) / STEP_M) * STEP_M; }
  if (HALF > MAX_HALF) throw damaged('unknown terrain');
  const T = 2 * HALF / STEP_M + 1;
  if (!w || view(w).getUint32(20, true) !== WET || w.length < 28 + WET * WET * 16) throw damaged('unknown water');
  const wet = view(unpackColumn(w.subarray(28, 28 + WET * WET * 16), 16));
  const height = new Float32Array(T * T), water = new Float32Array(T * T), at = (o: number, size: number, n: number, v: number) => Math.max(0, Math.min(n - 1, Math.floor((v + o) / size * n)));
  const shore: number[] = [];
  for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
    const x = i * STEP_M - HALF, z = j * STEP_M - HALF, k = j * T + i, inside = Math.abs(x) <= PLAY && Math.abs(z) <= PLAY;
    height[k] = low + (inside || !wide ? near.getUint16((at(PLAY, PLAY * 2, SIDE, z) * SIDE + at(PLAY, PLAY * 2, SIDE, x)) * 2, true) : wide.getUint16((at(WORLD, WORLD * 2, SIDE, z) * SIDE + at(WORLD, WORLD * 2, SIDE, x)) * 2, true)) / 65535 * scale;
    if (!inside && wide) continue; // (without a world map the edge of the playable one goes on)
    const d = wet.getFloat32((at(PLAY, PLAY * 2, WET, z) * WET + at(PLAY, PLAY * 2, WET, x)) * 16, true); // dry land: below zero
    if (d > 0.08) { water[k] = d; if (d > 1) shore.push(height[k] + d); }
  }
  // without a world map the edge goes on outwards, the further the smoother: each place is the mean of as much of the edge as it is away from it
  if (!wide) {
    const lo = Math.ceil((HALF - PLAY) / STEP_M), hi = T - 1 - lo, clamp = (v: number) => Math.max(lo, Math.min(hi, v));
    for (let j = 0; j < T; j++) for (let i = 0; i < T; i++) {
      const ci = clamp(i), cj = clamp(j), dx = Math.abs(i - ci), dz = Math.abs(j - cj), d = Math.max(dx, dz);
      if (!d) continue;
      let sum = 0;
      for (let s = -d; s <= d; s++) sum += height[dx >= dz ? clamp(cj + s) * T + ci : cj * T + clamp(ci + s)];
      height[j * T + i] = sum / (2 * d + 1);
    }
  }
  // the save has water for the playable map only: beyond it, land below the usual water level is under water
  shore.sort((a, b) => a - b);
  const sea = shore.length > 200 ? shore[shore.length >> 1] : 0;
  for (let k = 0; sea && wide && k < T * T; k++) { const x = (k % T) * STEP_M - HALF, z = Math.floor(k / T) * STEP_M - HALF; if (Math.abs(x) > PLAY || Math.abs(z) > PLAY) water[k] = Math.max(0, sea - height[k]); }
  return { height, water, sea, T, HALF, STEP: STEP_M };
}

/** "EU_CommercialLow01_L5_2x6" → "Commercial Low"; names made of words stay as they are */
export const tidy = (n: string) => n.replace(/^(EU|NA|USNE|USSW|UK|FR|DE|JP|CN|KR|SC|[A-Z]{2,4}\d?)_/, '').replace(/_?L\d_\d+x\d+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Za-z])\d+(?=\s|_|$)/g, '$1').replace(/_/g, ' ').trim() || n;

/** which of GROUNDS a surface is, by its asset's name; -1 = none that is drawn (holes, road markings) */
export const groundOf = (n: string) => (/Marking|Clip/i.test(n) ? -1 : /Grass/i.test(n) ? 0 : /Pavement|Concrete|Tiles|Asphalt/i.test(n) ? 1 : /Sand|Agriculture|Forestry|Landfill|Ore |Oil /i.test(n) ? 2 : -1);

/** The walls of a building type from the ground levelled for it (BuildingTerraformData): a rectangle whose corners may be cut out.
 *  `e` holds the left, front, right and back sides, three numbers each: the middle one is the side, a metre
 *  outside the wall, the outer two are where the wall ends at its corners (exactly a metre inside the side where nothing is cut), in
 *  the building's own axes. null = nothing sensible */
export function levelled(e: number[], lot: { w: number; d: number; h: number }): Shape | null {
  const [l0, l, l1, f0, f, f1, r0, r, r1, b0, b, b1] = e.map((v, i) => (i % 3 === 1 ? v + (i < 6 ? 1 : -1) : v));
  if (!e.every(Number.isFinite) || !(r - l >= 2 && b - f >= 2) || l < -lot.w || r > lot.w || f < -lot.d || b > lot.d) return null;
  // cut corners smaller than half a metre are none
  const cut = (x: number, side: number, far: number) => (Math.abs(x - side) < 0.5 || (x - side) * (x - far) > 0 ? side : x);
  const X = [cut(l0, l, r), cut(l1, l, r), cut(r0, r, l), cut(r1, r, l)], Z = [cut(f0, f, b), cut(f1, f, b), cut(b0, b, f), cut(b1, b, f)];
  if (X[0] >= X[2] || X[1] >= X[3] || Z[0] >= Z[2] || Z[1] >= Z[3]) return null;
  const ring: number[] = []; let x = 0, z = 0;
  for (const [u, v] of [[l, Z[0]], [X[0], Z[0]], [X[0], f], [X[2], f], [X[2], Z[1]], [r, Z[1]], [r, Z[3]], [X[3], Z[3]], [X[3], b], [X[1], b], [X[1], Z[2]], [l, Z[2]]]) {
    const a = Math.round(u / STEP), c = Math.round(v / STEP);
    if (!ring.length || a !== x || c !== z) ring.push(a - x, c - z);
    x = a; z = c;
  }
  return [Math.round(lot.d / 8), Math.min(1500, Math.max(1, Math.round(lot.h))), [[ring]]];
}

/** service, sub-service and class as the drawing code (build.ts) knows them from the first game */
export function serviceOf(has: (n: string) => boolean, name: string, grown?: number): [string, string, string] {
  const b = (n: string) => has('Buildings.' + n), level = ` - Level${grown ?? /_L(\d)/.exec(name)?.[1] ?? 1}`;
  if (b('ResidentialProperty') && !b('School')) { const high = /High|Mixed|LowRent/.test(name); return ['Residential', high ? 'ResidentialHigh' : 'ResidentialLow', (/Medium|Mixed/.test(name) ? 'Medium' : high ? 'High' : 'Low') + ' Residential' + level]; }
  if (b('CommercialProperty')) return ['Commercial', /High/.test(name) ? 'CommercialHigh' : 'CommercialLow', 'Commercial' + level];
  if (b('OfficeProperty')) return ['Office', 'OfficeGeneric', 'Office' + level];
  if (b('School') || b('ResearchFacility')) return ['Education', 'None', /University|College/.test(name) ? 'University' : 'School'];
  if (b('DeathcareFacility')) return ['HealthCare', 'None', 'DeathCare Facility'];
  if (b('Hospital')) return ['HealthCare', 'None', 'Healthcare Facility'];
  if (b('Prison')) return ['PoliceDepartment', 'None', 'Prison'];
  if (b('PoliceStation')) return ['PoliceDepartment', 'None', 'Police Facility'];
  if (b('FireStation') || b('EmergencyShelter')) return ['FireDepartment', 'None', 'Fire Facility'];
  if (b('TransportDepot') || (b('TransportStation') && !b('PublicTransportStation'))) return ['PublicTransport', 'None', 'Transport Depot'];
  if (b('TransportStation')) return ['PublicTransport', /Subway/.test(name) ? 'PublicTransportMetro' : /Train/.test(name) ? 'PublicTransportTrain' : /Tram/.test(name) ? 'PublicTransportTram' : /Harbor|Ship|Ferry/.test(name) ? 'PublicTransportShip' : /Air/.test(name) ? 'PublicTransportPlane' : 'PublicTransportBus', 'Transport Station'];
  if (b('Park')) return ['Beautification', 'BeautificationParks', 'Park'];
  if (b('ElectricityProducer') || b('Transformer') || b('Battery')) return ['Electricity', 'None', 'Electricity Facility'];
  if (b('WaterPumpingStation') || b('SewageOutlet')) return ['Water', 'None', 'Water Facility'];
  if (b('GarbageFacility')) return ['Garbage', 'None', 'Garbage Facility'];
  if (b('IndustrialProperty')) return ['Industrial', 'IndustrialGeneric', 'Industrial' + level];
  if (b('ParkingFacility')) return ['Road', 'None', 'Parking Facility'];
  if (b('Signature')) return ['Monument', 'None', 'Landmark'];
  return ['', 'None', 'City Service'];
}

type Lane = CLane & { car: boolean };
const VEHICLE = /Car|Train|Metro|Tram|Bicycle/;
/** a text at p, and where it ends: its length is counted in UTF-16 units, its letters are stored as UTF-8 */
function textAt(b: Uint8Array, p: number): [string, number] {
  let q = p + 4;
  for (let left = view(b).getUint32(p, true); left > 0 && q < b.length; left--) { const c = b[q]; q += c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4; if (c >= 0xf0) left--; }
  return [new TextDecoder().decode(b.subarray(p + 4, q)), q];
}

/** km/h on the game's signs: a save's m/s are twice the real speed (a 40 km/h street says 22.2) */
const SIGN = 1.8;

export async function readCok(bytes: Uint8Array): Promise<CityData> {
  unread.clear();
  let entries: Entry[];
  try { entries = zipEntries(bytes); } catch { throw damaged('it ends too early'); }
  const entry = (end: string) => entries.find((e) => e.name.endsWith(end));
  const main = entry('.SaveGameData');
  if (!main) throw damaged('no city in it');
  if (main.usize > LIMIT.all) throw damaged('it unpacks to too much');
  const { ZSTDDecoder } = await import('three/examples/jsm/libs/zstddec.module.js'), zstd = new ZSTDDecoder();
  await zstd.init();
  let format = 'unknown';
  try {
    const data = await inflate(bytes, main);
    format = String(view(data).getUint32(0, true));
    return build(new Save(data, (b, size) => zstd.decode(b, size)), await about(bytes, entry('.SaveGameMetadata'), main));
  } catch (e) {
    const own = e instanceof FormatError && e.key === BROKEN ? e : damaged('a part cannot be read', String((e as Error)?.message ?? e).slice(0, 200));
    own.params.cs2 = `format ${format}: ${own.params.cs2}`;
    throw own;
  }
}

/** the city's name, and when it was saved (the zip's own clock, which is the player's) */
async function about(bytes: Uint8Array, meta: Entry | undefined, main: Entry): Promise<{ name: string; saved: string }> {
  let name = '';
  try { if (meta && meta.usize < 1 << 20) name = String(JSON.parse(new TextDecoder().decode(await inflate(bytes, meta))).cityName ?? ''); } catch { /* the file's own name will do */ }
  const v = view(bytes), t = v.getUint16(main.start + 10, true), d = v.getUint16(main.start + 12, true), z = (n: number) => String(n).padStart(2, '0');
  return { name: name || main.name.replace(/\.SaveGameData$/, ''), saved: d >> 9 > 40 ? `${1980 + (d >> 9)}-${z((d >> 5) & 15)}-${z(d & 31)}T${z(t >> 11)}:${z((t >> 5) & 63)}:${z((t & 31) * 2)}` : '' };
}

function build(save: Save, { name, saved }: { name: string; saved: string }): CityData {
  const prefabs = save.prefabs(), names = save.names(), { height, water, sea, T, HALF, STEP: cellSize } = ground(save);
  // districts and forests in squares as many times larger than usual (19.2 and 33.75 m) as those of the heights
  const A = Math.round(2 * HALF / 19.2 * 16 / cellSize), DISTRICT = 2 * HALF / A, F = Math.round(2 * HALF / 33.75 * 16 / cellSize);
  const prefabOf = (t: Table) => { const c = t.col('Prefabs.PrefabRef', 4); return (j: number) => (c && prefabs.get(ref(c, j * 4))) || { kind: '', name: '' }; };
  const vec = (c: DataView, o: number): Vec3 => { const p = { x: c.getFloat32(o, true), y: c.getFloat32(o + 4, true), z: c.getFloat32(o + 8, true) }; if (!Number.isFinite(p.x + p.y + p.z)) throw damaged('a place is not a number'); return p; };
  const owners = new Map<number, number>();

  /** the corners of each area of a table, in its order */
  function* outlinesIn(t: Table) {
    const raw = t.raw('Areas.Node')!, all = save.packed('Areas.Node') ? null : raw;
    if (!all && raw.length < t.count * 4) throw damaged('areas have an unknown layout');
    const head = raw.subarray(0, t.count * 4), counts = view(unpackColumn(head, 4)), pts = view(all ?? unpackColumn(raw.subarray(t.count * 4), 16, head.reduce((a, b) => (a + b) & 255, 0)));
    for (let j = 0, p = 0; j < t.count; j++) {
      let n: number;
      if (all) { n = pts.getInt32(p, true); p += 4; } else n = counts.getInt32(j * 4, true);
      if (n < 0 || p + n * 16 > pts.byteLength) throw damaged('areas have an unknown layout');
      yield [j, Array.from({ length: n }, (_, k) => vec(pts, p + k * 16))] as const;
      p += n * 16;
    }
  }

  // districts: numbered 1, 2, … for our grid (entity ids don't fit it)
  const districts: CArea[] = [], unnamed = { districts: [] as number[], parks: [], lines: [] as { id: number; kind: string; n: number }[] }; // (`inWords` in savemap.ts)
  let districtGrid: Uint8Array | undefined;
  for (const t of save.with('Areas.District', 'Areas.Node')) {
    for (const [j, ring] of outlinesIn(t)) {
      const n = ring.length, id = districts.length + 1;
      if (n < 3) continue;
      // cells inside, row by row: crossings of the outline with the row's middle
      const cells = id < 256 ? (districtGrid ??= new Uint8Array(A * A * 8)) : null;
      let sx = 0, sz = 0, in_ = 0;
      for (let r = 0; r < A; r++) {
        const z = (r + 0.5) * DISTRICT - HALF, xs: number[] = [];
        ring.forEach((a, k) => { const b = ring[(k + 1) % n]; if (a.z > z !== b.z > z) xs.push(a.x + (z - a.z) / (b.z - a.z) * (b.x - a.x)); });
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) for (let c = Math.max(0, Math.ceil((xs[k] + HALF) / DISTRICT - 0.5)); c < A && (c + 0.5) * DISTRICT - HALF < xs[k + 1]; c++) {
          sx += (c + 0.5) * DISTRICT - HALF; sz += z; in_++;
          if (cells) { const o = (r * A + c) * 8; cells[o] = id; cells[o + 4] = 255; }
        }
      }
      if (!names.get(t.base + j)) unnamed.districts.push(id);
      districts.push({ id, name: names.get(t.base + j) || `District ${id}`, x: in_ ? sx / in_ : ring[0].x, y: ring[0].y, z: in_ ? sz / in_ : ring[0].z });
    }
  }
  const distAt = (p: Vec3) => (districtGrid ? areaAt(districtGrid, p.x, p.z, HALF) : 0);

  // networks: nodes, then edges with the middle line's curve
  const nodes = new Map<number, CNode>(), pos = new Map<number, { p: Vec3; elev: number }>();
  for (const t of save.with('Net.Node')) {
    const c = t.col('Net.Node', 28)!, e = t.col('Net.Elevation', 8);
    for (let j = 0; j < t.count; j++) pos.set(t.base + j, { p: vec(c, j * 28), elev: e ? (e.getFloat32(j * 8, true) + e.getFloat32(j * 8 + 4, true)) / 2 : 0 });
  }
  const segs: CSeg[] = [], edges = new Map<number, { seg: CSeg; road: boolean; mid: Vec3; dir: [number, number]; lanes: Lane[]; speed: [number, number] }>();
  const curveAt = (c: DataView, o: number, s: number): Vec3 => {
    const w = [(1 - s) ** 3, 3 * s * (1 - s) ** 2, 3 * s * s * (1 - s), s ** 3], q = [0, 12, 24, 36].map((k) => vec(c, o + k));
    return { x: q.reduce((a, p, k) => a + p.x * w[k], 0), y: q.reduce((a, p, k) => a + p.y * w[k], 0), z: q.reduce((a, p, k) => a + p.z * w[k], 0) };
  };
  const streets = new Map<number, string>(); // edge → the name the player gave its street
  if (names.size) for (const t of save.with('Net.AggregateElement')) {
    const raw = t.raw('Net.AggregateElement')!, v = view(raw);
    for (let j = 0, p = 0; j < t.count && p + 4 <= raw.length; j++) { const n = v.getInt32(p, true), nm = names.get(t.base + j); if (nm) for (let k = 0; k < n; k++) streets.set(ref(v, p + 4 + k * 4), nm); p += 4 + n * 4; }
  }
  const ICLS: [RegExp, string][] = [[/Subway/, 'Metro Track'], [/Tram/, 'Tram Track'], [/Train/, 'Train Track']];
  for (const t of save.with('Net.Edge', 'Net.Curve')) {
    if (t.has('Net.Marker')) continue; // invisible paths across lots and car parks
    const e = t.col('Net.Edge', 8)!, c = curves(t), prefab = prefabOf(t);
    for (let j = 0; j < t.count; j++) {
      const p = prefab(j), id = t.base + j, sn = ref(e, j * 8), en = ref(e, j * 8 + 4), a = pos.get(sn), b = pos.get(en);
      if (!a || !b) continue;
      const kind = p.kind, icls = kind === 'TrackPrefab' ? ICLS.find(([re]) => re.test(p.name))?.[1] ?? 'Train Track' : kind === 'WaterwayPrefab' ? 'Ship Path' : kind === 'PowerLinePrefab' ? 'Electricity Wire' : kind === 'PipelinePrefab' ? 'Water Pipe' : kind === 'PathwayPrefab' ? 'Pedestrian Path' : /^Highway/.test(p.name) ? 'Highway' : '';
      const o = j * 48, first = vec(c, o), last = vec(c, o + 36), length = Math.hypot(last.x - first.x, last.z - first.z), mid = curveAt(c, o, 0.5);
      // (three places: the middle of an S lies on the straight line too)
      const off = (s: number) => { const p = curveAt(c, o, s), on = (a: number, b: number) => a + (b - a) * s; return Math.hypot(on(first.x, last.x) - p.x, on(first.z, last.z) - p.z) < 0.3 && Math.abs(on(first.y, last.y) - p.y) < 0.5; };
      const straight = off(0.25) && off(0.5) && off(0.75), steps = straight ? 1 : Math.min(24, Math.max(4, Math.ceil(length / 12)));
      const seg: CSeg = { id, sn, en, icls, width: 8, name: p.name, customName: streets.get(id) ?? '', pts: Array.from({ length: steps + 1 }, (_, k) => curveAt(c, o, k / steps)), path: null };
      segs.push(seg);
      edges.set(id, { seg, road: kind === 'RoadPrefab', mid, dir: [last.x - first.x, last.z - first.z], lanes: [], speed: [0, 0] });
      const srv = kind === 'RoadPrefab' ? 'Road' : kind === 'TrackPrefab' ? 'PublicTransport' : kind === 'PathwayPrefab' ? 'Beautification' : kind === 'WaterwayPrefab' ? 'PublicTransport' : 'Electricity';
      for (const [nid, n] of [[sn, a], [en, b]] as const) if (!nodes.has(nid) || srv === 'Road') nodes.set(nid, { id: nid, ...n.p, ug: n.elev < -6, srv, subsrv: 'None', dist: distAt(n.p), og: Math.abs(n.elev) < 1, elev: 0 });
    }
  }

  // lanes: each lane is an entity of its own that knows its road, its line and (cars) its speed limit
  const laneRoad = new Map<number, number>(); // lane → road, for the lines' routes
  for (const t of save.with('Net.Lane', 'Net.Curve', 'Common.Owner')) {
    const o = t.col('Common.Owner', 4)!;
    for (let j = 0; j < t.count; j++) { const id = ref(o, j * 4); if (edges.has(id)) laneRoad.set(t.base + j, id); }
    const car = t.col('Net.CarLane', 27), track = t.has('Net.TrackLane'), foot = t.has('Net.PedestrianLane');
    if (!t.has('Net.EdgeLane') || t.has('Net.MasterLane') || !(car || track || foot)) continue; // (a master stands for the lanes of one direction together)
    const c = curves(t), prefab = prefabOf(t);
    for (let j = 0; j < t.count; j++) {
      const e = edges.get(ref(o, j * 4));
      if (!e) continue;
      const nm = prefab(j).name, m = curveAt(c, j * 48, 0.5), L = Math.hypot(...e.dir) || 1, a = vec(c, j * 48), b = vec(c, j * 48 + 36);
      const side = ((m.x - e.mid.x) * e.dir[1] - (m.z - e.mid.z) * e.dir[0]) / L, ahead = (b.x - a.x) * e.dir[0] + (b.z - a.z) * e.dir[1] >= 0;
      const bike = /Bicycle|Bike/.test(nm), v = car ? car.getFloat32(j * 27 + 12, true) : 0, w = Number(/ (\d(?:\.\d)?)(?= |$)/.exec(nm)?.[1]) || 3;
      const lane: Lane = foot ? { type: 'Pedestrian', vType: 'None', dir: 'Both', pos: side, width: w, speed: 0, car: false }
        : { type: car && /Public Transport/.test(nm) ? 'TransportVehicle' : 'Vehicle', vType: track ? (/Subway/.test(nm) ? 'Metro' : /Tram/.test(nm) ? 'Tram' : 'Train') : bike ? 'Bicycle' : 'Car', dir: /Twoway/.test(nm) ? 'Both' : ahead ? 'Forward' : 'Backward', pos: side, width: w, speed: v > 0 && v < 200 ? v * SIGN / 50 : 0, car: !!car && !bike };
      // a lane cut in pieces (a crossing in the middle of a road) is one lane
      if (e.lanes.some((l) => l.vType === lane.vType && l.dir === lane.dir && l.type === lane.type && Math.abs(l.pos - side) < 1)) continue;
      e.lanes.push(lane);
      if (lane.car && v > 0 && v < 200) { const k = ahead ? 0 : 1; e.speed[k] = Math.max(e.speed[k], v / 2); }
    }
  }

  // one road type per asset and lane layout: an asset's usual layout has its plain name
  const segTypes = new Map<string, CSegType>(), carSpeed = new Map<number, [number | null, number | null]>(), byAsset = new Map<string, Map<string, CSeg[]>>();
  const oneway: OneWayResult = { dir: new Map(), source: new Map(), truth: new Map(), stats: { oneway: 0, groups: 0, conflicts: 0, bySource: { transit: 0, keepright: 0, prior: 0, exact: 0 } } };
  for (const { seg, lanes, speed, road } of edges.values()) {
    lanes.sort((a, b) => a.pos - b.pos);
    if (lanes.length) seg.width = Math.round((Math.max(...lanes.map((l) => l.pos + l.width / 2)) - Math.min(...lanes.map((l) => l.pos - l.width / 2))) * 10) / 10;
    const key = lanes.map((l) => l.type[0] + l.vType + l.dir[0]).join(), m = byAsset.get(seg.name) ?? byAsset.set(seg.name, new Map()).get(seg.name)!;
    (m.get(key) ?? m.set(key, []).get(key)!).push(seg);
    if (road && (speed[0] || speed[1])) carSpeed.set(seg.id, [speed[0] || null, speed[1] || null]);
    // one-way is for cars: a bus, bicycle or tram lane against them doesn't open the road to them
    const cars = lanes.filter((l) => l.vType === 'Car'), open = cars.filter((l) => l.type === 'Vehicle');
    const dirs = new Set((open.length ? open : cars.length ? cars : lanes.filter((l) => VEHICLE.test(l.vType))).map((l) => l.dir));
    if (dirs.size === 1 && !dirs.has('Both')) { oneway.dir.set(seg.id, dirs.has('Forward') ? 1 : -1); oneway.source.set(seg.id, 'exact'); oneway.stats.oneway++; oneway.stats.groups++; oneway.stats.bySource.exact++; }
  }
  for (const [asset, layouts] of byAsset) [...layouts.values()].sort((a, b) => b.length - a.length).forEach((list, i) => {
    const type = i ? `${asset} (${i + 1})` : asset, lanes = edges.get(list[0].id)!.lanes.map(({ car: _, ...l }) => l);
    segTypes.set(type, { name: type, highway: /^Highway|- Highway/.test(asset) || lanes.some((l) => l.speed > 1.8), lanes });
    for (const s of list) s.name = type;
  });

  // buildings: the lot is the asset's, in 8 m cells; the height is the model's
  const size = new Map<number, { w: number; d: number; h: number }>();
  for (const t of save.with('Prefabs.ObjectGeometryData')) { const g = t.raw('Prefabs.ObjectGeometryData')!, z = g.length / t.count, v = view(g); if (z < 24) continue; for (let j = 0; j < t.count; j++) { const o = j * z, f = (k: number) => v.getFloat32(o + k * 4, true); size.set(t.base + j, { w: f(3) - f(0), d: f(5) - f(2), h: f(4) }); } }
  for (const t of save.with('Prefabs.BuildingData')) { const g = t.raw('Prefabs.BuildingData')!, z = g.length / t.count, v = view(g); for (let j = 0; j < t.count; j++) { const s = size.get(t.base + j); if (s) { s.w = v.getInt32(j * z, true) * 8; s.d = v.getInt32(j * z + 4, true) * 8; } } }
  const levels = new Map<number, number>(); // of the assets that grow on zoned land
  for (const t of save.with('Prefabs.SpawnableBuildingData')) { const c = maybe(t, 'Prefabs.SpawnableBuildingData', 5); if (c) for (let j = 0; j < t.count; j++) { const l = c.getUint8(j * 5 + 4); if (l >= 1 && l <= 5) levels.set(t.base + j, l); } }
  // the ground the game levels under a type is the shape of its walls
  const shapes = new Map<number, Shape>();
  try {
    for (const t of save.with('Prefabs.BuildingTerraformData')) { const g = t.raw('Prefabs.BuildingTerraformData')!, z = g.length / t.count, v = view(g); if (z < 48) continue; for (let j = 0; j < t.count; j++) { const s = size.get(t.base + j), l = s && levelled(Array.from({ length: 12 }, (_, k) => v.getFloat32(j * z + k * 4, true)), s); if (l) shapes.set(t.base + j, l); } }
  } catch (e) { missed('outlines', e); }
  const buildings: CBuilding[] = [];
  for (const t of save.with('Buildings.Building', 'Objects.Transform', 'Prefabs.PrefabRef')) {
    const c = t.col('Objects.Transform', 28)!, asset = t.col('Prefabs.PrefabRef', 4)!, own = t.col('Common.Owner', 4), prefab = prefabOf(t);
    for (let j = 0; j < t.count; j++) {
      const s = size.get(ref(asset, j * 4)), p = vec(c, j * 28), n = prefab(j).name, id = t.base + j;
      if (!s || !(s.w > 0 && s.d > 0 && s.w < 4000 && s.d < 4000) || Math.abs(p.x) > HALF || Math.abs(p.z) > HALF) continue; // (a mod may leave things far off the map)
      const [qx, qy, qz, qw] = [12, 16, 20, 24].map((k) => c.getFloat32(j * 28 + k, true)), cos = 1 - 2 * (qy * qy + qx * qx), sin = 2 * (qw * qy + qx * qz);
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => { const x = a * s.w / 2, z = b * s.d / 2; return { x: p.x + x * cos + z * sin, y: p.y, z: p.z - x * sin + z * cos }; });
      const shape = shapes.get(ref(asset, j * 4)), [srv, subsrv, icls] = serviceOf(t.has, n, levels.get(ref(asset, j * 4))), parent = own ? ref(own, j * 4) : 0;
      if (parent) owners.set(id, parent);
      buildings.push({ id, name: tidy(n), myname: names.get(id) ?? '', srv, subsrv, icls, parent, sub: 0, pts, ...(s.h > 0 && s.h < 1500 ? { height: s.h } : {}), ...(shape && { shape }) });
    }
  }
  const isBuilding = new Set(buildings.map((b) => b.id));
  for (const b of buildings) if (!isBuilding.has(b.parent)) b.parent = 0;

  // the order everything was built in: the networks are numbered, and so are the small ones a building brings along
  const numbered = new Map<number, number>(), roadOf = new Map<number, number>();
  try {
    for (const t of save.with('Net.BuildOrder', 'Net.Edge')) {
      const o = maybe(t, 'Net.BuildOrder', 8), own = t.col('Common.Owner', 4);
      if (o) for (let j = 0; j < t.count; j++) {
        const no = o.getUint32(j * 8, true); numbered.set(t.base + j, no);
        let b = own ? ref(own, j * 4) : 0; for (let up = 0; b && !isBuilding.has(b) && up < 20; up++) b = owners.get(b) ?? 0;
        if (b) numbered.set(b, Math.min(no, numbered.get(b) ?? Infinity));
      }
    }
    for (const t of save.with('Buildings.Building')) { const z = t.raw('Buildings.Building')!.length / t.count, c = z >= 4 ? maybe(t, 'Buildings.Building', z) : null; if (c) for (let j = 0; j < t.count; j++) roadOf.set(t.base + j, ref(c, j * z)); }
  } catch (e) { missed('building order', e); numbered.clear(); }
  /** a building without a number came with its road, or with the building it is a part of: it can't be older */
  const numberOf = (b: CBuilding | undefined): number => (b ? numbered.get(b.id) ?? numbered.get(roadOf.get(b.id) ?? 0) ?? numbered.get(b.parent) ?? numbered.get(roadOf.get(b.parent) ?? 0) ?? (/^Ruins /.test(b.name) ? 0 : NaN) : NaN); // (ruins come with the map)

  // grass, paving and soil around them
  const cover: CGround[] = [];
  try {
    for (const t of save.with('Areas.Surface', 'Areas.Node', 'Prefabs.PrefabRef')) {
      const prefab = prefabOf(t);
      for (const [j, ring] of outlinesIn(t)) { const kind = groundOf(prefab(j).name); if (kind >= 0 && ring.length > 2 && ring.every((p) => Math.abs(p.x) <= HALF && Math.abs(p.z) <= HALF)) cover.push({ kind, ring: ring.map((p) => [p.x, p.z]) }); }
    }
  } catch (e) { missed('ground', e); cover.length = 0; }

  // stops: where they stand, and the station they belong to
  const stops = new Map<number, { p: Vec3; station?: number }>(), stopInfo = new Map<number, StopInfo>();
  for (const t of save.with('Routes.TransportStop', 'Objects.Transform')) {
    const c = t.col('Objects.Transform', 28)!, own = t.col('Common.Owner', 4);
    for (let j = 0; j < t.count; j++) { let o = own ? ref(own, j * 4) : 0; for (let up = 0; owners.has(o) && up < 20; up++) o = owners.get(o)!; stops.set(t.base + j, { p: vec(c, j * 28), station: isBuilding.has(o) ? o : undefined }); }
  }

  // lines: way points and the stretches between them, in order
  interface Line { points: { i: number; stop: number; p: Vec3 }[]; ways: Map<number, number[]> }
  const lines = new Map<number, Line>(), line = (id: number) => lines.get(id) ?? lines.set(id, { points: [], ways: new Map() }).get(id)!;
  for (const t of save.with('Routes.Waypoint', 'Routes.Position', 'Common.Owner')) {
    const i = t.col('Routes.Waypoint', 4)!, c = t.col('Routes.Position', 12)!, o = t.col('Common.Owner', 4)!, at = t.col('Routes.Connected', 4);
    for (let j = 0; j < t.count; j++) line(ref(o, j * 4)).points.push({ i: i.getInt32(j * 4, true), stop: at ? ref(at, j * 4) : 0, p: vec(c, j * 12) });
  }
  for (const t of save.with('Routes.Segment', 'Pathfind.PathElement', 'Common.Owner')) {
    const i = t.col('Routes.Segment', 4)!, o = t.col('Common.Owner', 4)!, all = paths(t.raw('Pathfind.PathElement')!, t.count);
    for (let j = 0; j < t.count; j++) line(ref(o, j * 4)).ways.set(i.getInt32(j * 4, true), all?.[j] ?? []);
  }
  const transports: CTransport[] = [];
  let leg = -1;
  for (const t of save.with('Routes.TransportLine', 'Prefabs.PrefabRef')) {
    const color = t.raw('Routes.Color'), number = t.col('Routes.RouteNumber', 4), prefab = prefabOf(t);
    for (let j = 0; j < t.count; j++) {
      const id = t.base + j, type = prefab(j).name, l = lines.get(id);
      if (!l || /Cargo/.test(type)) continue;
      l.points.sort((a, b) => a.i - b.i);
      const at = l.points.flatMap((p, k) => (p.stop ? [{ ...p, k }] : []));
      for (const s of at) {
        const known = stops.get(s.stop), p = known?.p ?? s.p;
        nodes.set(s.stop, { id: s.stop, ...p, ug: false, srv: 'PublicTransport', subsrv: 'None', dist: distAt(p), og: false, elev: 0 });
        if (names.has(s.stop) || known?.station) stopInfo.set(s.stop, { name: names.get(s.stop), stationId: known?.station });
      }
      at.forEach((a, n) => {
        const b = at[(n + 1) % at.length], path: number[] = [];
        if (at.length < 2) return;
        for (let k = a.k; k !== b.k; k = (k + 1) % l.points.length) for (const lane of l.ways.get(l.points[k].i) ?? []) { const r = laneRoad.get(lane); if (r !== undefined && r !== path[path.length - 1]) path.push(r); }
        segs.push({ id: leg--, sn: a.stop, en: b.stop, icls: type, width: 0, name: type, customName: '', pts: [a.p, b.p], path: path.length ? path : null });
      });
      const c = color ? [0, 1, 2].map((k) => color[j * 4 + k]) : [90, 90, 90];
      const kind = type.replace(/^Passenger | Line$/g, ''), no = number?.getInt32(j * 4, true);
      if (!names.get(id) && no !== undefined) unnamed.lines.push({ id, kind, n: no });
      transports.push({ id, name: names.get(id) || `${kind} ${no ?? ''}`.trim(), type, color: c as [number, number, number], stops: at.map((s) => s.stop) });
    }
  }

  const forest = new Uint8Array(F * F), fcell = (HALF * 2) / F;
  for (const t of save.with('Objects.Tree', 'Objects.Transform')) {
    const c = t.col('Objects.Transform', 28)!;
    for (let j = 0; j < t.count; j++) { const x = Math.floor((c.getFloat32(j * 28, true) + HALF) / fcell), z = Math.floor((c.getFloat32(j * 28 + 8, true) + HALF) / fcell); if (x >= 0 && z >= 0 && x < F && z < F) forest[z * F + x] = Math.min(255, forest[z * F + x] + 60); }
  }

  // trees, bushes, fences and hedges one by one; those out in the woods are in `forest`
  let garden: CGarden | undefined;
  try {
    save.afresh();
    const gcell = 32, stride = Math.ceil((HALF * 2) / gcell) + 2;
    const l: Record<keyof CGarden, number[][]> = { trees: [], bushes: [], fences: [], hedges: [] }, near = new Set<number>(), cell = (x: number, z: number) => Math.floor((x + HALF) / gcell) * stride + Math.floor((z + HALF) / gcell);
    for (const b of buildings) for (const p of b.pts) for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) near.add(cell(p.x + i * gcell, p.z + j * gcell));
    const put = (k: keyof CGarden, ...v: number[]) => { if (v.every((x) => Math.abs(x) <= HALF)) l[k].push(v.map((x) => Math.round(x * 10))); };
    for (const t of save.with('Objects.Tree', 'Objects.Transform', 'Prefabs.PrefabRef')) {
      if (t.has('Common.Overridden')) continue; // (something was built over them)
      const c = t.col('Objects.Transform', 28)!, prefab = prefabOf(t), owned = t.has('Common.Owner');
      for (let j = 0; j < t.count; j++) { const p = vec(c, j * 28); if (owned || near.has(cell(p.x, p.z))) put(/Bush|Flower|Shrub/i.test(prefab(j).name) ? 'bushes' : 'trees', p.x, p.z); }
    }
    for (const t of save.with('Net.Lane', 'Net.Curve', 'Prefabs.PrefabRef')) {
      if (t.has('Common.Overridden')) continue;
      const c = curves(t), prefab = prefabOf(t);
      for (let j = 0; j < t.count; j++) {
        const n = prefab(j).name, k = /Hedge/i.test(n) ? 'hedges' : /Fence/i.test(n) ? 'fences' : null; if (!k) continue;
        const o = j * 48, a = vec(c, o), b = vec(c, o + 36), m = curveAt(c, o, 0.5), bends = Math.hypot(m.x - (a.x + b.x) / 2, m.z - (a.z + b.z) / 2) > 0.3, steps = bends ? 6 : 1;
        for (let i = 0; i < steps; i++) { const p = i ? curveAt(c, o, i / steps) : a, q = i + 1 < steps ? curveAt(c, o, (i + 1) / steps) : b; put(k, p.x, p.z, q.x, q.z); }
      }
    }
    // neighbours after each other: a shared city's file stays smaller
    const flat = (v: number[][]) => Int32Array.from(v.sort((a, b) => cell(a[0] / 10, a[1] / 10) - cell(b[0] / 10, b[1] / 10) || a[0] - b[0]).flat());
    garden = { trees: flat(l.trees), bushes: flat(l.bushes), fences: flat(l.fences), hedges: flat(l.hedges) };
  } catch (e) { missed('gardens', e); }

  let right = 0; // cars that go the way the road was drawn are on its right
  for (const e of edges.values()) for (const l of e.lanes) if (l.car && l.dir !== 'Both') right += Math.sign(l.pos) * (l.dir === 'Forward' ? 1 : -1);
  const left = right < 0;
  let now: CityNow | undefined;
  try { save.afresh(); now = nowOf(save, prefabs, transports, segs, buildings); now.left = left; if (HALF > USUAL_HALF) delete now.pollution; /* its squares are laid over the game's own map; how a mod lays them over a larger one isn't known */ } catch (e) { missed('city data', e); }

  return {
    name: name || 'Untitled city', generated: saved, seaLevel: sea, nodes, segs, buildings, segTypes, districts, parks: [], transports, height, water, terrainSize: T, ...(HALF > USUAL_HALF && { half: HALF }), forest, forestSize: F,
    extras: { source: 'cs2', caps: { lanes: true, buildingParts: true }, producer: 'Cities: Skylines II', districtGrid, districtStats: new Map(), stopInfo, oneway, carSpeed, inferredLegs: new Set(), factsOnly: new Set(), left, unnamed, ...(unread.size && { unread: [...unread] }), ...(now && { now }), ...(cover.length && { ground: cover }), ...(garden && { garden }), ...(numbered.size && { built: builtOrder({ segs, buildings, transports }, (i) => numbered.get(segs[i].id) ?? NaN, (i) => numberOf(buildings[i])) }) },
  };
}

/** the city at the moment of the save. A part whose layout is another stays empty: the map doesn't need it */
function nowOf(save: Save, prefabs: Map<number, { kind: string; name: string }>, transports: CTransport[], segs: CSeg[], buildings: CBuilding[]): CityNow {
  const now: CityNow = { year: 0, left: false, roads: [], lines: [], waiting: [], vehicles: [], zones: [], people: [], trips: [], past: [] };
  let time = -1; // year × 12 + month, and how much of that month is over
  const part = (what: string, f: () => void) => { try { f(); } catch (e) { missed(what, e); } };

  part('date', () => {
    const s = save.system('Simulation.SimulationSystem');
    // a day of the game is a month of its calendar
    for (const t of save.with('Common.TimeData')) { const c = maybe(t, 'Common.TimeData', 11); if (c && s && s.length >= 8) { time = c.getInt32(4, true) * 12 + c.getUint8(8) + (view(s).getUint32(4, true) - c.getUint32(0, true)) / 262144 + (c.getUint8(9) + c.getUint8(10) / 60) / 24; now.year = Math.floor(time / 12); } }
  });

  // traffic: eight sums of time, then eight of way, around 0:00, 6:00, 12:00 and 18:00 (and twice, not once per
  // direction: that is in the lanes, four sums each). Way ÷ time is 1 for a car nobody holds up
  part('traffic', () => {
    const roads: (RoadNow & { way: number })[] = [], slowed = (time: number, way: number) => (time > 0 && way > 0 && way <= time * 1.01 ? Math.max(0, Math.round(100 * (1 - way / time))) : -1);
    const heads = new Map(segs.map((s) => { const a = s.pts[0], b = s.pts[s.pts.length - 1]; return [s.id, [b.x - a.x, b.z - a.z]]; })), sides = new Map<number, Float64Array>(); // road → per direction 4 × time, 4 × way
    part('traffic by direction', () => {
      for (const t of save.with('Net.LaneFlow', 'Net.EdgeLane', 'Net.Curve', 'Common.Owner')) {
        const c = maybe(t, 'Net.LaneFlow', 40), o = maybe(t, 'Common.Owner', 4);
        if (!c || !o || t.has('Net.MasterLane')) continue;
        const v = curves(t);
        for (let j = 0; j < t.count; j++) {
          const id = ref(o, j * 4), h = heads.get(id);
          if (!h) continue;
          const at = (k: number) => v.getFloat32(j * 48 + k, true), k = (at(36) - at(0)) * h[0] + (at(44) - at(8)) * h[1] >= 0 ? 0 : 8;
          const x = sides.get(id) ?? sides.set(id, new Float64Array(16)).get(id)!;
          for (let q = 0; q < 8; q++) x[k + q] += c.getFloat32(j * 40 + q * 4, true);
        }
      }
    });
    for (const t of save.with('Net.Road', 'Net.Edge')) {
      const c = maybe(t, 'Net.Road', 65);
      if (c) for (let j = 0; j < t.count; j++) {
        const id = t.base + j, sum = (o: number) => [0, 1, 2, 3].map((q) => c.getFloat32(j * 65 + o + q * 4, true) + c.getFloat32(j * 65 + o + 16 + q * 4, true)), all = (v: ArrayLike<number>, o = 0) => v[o] + v[o + 1] + v[o + 2] + v[o + 3];
        const time = sum(0), way = sum(32), slow = slowed(all(time), all(way)), h = heads.get(id);
        if (slow < 0) continue;
        // both ways together make the road's own value; where the lanes tell something else (rebuilt since), they are left out
        let x = sides.get(id);
        const both = x ? slowed(all(x) + all(x, 8), all(x, 4) + all(x, 12)) : -1;
        if (both < 0 || Math.abs(both - slow) > 10) x = undefined;
        const r = { id, slow, way: all(way), head: h ? (Math.round(Math.atan2(h[1], h[0]) / (Math.PI / 4)) + 8) % 8 : 0, f: x ? slowed(all(x), all(x, 4)) : -1, b: x ? slowed(all(x, 8), all(x, 12)) : -1 } as RoadNow & { way: number };
        for (const q of [0, 1, 2, 3] as const) { r[`t${q}`] = slowed(time[q], way[q]); r[`f${q}`] = x ? slowed(x[q], x[4 + q]) : -1; r[`b${q}`] = x ? slowed(x[8 + q], x[12 + q]) : -1; }
        roads.push(r);
      }
    }
    const order = roads.map((r) => r.way).sort((a, b) => a - b);
    const below = (v: number) => { let a = 0, b = order.length; while (a < b) { const m = (a + b) >> 1; if (order[m] < v) a = m + 1; else b = m; } return a; };
    now.roads = roads.map(({ way, ...r }) => ({ ...r, busy: Math.floor(100 * below(way) / order.length) }));
  });

  part('passengers', () => {
    const stop = new Map<number, number>(), waiting = new Map<number, number>(), on = new Map(transports.map((l) => [l.id, { id: l.id, riders: 0, room: 0, vehicles: 0, waiting: 0, every: 0 }]));
    for (const t of save.with('Routes.Waypoint', 'Routes.Connected', 'Common.Owner')) {
      const at = maybe(t, 'Routes.Connected', 4), o = maybe(t, 'Common.Owner', 4), size = (t.raw('Routes.WaitingPassengers')?.length ?? 0) / t.count, w = size >= 4 && Number.isInteger(size) ? maybe(t, 'Routes.WaitingPassengers', size) : null;
      if (at && o) for (let j = 0; j < t.count; j++) {
        const line = on.get(ref(o, j * 4)), n = w ? w.getInt32(j * size, true) : 0;
        stop.set(t.base + j, ref(at, j * 4));
        if (line && n > 0) { line.waiting += n; now.waiting.push({ stop: ref(at, j * 4), line: line.id, n }); }
      }
    }
    for (const t of save.with('Routes.TransportLine')) { const c = maybe(t, 'Routes.TransportLine', 16); if (c) for (let j = 0; j < t.count; j++) { const l = on.get(t.base + j), v = c.getFloat32(j * 16 + 4, true); if (l && v > 0 && v < 1e5) l.every = v; } }
    // a train's cars belong to the first of them
    const first = new Map<number, number>(), aboard = new Map<number, number>(), fits = new Map<number, number>(), asset = new Map<number, number>();
    for (const t of save.with('Prefabs.PublicTransportVehicleData')) { const c = maybe(t, 'Prefabs.PublicTransportVehicleData', 13); if (c) for (let j = 0; j < t.count; j++) fits.set(t.base + j, c.getInt32(j * 13 + 5, true)); }
    for (const t of save.with('Vehicles.PublicTransport', 'Prefabs.PrefabRef')) { const c = maybe(t, 'Prefabs.PrefabRef', 4); if (c) for (let j = 0; j < t.count; j++) asset.set(t.base + j, ref(c, j * 4)); }
    const cars = new Map<number, number[]>();
    for (const t of save.with('Vehicles.PublicTransport', 'Vehicles.LayoutElement')) {
      const raw = t.raw('Vehicles.LayoutElement')!, v = view(raw);
      for (let j = 0, p = 0; j < t.count; j++) { const n = v.getInt32(p, true), list = Array.from({ length: n }, (_, k) => ref(v, p + 4 + k * 4)); p += 4 + n * 4; cars.set(t.base + j, list); for (const x of list) first.set(x, t.base + j); }
    }
    for (const t of save.with('Creatures.CurrentVehicle')) {
      const size = t.raw('Creatures.CurrentVehicle')!.length / t.count, c = Number.isInteger(size) && size >= 4 ? maybe(t, 'Creatures.CurrentVehicle', size) : null;
      if (c) for (let j = 0; j < t.count; j++) { const v = ref(c, j * size), f = first.get(v) ?? v; aboard.set(f, (aboard.get(f) ?? 0) + 1); }
    }
    for (const t of save.with('Vehicles.PublicTransport', 'Routes.CurrentRoute', 'Objects.Transform')) {
      const r = maybe(t, 'Routes.CurrentRoute', 4), c = t.col('Objects.Transform', 28)!, to = maybe(t, 'Common.Target', 4);
      if (r) for (let j = 0; j < t.count; j++) {
        const id = t.base + j, line = on.get(ref(r, j * 4)), riders = aboard.get(id) ?? 0, next = to && stop.get(ref(to, j * 4)), x = c.getFloat32(j * 28, true), z = c.getFloat32(j * 28 + 8, true);
        if (!line || (first.get(id) ?? id) !== id) continue;
        line.vehicles++; line.riders += riders;
        for (const car of cars.get(id)?.length ? cars.get(id)! : [id]) line.room += Math.max(0, fits.get(asset.get(car) ?? 0) ?? 0);
        if (next && Math.abs(x) < 1e4 && Math.abs(z) < 1e4) now.vehicles.push({ line: line.id, stop: next, x, z, riders });
      }
    }
    now.lines = [...on.values()];
  });

  part('zones', () => {
    const kinds = new Map<number, number>(); // zone number → index in ZONES
    for (const t of save.with('Prefabs.ZoneData')) {
      const c = maybe(t, 'Prefabs.ZoneData', 4);
      if (c) for (let j = 0; j < t.count; j++) {
        const name = prefabs.get(t.base + j)?.name ?? '', use = c.getUint8(j * 4 + 2);
        // (apartments over shops and cheap flats are as dense as the medium kind and the high one)
        const kind = use === 1 ? (/High|LowRent/i.test(name) ? 2 : /Medium|Mixed/i.test(name) ? 1 : 0) : use === 2 ? (/High/i.test(name) ? 4 : 3) : use === 3 ? (/Office/i.test(name) ? 6 : 5) : -1;
        if (kind >= 0) kinds.set(c.getUint16(j * 4, true), kind);
      }
    }
    for (const t of save.with('Zones.Block', 'Zones.Cell')) {
      const b = maybe(t, 'Zones.Block', 28), raw = t.raw('Zones.Cell')!, head = t.count * 4;
      if (!b || !save.packed('Zones.Cell') || raw.length < head) continue;
      // all counts first, then all cells, the running sum going on
      const n = view(unpackColumn(raw.subarray(0, head), 4)), cells = view(unpackColumn(raw.subarray(head), 6, raw.subarray(0, head).reduce((a, v) => (a + v) & 255, 0)));
      for (let j = 0, p = 0; j < t.count; j++) {
        const f = (k: number) => b.getFloat32(j * 28 + k * 4, true), w = b.getInt32(j * 28 + 20, true), d = b.getInt32(j * 28 + 24, true), count = n.getInt32(j * 4, true);
        if (count !== w * d || w < 1 || d < 1 || w > 64 || d > 64 || (p + count) * 6 > cells.byteLength) throw new Error('unknown layout');
        const kind = Array.from({ length: count }, (_, k) => { const at = (p + k) * 6; return cells.getUint16(at, true) & 3 ? -1 : kinds.get(cells.getUint16(at + 2, true)) ?? -1; });
        p += count;
        // the largest rectangles of one kind, from the first corner on
        for (let k = 0; k < count; k++) {
          const v = kind[k], x = k % w, y = Math.floor(k / w);
          if (v < 0) continue;
          let wide = 1, deep = 1;
          while (x + wide < w && kind[k + wide] === v) wide++;
          while (y + deep < d && Array.from({ length: wide }, (_, i) => kind[k + deep * w + i]).every((q) => q === v)) deep++;
          for (let r = 0; r < deep; r++) for (let i = 0; i < wide; i++) kind[k + r * w + i] = -1;
          const a = (w - 2 * x - wide) * 4, c = (d - 2 * y - deep) * 4, zx = f(0) + f(4) * a + f(3) * c, zz = f(2) - f(3) * a + f(4) * c;
          if (Math.abs(zx) < 1e4 && Math.abs(zz) < 1e4) now.zones.push({ x: zx, z: zz, turn: Math.atan2(f(3), f(4)), w: wide, d: deep, kind: v });
        }
      }
    }
  });
  part('people', () => {
    save.afresh();
    const last = save.archetypes[save.archetypes.length - 1], size = last ? last.base + last.count : 0;
    // columns whose length differs between versions of the game; the fields read here are at their start in all of them
    const start = (t: Table, name: string, least: number) => { const by = (t.raw(name)?.length ?? 0) / t.count; return Number.isInteger(by) && by >= least ? { v: t.col(name, by)!, by } : null; };
    const renter = new Int32Array(size), lives = new Uint8Array(size), dead = new Uint8Array(size); // household or company → its building; 1 = a household of this city, 2 = one that has moved in
    for (const t of save.with('Buildings.PropertyRenter')) { const c = start(t, 'Buildings.PropertyRenter', 4); if (c) for (let j = 0; j < t.count; j++) renter[t.base + j] = ref(c.v, j * c.by); }
    for (const t of save.with('Citizens.Household')) {
      const c = start(t, 'Citizens.Household', 1);
      if (c && !t.has('Citizens.TouristHousehold') && !t.has('Citizens.CommuterHousehold') && !t.has('Agents.MovingAway')) for (let j = 0; j < t.count; j++) lives[t.base + j] = c.v.getUint8(j * c.by) & 4 ? 2 : 1;
    }
    for (const t of save.with('Citizens.HealthProblem')) { const c = start(t, 'Citizens.HealthProblem', 9); if (c) for (let j = 0; j < t.count; j++) dead[t.base + j] = c.v.getUint8(j * c.by + 8) & 2; }
    const on = new Map(buildings.map((b) => [b.id, { id: b.id, residents: 0, young: 0, senior: 0, away: 0, happy: 0, workers: 0, jobs: 0, students: 0 }]));
    const place = (e: number) => on.get(e) ?? on.get(renter[e]); // a service is its own building, a company rents one
    for (const t of save.with('Companies.WorkProvider')) { const c = start(t, 'Companies.WorkProvider', 4); if (c) for (let j = 0; j < t.count; j++) { const b = place(t.base + j); if (b) b.jobs += Math.max(0, c.v.getInt32(j * c.by, true)); } }
    // the game counts households on their way in or not, depending on its version: whichever is nearer to its own number
    const people = function* () {
      for (const t of save.with('Citizens.Citizen', 'Citizens.HouseholdMember')) {
        const c = start(t, 'Citizens.Citizen', 10), m = start(t, 'Citizens.HouseholdMember', 4);
        if (c && m) for (let j = 0; j < t.count; j++) if (!dead[t.base + j]) yield { t, c, j, house: ref(m.v, j * m.by) };
      }
    };
    let all = 0, settled = 0, own = -1;
    for (const { house } of people()) if (lives[house]) { all++; if (lives[house] === 2) settled++; }
    for (const t of save.with('City.Population')) own = start(t, 'City.Population', 4)?.v.getInt32(0, true) ?? -1;
    const least = own >= 0 && Math.abs(settled - own) < Math.abs(all - own) ? 2 : 1;
    const trips = new Map<number, number>(); // home × size + place, twice (work, school)
    const goes = new Map<Table, ReturnType<typeof start>[]>();
    for (const { t, c, j, house } of people()) {
      if (!goes.has(t)) goes.set(t, [start(t, 'Citizens.Worker', 4), start(t, 'Citizens.Student', 4)]);
      const home = lives[house] >= least ? on.get(renter[house]) : undefined, at = j * c.by;
      if (home) {
        const age = c.v.getUint16(at, true) & 3; // 0 child, 1 adult, 2 teen, 3 old
        home.residents++; if (!(age & 1)) home.young++; if (age === 3) home.senior++;
        home.happy += (c.v.getUint8(at + 2) + c.v.getUint8(at + 3)) >> 1; // wellbeing and health
      }
      let away = false;
      goes.get(t)!.forEach((g, school) => {
        const e = g ? ref(g.v, j * g.by) : 0, to = place(e);
        if (e) away = true;
        if (!to) return;
        if (school) to.students++; else to.workers++;
        if (home) { const k = (home.id * size + to.id) * 2 + school; trips.set(k, (trips.get(k) ?? 0) + 1); }
      });
      if (home && away) home.away++;
    }
    now.people = [...on.values()].filter((b) => b.residents || b.workers || b.jobs || b.students).map((b) => ({ ...b, happy: b.residents ? Math.round(b.happy / b.residents) : -1 }));
    now.trips = [...trips].sort((a, b) => a[0] - b[0]).map(([k, n]) => { const p = Math.floor(k / 2); return { home: Math.floor(p / size), to: p % size, school: k % 2, n }; });
  });
  part('pollution', () => {
    save.afresh();
    // each a square of cells over the playable map, the amount first in a cell; more than `full` looks the same
    const cells = DIRT.side ** 2, read = (system: string, full: number) => {
      const b = save.system(`Simulation.${system}PollutionSystem`), size = b ? (b.length - 12) / cells : 0;
      if (!b || (size !== 2 && size !== 4) || view(b).getInt32(4, true) !== -cells) throw new Error('unknown layout');
      const v = view(unpackColumn(b.subarray(12), size));
      return Uint8Array.from({ length: cells }, (_, i) => Math.max(0, Math.min(255, Math.round(v.getInt16(i * size, true) / full * 255))));
    };
    now.pollution = { ground: read('Ground', 32767), air: read('Air', 32767), noise: read('Noise', 8192) };
  });
  // the game's own record: 32 values a month for every statistic, each with a running total. A statistic that came with a
  // later version of the game is shorter: all end at the same moment. The last value is still being filled
  part('history', () => {
    save.afresh();
    const PER = 32, SIZE = 16, stats = new Map<string, (back: number) => number>(), rides: ((back: number) => number)[] = [];
    let long = 0;
    for (const t of save.with('City.CityStatistic', 'Prefabs.PrefabRef')) {
      const b = t.raw('City.CityStatistic')!, v = view(b), of = t.col('Prefabs.PrefabRef', 4)!, sub = maybe(t, 'City.StatisticParameter', 4);
      for (let j = 0, p = 0; j < t.count; j++) {
        const n = v.getInt32(p, true), at = p + 4, name = prefabs.get(ref(of, j * 4))?.name ?? '';
        p = at + n * SIZE;
        if (n < 0 || p > b.length) throw new Error('unknown layout');
        const value = (back: number) => { const i = n - 2 - back; return i < 0 ? NaN : save.format < 80 ? Number(v.getBigInt64(at + i * SIZE, true)) : v.getFloat64(at + i * SIZE, true); };
        if (n > 1) stats.set(name + (sub ? sub.getInt32(j * 4, true) : ''), value);
        if (name === 'PopulationCount') long = n - 1;
        if (/^PassengerCount(?!Taxi)/.test(name)) rides.push(value);
      }
    }
    const people = stats.get('PopulationCount'), money = stats.get('Money'), well = stats.get('Wellbeing'), health = stats.get('Health'), schooled = [0, 1, 2, 3, 4].map((k) => stats.get('EducationCount' + k));
    if (time < 0 || !people || !money) return;
    const share = (part: number, all: number) => (all > 0 && part >= 0 ? Math.min(100, (part / all) * 100) : -1);
    // first the month being played, as it stands and without its passengers so far, then each whole month at its end
    const month = Math.floor(time), begun = Math.floor((time - month) * PER);
    for (let k = 0, back = 0; k ? back + PER <= long : long > 0; back = begun + PER * k++) {
      const all = people(back), learned = schooled.map((s) => s?.(back) ?? NaN);
      let passengers = k ? 0 : -1;
      if (k) for (const r of rides) for (let i = back; i < back + PER; i++) passengers += Math.max(0, r(i) || 0);
      const row = { month: month - k, population: Math.max(0, all), money: Math.max(-(2 ** 31), Math.min(2 ** 31 - 1, money(back))), happy: share(((well?.(back) || NaN) + (health?.(back) || NaN)) / 200, all), educated: share(learned[4], learned.reduce((a, n) => a + n, 0)), passengers };
      if (!Number.isFinite(row.money) || !Number.isFinite(all)) break;
      now.past.unshift(row);
    }
  });
  return now;
}

/** a curve per entity: four points of 12 bytes */
const curves = (t: Table) => t.col('Net.Curve', 48, 12)!;

/** lanes along each way; a way's ends on a lane are written only when they aren't its own ends (0 or 1). null when the
 *  layout is another: the line then has no way drawn, rather than a wrong one */
function paths(b: Uint8Array, count: number): number[][] | null {
  const v = view(b), out: number[][] = [];
  let p = 0;
  try {
    for (let i = 0; i < count; i++) {
      const way: number[] = [];
      for (let n = v.getInt32(p, true), k = (p += 4, 0); k < n; k++) { way.push(ref(v, p)); const e = b[p + 4]; p += 6 + ((e & 15) === 2 ? 4 : 0) + (e >> 4 === 2 ? 4 : 0); }
      out.push(way);
    }
  } catch { return null; }
  return p === b.length ? out : null;
}
