// Reads the game's own Unity files (serialized format 17, Unity 5.6) from the player's installation: prefab fields,
// meshes, materials and textures. Read-only, and nothing is copied out of the game folder: callers hand the bytes to
// the browser on the same computer.
import { base, latin, text, view, type Bytes, type Disk } from './disk';

/** little-endian cursor over one object's bytes */
export class Cur {
  private readonly v: DataView;
  constructor(public b: Uint8Array, public p = 0) { this.v = view(b); }
  u8() { return this.b[this.p++]; }
  i32() { const v = this.v.getInt32(this.p, true); this.p += 4; return v; }
  u32() { const v = this.v.getUint32(this.p, true); this.p += 4; return v; }
  f32() { const v = this.v.getFloat32(this.p, true); this.p += 4; return v; }
  i64() { const v = Number(this.v.getBigInt64(this.p, true)); this.p += 8; return v; }
  align() { this.p = (this.p + 3) & ~3; }
  /** array length, refused when the data cannot hold it */
  count(size = 1) { const n = this.i32(); if (n < 0 || n * size > this.b.length - this.p) throw new Error(`bad length ${n}`); return n; }
  str() { const n = this.count(); const s = text(this.b, this.p, this.p + n); this.p += n; this.align(); return s; }
  bytes(n: number) { if (n < 0 || this.p + n > this.b.length) throw new Error('past the end'); const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
}

/** The levels of a block-compressed texture (kind 1 or 2) that are at most `max` pixels wide and high, or its last: how many bytes come before them, and their size */
export function smaller(kind: number, w: number, h: number, mips: number, max: number) {
  let skip = 0;
  for (; mips > 1 && Math.max(w, h) > max; mips--) { skip += Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * (kind === 1 ? 8 : 16); w = Math.max(1, w >> 1); h = Math.max(1, h >> 1); }
  return { skip, w, h, mips };
}

/** a reference to an object: the file that holds it and its id there */
export interface Ref { file: UnityFile; id: number }

const enum C { GameObject = 1, Transform = 4, Material = 21, MeshRenderer = 23, Texture2D = 28, MeshFilter = 33, Mesh = 43, Shader = 48, MonoBehaviour = 114, MonoScript = 115 }

export class UnityFile {
  private readonly file: Bytes;
  readonly types: { cls: number; script: number }[] = [];
  readonly scripts: { file: number; id: number }[] = [];
  readonly externals: string[] = [];
  private readonly meta: Uint8Array;
  private readonly v: DataView;
  private readonly table: number;
  private readonly count: number;
  private readonly data: number;
  private index: Map<number, number> | null = null;

  constructor(public readonly game: UnityGame, public readonly name: string) {
    const file = game.disk.open(`${game.dir}/${name}`);
    if (!file) throw new Error(`${name}: not there`);
    this.file = file;
    const h = file.read(0, 20), hv = view(h), metaSize = hv.getUint32(0), version = hv.getUint32(8);
    this.data = hv.getUint32(12);
    if (version !== 17 || h[16] !== 0) throw new Error(`${name}: format ${version} is not supported`);
    this.meta = file.read(20, metaSize).slice(); this.v = view(this.meta);
    const c = new Cur(this.meta);
    this.zstr(c); // Unity version
    c.p += 4; // platform
    if (c.u8()) throw new Error(`${name}: has type trees`);
    for (let n = c.i32(); n > 0; n--) {
      const cls = c.i32(); c.p += 1; const script = this.v.getInt16(c.p, true); c.p += 2;
      if (cls === C.MonoBehaviour) c.p += 16;
      c.p += 16;
      this.types.push({ cls, script });
    }
    this.count = c.i32();
    c.p = this.aligned(c.p);
    this.table = c.p;
    c.p += this.count * 20;
    // object records are 20 bytes on 8-byte... the first is aligned and 20 stays 4-aligned
    for (let n = c.i32(); n > 0; n--) { const file = c.i32(); c.p = this.aligned(c.p); this.scripts.push({ file, id: c.i64() }); }
    for (let n = c.i32(); n > 0; n--) { this.zstr(c); c.p += 20; this.externals.push(base(this.zstr(c))); }
  }

