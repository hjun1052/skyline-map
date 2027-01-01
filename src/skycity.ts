// The file behind a share link: a city's map packed small, with (if wanted) what its save adds as a .skysave, and pictures of it from above.
//
// A .cslmap is 10-25 MB of XML. The app reads numbers and names out of it (parse.ts); this keeps exactly those, sorted into
// columns (all node ids, then all x …), each number as its difference from the one a reader would guess, which gzip then
// packs to 1-2 MB. Positions are kept to the centimetre (the export writes a tenth of a millimetre), terrain and water as the
// export has them, widths and speeds to four decimals. A .vellummap or .cmm is packed the same way, from what its reader made of
// it: nothing else that is in the file goes along.
//
// Files come from strangers. Every number is read from a typed array, so it can't be anything else, and every text is checked
// to be text; a file that doesn't add up is refused as a whole.
import { northOf, sanitizeContext, type CityContext } from './context';
import type { OneWaySource } from './oneway';
import { isBuilt } from './built';
import { USUAL_HALF } from './geo';
import { DIRT, GARDEN, GROUNDS, MAX_HALF, MAX_SIDE, ZONES, type CGarden, type CGround, type CArea, type CBuilding, type CityData, type CityExtras, type CityNow, type CLane, type CNode, type CSeg, type CSegType, type CTransport, type Vec3 } from './parse';
import { gunzip } from './gunzip';
import { gzip, isSkysave, pack, unpack } from './skysave';
import { cornersOf, isShape, MAX_OUTLINES, OUTLINES_SIZE, readOutlines, sendable, type Outlines, type Shape } from './shapes';

export const SKYCITY_VERSION = 1;
const MAP = [0x53, 0x4b, 0x59, 0x4d, 0x41, 0x50, 0x21]; // "SKYMAP!", a packed map
const CITY = [0x53, 0x4b, 0x59, 0x43, 0x49, 0x54, 0x59]; // "SKYCITY", what a link holds: a map and maybe a save
const MiB = 1024 * 1024;
const starts = (b: Uint8Array, magic: number[]) => b.length >= 12 && magic.every((c, i) => b[i] === c);
export const isPackedMap = (b: Uint8Array) => starts(b, MAP);

// ------------------------------------------------------------------ numbers

/** whole numbers as four runs of bytes (all lowest bytes, then all second ones …), small negatives as small numbers */
function planes(v: ArrayLike<number>): Uint8Array {
  const n = v.length, out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { const z = (v[i] << 1) ^ (v[i] >> 31); out[i] = z; out[n + i] = z >>> 8; out[2 * n + i] = z >>> 16; out[3 * n + i] = z >>> 24; }
  return out;
}
function whole(b: unknown, n?: number): Int32Array {
  if (!(b instanceof Uint8Array) || b.length % 4 || (n !== undefined && b.length !== n * 4)) throw new Error('bad column');
  const m = b.length / 4, out = new Int32Array(m);
  if (m > 4 * MiB) throw new Error('long column'); // more than any terrain has
  for (let i = 0; i < m; i++) { const z = b[i] | (b[m + i] << 8) | (b[2 * m + i] << 16) | (b[3 * m + i] << 24); out[i] = (z >>> 1) ^ -(z & 1); }
  return out;
}
/** each number as its difference from the one before */
const deltas = (v: number[]) => planes(v.map((x, i) => x - (i ? v[i - 1] : 0)));
function summed(b: unknown, n?: number): Int32Array { const d = whole(b, n); for (let i = 1; i < d.length; i++) d[i] += d[i - 1]; return d; }

/** a square grid: each cell as its difference from what its left, upper and upper-left neighbours suggest (as PNG and JPEG-LS do) */
const guess = (v: Int32Array, n: number, x: number, y: number) => {
  const i = y * n + x;
  if (!y) return x ? v[i - 1] : 0;
  if (!x) return v[i - n];
  const l = v[i - 1], u = v[i - n], d = v[i - n - 1];
  return d >= Math.max(l, u) ? Math.min(l, u) : d <= Math.min(l, u) ? Math.max(l, u) : l + u - d;
};
function grid(a: ArrayLike<number>, scale: number, n: number): Uint8Array {
  const v = Int32Array.from({ length: n * n }, (_, i) => Math.round(a[i] * scale)), out = new Int32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) out[y * n + x] = v[y * n + x] - guess(v, n, x, y);
  return planes(out);
}
function ungrid(b: unknown, n: number): Int32Array {
  const v = whole(b, n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) v[y * n + x] += guess(v, n, x, y);
  return v;
}

// ------------------------------------------------------------------ the map

const CM = 100, FINE = 10_000;
const cm = (v: number) => Math.round((Number.isFinite(v) ? v : 0) * CM);

/** texts by number: the same few thousand names come back all the time */
class Words {
  list: string[] = []; private at = new Map<string, number>();
  n = (s: string) => { let i = this.at.get(s); if (i === undefined) { i = this.list.length; this.list.push(s); this.at.set(s, i); } return i; };
}

