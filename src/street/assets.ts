// What the local model server (local/) sends the street view: prefabs as JSON, meshes and textures as small binary
// blocks. Shared by both sides, so this file must stay free of Node and DOM code.

/** name of a mesh or texture on the server that sent it; only good for that server run */
export type Key = string;
export interface Mat { shader: string; tex: Record<string, Key>; color: Record<string, number[]>; float: Record<string, number> }
export interface Model { mesh: Key; mat: Mat }
type V3 = [number, number, number];

/** a prop or tree that belongs to a building; angle in degrees, prob in %, fixed: at its own height, not the ground's */
export interface PlacedItem { prop?: string; tree?: string; pos: V3; angle: number; prob: number; fixed: boolean }
/** the building flags (Building.Flags, Flags2) a part needs: [required, forbidden, required2, forbidden2] */
export type FlagTest = [number, number, number, number];
export interface BuildingPart { model: Model; lod: Model | null; flags: FlagTest; pos: V3; angle: number }
export interface Building {
  kind: 'building'; main: Model | null; lod: Model | null; parts: BuildingPart[]; items: PlacedItem[];
  /** picks one of the material's four colours (_ColorV0-3) instead of always using _Color */
  varied: boolean; width: number; length: number; circular: boolean;
  /** cell surface bits (2|4 pavement, 8 ruined, 16 gravel, 1 no ground), width x length from the front left */
  surfaces: number[];
  /** paved patches, four [x, z] corners each, from the model's origin */
  paved: [number, number][];
  /** a lot deeper than the model gains its extra cells at the front instead of the back; stands along a road */
  expandFront: boolean; roadside: boolean; fullPavement: boolean; fullGravel: boolean; clip: boolean; flatten: boolean; flattenAll: boolean; elevated: boolean;
}
export interface Variation { name: string; prob: number }
export interface Prop { kind: 'prop'; main: Model | null; lod: Model | null; varied: boolean; scale: [number, number]; variations: Variation[];
  /** where it shines at night */
  lights: V3[] }
export interface Tree { kind: 'tree'; main: Model | null; lod: null; scale: [number, number]; roadScale: [number, number]; brightness: [number, number]; variations: Variation[] }
export interface LaneItem {
  prop?: string; tree?: string; lane: [number, number]; start: FlagTest; end: FlagTest; pos: V3; angle: number; offset: number; repeat: number; minLength: number; corner: number; prob: number; colorMode: number; upgradable: boolean;
}
export interface Lane { pos: number; width: number; y: number; direction: number; type: number; items: LaneItem[] }
export interface NetSegment { model: Model; lod: Model | null; forward: FlagTest; backward: FlagTest }
export interface NetNode { model: Model; lod: Model | null; flags: FlagTest; group: number; direct: boolean; tags: { required: string[]; forbidden: string[]; any: boolean; same: [number, number]; other: [number, number] } }
export interface Net {
  kind: 'net'; halfWidth: number; pavementWidth: number; segmentLength: number; minCornerOffset: number; surfaceLevel: number; buildHeight: number; minHeight: number; maxHeight: number;
  pavement: boolean; gravel: boolean; flatten: boolean; lower: boolean; clip: boolean; follow: boolean; flatJunctions: boolean; clipEnds: boolean; twistEnds: boolean; straightEnds: boolean; bendNodes: boolean; bendSegments: boolean; middleNodes: boolean; crossLanes: boolean; turnCos: number;
  group: number; sameGroupOnly: boolean; tags: string[]; ai: string; service: string; lanes: Lane[]; segments: NetSegment[]; nodes: NetNode[];
}
/** colours: the four it is painted in, or one */
export interface Vehicle { kind: 'vehicle'; main: Model | null; lod: Model | null; parts: { model: Model; lod: Model | null }[]; varied: boolean }
export type Prefab = Building | Prop | Tree | Net | Vehicle;
export type Kind = Prefab['kind'];
export interface Ground { tex: Record<'grass' | 'ruined' | 'pavement' | 'gravel' | 'cliff' | 'sand' | 'road', Key | null>; tiling: Record<'grass' | 'ruined' | 'pavement' | 'gravel' | 'cliff' | 'sand', number>; water: number[] }
export interface Info { game: boolean; prefabs: number; packages: number; themes: number; assets: string[] /* which Workshop items and assets of one's own */; without?: number /* so many kinds of things are not there though the game has them: pictures taken now are not for later */ }

