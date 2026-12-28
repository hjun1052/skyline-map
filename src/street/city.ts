// The city around the viewer, from the save and the player's own game files: loads what is near, finer the nearer it is,
// and drops what is left behind.
import * as T from 'three';
import type { Scenery } from '../sim/scenery';
import { ROAD_FALLBACK } from './keep';
import { dataOf, groundOf, prefabsOf } from './models';
import { unpackMesh, unpackTexture, type Building, type Kind, type Mat, type MeshData, type Model, type Net, type Prefab, type Prop, type Tree, type Vehicle } from './assets';
import { levelled, paint, rawHeight, waterLevel, type Lot, type Strip, type Terrain } from './ground';
import { Grass, water, waterMaterial } from './cover';
import { decalGeometry, family, geometry, groundMaterial, lampLit, LAMPS, material, modelGeometry, shadowMaterial, shared, texture, type Family, type Ground3, type Textures } from './materials';
import { alongRoad, Dice, modelAt, onLot, onMap, type Item } from './place';
import { Streets, type Spot } from './streets';
import { at as onCurve, bend, passes, Roads, type Bent, type Piece, type V3 } from './roads';

export type CityScene = Scenery & Terrain;
/** what the ground is made of (SaveGrids.soil); ordinary ground everywhere when the save doesn't say */
function soilTexture(soil: Uint8Array | null): T.DataTexture {
  const t = soil ? new T.DataTexture(soil, 512, 512) : new T.DataTexture(new Uint8Array([128, 128, 0, 0]), 1, 1);
  t.magFilter = T.LinearFilter; t.minFilter = T.LinearFilter; t.needsUpdate = true;
  return t;
}
const CELL = 128, HALF = 8640;
/** how far out each kind of thing is loaded, metres */
const FAR = { road: 1100, building: 1500, item: 300, tree: 1500 };
/** the same from straight above, from the edge of the picture: what can still throw a shadow into it */
const BESIDE: typeof FAR = { road: 40, building: 260, item: 20, tree: 60 };
/** A satellite never looks quite straight down: everything leans away from where it is, by this much of its height above the ground (east, and three's z). The
 * ground itself stays, so that the map's lines still fit. North, so that one sees the sides in the sun. */
const LEAN = [0.05, -0.2] as const;
/** the height from which what stands at a spot leans */
type Foot = (x: number, z: number) => number;
const key = (i: number, j: number) => i * 4096 + j;
const cellOf = (v: number) => Math.floor((v + HALF) / CELL);

/** how far a spot is from the line between two points, and how high the line is there */
const beside = (p: V3, r: V3, x: number, z: number) => { const ex = r[0] - p[0], ez = r[2] - p[2], u = Math.max(0, Math.min(1, ((x - p[0]) * ex + (z - p[2]) * ez) / (ex * ex + ez * ez || 1))); return { d: Math.hypot(x - p[0] - ex * u, z - p[2] - ez * u), h: p[1] + (r[1] - p[1]) * u }; };

/** runs at most `n` tasks at once, the nearest first */
class Queue {
  private wait: { go: () => Promise<unknown>; near: () => number }[] = []; private busy = 0;
  constructor(private n: number) {}
  get left() { return this.wait.length + this.busy; }
  add<R>(go: () => Promise<R>, near: () => number): Promise<R> { return new Promise((ok, no) => { this.wait.push({ go: () => go().then(ok, no), near }); this.next(); }); }
  clear() { this.wait.length = 0; }
  private next() {
    while (this.busy < this.n && this.wait.length) {
      let best = 0, d = Infinity;
      this.wait.forEach((w, i) => { const v = w.near(); if (v < d) { d = v; best = i; } });
      this.busy++;
      void this.wait.splice(best, 1)[0].go().finally(() => { this.busy--; this.next(); });
    }
  }
}

interface Look { material: T.Material; depth?: T.Material }
/** a model ready to draw, or on its way */
interface Shape { geometry: T.BufferGeometry | null; material: T.Material | null; depth?: T.Material; radius: number; state: 0 | 1 | 2 | 3; used: number }
/** one thing standing somewhere: matrix, colour, and the models it is drawn with near and far */
interface Stand { x: number; y: number; z: number; near: Model | null; far: Model | null; matrix: T.Matrix4; tint: [number, number, number, number]; kind: Kind; scale: number; lights?: V3[]; /** the building it is (a part of) */ id?: number; /** one of the map's own trees */ wild?: boolean }
interface Grove { model: Model; tint: number[]; at: number[]; tints: number[] }
interface Cell { i: number; j: number; lots: Lot[]; strips: Strip[]; bridges: Strip[]; stands: Stand[]; items: Stand[]; trees: Stand[]; /** the same for the map, by kind and ready to copy: there are tens of thousands */ groves: Map<string, Grove>; roads: T.Group | null; roadsFar: T.Group | null; height: Float32Array | null; level: Promise<void> | null; did: { b?: boolean; v?: boolean; i?: boolean; t?: boolean; r?: boolean; f?: boolean } }

/** the largest squares of ground that are levelled under roads and buildings; pictures from above need no larger ones, or the ground hides the roads */
const LEVELLED = 1080;
const linear = (c: number[] | undefined): [number, number, number] => { const v = new T.Color().setRGB(c?.[0] ?? 1, c?.[1] ?? 1, c?.[2] ?? 1, T.SRGBColorSpace); return [v.r, v.g, v.b]; };
const GONE = 2 | 0x80000 | 0x8000000, COLLAPSED = 0x400000;
/** AI kinds with nothing to see from the street: routes, pipes, tunnels */
const UNSEEN = /TransportLine|TransportPath|TourLine|WaterPipe|ShipPath|FlightPath|CargoPath|Tunnel|ConnectionAI/;

/** trees have a layer of their own: windows don't reflect the ones close by, which would show up in every far tower */
export const LEAVES = 1;

/** in no picture, but in the way of the sun: three takes what a shadow is cut out with from the material itself */
const ghostOf = (m: T.Material): T.Material => m.userData.ghost ??= new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, map: (m as T.MeshStandardMaterial).map, side: m.side, alphaToCoverage: m.alphaToCoverage });

export class City {
  readonly group = new T.Group();
  /** models the player's files don't have, by name */
  readonly missing = new Set<string>();
  private prefabs = new Map<string, Prefab | null>();
  private asking = new Map<string, Promise<void>>();
  private batch: { keys: string[]; done: Promise<void> } | null = null;
  private meshes = new Map<string, Promise<MeshData>>();
  private textures = new Map<string, Promise<T.Texture>>();
  private shapes = new Map<string, Shape>();
  private cells = new Map<number, Cell>();
  private segs = new Map<number, number[]>(); private nodes = new Map<number, number[]>(); private blds = new Map<number, number[]>(); private props = new Map<number, number[]>(); private treesIn = new Map<number, number[]>(); private carsIn = new Map<number, number[]>();
  private queue = new Queue(10);
  private live = new Map<string, T.InstancedMesh>();
  private tiles = new Map<string, { mesh: T.Mesh; size: number; h: Float32Array; cover: Uint8Array; px: number }>();
  private grass!: Grass; private grassStale = true; private wet = new Map<number, T.Mesh | null>(); private waterLook!: T.Material;
  private roads!: Roads; private lanes = new Map<number, number[]>();
  /** taking pictures from straight above: half the width of the square, and the metres one pixel shows; null in the street */
  above: { half: number; fine: number } | null = null; private going = 0; private pools: T.InstancedMesh | null = null;
  private land: T.Texture | null = null; private soil: T.Texture | null = null; private wide = { value: 1 };
  private fixed: string[] = []; private swept = new T.Vector3(1e9, 0, 0); private filled = 0; private pause = 120;
  private ground!: Ground3; ready = false; private stop = false;
  private seen = new T.Vector3(1e9, 0, 0); private stale = true; private eye = new T.Vector3();

  constructor(private readonly s: CityScene, private readonly renderer: T.WebGLRenderer, private readonly progress: () => void) {
    const put = (m: Map<number, number[]>, x: number, z: number, id: number) => { const k = key(cellOf(x), cellOf(z)), l = m.get(k); if (l) l.push(id); else m.set(k, [id]); };
    const { net, buildings: b, props, trees, cars } = s;
    for (let i = 1; i < net.segCount; i++) if (net.segFlags[i] & 1 && !(net.segFlags[i] & 2)) put(this.segs, (net.nodeX[net.segStart[i]] + net.nodeX[net.segEnd[i]]) / 2, (net.nodeZ[net.segStart[i]] + net.nodeZ[net.segEnd[i]]) / 2, i);
    for (let i = 1; i < net.nodeCount; i++) if (net.nodeFlags[i] & 1 && !(net.nodeFlags[i] & 2)) put(this.nodes, net.nodeX[i], net.nodeZ[i], i);
    for (let i = 1; i < b.flags.length; i++) if (b.flags[i] & 1 && !(b.flags[i] & GONE)) put(this.blds, b.posX[i], b.posZ[i], i);
    for (let i = 0; i < props.id.length; i++) put(this.props, props.x[i], props.z[i], i);
    for (let i = 0; i < trees.id.length; i++) put(this.treesIn, trees.x[i], trees.z[i], i);
    if (cars) for (let i = 0; i < cars.prefab.length; i++) put(this.carsIn, cars.x[i], cars.z[i], i);
  }