/** a city packed; the same city comes back from `unpackMap`, positions to the centimetre */
export async function packMap(c: CityData): Promise<Uint8Array> {
  const w = new Words(), nodes = [...c.nodes.values()];
  const col = <T>(a: T[], f: (x: T) => number) => deltas(a.map(f));
  const ref = <T>(a: T[], f: (x: T) => string) => planes(a.map((x) => w.n(f(x))));
  const at = <T extends Vec3>(a: T[]) => ({ x: col(a, (p) => cm(p.x)), y: col(a, (p) => cm(p.y)), z: col(a, (p) => cm(p.z)) });
  // a road's first point is nearly always its first node, so it is kept as the difference from it
  const points = (lists: Vec3[][], from: (i: number) => Vec3 | undefined) => {
    const out: number[][] = [[], [], []];
    lists.forEach((pts, i) => {
      const f = from(i); let p = f ? [cm(f.x), cm(f.y), cm(f.z)] : [0, 0, 0];
      for (const q of pts) { const v = [cm(q.x), cm(q.y), cm(q.z)]; v.forEach((n, k) => out[k].push(n - p[k])); p = v; }
    });
    return { n: planes(lists.map((l) => l.length)), x: planes(out[0]), y: planes(out[1]), z: planes(out[2]) };
  };
  const types = [...c.segTypes.values()], lanes = types.flatMap((t) => t.lanes), paths = c.segs.map((s) => s.path ?? []);
  const areas = (a: CArea[]) => ({ id: col(a, (x) => x.id), name: ref(a, (x) => x.name), ...at(a), type: planes(a.map((x) => (x.type === undefined ? -1 : w.n(x.type)))) });
  const body = {
    v: SKYCITY_VERSION, name: c.name, generated: c.generated, seaLevel: planes([Math.round(c.seaLevel * FINE)]),
    nodes: { id: col(nodes, (n) => n.id), ...at(nodes), flags: planes(nodes.map((n) => (n.ug ? 1 : 0) | (n.og === null ? 0 : n.og ? 4 : 2))), srv: ref(nodes, (n) => n.srv), sub: ref(nodes, (n) => n.subsrv), dist: col(nodes, (n) => n.dist), elev: planes(nodes.map((n) => n.elev)) },
    segs: { id: col(c.segs, (s) => s.id), sn: col(c.segs, (s) => s.sn), en: planes(c.segs.map((s) => s.en - s.sn)), cls: ref(c.segs, (s) => s.icls), width: planes(c.segs.map((s) => Math.round(s.width * FINE))), name: ref(c.segs, (s) => s.name), custom: ref(c.segs, (s) => s.customName), pts: points(c.segs.map((s) => s.pts), (i) => c.nodes.get(c.segs[i].sn)), pathN: planes(c.segs.map((s) => (s.path ? s.path.length : -1))), path: deltas(paths.flat()) },
    buildings: { id: col(c.buildings, (b) => b.id), name: ref(c.buildings, (b) => b.name), my: ref(c.buildings, (b) => b.myname), srv: ref(c.buildings, (b) => b.srv), sub: ref(c.buildings, (b) => b.subsrv), cls: ref(c.buildings, (b) => b.icls), parent: planes(c.buildings.map((b) => b.parent)), part: planes(c.buildings.map((b) => b.sub)), pts: points(c.buildings.map((b) => b.pts), (i) => c.buildings[i - 1]?.pts[0]), ...(c.buildings.some((b) => b.height) && { tall: planes(c.buildings.map((b) => Math.round((b.height ?? 0) * 10))) }), ...packShapes(c.buildings) },
    types: { name: ref(types, (t) => t.name), highway: planes(types.map((t) => +t.highway)), lanes: planes(types.map((t) => t.lanes.length)) },
    lanes: { type: ref(lanes, (l) => l.type), vType: ref(lanes, (l) => l.vType), dir: ref(lanes, (l) => l.dir), pos: planes(lanes.map((l) => Math.round(l.pos * FINE))), width: planes(lanes.map((l) => Math.round(l.width * FINE))), speed: planes(lanes.map((l) => Math.round(l.speed * FINE))) },
    districts: areas(c.districts), parks: areas(c.parks),
    lines: { id: col(c.transports, (l) => l.id), name: ref(c.transports, (l) => l.name), type: ref(c.transports, (l) => l.type), color: planes(c.transports.flatMap((l) => l.color)), stopsN: planes(c.transports.map((l) => l.stops.length)), stops: deltas(c.transports.flatMap((l) => l.stops)) },
    height: grid(c.height, 64, c.terrainSize), water: grid(c.water, 64, c.terrainSize), terrain: planes([c.terrainSize]), ...(c.half && { half: c.half }),
    forest: grid(c.forest, 1, c.forestSize), forestSize: planes([c.forestSize]),
    ...(c.extras && { extras: packExtras(c.extras) }),
  };
  return wrap(MAP, { ...body, words: w.list });
}

/** the largest grids a game's map can have are 1081² (terrain) and 512² (trees) */

/** whether a packed map brings a Cities: Skylines II save's city data; the rest of it isn't read */
export const hasCityData = async (file: Uint8Array) => !!(await unwrap(file, MAP, 96 * MiB, 16 * MiB)).extras?.now;