  /** alignment is relative to the file, and the metadata starts at byte 20 */
  private aligned(p: number) { return (p + 3) & ~3; }
  private zstr(c: Cur) { const e = this.meta.indexOf(0, c.p); const s = text(this.meta, c.p, e); c.p = e + 1; return s; }

  /** [id, type index] of every object */
  *objects(): Generator<[number, number]> {
    for (let i = 0, p = this.table; i < this.count; i++, p += 20) yield [Number(this.v.getBigInt64(p, true)), this.v.getInt32(p + 16, true)];
  }
  private row(id: number) {
    if (!this.index) { this.index = new Map(); let i = 0; for (const [o] of this.objects()) this.index.set(o, i++); }
    const i = this.index.get(id);
    return i === undefined ? -1 : this.table + i * 20;
  }
  classOf(id: number) { const p = this.row(id); return p < 0 ? 0 : this.types[this.v.getInt32(p + 16, true)].cls; }
  read(id: number, max = Infinity): Cur {
    const p = this.row(id);
    if (p < 0) throw new Error(`${this.name}: no object ${id}`);
    return new Cur(this.file.read(this.data + this.v.getUint32(p + 8, true), Math.min(max, this.v.getUint32(p + 12, true))));
  }
  /** follows a PPtr */
  ref(c: Cur): Ref | null {
    const f = c.i32(), id = c.i64();
    if (!id) return null;
    const file = f ? this.game.file(this.externals[f - 1]) : this;
    return file ? { file, id } : null;
  }
}

// ---------------------------------------------------------------- serialized fields
// A MonoBehaviour's data is its fields in declaration order with no names, so each class needs its field list. One
// letter per type: f float, i int or enum, b bool or byte enum, s string, P reference, 2 3 4 vectors, and [X] an array.
const NAMES = ['m_Atlas P', 'm_Thumbnail s', 'm_InfoTooltipAtlas P', 'm_InfoTooltipThumbnail s', 'm_BadgeAtlas P', 'm_Badge s', 'm_UIPriority i', 'm_UICategory s', 'm_UIEditorCategory s', 'm_UIMapEditorCategory s'];
const PREFAB = ['m_dlcRequired i', 'm_requiredExpansion i', 'm_requiredModderPack1 i', 'm_requiredModderPack2 i', ...NAMES];
const PLACE = ['m_placementStyle i', 'm_availableIn i'];
const BUILDING_BASE = [...PREFAB, 'm_generatedInfo P', 'm_overrideMainMesh P', 'm_overrideMainRenderer P', 'm_lodObject P', 'm_disableSnow b', 'm_lodHasDifferentShader b'];
const VEHICLE_BASE = [...PREFAB, 'm_generatedInfo P', 'm_lodObject P'];
const SCHEMA: Record<string, string[]> = {
  BuildingInfoBase: BUILDING_BASE, BuildingInfoSub: BUILDING_BASE,
  BuildingInfo: [...BUILDING_BASE, 'm_class P', 'm_UnlockMilestone P', ...PLACE, 'm_AssetEditorTemplate b', 'm_AssetEditorPillarTemplate b', 'm_placementMode i', 'm_zoningMode i',
    'm_placementOffset f', 'm_cellWidth i', 'm_cellLength i', 'm_circular b', 'm_elevated b', 'm_fullPavement b', 'm_fullGravel b', 'm_clipTerrain b', 'm_expandFrontYard b', 'm_useColorVariations b',
    'm_flattenTerrain b', 'm_flattenFullArea b', 'm_weakTerrainRuining b', 'm_autoRemove b', 'm_randomEffectTiming b', 'm_pavementAreas [2]', 'm_cellSurfaces [i]', 'm_props [BuildingInfo.Prop]', 'm_subMeshes [BuildingInfo.MeshInfo]'],
  'BuildingInfo.Prop': ['m_prop P', 'm_tree P', 'm_position 3', 'm_angle f', 'm_probability i', 'm_fixedHeight b'],
  'BuildingInfo.MeshInfo': ['m_subInfo P', 'm_flagsRequired i', 'm_flagsRequired2 i', 'm_flagsForbidden i', 'm_flagsForbidden2 i', 'm_position 3', 'm_angle f', 'm_followTerrain b'],
  PropInfo: [...PREFAB, 'm_generatedInfo P', 'm_class P', ...PLACE, 'm_minScale f', 'm_maxScale f', 'm_useColorVariations b', 'm_createRuining b', 'm_alwaysActive b', 'm_lodHasDifferentShader b', 'm_surviveCollapse b',
    'm_eventBillboard b', 'm_dynamicColor b', 'm_lodObject P', 'm_doorType i', 'm_variations [PropInfo.Variation]', 'm_parkingSpaces [PropInfo.ParkingSpace]', 'm_specialPlaces [PropInfo.SpecialPlace]', 'm_effects [PropInfo.Effect]'],
  'PropInfo.Variation': ['m_prop P', 'm_probability i', 'm_eventPolicy i'], 'PropInfo.ParkingSpace': ['m_type i', 'm_flags i', 'm_position 3', 'm_direction 3', 'm_size 3'],
  'PropInfo.SpecialPlace': ['m_specialFlags i', 'm_position 3', 'm_direction 3'], 'PropInfo.Effect': ['m_effect P', 'm_position 3', 'm_direction 3'],
  TreeInfo: [...PREFAB, 'm_generatedInfo P', 'm_class P', ...PLACE, 'm_minScale f', 'm_maxScale f', 'm_minRoadScale f', 'm_maxRoadScale f', 'm_minBrightness f', 'm_maxBrightness f', 'm_createRuining b', 'm_variations [TreeInfo.Variation]'],
  'TreeInfo.Variation': ['m_tree P', 'm_probability i'],
  NetInfo: [...PREFAB, 'm_placementCursor P', 'm_upgradeCursor P', 'm_class P', 'm_UnlockMilestone P', ...PLACE, 'm_connectionClass P', 'm_intersectClass P', 'm_halfWidth f', 'm_pavementWidth f', 'm_segmentLength f',
    'm_minHeight f', 'm_maxHeight f', 'm_maxSlope f', 'm_maxBuildAngle f', 'm_maxTurnAngle f', 'm_minCornerOffset f', 'm_maxCornerOffset f', 'm_buildHeight f', 'm_surfaceLevel f', 'm_terrainStartOffset f', 'm_terrainEndOffset f',
    'm_createPavement b', 'm_createGravel b', 'm_createRuining b', 'm_flattenTerrain b', 'm_lowerTerrain b', 'm_clipTerrain b', 'm_followTerrain b', 'm_flatJunctions b', 'm_clipSegmentEnds b', 'm_twistSegmentEnds b',
    'm_straightSegmentEnds b', 'm_enableBendingSegments b', 'm_enableBendingNodes b', 'm_enableMiddleNodes b', 'm_requireContinuous b', 'm_canCrossLanes b', 'm_canCollide b', 'm_blockWater b', 'm_autoRemove b',
    'm_overlayVisible b', 'm_useFixedHeight b', 'm_snapBuildingNodes b', 'm_canDisable b', 'm_setVehicleFlags i', 'm_setCitizenFlags i', 'm_connectGroup i', 'm_onlySameConnectionGroup b', 'm_tags [s]',
    'm_lanes [NetInfo.Lane]', 'm_segments [NetInfo.Segment]', 'm_nodes [NetInfo.Node]'],
  'NetInfo.Lane': ['m_position f', 'm_width f', 'm_verticalOffset f', 'm_stopOffset f', 'm_speedLimit f', 'm_direction b', 'm_laneType b', 'm_vehicleType i', 'm_vehicleCategoryPart1 i', 'm_vehicleCategoryPart2 i', 'm_stopType i',
    'm_laneProps P', 'm_allowConnect b', 'm_useTerrainHeight b', 'm_centerPlatform b', 'm_elevated b'],
  'NetInfo.Segment': ['m_mesh P', 'm_lodMesh P', 'm_material P', 'm_lodMaterial P', 'm_forwardRequired i', 'm_forwardRequired2 i', 'm_forwardForbidden i', 'm_forwardForbidden2 i', 'm_backwardRequired i', 'm_backwardRequired2 i',
    'm_backwardForbidden i', 'm_backwardForbidden2 i', 'm_emptyTransparent b', 'm_disableBendNodes b'],
  'NetInfo.Node': ['m_mesh P', 'm_lodMesh P', 'm_material P', 'm_lodMaterial P', 'm_flagsRequired i', 'm_flagsRequired2 i', 'm_flagsForbidden i', 'm_flagsForbidden2 i', 'm_connectGroup i', 'm_directConnect b', 'm_emptyTransparent b',
    'm_tagsRequired [s]', 'm_tagsForbidden [s]', 'm_forbidAnyTags b', 'm_minSameTags b', 'm_maxSameTags b', 'm_minOtherTags b', 'm_maxOtherTags b'],
  NetLaneProps: ['m_props [NetLaneProps.Prop]'],
  'NetLaneProps.Prop': ['m_flagsRequired i', 'm_flagsForbidden i', 'm_startFlagsRequired i', 'm_startFlagsRequired2 i', 'm_startFlagsForbidden i', 'm_startFlagsForbidden2 i', 'm_endFlagsRequired i', 'm_endFlagsRequired2 i',
    'm_endFlagsForbidden i', 'm_endFlagsForbidden2 i', 'm_colorMode i', 'm_prop P', 'm_tree P', 'm_position 3', 'm_angle f', 'm_segmentOffset f', 'm_repeatDistance f', 'm_minLength f', 'm_cornerAngle f', 'm_probability i', 'm_upgradable b', 'm_disableRuined b'],
  VehicleInfoBase: VEHICLE_BASE, VehicleInfoSub: VEHICLE_BASE,
  VehicleInfo: [...VEHICLE_BASE, 'm_class P', ...PLACE, 'm_vehicleType i', 'm_acceleration f', 'm_braking f', 'm_turning f', 'm_maxSpeed f', 'm_springs f', 'm_dampers f', 'm_nodMultiplier f', 'm_leanMultiplier f',
    'm_attachOffsetFront f', 'm_attachOffsetBack f', 'm_maxTrailerCount i', 'm_useColorVariations b', 'm_lightPositions [3]', 'm_doors [VehicleInfo.VehicleDoor]', 'm_trailers [VehicleInfo.VehicleTrailer]', 'm_subMeshes [VehicleInfo.MeshInfo]'],
  'VehicleInfo.VehicleDoor': ['m_type i', 'm_location 3'], 'VehicleInfo.VehicleTrailer': ['m_info P', 'm_probability i', 'm_invertProbability i'],
  'VehicleInfo.MeshInfo': ['m_subInfo P', 'm_vehicleFlagsRequired i', 'm_vehicleFlagsForbidden i', 'm_parkedFlagsRequired i', 'm_parkedFlagsForbidden i', 'm_variationMask i'],
  TerrainProperties: ['m_terrainShader P', 'm_topographyShader P', 'm_decorationShader P', 'm_decoRenderShader P', 'm_waterShader P', 'm_waterTransparentShader P', 'm_grassDecorations [P]', 'm_fertileDecorations [P]', 'm_cliffDecorations [P]',
    'm_useGrassDecorations b', 'm_useFertileDecorations b', 'm_useCliffDecorations b', 'm_grassDiffuse P', 'm_ruinedDiffuse P', 'm_pavementDiffuse P', 'm_gravelDiffuse P', 'm_cliffDiffuse P', 'm_oreDiffuse P', 'm_oilDiffuse P', 'm_sandDiffuse P',
    'm_cliffSandNormal P', 'm_waterNormal P', 'm_waterFoam P', 'm_waterArrow P', 'm_waterColorClean 4', 'm_waterColorDirty 4', 'm_waterColorUnder 4', 'm_waterRainFoam f', 'm_grassPollutionColorOffset 3', 'm_grassFieldColorOffset 3',
    'm_grassFertilityColorOffset 3', 'm_grassForestColorOffset 3', 'm_pavementTiling f', 'm_ruinedTiling f', 'm_sandTiling f', 'm_cliffTiling f', 'm_grassTiling f', 'm_gravelTiling f', 'm_oreTiling f', 'm_oilTiling f'],
  NetProperties: ['m_upwardDiffuse P', 'm_upwardWetXYS P', 'm_downwardDiffuse P'],
};

export type Fields = Record<string, any>;

function value(f: UnityFile, c: Cur, t: string): any {
  switch (t) {
    case 'f': return c.f32();
    case 'i': return c.i32();
    case 'b': { const v = c.u8(); c.align(); return v; }
    case 's': return c.str();
    case 'P': return f.ref(c);
    case '2': return [c.f32(), c.f32()];
    case '3': return [c.f32(), c.f32(), c.f32()];
    case '4': return [c.f32(), c.f32(), c.f32(), c.f32()];
  }
  if (t[0] === '[') { const e = t.slice(1, -1), out: any[] = []; for (let n = c.count(e === 's' ? 4 : 1); n > 0; n--) out.push(value(f, c, e)); return out; }
  return fields(f, c, t);
}
function fields(f: UnityFile, c: Cur, cls: string): Fields {
  const o: Fields = {};
  for (const d of SCHEMA[cls]) { const i = d.indexOf(' '); o[d.slice(0, i)] = value(f, c, d.slice(i + 1)); }
  return o;
}

// ---------------------------------------------------------------- meshes, materials, textures
/** vertex data as plain arrays; colors is null when every vertex is white or the mesh has none */
export interface Mesh { pos: Float32Array; normal: Float32Array | null; tangent: Float32Array | null; color: Uint8Array | null; uv: Float32Array | null; index: Uint32Array }
/** kind: 0 RGBA8 (first level only), 1 DXT1, 2 DXT5, 3 an image file (PNG or JPEG) */
export interface Texture { kind: 0 | 1 | 2 | 3; w: number; h: number; mips: number; data: Uint8Array }
export interface Material<T> { shader: string; tex: Record<string, T>; color: Record<string, number[]>; float: Record<string, number> }

const copy = (b: Uint8Array) => b.slice().buffer as ArrayBuffer;

export class UnityGame {
  private files = new Map<string, UnityFile | null>();
  /** prefab class -> name -> its component */
  readonly prefabs = new Map<string, Map<string, Ref>>();
  /** the terrain and road texture sets, one per map theme */
  readonly properties = new Map<string, Ref[]>();
  private shaderNames = new Map<string, string>();