  /** on the map itself: only what stands on the ground, and that is flat there. How far it is shown, and how wide a pixel is one metre away */
  flat: { /** the buildings the map has */ drawn: Set<number>; reach: number; pixel: number; at: T.Vector3; /** the height of the ground where the map isn't flat */ lift: ((x: number, z: number) => number) | null } | null = null;
  /** pictures of the ground alone, for models to stand on: these buildings and the map's own trees only throw their shadows */
  ghosts: Set<number> | null = null;
  /** the buildings that are drawn with their models now */
  readonly shown = new Set<number>();
  /** the map's ground is another one: everything is put in its place again */
  relay(lift: ((x: number, z: number) => number) | null) { this.flat!.lift = lift; this.cells.clear(); this.stale = true; }
  async open(above = false) {
    if (this.flat) {
      const p = this.plain(0x808080);
      this.queue = new Queue(48); this.ground = { grass: p, pavement: p, gravel: p, ruined: p, cliff: p, sand: p, road: p, tiling: {} } as unknown as Ground3; this.ready = true; return;
    }
    if (above) { this.queue = new Queue(48); /* nobody walks here: what comes in may keep the page busy */ this.above = { half: 0, fine: 1 }; this.land = this.survey(); this.soil = soilTexture(this.s.soil); }
    const g = await groundOf(this.s.environment);
    const tex = async (k: string | null, fallback: number) => k ? this.texture(k, true, 2048) : this.plain(fallback);
    const [grass, pavement, gravel, ruined, cliff, sand, road] = await Promise.all([tex(g.tex.grass, 0x5d6f35), tex(g.tex.pavement, 0x8b8982), tex(g.tex.gravel, 0x8a8071), tex(g.tex.ruined, 0x6a5a44), tex(g.tex.cliff, 0x77706a), tex(g.tex.sand, 0x8b7b52), tex(g.tex.road, 0x55565a)]);
    this.fixed = Object.values(g.tex).filter((k) => k !== null).map((k) => k + '@2048');
    this.ground = { grass, pavement, gravel, ruined, cliff, sand, road, tiling: g.tiling };
    this.grass = new Grass(this.ground); this.waterLook = waterMaterial(g.water, above); this.group.add(this.grass.mesh);
    const names = this.s.net.prefabNames, used = new Set<number>();
    for (let i = 1; i < this.s.net.segCount; i++) if (this.s.net.segFlags[i] & 1) used.add(this.s.net.segPrefab[i]);
    await this.need([...used].filter((p) => names[p]).map((p) => 'net/' + names[p]).concat(ROAD_FALLBACK.flatMap(([, n]) => [`net/${n}`, `net/${n} Elevated`])));
    const info = [...names].map((n, i) => {
      if (!n || !used.has(i)) return null;
      const own = this.prefabs.get('net/' + n) as Net | null | undefined;
      if (own) return UNSEEN.test(own.ai) && !/slope/i.test(n) ? null : own; // the way down into a tunnel is out in the open
      const like = ROAD_FALLBACK.find(([r]) => r.test(n))?.[1];
      this.missing.add(n);
      return !like || /tunnel|slope/i.test(n) ? null : (/elevated|bridge/i.test(n) && this.prefabs.get(`net/${like} Elevated`) || this.prefabs.get('net/' + like) || null) as Net | null;
    });
    this.roads = new Roads(this.s.net, (seg) => info[this.s.net.segPrefab[seg]], (id) => this.s.buildings.angle[id]);
    if (above) this.spans();
    this.ready = true;
  }
  /** how far from a picture the roads of a cell can still be seen in it, where that is further than usual: a road belongs to the cell its middle is in, but a bridge
   * can be 400 m long and throws its shadow far; and the roads off the ground that pass over a cell */
  private wideRoads = new Map<number, number>(); private widest = 0; private over = new Map<number, number[]>();
  private spans() {
    const { net } = this.s, reach = (k: number, r: number) => { if (r > (this.wideRoads.get(k) ?? BESIDE.road)) this.wideRoads.set(k, r); this.widest = Math.max(this.widest, r); };
    for (const [k, l] of this.segs) for (const s of l) {
      const i = this.roads.info(s); if (!i) continue;
      const a = net.segStart[s], b = net.segEnd[s], { line } = this.strip(s)!, [x, , z] = line[0], [u, , w] = line[line.length - 1], high = Math.max(this.up(a), this.up(b));
      reach(k, Math.max(...line.map((p) => Math.hypot(p[0] - (x + u) / 2, p[2] - (z + w) / 2))) + i.halfWidth + 1.5 * high);
      for (const n of [a, b]) reach(key(cellOf(net.nodeX[n]), cellOf(net.nodeZ[n])), i.halfWidth + 1.5 * high);
      if (i.flatten) continue;
      const cells = new Set<number>();
      for (let j = 0; j + 1 < line.length; j++) { // along its curve
        const [p, q] = [line[j], line[j + 1]], n = Math.ceil(Math.hypot(q[0] - p[0], q[2] - p[2]) / 32) || 1;
        for (let m = 0; m <= n; m++) for (const e of [-32, 32]) for (const o of [-32, 32]) cells.add(key(cellOf(p[0] + (q[0] - p[0]) * m / n + e), cellOf(p[2] + (q[2] - p[2]) * m / n + o)));
      }
      for (const c of cells) { const have = this.over.get(c); if (have) have.push(s); else this.over.set(c, [s]); }
    }
  }
  /** how much of the map is under trees and under water, square by square of 16 m */
  private survey() {
    const n = 1080, { trees, water, size } = this.s, wood = new Float32Array(n * n), out = new Uint8Array(2 * n * n);
    for (let i = 0; i < trees.id.length; i++) {
      const u = (trees.x[i] + HALF) / 16 - 0.5, v = (trees.z[i] + HALF) / 16 - 0.5, a = Math.floor(u), b = Math.floor(v);
      for (const [p, q] of [[0, 0], [1, 0], [0, 1], [1, 1]]) if (a + p >= 0 && b + q >= 0 && a + p < n && b + q < n) wood[(b + q) * n + a + p] += (p ? u - a : 1 - u + a) * (q ? v - b : 1 - v + b) * 0.3;
    }
    for (let j = 1; j < n - 1; j++) for (let i = 1; i < n - 1; i++) {
      let w = 0, t = 0;
      for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) { const k = (p ? 1 : 2) * (q ? 1 : 2) / 16; if (water[(j + q) * size + i + p] > 0.08) w += k; t += wood[(j + q) * n + i + p] * k; }
      out[2 * (j * n + i)] = Math.min(255, t * 255); out[2 * (j * n + i) + 1] = w * 255;
    }
    const t = new T.DataTexture(out, n, n, T.RGFormat); t.magFilter = T.LinearFilter; t.minFilter = T.LinearFilter; t.needsUpdate = true;
    return t;
  }
  close() {
    this.stop = true; this.queue.clear(); this.land?.dispose(); this.soil?.dispose(); this.shade.dispose();
    for (const t of this.textures.values()) void t.then((x) => x.dispose(), () => {});
    this.group.traverse((o) => { const m = o as T.Mesh; m.geometry?.dispose(); });
    for (const s of this.shapes.values()) { s.geometry?.dispose(); s.material?.dispose(); s.depth?.dispose(); }
  }
  /** looks at everything again at the next frame */
  refresh() { this.stale = true; }
  /** downloads still to come */
  get loading() { return this.queue.left; }
  /** more is about to appear */
  get busy() { return !!this.queue.left || this.stale || !!this.tiling.size; }
  /** all of the ground is there */
  get grounded() { return !this.bare; }
  private get coming() { if (this.queue.left || this.tiling.size || this.going) return true; for (const s of this.shapes.values()) if (s.state === 1) return true; return false; }
  /** from above: things are here that aren't put in their places yet */
  private heap = false;
  /** nothing at all is still to come */
  get settled() { return !this.stale && !this.heap && !this.coming; }
  /** how far a square (or a point) is from the viewer, or from the edge of the picture */
  private off(x: number, z: number, size = 0): number { const h = this.above?.half ?? 0, { x: ex, z: ez } = this.eye; return Math.hypot(Math.max(x - ex - h, ex - h - x - size, 0), Math.max(z + ez - h, -ez - h - z - size, 0)); }

  // ---- the player's files

  private async need(keys: string[]): Promise<void> {
    const wait: Promise<void>[] = [], fresh: string[] = [];
    for (const k of new Set(keys)) if (!this.prefabs.has(k)) { const p = this.asking.get(k); if (p) wait.push(p); else fresh.push(k); }
    if (fresh.length) {
      const p = prefabsOf(fresh).then((l) => { fresh.forEach((k, i) => { this.prefabs.set(k, l[i]); this.asking.delete(k); }); });
      for (const k of fresh) this.asking.set(k, p);
      wait.push(p);
    }
    await Promise.all(wait);
  }
  /** as `need`, with everything those props and trees may turn into */
  private async needItems(keys: string[]) {
    let next = keys;
    for (let depth = 0; depth < 5 && next.length; depth++) {
      await this.need(next);
      next = next.flatMap((k) => { const p = this.prefabs.get(k) as Prop | Tree | null; return p?.variations?.map((v) => k.slice(0, 5) + v.name) ?? []; }).filter((k) => !this.prefabs.has(k));
    }
  }
  private find = (kind: Kind, name: string) => this.prefabs.get(`${kind}/${name}`);

  /** bytes read since the last time everything unused was let go */
  private weight = 0;
  private data(k: string, near: () => number, max?: number) { return this.queue.add(() => dataOf(k, max), near).then((b) => { this.weight += b.byteLength; return b; }); }
  private mesh(k: string, near = () => 0) { let m = this.meshes.get(k); if (!m) this.meshes.set(k, m = this.data(k, near).then(unpackMesh)); return m; }
  private texture(k: string, colour: boolean, max: number, near = () => 0) {
    const id = `${k}@${max}`; let t = this.textures.get(id);
    if (!t) this.textures.set(id, t = this.data(k, near, max).then((b) => texture(unpackTexture(b), colour, max)));
    return t;
  }
  private plain(c: number) { const t = new T.DataTexture(new Uint8Array([c >> 16, (c >> 8) & 255, c & 255, 255]), 1, 1); t.colorSpace = T.SRGBColorSpace; t.wrapS = t.wrapT = T.RepeatWrapping; t.needsUpdate = true; return t; }
  private async textured(mat: Mat, near: () => number, max: number): Promise<Textures> {
    const t = mat.tex, get = (k: string | undefined, colour: boolean, m: number) => k ? this.texture(k, colour, m, near).catch(() => undefined) : undefined;
    const [main, mask, normal] = await Promise.all([get(t._MainTex, true, max * 2), get(/TrafficLight/.test(mat.shader) ? undefined : t._ACIMap ?? t._APRMap ?? t._XYCAMap, false, max) /* a traffic light's mask is a plain grey, not a cut-out */, get(t._XYSMap, false, max)]);
    return { main, mask, normal };
  }
  private materials = new Map<string, { made: Promise<Look>; got?: Look; keys: string[] }>();
  private materialFor(mat: Mat, f: Family, near: () => number, tint: number[] = [1, 1, 1], surface: 'pavement' | 'gravel' | 'grass' = 'grass', max = this.above ? 512 : 1024) {
    const t = mat.tex, road = f === 'road' || f === 'bridge', k = [f, t._MainTex, t._ACIMap ?? t._APRMap ?? t._XYCAMap, t._XYSMap, road ? tint.slice(0, 3) + surface : mat.color._FloorParams?.[1], max].join();
    let m = this.materials.get(k);
    if (!m) {
      const made = (f === 'wire' ? Promise.resolve({} as Textures) : this.textured(mat, near, max)).then((x): Look => ({ material: material(f, x, this.ground, tint, surface, /Vehicle/.test(mat.shader) ? 0 : mat.color._FloorParams?.[1] || 3.1, !!this.above), depth: shadowMaterial(f, x) })), own: { made: Promise<Look>; got?: Look; keys: string[] } = m = { made, keys: Object.values(t).flatMap((x) => [`${x}@${max}`, `${x}@${2 * max}`]) };
      void made.then((x) => { own.got = x; }, () => {});
      this.materials.set(k, m);
    }
    return m.made;
  }

  /** the largest textures of the models that stand around; as wide as a picture from above can get, nobody would see more */
  private get detail() { return this.flat ? 256 : !this.above ? 1024 : this.above.fine < 0.5 ? 512 : 256; }
  private shapeKeys = new WeakMap<Model, string>(); private keyed = 0;
  private shapeKey(m: Model) { if (this.keyed !== this.detail) { if (this.keyed) this.swept.set(1e7, 0, 0); /* those of the other size can go */ this.keyed = this.detail; this.shapeKeys = new WeakMap(); } let k = this.shapeKeys.get(m); if (!k) { const t = m.mat.tex; this.shapeKeys.set(m, k = [m.mesh, m.mat.shader, t._MainTex, t._ACIMap, t._XYCAMap, t._XYSMap, m.mat.color._DecalSize, this.keyed].join()); } return k; }
  private shape(m: Model, d: number): Shape {
    const k = this.shapeKey(m);
    let s = this.shapes.get(k);
    if (!s) {
      const f = family(m.mat), made: Shape = s = { geometry: null, material: null, radius: 0, state: f ? 1 : 3, used: d };
      this.shapes.set(k, s);
      if (f) void Promise.all([f === 'decal' ? decalGeometry(m.mat) : this.mesh(m.mesh, () => made.used).then(modelGeometry), this.materialFor(m.mat, f, () => made.used, undefined, undefined, this.detail)]).then(([g, x]) => {
        g.computeBoundingSphere();
        Object.assign(made, { geometry: g, material: x.material, depth: x.depth, radius: g.boundingSphere!.radius + g.boundingSphere!.center.length(), state: 2 });
        this.stale = true;
      }, () => { made.state = 3; });
    }
    s.used = d;
    return s;
  }

  // ---- cells

  private cell(i: number, j: number): Cell {
    const k = key(i, j);
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, c = { i, j, lots: [], strips: [], bridges: [], stands: [], items: [], trees: [], groves: new Map(), roads: null, roadsFar: null, height: null, level: null, did: {} });
    return c;
  }
  private strip(seg: number): Strip | null {
    const info = this.roads.info(seg);
    if (!info) return null;
    const [l, r] = this.roads.edges(seg), n = Math.max(2, Math.min(12, Math.round(Math.hypot(l[3][0] - l[0][0], l[3][2] - l[0][2]) / 8))), line: V3[] = [], edges: [V3[], V3[]] = [[], []], net = this.s.net;
    line.push(this.roads.pos(net.segStart[seg]));
    for (let i = 0; i <= n; i++) { const a = onCurve(l, i / n), b = onCurve(r, i / n); edges[0].push(a); edges[1].push(b); line.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]); }
    line.push(this.roads.pos(net.segEnd[seg]));
    // how far one edge begins, or ends, ahead of the other
    const slant = (i: number, j: number) => { const [a, b, c] = [l[i], r[i], line[j]], d = line[j + 1], x = d[0] - c[0], z = d[2] - c[2]; return Math.abs((b[0] - a[0]) * x + (b[2] - a[2]) * z) / (Math.hypot(x, z) || 1); };
    return Math.abs(l[3][1] - l[0][1]) > 0.2 && Math.max(slant(0, 1), slant(3, n)) > 0.5 ? { info, line, edges } : { info, line };
  }
  private footing = new Map<number, { lots: Lot[]; strips: Strip[]; bridges: Strip[] }>();
  /** the lots and roads whose middle is in a cell */
  private async base(i: number, j: number) {
    const k = key(i, j), known = this.footing.get(k);
    if (known) return known;
    const b = this.s.buildings, ids = this.blds.get(k) ?? [];
    await this.need(ids.flatMap((id) => b.prefabNames[b.prefab[id]] ? ['building/' + b.prefabNames[b.prefab[id]]] : []));
    const lots: Lot[] = [];
    for (const id of ids) {
      const info = this.find('building', b.prefabNames[b.prefab[id]] ?? '') as Building | null;
      if (!info) { const n = b.prefabNames[b.prefab[id]]; if (n) this.missing.add(n); continue; }
      const [mx, mz] = modelAt(info, b.posX[id], b.posZ[id], b.angle[id], b.length[id]);
      lots.push({ info, x: b.posX[id], y: b.posY[id], z: b.posZ[id], mx, mz, angle: b.angle[id], width: b.width[id], length: b.length[id] });
    }
    const strips: Strip[] = [], bridges: Strip[] = [];
    for (const s of this.segs.get(k) ?? []) { const t = this.strip(s); if (t) (t.info.flatten || t.info.lower ? strips : bridges).push(t); }
    const out = { lots, strips, bridges };
    this.footing.set(k, out);
    return out;
  }
  /** the lots and roads that can reach into a square */
  private async around(x: number, z: number, size: number) {
    const all: Promise<{ lots: Lot[]; strips: Strip[]; bridges: Strip[] }>[] = [];
    for (let i = cellOf(x) - 1; i <= cellOf(x + size - 1) + 1; i++) for (let j = cellOf(z) - 1; j <= cellOf(z + size - 1) + 1; j++) all.push(this.base(i, j));
    const l = await Promise.all(all);
    return { lots: l.flatMap((c) => c.lots), strips: l.flatMap((c) => c.strips), bridges: l.flatMap((c) => c.bridges) };
  }

  /** the ground as it is drawn, or the water on it */
  private foot: Foot = (x, z) => { const c = this.cells.get(key(cellOf(x), cellOf(z))); return Math.max(c?.height ? this.sampler(c)(x, z) : rawHeight(this.s, x, z), waterLevel(this.s, x, z)); };
  /** how high above the ground the roads of a node are; not at all when one of them lies on it, so that a bridge meets it there */
  private up(n: number): number {
    const [x, y, z] = this.roads.pos(n);
    return this.roads.at.get(n)!.some((s) => this.roads.info(s)?.flatten) ? 0 : Math.max(0, y - Math.max(rawHeight(this.s, x, z), waterLevel(this.s, x, z)));
  }
  private underNode(n: number) { return this.s.net.nodeY[n] + this.s.net.nodeLift[n] / 64 - this.up(n); }
  /** where a road off the ground leans from: what is under its two ends, and evenly from one to the other in between */
  private under(seg: number): Foot {
    const { net } = this.s, [l, r] = this.roads.edges(seg), [ax, az, bx, bz] = [0, 3].flatMap((i) => [(l[i][0] + r[i][0]) / 2, (l[i][2] + r[i][2]) / 2]), ex = bx - ax, ez = bz - az, a = this.underNode(net.segStart[seg]), b = this.underNode(net.segEnd[seg]);
    return (x, z) => a + (b - a) * T.MathUtils.smoothstep(((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1), 0, 1);
  }
  private footOfLot(id: number, info: Building): Foot { const b = this.s.buildings, y = !this.above || info.flatten ? b.posY[id] : this.foot(b.posX[id], b.posZ[id]); return () => y; }
  /** the same for something that may be on such a road */
  private footOf(x: number, y: number, z: number): Foot {
    if (this.above) for (const s of this.over.get(key(cellOf(x), cellOf(z))) ?? []) {
      const { info, line } = this.strip(s)!;
      for (let q = 0; q + 1 < line.length; q++) { const { d, h } = beside(line[q], line[q + 1], x, z); if (d < info.halfWidth && Math.abs(h - y) < 2) return this.under(s); }
    }
    return this.foot;
  }
  private place(it: { x: number; y: number; z: number; angle: number; scale: number }, foot: Foot, main: Model | null, lod: Model | null, kind: Kind, tint: [number, number, number], seed: number, turn?: T.Quaternion): Stand {
    const m = (turn ? new T.Matrix4().makeRotationFromQuaternion(turn) : new T.Matrix4().makeRotationY(it.angle)).scale(new T.Vector3(it.scale, it.scale, it.scale)).setPosition(it.x, it.y, -it.z);
    if (this.above) { const [a, b] = LEAN, h = foot(it.x, it.z); m.premultiply(new T.Matrix4().set(1, a, 0, -a * h, 0, 1, 0, 0, 0, b, 1, -b * h, 0, 0, 0, 1)); }
    return { x: it.x, y: it.y, z: it.z, near: main, far: lod, matrix: m, tint: [...tint, ((seed * 0.61803) % 1)], kind, scale: it.scale };
  }
  private stand(it: Item, seed: number, foot: Foot): Stand | null {
    const p = this.find(it.kind, it.name) as Prop | Tree | null;
    if (!p?.main) return null;
    const c = p.main.mat.color;
    if (p.kind === 'tree') return this.place(it, foot, p.main, null, 'tree', linear(c._Color).map((v) => v * it.shade) as [number, number, number], seed);
    const s = this.place(it, foot, p.main, p.lod, 'prop', linear(it.shade >= 0 ? c['_ColorV' + it.shade] ?? c._Color : c._Color), seed);
    if (p.lights.length) s.lights = p.lights.map(([a, b, d]) => { const v = new T.Vector3(a, b, -d).applyMatrix4(s.matrix); return [v.x, v.y, -v.z]; });
    return s;
  }

  /** On the map the ground is flat and so is the water: what stands on the bottom of it only shows from the surface up */
  private sunk(x: number, y: number, z: number) { const w = waterLevel(this.s, x, z); return (w > rawHeight(this.s, x, z) ? Math.min(0, y - w) : 0) + (this.flat!.lift?.(x, z) ?? 0); }
  private async buildings(c: Cell) {
    const b = this.s.buildings, k = key(c.i, c.j);
    await (this.above ? this.level(c) : this.flat ? this.need((this.blds.get(k) ?? []).flatMap((id) => b.prefabNames[b.prefab[id]] ? ['building/' + b.prefabNames[b.prefab[id]]] : [])) : this.base(c.i, c.j));
    for (const id of this.blds.get(k) ?? []) {
      const info = this.find('building', b.prefabNames[b.prefab[id]] ?? '') as Building | null;
      if (!info || b.flags[id] & COLLAPSED || this.flat && !this.flat.drawn.has(id)) continue;
      const [x, z] = modelAt(info, b.posX[id], b.posZ[id], b.angle[id], b.length[id]), roll = info.varied ? new Dice(id).roll(4) : -1;
      const colour = (m: Mat) => linear(roll >= 0 ? m.color['_ColorV' + roll] : m.color._Color), here = { x, y: this.flat ? this.sunk(b.posX[id], b.posY[id], b.posZ[id]) : b.posY[id], z, angle: b.angle[id], scale: 1 }, foot = this.footOfLot(id, info); // all its parts lean as one
      const from = c.stands.length;
      if (info.main) c.stands.push(this.place(here, foot, info.main, info.lod, 'building', colour(info.main.mat), id));
      const cos = Math.cos(b.angle[id]), sin = Math.sin(b.angle[id]);
      for (const p of info.parts) if (passes(p.flags, b.flags[id], b.flags2[id])) c.stands.push(this.place({ x: x + cos * p.pos[0] - sin * p.pos[2], y: here.y + p.pos[1], z: z + sin * p.pos[0] + cos * p.pos[2], angle: here.angle + p.angle * Math.PI / 180, scale: 1 }, foot, p.model, p.lod, 'building', colour(info.main?.mat ?? p.model.mat), id));
      for (const o of c.stands.slice(from)) o.id = id;
    }
  }
  /** the levelled ground of a cell, for what stands on it */
  private level(c: Cell): Promise<void> { // several ask at the same moment
    const x = c.i * CELL - HALF, z = c.j * CELL - HALF, made = c.level ??= this.around(x, z, CELL).then((a) => { c.height = levelled(this.s, x, z, CELL, 64, a.lots, a.strips); });
    made.catch(() => { c.level = null; });
    return made;
  }
  private sampler(c: Cell) {
    const x0 = c.i * CELL - HALF, z0 = c.j * CELL - HALF, h = c.height!;
    return (x: number, z: number) => {
      const u = (x - x0) / 2, v = (z - z0) / 2;
      if (u < 0 || v < 0 || u > 64 || v > 64) return rawHeight(this.s, x, z);
      const i = Math.min(63, Math.floor(u)), j = Math.min(63, Math.floor(v)), a = u - i, b = v - j, k = j * 65 + i;
      return (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + 65] * (1 - a) + h[k + 66] * a) * b;
    };
  }
  private async items(c: Cell) {
    const k = key(c.i, c.j), b = this.s.buildings, net = this.s.net, { props } = this.s;
    await Promise.all([this.base(c.i, c.j), this.level(c)]);
    const blds = (this.blds.get(k) ?? []).map((id) => [id, this.find('building', b.prefabNames[b.prefab[id]] ?? '') as Building | null] as const), segs = (this.segs.get(k) ?? []).filter((s) => this.roads.info(s)), own = this.props.get(k) ?? [];
    const name = (i: { prop?: string; tree?: string }) => i.prop ? ['prop/' + i.prop] : i.tree ? ['tree/' + i.tree] : [];
    await this.needItems([...blds.flatMap(([, p]) => p?.items.flatMap(name) ?? []), ...segs.flatMap((s) => [...this.roads.info(s)!.lanes.flatMap((l) => l.items.flatMap(name)), ...(net.segTree.has(s) ? ['tree/' + net.segTree.get(s)] : [])]), ...own.flatMap((i) => props.names[props.prefab[i]] ? ['prop/' + props.names[props.prefab[i]]] : [])]);
    const ground = this.sampler(c), put = (l: (Item | null)[], seed: number, foot = this.foot) => { for (const it of l) if (it) { const s = this.stand(it, seed + c.items.length, foot); if (s) (s.kind === 'tree' ? c.trees : c.items).push(s); } };
    for (const [id, p] of blds) if (p && !(b.flags[id] & COLLAPSED)) { const [x, z] = modelAt(p, b.posX[id], b.posZ[id], b.angle[id], b.length[id]); put(onLot(this.find, p, id, b.length[id], x, b.posY[id], z, b.angle[id], ground), id, p.flatten ? this.footOfLot(id, p) : this.foot); }
    for (const s of segs) {
      const lanes: number[] = [];
      for (let l = net.segFirstLane[s]; l && lanes.length < 64; l = net.laneNext[l]) lanes.push(l);
      const i = this.roads.info(s)!;
      put(alongRoad(this.find, this.roads, s, lanes, this.s.leftHand, i.follow && !i.segments.length ? ground : null), s, this.above ? this.under(s) : this.foot);
    }
    put(own.map((i) => { const n = props.names[props.prefab[i]]; return n ? onMap(this.find, 'prop', n, props.id[i], props.x[i], props.z[i], props.angle![i], ground) : null; }), 0);
  }
  /** what was on the roads, on the rails and in the car parks when the game was saved */
  private async cars(c: Cell) {
    const l = this.carsIn.get(key(c.i, c.j)), { cars, lineColours } = this.s;
    if (!l || !cars) return;
    await Promise.all([this.need(l.flatMap((i) => cars.names[cars.prefab[i]] ? ['vehicle/' + cars.names[cars.prefab[i]]] : [])), this.level(c)]);
    for (const i of l) {
      const name = cars.names[cars.prefab[i]] ?? '', p = this.find('vehicle', name) as Vehicle | null;
      if (!p) { if (name) this.missing.add(name); continue; }
      const own = lineColours.get(cars.line[i]), roll = p.varied ? new Dice(cars.seed[i]).roll(4) : -1, [x, y, z, w] = cars.turn.subarray(4 * i, 4 * i + 4), at = { x: cars.x[i], y: cars.y[i], z: cars.z[i], angle: 0, scale: 1 }, foot = this.footOf(at.x, at.y, at.z);
      for (const { model, lod } of [{ model: p.main, lod: p.lod }, ...p.parts]) if (model) {
        const c4 = (p.main ?? model).mat.color, tint = own ? new T.Color(own).toArray() as [number, number, number] : linear(roll >= 0 ? c4['_ColorV' + roll] ?? c4._Color : c4._Color);
        const s = this.place(at, foot, model, lod, 'vehicle', tint, i, new T.Quaternion(-x, -y, z, w)); c.items.push(s);
      }
    }
  }
  private async trees(c: Cell) {
    const k = key(c.i, c.j), { trees } = this.s, own = this.treesIn.get(k) ?? [], name = (i: number) => trees.names[trees.prefab[i]];
    if (!own.length) return;
    await Promise.all([this.needItems(own.flatMap((i) => name(i) ? ['tree/' + name(i)] : [])), this.flat ? null : this.level(c)]);
    const ground = this.flat ? this.flat.lift ?? (() => 0) : this.sampler(c);
    for (const i of own) { const n = name(i), it = n && onMap(this.find, 'tree', n, trees.id[i], trees.x[i], trees.z[i], 0, ground), s = it && this.stand(it, i, this.foot); if (!s) continue;
      if (!this.flat) { s.wild = true; c.trees.push(s); continue; }
      let g = c.groves.get(n); if (!g) c.groves.set(n, g = { model: s.near!, tint: s.tint, at: [], tints: [] });
      g.at.push(...s.matrix.elements); g.tints.push(...s.tint);
    }
  }
  private leaning(b: Bent, foot: Foot) {
    const { pos } = b, [e, n] = LEAN;
    for (let i = 0; i < pos.length; i += 3) { const up = Math.max(0, pos[i + 1] - foot(pos[i], pos[i + 2])); pos[i] += e * up; pos[i + 2] -= n * up; }
    return b;
  }
  /** the cell's roads as a few meshes, one for each material */
  private async roadMeshes(c: Cell, far: boolean): Promise<T.Group> {
    const k = key(c.i, c.j), pieces: [Piece, Net, Foot?][] = [], high = (s: number) => !!this.above && this.roads.info(s)?.flatten === false;
    for (const s of this.segs.get(k) ?? []) { const i = this.roads.info(s), foot = high(s) ? this.under(s) : undefined; if (i) for (const p of this.roads.segment(s)) pieces.push([p, i, foot]); }
    for (const n of this.nodes.get(k) ?? []) { const l = this.roads.at.get(n), s = l?.find((x) => this.roads.info(x)); if (!s) continue; const at = this.underNode(n), foot = l!.some(high) ? () => at : undefined; for (const p of this.roads.junction(n)) pieces.push([p, this.roads.info(s)!, foot]); }
    const byMat = new Map<string, { f: Family; mat: Mat; info: Net; tint: number[]; bent: Bent[] }>(), near = () => Math.hypot(this.eye.x - (c.i + 0.5) * CELL + HALF, -this.eye.z - (c.j + 0.5) * CELL + HALF);
    await Promise.all(pieces.map(async ([p, info, foot]) => {
      const m = far && p.lod ? p.lod : p.model, f = family(m.mat);
      if (!f || (far && f === 'wire')) return;
      let d: MeshData;
      try { d = await this.mesh(m.mesh, near); } catch { return; }
      const t = m.mat.tex, id = [m.mat.shader, t._MainTex, t._APRMap, t._XYSMap, p.color, info.pavement, info.gravel].join();
      let g = byMat.get(id);
      if (!g) byMat.set(id, g = { f, mat: m.mat, info, tint: p.color, bent: [] });
      const bent = bend(p, d); g.bent.push(foot ? this.leaning(bent, foot) : bent);
    }));
    const out = new T.Group();
    await Promise.all([...byMat.values()].map(async ({ f, mat, info, tint, bent }) => {
      const nv = bent.reduce((n, b) => n + b.pos.length / 3, 0), ni = bent.reduce((n, b) => n + b.index.length, 0), all: Bent = { pos: new Float32Array(3 * nv), normal: new Float32Array(3 * nv), tangent: new Float32Array(4 * nv), uv: new Float32Array(2 * nv), index: new Uint32Array(ni) };
      let v = 0, i = 0;
      for (const b of bent) { all.pos.set(b.pos, 3 * v); all.normal.set(b.normal, 3 * v); all.tangent.set(b.tangent, 4 * v); all.uv.set(b.uv, 2 * v); for (let q = 0; q < b.index.length; q++) all.index[i + q] = b.index[q] + v; v += b.pos.length / 3; i += b.index.length; }
      const { material: m } = await this.materialFor(mat, f, near, tint, f === 'bridge' ? (/Train/.test(mat.shader) ? 'gravel' : 'pavement') : info.pavement ? 'pavement' : info.gravel ? 'gravel' : 'grass'), mesh = new T.Mesh(geometry(all, 1), m);
      mesh.receiveShadow = true; mesh.castShadow = f === 'bridge' && !far;
      out.add(mesh);
    }));
    return out;
  }

  // ---- the ground, finer near the viewer

  private wantTiles() {
    const want = new Set<string>(), least = Math.min(LEVELLED, Math.max(140, 460 * (this.above?.fine ?? 0))), split = (x: number, z: number, size: number) => {
      if (size > least && this.off(x, z, size) < (this.above ? 1 : size * 1.1)) { const h = size / 2; for (const [a, b] of [[0, 0], [h, 0], [0, h], [h, h]]) split(x + a, z + b, h); } else want.add([x, z, size].join());
    };
    const S = 2160; // 8 x 8 of these cover the map
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) split(i * S - HALF, j * S - HALF, S);
    return want;
  }
  private bare = 1; private tiling = new Map<string, Promise<void>>();
  /** how many are not there yet */
  private startTiles(want: Set<string>): number {
    let missing = 0;
    for (const id of want) {
      if (this.tiles.has(id)) continue;
      missing++;
      if (this.tiling.size > (this.above ? 24 : 6) || this.tiling.has(id)) continue;
      const [x, z, size] = id.split(',').map(Number);
      this.tiling.set(id, this.tile(x, z, size).then(({ mesh, ...rest }) => { this.tiling.delete(id); if (this.stop) return; mesh.visible = false; this.tiles.set(id, { mesh, size, ...rest }); this.grassStale = true; this.group.add(mesh); this.stale = true; }));
    }
    return missing;
  }
  private updateTiles() {
    const want = this.wantTiles(), missing = this.bare = this.startTiles(want);
    // a coarse tile stays until everything that replaces it is there
    for (const [id, t] of this.tiles) if (want.has(id)) t.mesh.visible = true;
    if (!missing) for (const [id, t] of this.tiles) if (!want.has(id)) { this.group.remove(t.mesh); t.mesh.geometry.dispose(); const m = t.mesh.material as T.Material; (m.userData.mask as T.Texture).dispose(); m.dispose(); this.tiles.delete(id); }
  }
  private shade = new T.MeshDepthMaterial(); // not three's own, which holds on to the pictures of whatever it drew before
  private async tile(x0: number, z0: number, size: number) {
    const n = 68, { lots, strips } = size <= LEVELLED ? await this.around(x0, z0, size) : { lots: [], strips: [] }, step = size / n, w = n + 1;
    const h = levelled(this.s, x0, z0, size, n, lots, strips), v = w * w, skirt = 4 * w, pos = new Float32Array(3 * (v + skirt)), uv = new Float32Array(2 * (v + skirt)), nor = new Float32Array(3 * (v + skirt)), idx: number[] = [];
    const H = (i: number, j: number) => i >= 0 && j >= 0 && i <= n && j <= n ? h[j * w + i] : rawHeight(this.s, x0 + i * step, z0 + j * step);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
      const k = j * w + i, dx = H(Math.min(n, i + 1), j) - H(Math.max(0, i - 1), j), dz = H(i, Math.min(n, j + 1)) - H(i, Math.max(0, j - 1)), l = Math.hypot(dx, 2 * step, dz);
      pos.set([x0 + i * step, h[k], -(z0 + j * step)], 3 * k); uv.set([i / n, j / n], 2 * k); nor.set([-dx / l, 2 * step / l, dz / l], 3 * k);
      if (i < n && j < n) idx.push(k, k + 1, k + w + 1, k, k + w + 1, k + w);
    }
    // a wall round the edge hides the cracks between tiles of different detail
    const rim = [...Array(w).keys()], sides = [rim.map((i) => i), rim.map((i) => n * w + i), rim.map((j) => j * w), rim.map((j) => j * w + n)];
    sides.forEach((s, q) => s.forEach((k, i) => { const o = v + q * w + i; pos.set([pos[3 * k], pos[3 * k + 1] - step * 1.5 - 1, pos[3 * k + 2]], 3 * o); uv.set([uv[2 * k], uv[2 * k + 1]], 2 * o); nor.set(nor.subarray(3 * k, 3 * k + 3), 3 * o); if (i) idx.push(s[i - 1], k, o, s[i - 1], o, o - 1, s[i - 1], o, k, s[i - 1], o - 1, o); }));
    const px = size <= 270 ? 512 : 256, cv = new OffscreenCanvas(px, px), g = cv.getContext('2d', { willReadFrequently: true })!;
    paint(g, px, x0, z0, size, lots, strips);
    const cover = new Uint8Array(g.getImageData(0, 0, px, px).data.buffer), mask = new T.DataTexture(cover, px, px);
    mask.magFilter = T.LinearFilter; mask.minFilter = T.LinearMipmapLinearFilter; mask.generateMipmaps = true; mask.needsUpdate = true;
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.BufferAttribute(nor, 3)); geo.setAttribute('uv', new T.BufferAttribute(uv, 2)); geo.setIndex(idx);
    const m = groundMaterial(this.ground, mask, this.land, this.soil);
    m.userData.mask = mask;
    const mesh = new T.Mesh(geo, m);
    mesh.receiveShadow = true; mesh.renderOrder = 5000;
    if (this.above) { mesh.castShadow = true; mesh.customDepthMaterial = this.shade; } // or the sun shines through under what stands on a bank
    return { mesh, h, cover, px };
  }
  private updateWater() {
    const S = 1024, R = 5, i0 = Math.floor((this.eye.x + HALF) / S), j0 = Math.floor((-this.eye.z + HALF) / S);
    for (let i = i0 - R; i <= i0 + R; i++) for (let j = j0 - R; j <= j0 + R; j++) {
      if (i < 0 || j < 0 || i > 16 || j > 16 || this.wet.has(key(i, j))) continue;
      const m = water(this.s, i, j, this.waterLook);
      this.wet.set(key(i, j), m); if (m) this.group.add(m);
    }
  }
  private updateGrass() {
    if (this.above) return;
    const near = [...this.tiles].filter(([, t]) => t.size === 135 && t.mesh.visible).map(([id, t]) => ({ x: +id.split(',')[0], z: +id.split(',')[1], ...t }));
    // no blades through a building's own floor
    const floors: { o: Stand; b: T.Box3; c: number; s: number }[] = [];
    for (const c of this.cells.values()) if (Math.hypot((c.i + 0.5) * CELL - HALF - this.eye.x, (c.j + 0.5) * CELL - HALF + this.eye.z) < 180) for (const o of c.stands) {
      const g = o.near && this.shapeOf(o.near)?.geometry;
      if (g && Math.hypot(o.x - this.eye.x, o.z + this.eye.z) < 120) { if (!g.boundingBox) g.computeBoundingBox(); floors.push({ o, b: g.boundingBox!, c: o.matrix.elements[0], s: -o.matrix.elements[2] }); }
    }
    this.grass.update(this.eye, this.grassStale, (x, z) => {
      const t = near.find((t) => x >= t.x && z >= t.z && x < t.x + t.size && z < t.z + t.size);
      if (!t) return null;
      const p = (Math.floor((z - t.z) / t.size * t.px) * t.px + Math.floor((x - t.x) / t.size * t.px)) * 4;
      if (t.cover[p] > 40 || t.cover[p + 1] > 40 || t.cover[p + 2] > 40) return null;
      for (const { o, b, c, s } of floors) { const dx = x - o.x, dz = z - o.z, u = dx * c + dz * s, v = dz * c - dx * s; if (u > b.min.x && u < b.max.x && -v > b.min.z && -v < b.max.z) return null; }
      const n = 68, u = (x - t.x) / t.size * n, v = (z - t.z) / t.size * n, i = Math.min(n - 1, Math.floor(u)), j = Math.min(n - 1, Math.floor(v)), a = u - i, b = v - j, k = j * (n + 1) + i;
      if (Math.abs(t.h[k + n + 2] - t.h[k]) > 3) return null; // too steep
      // the same two triangles the ground is drawn with
      return a > b ? t.h[k] + (t.h[k + 1] - t.h[k]) * a + (t.h[k + n + 2] - t.h[k + 1]) * b : t.h[k] + (t.h[k + n + 2] - t.h[k + n + 1]) * a + (t.h[k + n + 1] - t.h[k]) * b;
    });
    this.grassStale = false;
  }

  /** how high one stands at a spot, coming from height y: on the road or bridge there, else on the ground */
  floor(x: number, z: number, y: number): number {
    const i = cellOf(x), j = cellOf(z);
    let best = this.foot(x, z); // on water as from a boat
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      const f = this.footing.get(key(a, b));
      if (f) for (const { info, line } of [...f.strips, ...f.bridges]) for (let q = 0; q + 1 < line.length; q++) {
        const { d, h: top } = beside(line[q], line[q + 1], x, z), h = top - (info.pavementWidth && d < info.halfWidth - info.pavementWidth ? 0.3 : 0);
        if (d < info.halfWidth && h > best && h < y + 1.2) best = h;
      }
    }
    return best;
  }

  /** the streets one can go along: roads and paths, not tunnels */
  readonly streets = new Streets({
    line: (seg) => { const i = this.roads.info(seg); return i && /Road|Pedestrian/.test(i.ai) && !/Tunnel/.test(i.ai) ? this.strip(seg)!.line.map(([x, y, z]): V3 => [x, y - (i.pavementWidth && i.pavementWidth < i.halfWidth ? 0.3 : 0), z]) : null; },
    // the lane next to the middle, unless lanes run over the middle itself
    aside: (seg) => { let best = Infinity; for (const l of this.roads.info(seg)!.lanes) if (l.type & 1) { if (Math.abs(l.pos) - l.width / 2 < 0.6) return 0; best = Math.min(best, Math.abs(l.pos)); } return best < 1e3 ? best : 0; },
    nodes: (seg) => [this.s.net.segStart[seg], this.s.net.segEnd[seg]],
    at: (node) => this.roads.at.get(node) ?? [],
  });
  /** the place on a street closest to a point (height ignored when it isn't a number) */
  nearest(at: V3, reach: number): Spot | null {
    const i = cellOf(at[0]), j = cellOf(at[2]), r = Math.ceil(reach / CELL) + 1, segs: number[] = [];
    for (let a = i - r; a <= i + r; a++) for (let b = j - r; b <= j + r; b++) segs.push(...this.segs.get(key(a, b)) ?? []);
    return this.streets.nearest(at, segs, reach)?.spot ?? null;
  }

  // ---- every so often

  /** starts loading the cells in reach; true when there are more than it starts at a time */
  private start(show = true): boolean {
    const ci = cellOf(this.eye.x), cj = cellOf(-this.eye.z), R = Math.ceil((this.above ? Math.max(BESIDE.building, this.widest) + this.above.half : FAR.building) / CELL), todo: [number, () => void][] = [], reach = this.above ? BESIDE : FAR, fine = !this.above || this.above.fine < 0.7;
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const x = i * CELL - HALF, z = j * CELL - HALF, d = this.off(x, z, CELL), road = this.above && this.wideRoads.get(key(i, j)) || reach.road;
      if (d > Math.max(reach.building, road)) continue;
      const c = this.cell(i, j), did = c.did, go = (k: keyof Cell['did'], f: () => Promise<unknown>) => { if (!did[k]) todo.push([d, () => { did[k] = true; this.going++; void f().then(() => { this.stale = true; }, () => { did[k] = false; }).finally(() => { this.going--; }); }]); };
      if (d <= reach.building) go('b', () => this.buildings(c));
      if (d < reach.tree) go('t', () => this.trees(c));
      if (d < reach.item) go('i', () => this.items(c));
      if (this.above && d < 120) go('v', () => this.cars(c)); // ponytail: not in the street view yet, where they would stand in one's way; the reach is for ships, trains and planes
      if (fine && d < (this.above ? road : 320)) go('r', async () => { const g = await this.roadMeshes(c, false); if (!this.stop) { c.roads = g; this.group.add(g); } });
      else if (d < road) go('f', async () => { const g = await this.roadMeshes(c, true); if (!this.stop) { c.roadsFar = g; this.group.add(g); } });
      if (!show) continue;
      if (c.roads) c.roads.visible = fine && (d < 400 || !!this.above) || !c.roadsFar;
      if (c.roadsFar) c.roadsFar.visible = !(c.roads?.visible);
    }
    todo.sort((a, b) => a[0] - b[0]);
    const some = this.above ? 400 : 24; // few enough at a time to walk on smoothly; a picture only waits for them
    for (const [, f] of todo.slice(0, some)) f();
    return todo.length > some;
  }
  /** Loads what the next picture from above will need, while this one is taken. Nothing changes in what is drawn. */
  ahead(eye: T.Vector3) {
    if (!this.ready || this.stop) return;
    const now = this.eye.clone();
    this.eye.copy(eye); this.start(false); this.startTiles(this.wantTiles()); this.each(() => {}); this.eye.copy(now);
  }
  /** True when what is drawn changed. For a picture from above, things are only put in their places once all of them are here, or `now` */
  update(eye: T.Vector3, now = false): boolean {
    if (!this.ready || this.stop) return false;
    this.eye.copy(eye);
    if (this.above) this.wide.value = 1 + 0.4 * T.MathUtils.smoothstep(this.above.fine, 0.5, 2);
    this.updateGrass();
    const moved = this.seen.distanceTo(eye) > 10;
    // arrivals are put in a few at a time, not each in a frame of its own
    if (!moved && !now && !(this.heap && !this.coming) && (!this.stale || performance.now() - this.filled < this.pause)) return false;
    const t0 = this.filled = performance.now(); this.stale = false; this.seen.copy(eye);
    if (this.start()) this.stale = true;
    this.updateTiles(); this.updateWater();
    if (this.above && !now) this.each(() => {});
    this.heap = !!this.above && !now && this.coming;
    if (!this.heap) { this.fill(); this.light(); }
    if (this.above) { this.filled = performance.now(); this.pause = Math.max(30, this.filled - t0); }
    if (this.swept.x > 1e8) this.swept.copy(eye); else if (this.swept.distanceTo(eye) > 400 && !this.loading && !this.heap) { this.swept.copy(eye); this.sweep(); }
    this.progress();
    return true;
  }

  /** `update` for the map: `eye` is the camera, `at` the middle of what it looks at */
  onMap(eye: T.Vector3): boolean {
    const f = this.flat!;
    if (!this.ready || this.stop) return false;
    const moved = this.seen.distanceTo(eye) > 0.12 * eye.distanceTo(f.at);
    if (!moved && (!this.stale || performance.now() - this.filled < this.pause)) return false;
    const t0 = performance.now(); this.stale = false; this.seen.copy(eye); this.eye.copy(eye);
    const R = Math.ceil(f.reach / CELL), ci = cellOf(f.at.x), cj = cellOf(-f.at.z), todo: [number, () => void][] = [];
    for (let i = ci - R; i <= ci + R; i++) for (let j = cj - R; j <= cj + R; j++) {
      const d = Math.hypot(i - ci, j - cj) * CELL, k = key(i, j);
      if (d > f.reach || !this.blds.has(k) && !this.treesIn.has(k)) continue;
      const c = this.cell(i, j), go = (n: 'b' | 't', run: () => Promise<unknown>) => { if (!c.did[n]) todo.push([d, () => { c.did[n] = true; this.going++; void run().then(() => { this.stale = true; }, () => { c.did[n] = false; }).finally(() => { this.going--; }); }]); };
      go('b', () => this.buildings(c)); go('t', () => this.trees(c));
    }
    todo.sort((a, b) => a[0] - b[0]); for (const [, go] of todo) go();
    this.shown.clear(); this.fill(); this.plant();
    if (this.swept.x > 1e8) this.swept.copy(f.at); else if (this.swept.distanceTo(f.at) > 800 && !this.loading) { this.swept.copy(f.at); this.sweep(); }
    this.filled = performance.now(); this.pause = Math.max(100, 3 * (this.filled - t0));
    return true;
  }
  /** what to draw on the map: a model the smaller it is on the screen the simpler */
  private eachOnMap(draw: (m: Model, s: Shape, o: Stand, shadow: boolean) => void) {
    const f = this.flat!, { eye } = this;
    for (const c of this.cells.values()) {
      if (Math.hypot((c.i + 0.5) * CELL - HALF - f.at.x, (c.j + 0.5) * CELL - HALF + f.at.z) > f.reach + CELL) continue;
      for (const o of c.stands) {
        const d = Math.hypot(o.x - eye.x, o.y - eye.y, o.z + eye.z), first = o.far ?? o.near!, a = this.shapeOf(first), px = (a?.radius || 12) * 2 / (d * f.pixel);
        if (px < 2) continue;
        const n = px > 110 || !o.far ? this.shape(o.near!, d) : null, g = n?.state === 2 ? n : o.far ? this.shape(o.far, d) : n!;
        if (g.state === 2) { draw(g === n ? o.near! : o.far!, g, o, true); if (o.id !== undefined) this.shown.add(o.id); }
      }
    }
  }
  /** the trees of the map, cell by cell */
  private plant() {
    const f = this.flat!, { eye } = this, want = new Map<string, { q: Shape; l: Grove[]; n: number }>();
    for (const c of this.cells.values()) {
      const x = (c.i + 0.5) * CELL - HALF, z = (c.j + 0.5) * CELL - HALF;
      if (Math.hypot(x - f.at.x, z + f.at.z) > f.reach + CELL) continue;
      const d = Math.max(1, Math.hypot(x - eye.x, f.at.y - eye.y, z + eye.z) - 90);
      for (const g of c.groves.values()) {
        const s = this.shape(g.model, d); if (s.state !== 2 || s.radius * 2 / (d * f.pixel) < 3) continue;
        const k = this.shapeKey(g.model); let q = this.cards.get(k), w = want.get('grove:' + k); if (!q) this.cards.set(k, q = this.card(s, g.tint, false));
        if (!w) want.set('grove:' + k, w = { q, l: [], n: 0 });
        w.l.push(g); w.n += g.at.length / 16;
      }
    }
    for (const [k, m] of this.live) if (k.startsWith('grove:') && !want.has(k)) m.visible = false;
    for (const [k, { q, l, n }] of want) {
      const m = this.batchOf(k, q, n, false, false), tint = m.geometry.attributes.tint as T.InstancedBufferAttribute; let i = 0;
      for (const g of l) { m.instanceMatrix.array.set(g.at, 16 * i); tint.array.set(g.tints, 4 * i); i += g.at.length / 16; }
      m.visible = true; m.count = n; m.instanceMatrix.needsUpdate = tint.needsUpdate = true; m.frustumCulled = false; m.renderOrder = 1e5; // they are all around, and seldom in front
    }
  }
  /** picks a model for everything in reach, and asks for those that aren't there yet */
  private each(draw: (m: Model, s: Shape, o: Stand, shadow: boolean) => void) {
    if (this.flat) return this.eachOnMap(draw);
    const { x: ex, z: ez, y: ey } = this.eye;
    const { above } = this, reach = above ? BESIDE : FAR, shades = (d: number) => !!above || d < 190;
    const pick = (o: Stand, small: number) => {
      const d = above ? this.off(o.x, o.z) : Math.hypot(o.x - ex, o.y - ey, o.z + ez), first = o.far ?? o.near!, a = this.shapeOf(first);
      const size = (a?.radius || 8) * o.scale;
      if (d > (o.far ? 60 + size * small : 40 + size * 34) || above && a?.state === 2 && size < above.fine * 1.5) return;
      const near = above ? above.fine < 0.7 : d < (o.kind === 'building' ? Math.min(420, 70 + size * 7) : 30 + size * 16), n = near || !o.far ? this.shape(o.near!, d) : null;
      if (n?.state === 2) return draw(o.near!, n, o, shades(d));
      if (o.far) { const f = this.shape(o.far, d); if (f.state === 2) draw(o.far, f, o, shades(d)); }
    };
    for (const c of this.cells.values()) {
      const d = above ? this.off(c.i * CELL - HALF, c.j * CELL - HALF, CELL) : Math.hypot((c.i + 0.5) * CELL - HALF - ex, (c.j + 0.5) * CELL - HALF + ez) - 91;
      if (d < reach.building) for (const o of c.stands) pick(o, 80);
      if (d < reach.item + 100) for (const o of c.items) pick(o, 60);
      if (d < reach.tree) for (const o of c.trees) this.pickTree(o, draw);
    }
  }
  /** the batch things that look the same are drawn in, with room for n of them */
  private batchOf(k: string, s: Shape, n: number, shadow: boolean, ghost: boolean): T.InstancedMesh {
    let m = this.live.get(k);
    if (!m || m.instanceMatrix.count < n) {
      if (m) this.drop(k, m);
      // the model's own buffers, shared, with room for a colour each
      const cap = Math.ceil(n * 1.4) + 2, g = new T.BufferGeometry().setIndex(s.geometry!.index);
      for (const [name, a] of Object.entries(s.geometry!.attributes)) g.setAttribute(name, a);
      g.setAttribute('tint', new T.InstancedBufferAttribute(new Float32Array(4 * cap), 4));
      m = new T.InstancedMesh(g, ghost ? ghostOf(s.material!) : s.material!, cap);
      if (s.material!.userData.leafy) m.layers.set(LEAVES);
      m.receiveShadow = true; m.castShadow = shadow && !(s.material as T.MeshStandardMaterial).transparent;
      if (s.depth) m.customDepthMaterial = s.depth;
      this.live.set(k, m); this.group.add(m);
    }
    return m;
  }
  /** fills the instance buffers */
  private fill() {
    const { ghosts } = this, want = new Map<string, { s: Shape; m: Model; l: Stand[]; shadow: boolean; ghost: boolean }>(), { x: ex, z: ez } = this.eye;
    this.each((m, s, o, shadow) => { const ghost = !!ghosts && (o.wild || o.id !== undefined && ghosts.has(o.id)), k = this.shapeKey(m) + (shadow ? '*' : '') + (ghost ? '~' : ''), w = want.get(k); if (w) w.l.push(o); else want.set(k, { s, m, l: [o], shadow, ghost }); });
    for (const [k, m] of this.live) if (!want.has(k) && !k.startsWith('grove:')) m.visible = false;
    for (const [k, { s, l, shadow, ghost }] of want) {
      const m = this.batchOf(k, s, l.length, shadow, ghost);
      const tint = m.geometry.attributes.tint as T.InstancedBufferAttribute;
      l.forEach((o, i) => { o.matrix.toArray(m.instanceMatrix.array as Float32Array, 16 * i); (tint.array as Float32Array).set(o.tint, 4 * i); });
      if (this.flat) m.userData.ids = l.map((o) => o.id);
      m.visible = true; m.count = l.length; m.instanceMatrix.needsUpdate = true; tint.needsUpdate = true;
      m.computeBoundingSphere(); // what is out of sight is skipped
      // nearest first, so that what they hide costs nothing; the ground and the sky come after them
      m.renderOrder = (s.material as T.MeshStandardMaterial).transparent ? 1 : Math.min(...l.map((o) => Math.hypot(o.x - ex, o.z + ez)));
    }
  }
  private drop(k: string, m: T.InstancedMesh) { this.group.remove(m); m.geometry.dispose(); m.dispose(); this.live.delete(k); }
  /** lets go of what was left behind: cells out of reach, then every model, material and texture nothing here uses */
  private sweep() {
    for (const [k, c] of this.cells) {
      if (this.flat ? Math.hypot((c.i + 0.5) * CELL - HALF - this.flat.at.x, (c.j + 0.5) * CELL - HALF + this.flat.at.z) < this.flat.reach + 600 : this.above ? this.off(c.i * CELL - HALF, c.j * CELL - HALF, CELL) < 700 : Math.hypot((c.i + 0.5) * CELL - HALF - this.eye.x, (c.j + 0.5) * CELL - HALF + this.eye.z) < FAR.building + 2 * CELL) continue;
      for (const g of [c.roads, c.roadsFar]) if (g) { this.group.remove(g); g.traverse((o) => (o as T.Mesh).geometry?.dispose()); }
      this.cells.delete(k);
    }
    for (const [k, m] of this.live) if (!m.visible) this.drop(k, m);
    // the next picture is often of a place much like this one, or of what was just loaded for it
    if (this.above && this.weight < 3e8) return;
    this.weight = 0;
    const used = new Set<T.Material>();
    this.group.traverse((o) => { const m = o as T.Mesh; if (m.material) used.add(m.material as T.Material); });
    for (const [k, s] of this.shapes) if (s.state === 2 && !used.has(s.material!) && !['', '*', '*~'].some((x) => this.live.has(k + x)) && !this.live.has('grove:' + k)) { s.geometry!.dispose(); this.shapes.delete(k); }
    for (const s of this.shapes.values()) if (s.material) used.add(s.material);
    const keep = new Set<string>(this.fixed);
    for (const [k, m] of this.materials) if (m.got && !used.has(m.got.material)) { m.got.material.dispose(); m.got.depth?.dispose(); this.materials.delete(k); } else for (const t of m.keys) keep.add(t);
    for (const [k, t] of this.textures) if (!keep.has(k)) { this.textures.delete(k); void t.then((x) => x.dispose(), () => {}); }
    this.meshes.clear();
  }
  /** hands the nearest street lamps to the materials, once it is dark enough for them */
  private light() {
    if (this.above) return this.lit();
    const l: [number, V3, number][] = [];
    if (shared.night.value > 0.25) for (const c of this.cells.values()) if (Math.hypot((c.i + 0.5) * CELL - HALF - this.eye.x, (c.j + 0.5) * CELL - HALF + this.eye.z) < 260) for (const o of c.items) for (const p of o.lights ?? []) {
      const d = Math.hypot(p[0] - this.eye.x, p[2] + this.eye.z), h = p[1] - o.y;
      if (d < 170) l.push([d / Math.max(1, h), p, Math.max(2, Math.min(9, h))]);
    }
    l.sort((a, b) => a[0] - b[0]);
    shared.lampCount.value = Math.min(LAMPS, l.length);
    l.slice(0, LAMPS).forEach(([, p, r], i) => shared.lamps.value[i].set(p[0], p[1], -p[2], r));
  }
  /** from above every lamp of the picture is a pool of light on the ground: far too many to light things one by one */
  private lit() {
    const l: number[][] = [];
    shared.lampCount.value = 0;
    if (shared.night.value > 0.25) for (const c of this.cells.values()) if (this.off(c.i * CELL - HALF, c.j * CELL - HALF, CELL) < BESIDE.item) for (const o of c.items) for (const p of o.lights ?? []) l.push([p[0], o.y + 0.4, -p[2], Math.max(2, Math.min(9, p[1] - o.y)) * 2.6]);
    if (this.pools) { this.group.remove(this.pools); this.pools.dispose(); this.pools.geometry.dispose(); (this.pools.material as T.Material).dispose(); this.pools = null; }
    if (!l.length) return;
    const m = new T.MeshBasicMaterial({ color: new T.Color(1, 0.68, 0.36).multiplyScalar(0.012 * shared.night.value), transparent: true, blending: T.AdditiveBlending, depthWrite: false, fog: false });
    m.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vFrom;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFrom = position.xz;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vFrom;').replace('#include <map_fragment>', 'float in2 = max(0., 1. - dot(vFrom, vFrom)); diffuseColor.rgb *= in2 * in2 * (1. + 5. * pow(in2, 24.));');
    };
    this.pools = new T.InstancedMesh(new T.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), m, l.length);
    l.forEach(([x, y, z, r], i) => this.pools!.setMatrixAt(i, new T.Matrix4().makeScale(r, 1, r).setPosition(x, y, z)));
    this.pools.renderOrder = 8000; this.pools.frustumCulled = false; this.group.add(this.pools);
  }
  private shapeOf(m: Model) { return this.shapes.get(this.shapeKey(m)); }

  // ---- trees: the game's model near, a picture of it far away

  private cards = new Map<string, Shape>(); private leaf = 1;
  /** on the map: how bright the trees are */
  leaves(k: number) { for (const c of this.cards.values()) (c.material as T.MeshStandardMaterial).color.multiplyScalar(k / this.leaf); this.leaf = k; }
  private pickTree(o: Stand, draw: (m: Model, s: Shape, o: Stand, shadow: boolean) => void) {
    const { above } = this, d = above ? this.off(o.x, o.z) : Math.hypot(o.x - this.eye.x, o.z + this.eye.z), s = this.shape(o.near!, d);
    if (s.state !== 2 || above && d > BESIDE.tree) return;
    if (above ? above.fine < 0.2 : d < 130) return draw(o.near!, s, o, true);
    const k = this.shapeKey(o.near!);
    let c = this.cards.get(k);
    if (!c) this.cards.set(k, c = this.card(s, o.tint, !!above));
    draw({ mesh: 'card:' + o.near!.mesh, mat: o.near!.mat }, c, o, !!above);
  }
  /** top: seen from above, for pictures taken from there; it lies in the crown and throws the crown's shadow */
  private card(s: Shape, tint: number[], top: boolean): Shape {
    const box = new T.Box3().setFromBufferAttribute(s.geometry!.attributes.position as T.BufferAttribute), w = Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z), h = box.max.y, rt = new T.WebGLRenderTarget(256, 256, { generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, colorSpace: T.SRGBColorSpace });
    const cam = new T.OrthographicCamera(-w, w, h, 0, 0, 4 * w), src = s.material as T.MeshStandardMaterial, flat = new T.MeshBasicMaterial({ map: src.map, side: T.DoubleSide }), mask = (s.depth as T.MeshDepthMaterial | undefined);
    flat.onBeforeCompile = (x) => { if (!mask) return; const u = { uniforms: {} as Record<string, unknown>, fragmentShader: '' }; mask.onBeforeCompile(u as never, this.renderer); x.uniforms.maskMap = u.uniforms.maskMap as T.IUniform; x.uniforms.tint = { value: new T.Vector3(...tint) }; x.fragmentShader = x.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D maskMap; uniform vec3 tint;').replace('#include <map_fragment>', '#include <map_fragment>\nvec4 xyca = texture2D(maskMap, vMapUv); if (xyca.a > .5) discard; diffuseColor.rgb *= mix(vec3(1.), tint, xyca.b);'); };
    if (top) { cam.top = w; cam.bottom = -w; cam.far = 2 * h + 1; cam.position.set(0, 1.5 * h, 0); cam.rotation.x = -Math.PI / 2; cam.updateProjectionMatrix(); } else cam.position.set(0, 0, 2 * w);
    cam.updateMatrixWorld();
    const scene = new T.Scene(), r = this.renderer, old = r.getRenderTarget(), tone = r.toneMapping, colour = r.getClearColor(new T.Color()), alpha = r.getClearAlpha();
    scene.add(new T.Mesh(s.geometry!, flat));
    r.toneMapping = T.NoToneMapping; r.setClearColor(0x3c4a24, 0); r.setRenderTarget(rt); r.clear(); r.render(scene, cam); r.setRenderTarget(old); r.toneMapping = tone; r.setClearColor(colour, alpha); flat.dispose();
    if (top) return this.crown(rt.texture, w, h, s.radius);
    const g = new T.PlaneGeometry(2 * w, h).translate(0, h / 2, 0), m = new T.MeshStandardMaterial({ map: rt.texture, roughness: 1, alphaToCoverage: true, side: T.DoubleSide });
    if (this.flat) m.color.setRGB(1.75, 1.75, 1.15).multiplyScalar(this.leaf);
    m.onBeforeCompile = (x) => {
      x.vertexShader = x.vertexShader.replace('#include <common>', '#include <common>')
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(0., 1.1, 0.) + normalize(cameraPosition - instanceMatrix[3].xyz) * .8);')
        .replace('#include <begin_vertex>', 'vec2 to = normalize(cameraPosition.xz - instanceMatrix[3].xz); vec3 transformed = vec3(to.y * position.x, position.y, -to.x * position.x);');
      x.fragmentShader = x.fragmentShader.replace('#include <map_fragment>', 'vec4 own = texture2D(map, vMapUv); if (own.a < .3) discard; diffuseColor.rgb = own.rgb / own.a; diffuseColor.a = smoothstep(.3, .6, own.a);');
      lampLit(x);
    };
    m.customProgramCacheKey = () => 'card';
    return { geometry: g, material: m, radius: s.radius, state: 2, used: 0 };
  }
  private crown(map: T.Texture, w: number, h: number, radius: number): Shape {
    const m = new T.MeshStandardMaterial({ map, roughness: 1, side: T.DoubleSide, alphaToCoverage: true });
    m.onBeforeCompile = (x) => {
      x.uniforms.wide = this.wide; // a crown smaller than a pixel would drown in the grass around it
      x.vertexShader = x.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 tint; varying float vOwn; uniform float wide;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvOwn = tint.a; transformed.xz *= wide;');
      x.fragmentShader = x.fragmentShader.replace('#include <map_fragment>', 'vec4 own = texture2D(map, vMapUv); if (own.a < .3) discard; diffuseColor.rgb = own.rgb / own.a; diffuseColor.a = smoothstep(.3, .6, own.a); diffuseColor.rgb *= mix(vec3(1., 1.15, .9), vec3(1.9, 1.7, 1.15), vOwn) * mix(1.35, .85, fract(vOwn * 7.3));')
        .replace('#include <common>', '#include <common>\nvarying float vOwn;')
        // round like a crown, not flat like a sheet
        .replace('#include <normal_fragment_begin>', 'vec2 out2 = vMapUv * 2. - 1.; vec3 normal = normalize((viewMatrix * vec4(out2.x, .75, -out2.y, 0.)).xyz); vec3 nonPerturbedNormal = normal;');
      lampLit(x);
    };
    m.customProgramCacheKey = () => 'crown';
    return { geometry: new T.PlaneGeometry(2 * w, 2 * w).rotateX(-Math.PI / 2).translate(0, h * 0.7, 0), material: m, depth: new T.MeshDepthMaterial({ map, alphaTest: 0.4, side: T.DoubleSide }), radius, state: 2, used: 0 };
  }
}