/** What the game could never make is refused: a few bytes that say "a road of 20,000 km" would fill the memory of whoever
 *  opens the link. The map is 17 km wide and up to 1 km high (4 km in the second
 *  game, planes above it); a large city has 2,500 km of roads, up to 6 of them at a node.
 *  The game itself stops at 32,768 nodes, 36,864 roads and 49,152 buildings; mods raise that a few times.
 *  Neighbours are looked for all over the app, so thousands of things on one spot would take minutes: what is limited is the
 *  number of pairs in the same square of 64 m, over the whole map. A large city has under 1 million.
 *  Every line is followed from stop to stop along the roads it takes: a large city has 440 stops and 5,400 such roads. */
const FAR = 12_000, LOW = -1200, HIGH = 5000, ROADS = 20_000_000, AT_NODE = 64, THINGS = 262_144, NAMED = 20_000, LANES = 128, LISTED = 1024, MONTHS = 12_000, CORNERS = 16, CELL = 64, PAIRS = 4_000_000, STOPS = 20_000, RIDES = 2_000_000;
function plausible(c: CityData): CityData {
  const far = FAR + (c.half ?? USUAL_HALF) - USUAL_HALF;
  const at = (p: Vec3) => { if (!(Math.abs(p.x) <= far && Math.abs(p.z) <= far && p.y >= LOW && p.y <= HIGH)) throw new Error('off the map'); };
  if (Math.max(c.nodes.size, c.segs.length, c.buildings.length, c.segTypes.size) > THINGS || Math.max(c.transports.length, c.districts.length, c.parks.length) > LISTED || [...c.segTypes.values()].some((s) => s.lanes.length > LANES)) throw new Error('too many');
  if (c.buildings.some((b) => b.pts.length > CORNERS) || c.buildings.reduce((n, b) => n + b.pts.length, 0) > 4 * THINGS) throw new Error('too many corners'); // the game's have four
  if (c.buildings.filter((b) => b.myname).length > NAMED) throw new Error('too many names'); // every one is compared with the others
  c.nodes.forEach(at); c.districts.forEach(at); c.parks.forEach(at); for (const b of c.buildings) b.pts.forEach(at);
  const crowd = () => { const n = new Map<number, number>(); let pairs = 0; return (x: number, z: number) => { const k = Math.floor(x / CELL) * 8192 + Math.floor(z / CELL), m = (n.get(k) ?? 0) + 1; if ((pairs += m) > PAIRS) throw new Error('too crowded'); n.set(k, m); }; };
  const built = crowd(), joined = crowd(), road = crowd(), middle = crowd();
  for (const b of c.buildings) if (b.pts.length) built(b.pts[0].x, b.pts[0].z);
  c.nodes.forEach((n) => joined(n.x, n.z));
  let length = 0, stops = 0, rides = 0; const ends = new Map<number, number>(), leg = new Map<string, number>();
  for (const s of c.segs) {
    s.pts.forEach((p, i) => {
      at(p); if (!i) return;
      const a = s.pts[i - 1], d = Math.hypot(p.x - a.x, p.z - a.z), n = Math.ceil(d / CELL) || 1;
      if ((length += d) > ROADS) throw new Error('too long');
      for (let k = 0; k < n; k++) road(a.x + (p.x - a.x) * (k + 0.5) / n, a.z + (p.z - a.z) * (k + 0.5) / n);
    });
    // halfway between its ends, which a bent road needn't pass
    if (s.pts.length) { const a = s.pts[0], b = s.pts[s.pts.length - 1]; middle((a.x + b.x) / 2, (a.z + b.z) / 2); }
    if (s.path) leg.set(s.sn + ',' + s.en, s.path.length);
    for (const n of [s.sn, s.en]) { const k = (ends.get(n) ?? 0) + 1; if (k > AT_NODE) throw new Error('too many roads at a node'); ends.set(n, k); }
  }
  for (const { stops: l } of c.transports) {
    if ((stops += l.length) > STOPS) throw new Error('too many stops');
    l.forEach((n, i) => { rides += leg.get(n + ',' + l[(i + 1) % l.length]) ?? 0; });
    if (rides > RIDES) throw new Error('too many stops');
  }
  if (!(Math.abs(c.seaLevel) <= HIGH) || !c.height.every((v) => v >= LOW && v <= HIGH) || !c.water.every((v) => v >= 0 && v <= HIGH)) throw new Error('not a city of this game');
  return c;
}