  /** dir: the game's Data folder */
  constructor(public readonly disk: Disk, public readonly dir: string) {
    const kinds = new Set(['BuildingInfo', 'PropInfo', 'TreeInfo', 'NetInfo', 'VehicleInfo']), shared = new Set(['TerrainProperties', 'NetProperties']);
    for (const n of disk.list(dir).filter((x) => /^(level\d+|.*\.assets)$/.test(x)).sort()) {
      const f = this.file(n);
      if (!f) continue;
      const wanted = new Map<number, string>();
      f.types.forEach((t, i) => {
        if (t.cls !== C.MonoBehaviour || t.script < 0) return;
        const name = this.scriptName(f, f.scripts[t.script]);
        if (kinds.has(name) || shared.has(name)) wanted.set(i, name);
      });
      if (!wanted.size) continue;
      for (const [id, type] of f.objects()) {
        const cls = wanted.get(type);
        if (!cls) continue;
        if (shared.has(cls)) { this.properties.set(cls, [...(this.properties.get(cls) ?? []), { file: f, id }]); continue; }
        const go = f.ref(f.read(id, 12));
        if (!go) continue;
        const name = this.nameOf(go);
        let m = this.prefabs.get(cls);
        if (!m) this.prefabs.set(cls, m = new Map());
        if (!m.has(name)) m.set(name, { file: f, id });
      }
    }
    if (!this.prefabs.get('BuildingInfo')?.size) throw new Error(`no buildings found in ${dir}`);
  }