/** a mesh in game coordinates (left-handed, y up); normals and tangents as signed bytes */
export interface MeshData { pos: Float32Array; normal: Int8Array | null; tangent: Int8Array | null; uv: Float32Array | null; color: Uint8Array | null; index: Uint32Array }
/** kind: 0 RGBA8, 1 DXT1, 2 DXT5, 3 an image file */
export interface TextureData { kind: 0 | 1 | 2 | 3; w: number; h: number; mips: number; data: Uint8Array }

export const HEAD = 16;
export function packMesh(m: { pos: Float32Array; normal: Float32Array | null; tangent: Float32Array | null; uv: Float32Array | null; color: Uint8Array | null; index: Uint32Array }): Uint8Array {
  const v = m.pos.length / 3;
  for (const i of m.index) if (i < 0 || i >= v) throw new Error('triangle outside the mesh');
  const has = (a: ArrayLike<number> | null, dim: number) => !!a && a.length === v * dim;
  const n = has(m.normal, 3), t = has(m.tangent, 4), u = has(m.uv, 2), c = has(m.color, 4);
  const out = new ArrayBuffer(HEAD + 12 * v + (n ? 4 * v : 0) + (t ? 4 * v : 0) + (u ? 8 * v : 0) + (c ? 4 * v : 0) + 4 * m.index.length);
  new Uint32Array(out, 0, 3).set([v, m.index.length, (n ? 1 : 0) | (t ? 2 : 0) | (u ? 4 : 0) | (c ? 8 : 0)]);
  let p = HEAD;
  new Float32Array(out, p, 3 * v).set(m.pos); p += 12 * v;
  const snorm = (a: Float32Array, dim: number) => { const d = new Int8Array(out, p, 4 * v); for (let i = 0; i < v; i++) for (let k = 0; k < dim; k++) d[4 * i + k] = Math.round(Math.max(-1, Math.min(1, a[dim * i + k])) * 127); p += 4 * v; };
  if (n) snorm(m.normal!, 3);
  if (t) snorm(m.tangent!, 4);
  if (u) { new Float32Array(out, p, 2 * v).set(m.uv!); p += 8 * v; }
  if (c) { new Uint8Array(out, p, 4 * v).set(m.color!); p += 4 * v; }
  new Uint32Array(out, p).set(m.index);
  return new Uint8Array(out);
}
export function unpackMesh(b: ArrayBuffer): MeshData {
  const [v, i, f] = new Uint32Array(b, 0, 3);
  let p = HEAD;
  const take = <T>(on: number, make: (at: number) => T, size: number): T | null => { if (!on) return null; const a = make(p); p += size; return a; };
  return {
    pos: take(1, (at) => new Float32Array(b, at, 3 * v), 12 * v)!, normal: take(f & 1, (at) => new Int8Array(b, at, 4 * v), 4 * v), tangent: take(f & 2, (at) => new Int8Array(b, at, 4 * v), 4 * v),
    uv: take(f & 4, (at) => new Float32Array(b, at, 2 * v), 8 * v), color: take(f & 8, (at) => new Uint8Array(b, at, 4 * v), 4 * v), index: new Uint32Array(b, p, i),
  };
}
/** The levels of a block-compressed texture (kind 1 or 2) that are at most `max` pixels wide and high, or its last: how many bytes come before them, and their size */
export function cutTexture(kind: number, w: number, h: number, mips: number, max: number) {
  let skip = 0;
  for (; mips > 1 && Math.max(w, h) > max; mips--) { skip += Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * (kind === 1 ? 8 : 16); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
  return { skip, w, h, mips };
}
export function packTexture(t: TextureData): Uint8Array {
  const out = new Uint8Array(HEAD + t.data.length);
  new Uint32Array(out.buffer, 0, 4).set([t.kind, t.w, t.h, t.mips]);
  out.set(t.data, HEAD);
  return out;
}
export function unpackTexture(b: ArrayBuffer): TextureData {
  const [kind, w, h, mips] = new Uint32Array(b, 0, 4);
  return { kind: kind as TextureData['kind'], w, h, mips, data: new Uint8Array(b, HEAD) };
}