export async function unpackMap(file: Uint8Array): Promise<CityData> {
  const f = await unwrap(file, MAP, 96 * MiB, 16 * MiB), words = f.words;
  if (!Array.isArray(words) || !words.every((s) => typeof s === 'string' && s.length <= 2000) || typeof f.name !== 'string' || typeof f.generated !== 'string') throw new Error('bad texts');
  // one long name on every building would fill the memory: a city of 10,000 buildings has 1 million letters in all
  let letters = 64_000_000;
  const text = (i: number): string => { if (!(i >= 0 && i < words.length) || (letters -= words[i].length) < 0) throw new Error('bad text'); return words[i]; };
  const list = <T>(ids: Int32Array, make: (i: number) => T): T[] => Array.from(ids, (_, i) => make(i));
  /** `from` guesses the first point of list i, from what is already read */
  const points = (p: any, count: number, from: (i: number, done: Vec3[][]) => Vec3 | undefined): Vec3[][] => {
    const n = whole(p.n, count), x = whole(p.x), y = whole(p.y, x.length), z = whole(p.z, x.length), out: Vec3[][] = [];
    let k = 0;
    for (let i = 0; i < count; i++) {
      if (n[i] < 0 || k + n[i] > x.length) throw new Error('bad points');
      const g = from(i, out); let px = g ? cm(g.x) : 0, py = g ? cm(g.y) : 0, pz = g ? cm(g.z) : 0;
      const pts: Vec3[] = [];
      for (const end = k + n[i]; k < end; k++) pts.push({ x: (px += x[k]) / CM, y: (py += y[k]) / CM, z: (pz += z[k]) / CM });
      out.push(pts);
    }
    return out;
  };
  /** cuts one long list into pieces of the given lengths; -1 is no list at all */
  const pieces = (n: Int32Array, all: Int32Array): (number[] | null)[] => { let k = 0; return Array.from(n, (m) => { if (m < 0) return null; if (k + m > all.length) throw new Error('bad list'); return Array.from(all.subarray(k, (k += m))); }); };
  const side = (b: unknown) => { const n = whole(b, 1)[0]; if (n < 1 || n > MAX_SIDE) throw new Error('bad size'); return n; };

  const N = f.nodes, id = summed(N.id), c = id.length, nx = summed(N.x, c), ny = summed(N.y, c), nz = summed(N.z, c), flags = whole(N.flags, c), srv = whole(N.srv, c), sub = whole(N.sub, c), dist = summed(N.dist, c), elev = whole(N.elev, c);
  const nodes = new Map<number, CNode>(list(id, (i) => [id[i], { id: id[i], x: nx[i] / CM, y: ny[i] / CM, z: nz[i] / CM, ug: !!(flags[i] & 1), srv: text(srv[i]), subsrv: text(sub[i]), dist: dist[i], og: flags[i] & 6 ? !!(flags[i] & 4) : null, elev: elev[i] }]));

  const G = f.segs, gid = summed(G.id), g = gid.length, sn = summed(G.sn, g), en = whole(G.en, g), gc = whole(G.cls, g), gw = whole(G.width, g), gn = whole(G.name, g), gm = whole(G.custom, g), gp = points(G.pts, g, (i) => nodes.get(sn[i])), paths = pieces(whole(G.pathN, g), summed(G.path));
  const segs: CSeg[] = list(gid, (i) => ({ id: gid[i], sn: sn[i], en: sn[i] + en[i], icls: text(gc[i]), width: gw[i] / FINE, name: text(gn[i]), customName: text(gm[i]), pts: gp[i], path: paths[i] }));

  const B = f.buildings, bid = summed(B.id), b = bid.length, bn = whole(B.name, b), bm = whole(B.my, b), bs = whole(B.srv, b), bu = whole(B.sub, b), bc = whole(B.cls, b), pa = whole(B.parent, b), pt = whole(B.part, b), bp = points(B.pts, b, (i, done) => done[i - 1]?.[0]), tall = B.tall && whole(B.tall, b), shaped = B.shaped && whole(B.shaped, b), shapes = B.shapes && readShapes(B.shapes);
  const buildings: CBuilding[] = list(bid, (i) => ({ id: bid[i], name: text(bn[i]), myname: text(bm[i]), srv: text(bs[i]), subsrv: text(bu[i]), icls: text(bc[i]), parent: pa[i], sub: pt[i], pts: bp[i], ...(tall?.[i] > 0 && tall[i] < 15000 && { height: tall[i] / 10 }), ...(shapes?.[shaped?.[i]] && { shape: shapes[shaped[i]] }) }));

  const L = f.lanes, lt = whole(L.type), l = lt.length, lv = whole(L.vType, l), ld = whole(L.dir, l), lp = whole(L.pos, l), lw = whole(L.width, l), ls = whole(L.speed, l);
  const T = f.types, tn = whole(T.name), th = whole(T.highway, tn.length), tl = pieces(whole(T.lanes, tn.length), Int32Array.from({ length: l }, (_, i) => i));
  const lane = (i: number): CLane => ({ type: text(lt[i]), vType: text(lv[i]), dir: text(ld[i]), pos: lp[i] / FINE, width: lw[i] / FINE, speed: ls[i] / FINE });
  const segTypes = new Map<string, CSegType>(list(tn, (i) => [text(tn[i]), { name: text(tn[i]), highway: !!th[i], lanes: (tl[i] ?? []).map(lane) }]));

  const areas = (a: any): CArea[] => {
    const ai = summed(a.id), n = ai.length, an = whole(a.name, n), x = summed(a.x, n), y = summed(a.y, n), z = summed(a.z, n), ty = whole(a.type, n);
    return list(ai, (i) => ({ id: ai[i], name: text(an[i]), x: x[i] / CM, y: y[i] / CM, z: z[i] / CM, type: ty[i] < 0 ? undefined : text(ty[i]) }));
  };
  const R = f.lines, ri = summed(R.id), r = ri.length, rn = whole(R.name, r), rt = whole(R.type, r), co = whole(R.color, r * 3), st = pieces(whole(R.stopsN, r), summed(R.stops));
  const transports: CTransport[] = list(ri, (i) => ({ id: ri[i], name: text(rn[i]), type: text(rt[i]), color: [co[3 * i], co[3 * i + 1], co[3 * i + 2]], stops: st[i] ?? [] }));

  const half = f.half as number | undefined;
  if (half !== undefined && !(Number.isInteger(half) && half > USUAL_HALF && half <= MAX_HALF)) throw new Error('bad size');
  const terrainSize = side(f.terrain), forestSize = side(f.forestSize);
  const city = plausible({
    name: f.name.slice(0, 200), generated: f.generated.slice(0, 60), seaLevel: whole(f.seaLevel, 1)[0] / FINE, nodes, segs, buildings, segTypes, districts: areas(f.districts), parks: areas(f.parks), transports,
    height: Float32Array.from(ungrid(f.height, terrainSize), (v) => v / 64), water: Float32Array.from(ungrid(f.water, terrainSize), (v) => v / 64), terrainSize, ...(half && { half }), forest: Uint8Array.from(ungrid(f.forest, forestSize)), forestSize,
    ...(f.extras && { extras: readExtras(f.extras, half ?? USUAL_HALF) }),
  });
  if (city.extras?.built && !isBuilt(city.extras.built, city)) throw new Error('bad order');
  return city;
}