  file(name: string): UnityFile | null {
    let f = this.files.get(name);
    if (f === undefined) {
      try { f = new UnityFile(this, name); } catch { f = null; }
      this.files.set(name, f);
    }
    return f;
  }

  private scriptName(f: UnityFile, s: { file: number; id: number } | undefined): string {
    if (!s) return '';
    const g = s.file ? this.file(f.externals[s.file - 1]) : f;
    if (!g) return '';
    try { const c = g.read(s.id); c.str(); c.p += 4 + 16; return c.str(); } catch { return ''; }
  }

  /** name of a GameObject */
  nameOf(go: Ref): string { const c = go.file.read(go.id), n = c.i32(); c.p += n * 12 + 4; return c.str(); }

  /** the fields of a component or scriptable object of a known class */
  fields(r: Ref, cls: string): Fields & { go: Ref | null } {
    const c = r.file.read(r.id);
    const go = r.file.ref(c);
    c.p += 4 + 12; c.str(); // enabled, script, name
    return { ...fields(r.file, c, cls), go };
  }
  /** the class name of a component */
  className(r: Ref): string {
    if (r.file.classOf(r.id) !== C.MonoBehaviour) return '';
    const c = r.file.read(r.id); c.p += 16;
    const s = r.file.ref(c);
    return s ? this.scriptName(s.file, { file: 0, id: s.id }) : '';
  }