/** what a .vellummap or .cmm adds (CityExtras). What only the check tools read stays out. */
const SOURCES: OneWaySource[] = ['transit', 'keepright', 'prior', 'exact'];
function packExtras(x: CityExtras) {
  const o = x.oneway, ids = o && [...o.dir.keys()], speeds = x.carSpeed && [...x.carSpeed];
  // the district grid's cells have eight parts (four areas, four weights): all first parts together, then all second ones …
  const g = x.districtGrid, n = g && g.length / 8;
  return {
    source: x.source, lanes: x.caps.lanes, parts: x.caps.buildingParts, producer: x.producer,
    ...(g && { grid: Uint8Array.from(g, (_, i) => g[(i % n!) * 8 + Math.floor(i / n!)]) }),
    districts: [...x.districtStats].map(([id, s]) => ({ id, ...s })), stops: [...x.stopInfo].map(([id, s]) => ({ id, ...s })),
    ...(o && { oneway: { id: deltas(ids!), dir: planes(ids!.map((i) => o.dir.get(i)!)), source: planes(ids!.map((i) => SOURCES.indexOf(o.source.get(i)!))), truth: planes(ids!.map((i) => o.truth.get(i) ?? 0)) } }),
    ...(speeds && { speed: { id: deltas(speeds.map(([i]) => i)), v: planes(speeds.flatMap(([, v]) => v.map((k) => (k === null ? -1 : Math.round(k * FINE))))) } }),
    ...(x.inferredLegs && { inferred: deltas([...x.inferredLegs]) }), ...(x.factsOnly && { facts: deltas([...x.factsOnly]) }), ...(x.guessed && { guessed: x.guessed }), ...(x.unnamed && { unnamed: x.unnamed }), ...(x.unread && { unread: x.unread }), ...(x.left && { left: true }), ...(x.now && { now: packNow(x.now) }),
    ...(x.garden && { garden: Object.fromEntries(KINDS.map((k) => [k, packPlants(x.garden![k], GARDEN[k])])) }),
    ...(x.built && { built: { segs: deltas([...x.built.segs]), blds: deltas([...x.built.blds]), lines: planes([...x.built.lines]) } }),
    ...(x.ground && { ground: { kind: planes(x.ground.map((g) => g.kind)), n: planes(x.ground.map((g) => g.ring.length)), x: deltas(x.ground.flatMap((g) => g.ring.map((p) => Math.round(p[0] * 10)))), z: deltas(x.ground.flatMap((g) => g.ring.map((p) => Math.round(p[1] * 10)))) } }),
  };
}
const KINDS = Object.keys(GARDEN) as (keyof CGarden)[];
/** each number beside those of its kind, as the step from the one before (the far end of a fence: from its near end) */
const packPlants = (v: Int32Array, n: number) => planes(Array.from({ length: n }, (_, c) => Array.from({ length: v.length / n }, (_, i) => v[i * n + c] - (c > 1 ? v[i * n + c - 2] : i ? v[(i - 1) * n + c] : 0))).flat());
function readPlants(b: unknown, n: number, half: number): Int32Array {
  const d = whole(b), m = d.length / n, out = new Int32Array(d.length);
  if (!Number.isInteger(m)) throw new Error('bad garden');
  for (let i = 0; i < m; i++) for (let c = 0; c < n; c++) { const v = out[i * n + c] = d[c * m + i] + (c > 1 ? out[i * n + c - 2] : i ? out[(i - 1) * n + c] : 0); if (Math.abs(v) > half * 10) throw new Error('bad garden'); }
  return out;
}
/** the buildings' own shapes: each once, and which one a building has (-1 = none) */
function packShapes(l: CBuilding[]) {
  const at = new Map<Shape, number>();
  const shaped = l.map(({ shape: s }) => { if (!s) return -1; if (!at.has(s)) at.set(s, at.size); return at.get(s)!; });
  return at.size ? { shaped: planes(shaped), shapes: new TextEncoder().encode(JSON.stringify([...at.keys()])) } : {};
}
function readShapes(b: unknown): Shape[] {
  const l = b instanceof Uint8Array && b.length <= OUTLINES_SIZE && JSON.parse(new TextDecoder().decode(b));
  // these have twelve corners at most; a small file must not ask for a billion
  if (!Array.isArray(l) || l.length > MAX_OUTLINES || !l.every((s) => isShape(s) && s !== 0 && cornersOf(s) <= 12)) throw new Error('bad shapes');
  return l;
}
function readGround(g: any, half: number): CGround[] {
  const kind = whole(g.kind), n = whole(g.n, kind.length), x = summed(g.x), z = summed(g.z, x.length), edge = half * 10;
  let k = 0;
  const out = Array.from(kind, (kind, i): CGround => {
    if (!GROUNDS[kind] || n[i] < 3 || k + n[i] > x.length) throw new Error('bad ground');
    return { kind, ring: Array.from({ length: n[i] }, () => { if (Math.abs(x[k]) > edge || Math.abs(z[k]) > edge) throw new Error('bad ground'); return [x[k] / 10, z[k++] / 10]; }) };
  });
  return out;
}

/** the columns of each table of CityNow, and what a value is multiplied by to be whole */
const NOW: { [K in Exclude<keyof CityNow, 'year' | 'left' | 'pollution'>]: Record<keyof CityNow[K][number], number> } = {
  roads: { id: 1, slow: 1, busy: 1, head: 1, f: 1, b: 1, t0: 1, t1: 1, t2: 1, t3: 1, f0: 1, f1: 1, f2: 1, f3: 1, b0: 1, b1: 1, b2: 1, b3: 1 }, lines: { id: 1, riders: 1, room: 1, vehicles: 1, waiting: 1, every: 10 }, waiting: { stop: 1, line: 1, n: 1 },
  vehicles: { line: 1, stop: 1, x: 10, z: 10, riders: 1 }, zones: { x: 10, z: 10, turn: 1000, w: 1, d: 1, kind: 1 },
  people: { id: 1, residents: 1, young: 1, senior: 1, away: 1, happy: 1, workers: 1, jobs: 1, students: 1 }, trips: { home: 1, to: 1, school: 1, n: 1 },
  past: { month: 1, population: 1, money: 1, happy: 10, educated: 10, passengers: 1 },
};
const DIRTS = ['ground', 'air', 'noise'] as const;
const packNow = (now: CityNow) => ({ year: now.year, left: now.left, ...(now.pollution && { pollution: Object.fromEntries(DIRTS.map((k) => [k, grid(now.pollution![k], 1, DIRT.side)])) }), ...Object.fromEntries(Object.entries(NOW).map(([k, cols]) => [k, Object.fromEntries(Object.entries(cols).map(([c, by]) => [c, deltas((now as any)[k].map((r: any) => Math.round(r[c] * by)))]))])) });
function readNow(x: any): CityNow {
  const table = (k: keyof typeof NOW) => {
    if ((k === 'people' || k === 'trips' || k === 'past') && x[k] === undefined) return []; // a map kept before these were read
    const none = (c: string) => k === 'roads' && x[k][c] === undefined && !['id', 'slow', 'busy'].includes(c); // no times and directions before 2026-12-29
    const cols = Object.entries(NOW[k]).map(([c, by]) => [c, by, none(c) ? summed(x[k].id).map(() => -1) : summed(x[k][c])] as const), n = cols[0][2].length;
    if (n > (k === 'trips' ? PAIRS : THINGS) || cols.some(([, , v]) => v.length !== n)) throw new Error('bad city data');
    return Array.from({ length: n }, (_, i) => Object.fromEntries(cols.map(([c, by, v]) => [c, v[i] / by]))) as any[];
  };
  if ((x.lines?.id && summed(x.lines.id).length > LISTED) || (x.past?.month && summed(x.past.month).length > MONTHS)) throw new Error('bad city data');
  const now: CityNow = { year: Number.isInteger(x.year) ? x.year : 0, left: x.left === true, roads: table('roads'), lines: table('lines'), waiting: table('waiting'), vehicles: table('vehicles'), zones: table('zones'), people: table('people'), trips: table('trips'), past: table('past'), ...(x.pollution && { pollution: Object.fromEntries(DIRTS.map((k) => [k, Uint8Array.from(ungrid(x.pollution[k], DIRT.side))])) as NonNullable<CityNow['pollution']> }) };
  const near = (p: { x: number; z: number }) => Math.abs(p.x) <= FAR && Math.abs(p.z) <= FAR, share = (v: number) => v >= 0 && v <= 100;
  if (!now.roads.every(({ id: _, slow, busy, head, ...at }) => share(slow) && share(busy) && head >= -1 && head < 8 && Object.values(at).every((v) => v === -1 || share(v))) || !now.vehicles.every((v) => near(v) && v.riders >= 0) || !now.waiting.every((w) => w.n >= 0) || !now.lines.every((l) => Math.min(l.riders, l.room, l.vehicles, l.waiting, l.every) >= 0)
    || !now.zones.every((z) => near(z) && z.w > 0 && z.w <= 64 && z.d > 0 && z.d <= 64 && z.kind in ZONES)) throw new Error('bad city data');
  if (!now.people.every(({ id: _, happy, ...counts }) => happy >= -1 && happy <= 100 && Object.values(counts).every((v) => v >= 0) && Math.max(counts.young + counts.senior, counts.away) <= counts.residents)
    || !now.trips.every((r) => r.n > 0 && (r.school === 0 || r.school === 1))
    || !now.past.every((m, i) => m.month >= 0 && m.month < 120_000 && (!i || m.month > now.past[i - 1].month) && m.population >= 0 && m.passengers >= -1 && [m.happy, m.educated].every((v) => v === -1 || share(v)))) throw new Error('bad city data');
  return now;
}
function readExtras(x: any, half: number): CityExtras {
  const text = (s: unknown) => { if (typeof s !== 'string' || s.length > 2000) throw new Error('bad text'); return s; };
  const num = (v: unknown) => { if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('bad number'); return v; };
  const maybe = <T>(v: unknown, f: (v: any) => T) => (v === undefined || v === null ? undefined : f(v));
  const rows = (a: unknown): any[] => { if (!Array.isArray(a) || !a.every((r) => r && typeof r === 'object')) throw new Error('bad list'); return a; };
  const dir = (v: number) => (v < 0 ? -1 : 1), list = <T>(a: unknown, f: (v: unknown) => T) => { if (!Array.isArray(a)) throw new Error('bad list'); return a.map(f); };
  const gridOk = (g: unknown): g is Uint8Array => { if (!(g instanceof Uint8Array) || g.length % 8 !== 0) return false; const a = Math.round(Math.sqrt(g.length / 8)); return a >= 1 && a <= MAX_SIDE && a * a * 8 === g.length; };
  if ((x.source !== 'vellummap' && x.source !== 'cmm' && x.source !== 'cs2' && x.source !== 'save') || (x.grid !== undefined && !gridOk(x.grid))) throw new Error('bad extras');
  const g = x.grid as Uint8Array | undefined, n = g ? g.length / 8 : 0;
  return {
    source: x.source, caps: { lanes: x.lanes === true, buildingParts: x.parts === true }, producer: text(x.producer),
    ...(x.guessed && { guessed: { roads: num(x.guessed.roads), buildings: num(x.guessed.buildings) } }),
    ...(x.unread && { unread: list(x.unread, text) }),
    ...(x.unnamed && { unnamed: { districts: list(x.unnamed.districts, num), parks: list(x.unnamed.parks, num), lines: rows(x.unnamed.lines).map((l) => ({ id: num(l.id), kind: text(l.kind), n: num(l.n) })) } }),
    ...(g && { districtGrid: Uint8Array.from(g, (_, i) => g[(i & 7) * n + (i >> 3)]) }),
    districtStats: new Map(rows(x.districts).map((d) => [num(d.id), { population: maybe(d.population, num), homes: maybe(d.homes, num), jobs: maybe(d.jobs, (j) => ({ commercial: num(j.commercial), industrial: num(j.industrial), office: num(j.office) })), specializations: maybe(d.specializations, (a) => list(a, text)) }])),
    stopInfo: new Map(rows(x.stops).map((s) => [num(s.id), { name: maybe(s.name, text), stationId: maybe(s.stationId, num) }])),
    ...(x.oneway && (() => {
      const id = summed(x.oneway.id), d = whole(x.oneway.dir, id.length), s = whole(x.oneway.source, id.length), t = whole(x.oneway.truth, id.length), bySource = Object.fromEntries(SOURCES.map((k) => [k, 0])) as Record<OneWaySource, number>;
      for (const k of s) { if (!SOURCES[k]) throw new Error('bad source'); bySource[SOURCES[k]]++; }
      return { oneway: { dir: new Map(Array.from(id, (k, i) => [k, dir(d[i])])), source: new Map(Array.from(id, (k, i) => [k, SOURCES[s[i]]])), truth: new Map(Array.from(id, (k, i) => [k, dir(t[i])] as [number, 1 | -1]).filter((_, i) => t[i])), stats: { oneway: id.length, groups: 0, conflicts: 0, bySource } } };
    })()),
    ...(x.speed && (() => { const id = summed(x.speed.id), v = whole(x.speed.v, id.length * 2), k = (i: number) => (v[i] < 0 ? null : v[i] / FINE); return { carSpeed: new Map(Array.from(id, (s, i) => [s, [k(2 * i), k(2 * i + 1)] as [number | null, number | null]])) }; })()),
    ...((x.left === true || x.now?.left === true) && { left: true }), ...(x.now && { now: readNow(x.now) }), ...(x.ground && { ground: readGround(x.ground, half) }), ...(x.garden && { garden: Object.fromEntries(KINDS.map((k) => [k, readPlants(x.garden[k], GARDEN[k], half)])) as unknown as CGarden }), ...(x.built && { built: { segs: summed(x.built.segs), blds: summed(x.built.blds), lines: whole(x.built.lines) } }), ...(x.inferred && { inferredLegs: new Set(summed(x.inferred)) }), ...(x.facts && { factsOnly: new Set(summed(x.facts)) }),
  };
}