  /** a GameObject's mesh and first material */
  model(go: Ref): { mesh: Ref | null; mat: Ref | null } {
    const c = go.file.read(go.id);
    let mesh: Ref | null = null, mat: Ref | null = null;
    for (let n = c.i32(); n > 0; n--) {
      const r = go.file.ref(c);
      const cls = r ? r.file.classOf(r.id) : 0;
      if (r && cls === C.MeshFilter) { const d = r.file.read(r.id); d.p = 12; mesh = r.file.ref(d); }
      if (r && cls === C.MeshRenderer) mat = this.rendererMaterial(r);
    }
    return { mesh, mat };
  }
  rendererMaterial(r: Ref): Ref | null {
    const d = r.file.read(r.id); d.p = 56;
    const k = d.i32();
    return k > 0 && k < 20 ? r.file.ref(d) : null;
  }

  mesh(r: Ref): Mesh {
    const c = r.file.read(r.id);
    c.str();
    const subs: { first: number; count: number; topology: number }[] = [];
    for (let n = c.count(44); n > 0; n--) { subs.push({ first: c.u32(), count: c.u32(), topology: c.i32() }); c.p += 32; }
    if (c.count()) throw new Error('blend shapes are not supported');
    for (const size of [1, 1, 1, 64, 4]) { const n = c.count(size); c.p += n * size; } // shapes, channels, weights, bind poses, bone names
    c.p += 4;
    const compression = c.u8(); c.align();
    const ib = copy(c.bytes(c.count())); c.align();
    { const n = c.count(32); c.p += n * 32; } // skin
    c.u32();
    const vc = c.u32();
    if (compression || !vc) throw new Error('compressed or empty mesh');
    const channels: { stream: number; offset: number; format: number; dim: number }[] = [];
    for (let n = c.count(4); n > 0; n--) channels.push({ stream: c.u8(), offset: c.u8(), format: c.u8(), dim: c.u8() });
    const vb = c.bytes(c.count()), vv = view(vb);
    const size = [4, 2, 1, 1], stride: number[] = [];
    for (const h of channels) if (h.dim) stride[h.stream] = Math.max(stride[h.stream] ?? 0, h.offset + size[h.format] * (h.format === 2 ? 4 : h.dim));
    const base: number[] = [];
    let at = 0;
    for (let s = 0; s < stride.length; s++) { base[s] = at; at = (at + (stride[s] ?? 0) * vc + 15) & ~15; }
    const floats = (ch: number, dim: number): Float32Array | null => {
      const h = channels[ch];
      if (!h?.dim) return null;
      const out = new Float32Array(vc * dim), st = stride[h.stream], sz = size[h.format];
      if (h.dim < dim || h.format > 1) throw new Error(`vertex channel ${ch} format ${h.format}`);
      for (let v = 0, p = base[h.stream] + h.offset; v < vc; v++, p += st) for (let k = 0; k < dim; k++) out[v * dim + k] = h.format ? half(vv.getUint16(p + k * sz, true)) : vv.getFloat32(p + k * sz, true);
      return out;
    };
    let color: Uint8Array | null = null;
    if (channels[2]?.dim) {
      const h = channels[2], st = stride[h.stream];
      color = new Uint8Array(vc * 4);
      for (let v = 0, p = base[h.stream] + h.offset; v < vc; v++, p += st) for (let k = 0; k < 4; k++) color[v * 4 + k] = h.format === 0 ? Math.round(Math.min(1, Math.max(0, vv.getFloat32(p + 4 * k, true))) * 255) : vb[p + k];
    }
    const all = new Uint16Array(ib), parts = subs.filter((s) => s.topology === 0);
    const index = new Uint32Array(parts.reduce((n, s) => n + s.count, 0));
    let k = 0;
    for (const s of parts) { index.set(all.subarray(s.first / 2, s.first / 2 + s.count), k); k += s.count; }
    const pos = floats(0, 3);
    if (!pos) throw new Error('mesh has no positions');
    return { pos, normal: floats(1, 3), tangent: floats(7, 4), color, uv: floats(3, 2), index };
  }