// ------------------------------------------------------------------ the shared file

/** The whole city from above at one time of day: WebP pictures of 512 by 512, in the order of `WHOLE` (street/satellite.ts) */
export interface FromAbove { hour: number; tiles: Uint8Array[] }
/** lines that stand for one (line-groups.ts) */
export type Groups = NonNullable<CityContext['groups']>;
/** what a link holds: `map` is a packed map, `save` a .skysave made for exactly that map */
export interface Shared { map: Uint8Array; save?: Uint8Array; above?: FromAbove; groups?: Groups; /** degrees clockwise from the game's north */ north?: number; /** of the building types that the site's own list didn't have */ outlines?: Outlines }
export const packCity = (s: Shared) => wrap(CITY, { v: SKYCITY_VERSION, map: s.map, ...(s.save && { save: s.save }), ...(s.groups?.length && { groups: new TextEncoder().encode(JSON.stringify(s.groups)) }), ...(s.north && { north: s.north }), ...(s.outlines?.length && { outlines: new TextEncoder().encode(JSON.stringify(sendable(s.outlines))) }), ...(s.above && { above: { hour: s.above.hour, sizes: planes(s.above.tiles.map((t) => t.length)), tiles: joined(s.above.tiles) } }) });
function joined(l: Uint8Array[]): Uint8Array { const out = new Uint8Array(l.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of l) { out.set(b, at); at += b.length; } return out; }