  material(r: Ref): Material<Ref> {
    const c = r.file.read(r.id);
    c.str();
    const shader = this.shaderName(r.file.ref(c));
    c.str(); c.p += 4 + 2; c.align(); c.p += 4; // keywords, lightmap flags, instancing, render queue
    for (let n = 2 * c.count(8); n > 0; n--) c.str();
    for (let n = c.count(4); n > 0; n--) c.str();
    const m: Material<Ref> = { shader, tex: {}, color: {}, float: {} };
    for (let n = c.count(8); n > 0; n--) { const k = c.str(), t = r.file.ref(c); c.p += 16; if (t) m.tex[k] = t; }
    for (let n = c.count(8); n > 0; n--) { const k = c.str(); m.float[k] = c.f32(); }
    for (let n = c.count(8); n > 0; n--) { const k = c.str(); m.color[k] = [c.f32(), c.f32(), c.f32(), c.f32()]; }
    return m;
  }

  private shaderName(r: Ref | null): string {
    if (!r) return '';
    const key = `${r.file.name}:${r.id}`;
    let n = this.shaderNames.get(key);
    if (n === undefined) {
      try { n = /Custom\/[\w/ -]+/.exec(latin(r.file.read(r.id).b))?.[0] ?? ''; } catch { n = ''; }
      this.shaderNames.set(key, n);
    }
    return n;
  }