/** how many squares the map is photographed in, and how wide their pictures are */
export const SQUARES = 64, SQUARE_PX = 512;
/** a WebP picture's width and height as its header has them; a browser refuses one whose content says otherwise */
function webpSize(b: Uint8Array): [number, number] | null {
  const is = (at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0)), n = (at: number) => b[at] | (b[at + 1] << 8);
  if (b.length < 30 || !is(0, 'RIFF') || !is(8, 'WEBP')) return null;
  if (is(12, 'VP8 ')) return [n(26) & 0x3fff, n(28) & 0x3fff];
  if (is(12, 'VP8L')) return [(n(21) & 0x3fff) + 1, ((n(22) >> 6 | b[24] << 10) & 0x3fff) + 1];
  return is(12, 'VP8X') ? [(n(24) | b[26] << 16) + 1, (n(27) | b[29] << 16) + 1] : null;
}
function readAbove(x: any): FromAbove {
  const sizes = whole(x.sizes, SQUARES), all = x.tiles, tiles: Uint8Array[] = [];
  if (!Number.isInteger(x.hour) || x.hour < 0 || x.hour > 23 || !(all instanceof Uint8Array)) throw new Error('bad pictures');
  let at = 0;
  for (const n of sizes) {
    const t = all.subarray(at, at += Math.max(0, n)), size = webpSize(t);
    // a few bytes can say 16,000 by 16,000, which would take a gigabyte to show
    if (t.length !== n || size?.[0] !== SQUARE_PX || size[1] !== SQUARE_PX) throw new Error('bad picture');
    tiles.push(t);
  }
  if (at !== all.length) throw new Error('bad pictures');
  return { hour: x.hour, tiles };
}
function readGroups(b: unknown): Groups {
  if (!(b instanceof Uint8Array) || b.length > MiB) throw new Error('bad groups');
  return sanitizeContext({ format: 'skyline-atlas-context', groups: JSON.parse(new TextDecoder().decode(b)) }, '').groups ?? [];
}
function outlinesIn(b: unknown): Outlines {
  if (!(b instanceof Uint8Array) || b.length > OUTLINES_SIZE) throw new Error('bad outlines');
  return readOutlines(JSON.parse(new TextDecoder().decode(b)));
}
export async function unpackCity(file: Uint8Array): Promise<Shared> {
  const f = await unwrap(file, CITY, 24 * MiB, 4096);
  // only a packed map and a .skysave: a link must not be a way to feed someone the readers of whole exports and saves
  if (!(f.map instanceof Uint8Array) || !isPackedMap(f.map) || (f.save !== undefined && !(f.save instanceof Uint8Array && isSkysave(f.save)))) throw new Error('bad city');
  return { map: f.map, save: f.save, ...(f.groups && { groups: readGroups(f.groups) }), ...(northOf(f.north) && { north: f.north }), ...(f.outlines && { outlines: outlinesIn(f.outlines) }), ...(f.above && { above: readAbove(f.above) }) };
}

/** magic, version, then gzip of the header's length, the header and the arrays, as in a .skysave */
async function wrap(magic: number[], body: object): Promise<Uint8Array> {
  const bin: Uint8Array[] = [], header = new TextEncoder().encode(JSON.stringify(pack(body, bin, { n: 0 }))), len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, header.length, true);
  const gz = await gzip([len, header, ...bin]), out = new Uint8Array(8 + gz.length);
  out.set(magic); out[7] = SKYCITY_VERSION; out.set(gz, 8);
  return out;
}
async function unwrap(file: Uint8Array, magic: number[], max: number, maxHeader: number): Promise<any> {
  if (!starts(file, magic)) throw new Error('not a shared city');
  if (file[7] > SKYCITY_VERSION) throw new Error('newer');
  const raw = await gunzip(file.subarray(8), max), n = raw.length < 4 ? Infinity : new DataView(raw.buffer, raw.byteOffset, 4).getUint32(0, true);
  if (4 + n > raw.length || n > maxHeader) throw new Error('bad header');
  const bin = raw.subarray(4 + n), f = unpack(JSON.parse(new TextDecoder().decode(raw.subarray(4, 4 + n))), bin, { left: bin.length });
  if (!f || typeof f !== 'object') throw new Error('bad header');
  return f;
}