  /** without the levels larger than `max`, which aren't even read when they are in a file of their own */
  texture(r: Ref, max = Infinity): Texture {
    if (r.file.classOf(r.id) !== C.Texture2D) throw new Error('not a 2D texture');
    const c = r.file.read(r.id);
    c.str();
    let w = c.i32(), h = c.i32(); c.p += 4;
    const format = c.i32(); let mips = c.i32(), skip = 0;
    const kind = format === 10 ? 1 : format === 12 ? 2 : 0;
    if (kind) ({ skip, w, h, mips } = smaller(kind, w, h, mips, max));
    c.p += 4 + 8 + 16 + 8;
    let data: Uint8Array = c.bytes(c.count());
    if (!data.length) {
      const offset = c.u32(), size = c.u32(), file = this.disk.open(`${this.dir}/${base(c.str())}`);
      if (!file || size > 1 << 28) throw new Error('texture missing or too large');
      data = file.read(offset + Math.min(skip, size), Math.max(0, size - skip));
    } else data = data.subarray(skip);
    if (kind) return { kind, w, h, mips, data };
    // alpha8, rgb24, rgba32, argb32: the first level as RGBA
    const order = ({ 1: [-1, -1, -1, 0], 3: [0, 1, 2, -1], 4: [0, 1, 2, 3], 5: [1, 2, 3, 0] } as Record<number, number[]>)[format];
    if (!order) throw new Error(`texture format ${format}`);
    const step = format === 1 ? 1 : format === 3 ? 3 : 4, out = new Uint8Array(w * h * 4).fill(255);
    for (let i = 0; i < w * h; i++) for (let k = 0; k < 4; k++) if (order[k] >= 0) out[i * 4 + k] = data[i * step + order[k]];
    return { kind: 0, w, h, mips: 1, data: out };
  }
}

function half(v: number): number {
  const e = (v >> 10) & 31, m = v & 1023, s = v & 0x8000 ? -1 : 1;
  return s * (e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15));
}
