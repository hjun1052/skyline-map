// Reads Workshop asset packages (.crp) the player is subscribed to: prefab objects with their fields by name, meshes,
// materials and textures. The save readers in src/sim use the same container; this one reads what assets put in it.
import { latin, text, view, type Bytes, type Disk } from './disk';
import { cutTexture } from '../src/street/assets';
import type { Fields, Material, Mesh, Texture } from './unity';

export interface Entry { name: string; checksum: string; type: number; offset: number; size: number }
export interface Component { type: string; mesh?: string; mats?: string[]; fields?: Fields }
export interface GameObject { name: string; components: Component[] }

/** .NET BinaryReader over one entry */
class Net {
  private readonly v: DataView;
  constructor(private b: Uint8Array, public version: number, public p = 0) { this.v = view(b); }
  bool() { return this.b[this.p++] !== 0; }
  u8() { return this.b[this.p++]; }
  i32() { const v = this.v.getInt32(this.p, true); this.p += 4; return v; }
  i64() { const v = Number(this.v.getBigInt64(this.p, true)); this.p += 8; return v; }
  f32() { const v = this.v.getFloat32(this.p, true); this.p += 4; return v; }
  vec(n: number) { const v: number[] = []; for (let i = 0; i < n; i++) v.push(this.f32()); return v; }
  count(size = 1) { const n = this.i32(); if (n < 0 || n * size > this.b.length - this.p) throw new Error(`bad length ${n}`); return n; }
  bytes(n: number) { const v = this.b.subarray(this.p, this.p + n); this.p += n; return v; }
  str() {
    let n = 0, shift = 0, x: number;
    do { x = this.u8(); n |= (x & 127) << shift; shift += 7; } while (x > 127 && shift < 35);
    if (n < 0 || this.p + n > this.b.length) throw new Error('bad string');
    const s = text(this.b, this.p, this.p + n); this.p += n; return s;
  }
  list<T>(f: () => T): T[] { const out: T[] = []; for (let n = this.count(); n > 0; n--) out.push(f()); return out; }
  floats(dim: number) { const n = this.count(4 * dim) * dim, a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = this.v.getFloat32(this.p + 4 * i, true); this.p += 4 * n; return a; }
  /** an object header: its type, or null for a null object */
  type() { if (this.bool()) return null; const t = this.str(), end = t.indexOf(','); return end < 0 ? t : t.slice(0, end); }
}

/** types written as another asset's name (or, for scriptable objects, its checksum) */
const NAMED = new Set(['TransportInfo', 'ItemClass', 'NetInfo', 'BuildingInfo', 'AudioInfo', 'BuildingInfoGen', 'PropInfoGen', 'TreeInfoGen', 'VehicleInfoGen', 'CitizenInfoGen']);
const LONG_ENUMS = new Set(['DistrictPolicies+Event']);

function value(r: Net, t: string): any {
  const v = r.version;
  switch (t) {
    case 'System.Boolean': return r.bool();
    case 'System.Byte': case 'System.SByte': return r.u8();
    case 'System.Int32': case 'System.UInt32': return r.i32();
    case 'System.Int64': case 'System.UInt64': return r.i64();
    case 'System.Single': return r.f32();
    case 'System.String': case 'System.DateTime': return r.str();
    case 'UnityEngine.Vector2': return r.vec(2);
    case 'UnityEngine.Vector3': return r.vec(3);
    case 'UnityEngine.Vector4': case 'UnityEngine.Color': case 'UnityEngine.Quaternion': return r.vec(4);
    case 'UnityEngine.Color32': return r.i32();
    case 'UnityEngine.GameObject': case 'UnityEngine.Mesh': case 'UnityEngine.Material': case 'ColossalFramework.Packaging.Package+Asset': return r.str();
    case 'PropInfo': return v >= 9 ? r.str() : null;
    case 'CitizenInfo': case 'VehicleInfo': return v >= 12 ? r.str() : null;
    case 'BuildingInfo+Prop': return { m_prop: r.str(), m_tree: r.str(), m_position: r.vec(3), m_angle: r.f32(), m_probability: r.i32(), m_fixedHeight: r.bool() };
    case 'PropInfo+Variation': return { m_prop: r.str(), m_probability: r.i32() };
    case 'TreeInfo+Variation': return { m_tree: r.str(), m_probability: r.i32() };
    case 'BuildingInfo+PathInfo': {
      r.str(); r.floats(3); r.floats(3); r.bool(); r.f32();
      if (v >= 5) { r.bytes(r.count()); r.bytes(4 * r.count(4)); r.bytes(r.count()); }
      if (v >= 11) { r.bool(); r.bool(); }
      return null;
    }
    case 'BuildingInfo+MeshInfo': {
      const m: Fields = { m_subInfo: r.str(), m_flagsForbidden: r.i32(), m_flagsRequired: r.i32() };
      m.m_flagsRequired2 = v >= 9 ? r.i32() : 0;
      m.m_position = r.vec(3); m.m_angle = r.f32();
      return m;
    }
    case 'VehicleInfo+MeshInfo': return { m_subInfo: r.str(), m_vehicleFlagsForbidden: r.i32(), m_vehicleFlagsRequired: r.i32(), m_parkedFlagsForbidden: r.i32(), m_parkedFlagsRequired: r.i32() };
    case 'BuildingInfo+SubInfo': return { m_buildingInfo: r.str(), m_position: r.vec(3), m_angle: r.f32(), m_fixedHeight: r.bool() };
    case 'PropInfo+ParkingSpace': return r.vec(9);
    case 'PropInfo+SpecialPlace': r.i32(); return r.vec(6);
    case 'PropInfo+Effect': return { m_effect: r.str(), m_position: r.vec(3), m_direction: r.vec(3) };
    case 'VehicleInfo+Effect': r.str(); r.bytes(v >= 10 ? 24 : 16); return null;
    case 'VehicleInfo+VehicleDoor': r.i32(); return r.vec(3);
    case 'VehicleInfo+VehicleTrailer': return { m_info: r.str(), m_probability: r.i32(), m_invertProbability: r.i32() };
    case 'DepotAI+SpawnPoint': return r.vec(6);
    case 'BuildingAI+SpawnPoint': r.vec(6); r.i32(); r.i32(); return null;
    case 'MessageInfo': r.str(); r.str(); r.str(); r.str(); return null;
    case 'ModInfo': r.str(); return r.i64();
    case 'RaceEventAI+TierInfo': r.i32(); return r.i32();
    case 'DisasterProperties+DisasterSettings': r.str(); return r.i32();
    case 'ColossalFramework.UI.UITextureAtlas':
      r.str();
      if (v <= 3) { r.i32(); r.i32(); r.bytes(16 * r.count(16)); } else r.bytes(r.count());
      r.str(); r.i32();
      r.list(() => { r.vec(4); r.str(); });
      return null;
    case 'NetInfo+Lane': {
      const l: Fields = { m_position: r.f32(), m_width: r.f32(), m_verticalOffset: r.f32(), m_stopOffset: r.f32(), m_speedLimit: r.f32(), m_direction: r.i32(), m_laneType: r.i32(), m_vehicleType: r.i32(), m_stopType: r.i32() };
      l.m_laneProps = { m_props: r.list(() => value(r, 'NetLaneProps+Prop')) };
      l.m_allowConnect = r.bool(); l.m_useTerrainHeight = r.bool(); l.m_centerPlatform = r.bool(); l.m_elevated = r.bool();
      if (v >= 9) { r.i32(); r.i32(); }
      return l;
    }
    case 'NetLaneProps+Prop': {
      const p: Fields = { m_flagsRequired: r.i32(), m_flagsForbidden: r.i32(), m_startFlagsRequired: r.i32(), m_startFlagsForbidden: r.i32(), m_endFlagsRequired: r.i32(), m_endFlagsForbidden: r.i32(), m_colorMode: r.i32(),
        m_prop: r.str(), m_tree: r.str(), m_position: r.vec(3), m_angle: r.f32(), m_segmentOffset: r.f32(), m_repeatDistance: r.f32(), m_minLength: r.f32(), m_cornerAngle: r.f32(), m_probability: r.i32() };
      p.m_upgradable = v >= 8 ? r.bool() : !!p.m_tree && p.m_repeatDistance > 0;
      if (v >= 9) { p.m_startFlagsRequired2 = r.i32(); p.m_startFlagsForbidden2 = r.i32(); p.m_endFlagsRequired2 = r.i32(); p.m_endFlagsForbidden2 = r.i32(); }
      return p;
    }
    case 'NetInfo+Segment': {
      const s: Fields = { m_mesh: r.str(), m_material: r.str(), m_lodMesh: r.str(), m_lodMaterial: r.str(), m_forwardRequired: r.i32(), m_forwardForbidden: r.i32(), m_backwardRequired: r.i32(), m_backwardForbidden: r.i32() };
      if (v >= 11) { s.m_forwardRequired2 = r.i32(); s.m_forwardForbidden2 = r.i32(); s.m_backwardRequired2 = r.i32(); s.m_backwardForbidden2 = r.i32(); }
      s.m_emptyTransparent = r.bool(); s.m_disableBendNodes = r.bool();
      return s;
    }
    case 'NetInfo+Node': {
      const n: Fields = { m_mesh: r.str(), m_material: r.str(), m_lodMesh: r.str(), m_lodMaterial: r.str(), m_flagsRequired: r.i32(), m_flagsForbidden: r.i32(), m_connectGroup: r.i32(), m_directConnect: r.bool(), m_emptyTransparent: r.bool(),
        m_flagsRequired2: 0, m_flagsForbidden2: 0, m_tagsRequired: [], m_tagsForbidden: [], m_forbidAnyTags: false, m_minSameTags: 0, m_maxSameTags: 7, m_minOtherTags: 0, m_maxOtherTags: 7 };
      if (v >= 9) {
        n.m_flagsRequired2 = r.i32(); n.m_flagsForbidden2 = r.i32();
        n.m_tagsRequired = r.list(() => r.str()); n.m_tagsForbidden = r.list(() => r.str());
        n.m_forbidAnyTags = r.bool(); n.m_minSameTags = r.u8(); n.m_maxSameTags = r.u8(); n.m_minOtherTags = r.u8(); n.m_maxOtherTags = r.u8();
      }
      return n;
    }
  }
  if (NAMED.has(t) || t.endsWith('Milestone')) return r.str();
  if (LONG_ENUMS.has(t)) return r.i64();
  if (t === 'UnlockManager+Milestone') return r.i32();
  // what is left in the game's asset classes are enums stored as int32
  return r.i32();
}

export class Package {
  readonly version: number;
  readonly name: string;
  readonly entries: Entry[] = [];
  private readonly by = new Map<string, Entry>();

  private readonly bytes: Bytes;

  constructor(disk: Disk, public readonly file: string) {
    const f = disk.open(file);
    if (!f) throw new Error('not there');
    this.bytes = f;
    const size = f.size;
    let head = f.read(0, Math.min(size, 65536));
    if (latin(head, 0, 4) !== 'CRAP') throw new Error('not a package');
    this.version = view(head).getUint16(4, true);
    const open = () => {
      const r = new Net(head, this.version, 6), name = r.str();
      r.str(); r.i32(); r.str();
      const n = r.i32(), data = r.i64();
      if (n < 0 || n > 20000 || data > size) throw new Error('bad package');
      return { r, name, n, data };
    };
    let h = open();
    if (h.data > head.length) { head = f.read(0, h.data); h = open(); }
    this.name = h.name;
    for (let i = 0; i < h.n; i++) {
      const e: Entry = { name: h.r.str(), checksum: h.r.str(), type: h.r.i32(), offset: h.data + h.r.i64(), size: h.r.i64() };
      if (e.offset < 0 || e.size < 0 || e.offset + e.size > size) throw new Error('entry outside the file');
      this.entries.push(e);
      this.by.set(e.checksum, e);
    }
  }

  private read(e: Entry | undefined, max = Infinity): { r: Net; type: string } {
    if (!e) throw new Error('missing entry');
    const r = new Net(this.bytes.read(e.offset, Math.min(e.size, max)), this.version), type = r.type();
    if (!type) throw new Error('empty entry');
    return { r, type };
  }

  /** a prefab, by entry name or checksum */
  object(ref: { name: string } | { checksum: string }): GameObject {
    const { r, type } = this.read('name' in ref ? this.entries.find((e) => e.type === 1 && e.name === ref.name) : this.by.get(ref.checksum));
    if (type !== 'UnityEngine.GameObject') throw new Error(`${type} instead of a prefab`);
    const go: GameObject = { name: r.str(), components: [] };
    r.str(); r.i32(); r.bool(); // tag, layer, active
    for (let n = r.count(); n > 0; n--) {
      const t = r.type();
      if (!t) continue;
      if (t === 'UnityEngine.Transform') r.vec(10);
      else if (t === 'UnityEngine.MeshFilter') go.components.push({ type: t, mesh: r.str() });
      else if (t === 'UnityEngine.MeshRenderer') go.components.push({ type: t, mats: r.list(() => r.str()) });
      else if (t === 'UnityEngine.SkinnedMeshRenderer') { const mats = r.list(() => r.str()); go.components.push({ type: t, mats, mesh: r.str() }); }
      else if (t === 'UnityEngine.Animator') { r.bool(); r.i32(); r.i32(); }
      else {
        const f: Fields = {}, c: Component = { type: t, fields: f };
        go.components.push(c);
        for (let k = r.count(); k > 0; k--) {
          const ft = r.type();
          if (!ft) continue;
          const name = r.str();
          f[name] = ft.endsWith('[]') ? r.list(() => value(r, ft.slice(0, -2))) : value(r, ft);
        }
      }
    }
    return go;
  }

  mesh(checksum: string): Mesh {
    const { r, type } = this.read(this.by.get(checksum));
    if (type !== 'UnityEngine.Mesh') throw new Error(`${type} instead of a mesh`);
    r.str();
    const pos = r.floats(3), col = r.floats(4), uv = r.floats(2), normal = r.floats(3), tangent = r.floats(4);
    r.bytes(32 * r.count(32)); r.bytes(64 * r.count(64));
    const parts = r.list(() => { const n = r.count(4), a = new Uint32Array(n); for (let i = 0; i < n; i++) a[i] = r.i32(); return a; });
    const index = new Uint32Array(parts.reduce((n, a) => n + a.length, 0));
    let k = 0;
    for (const a of parts) { index.set(a, k); k += a.length; }
    if (!pos.length || !index.length) throw new Error('empty mesh');
    return { pos, normal: normal.length ? normal : null, tangent: tangent.length ? tangent : null, uv: uv.length ? uv : null, index,
      color: col.length ? Uint8Array.from(col, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)) : null };
  }

  material(checksum: string): Material<string> {
    const { r, type } = this.read(this.by.get(checksum));
    if (type !== 'UnityEngine.Material') throw new Error(`${type} instead of a material`);
    r.str();
    const m: Material<string> = { shader: r.str(), tex: {}, color: {}, float: {} };
    for (let n = r.count(4); n > 0; n--) {
      const kind = r.i32(), name = r.str();
      if (kind === 0 || kind === 1) m.color[name] = r.vec(4);
      else if (kind === 2) m.float[name] = r.f32();
      else if (kind === 3) { if (!r.bool()) m.tex[name] = r.str(); }
      else throw new Error(`material property ${kind}`);
    }
    return m;
  }

  /** without the levels larger than `max`, which aren't even read; a small texture comes whole */
  texture(checksum: string, max = Infinity): Texture {
    const e = this.by.get(checksum), open = (n?: number) => { const { r } = this.read(e, n); r.str(); r.bool(); if (this.version >= 6) r.i32(); return r; };
    if (e && e.size > 1 << 17 && max < Infinity) {
      const r = open(4096), n = r.i32(), at = r.p + 128, d = r.bytes(128), v = view(d), four = latin(d, 84, 88), kind = four === 'DXT1' ? 1 : four === 'DXT5' ? 2 : 0;
      if (d.length === 128 && latin(d, 0, 4) === 'DDS ' && kind && at - 128 + n <= e.size) {
        const { skip, ...rest } = cutTexture(kind, v.getUint32(16, true), v.getUint32(12, true), Math.max(1, v.getUint32(28, true)), max);
        if (skip < n - 128) return { kind, ...rest, data: this.bytes.read(e.offset + at + skip, n - 128 - skip) };
      }
    }
    const r = open(), d = r.bytes(r.count());
    if (latin(d, 0, 4) !== 'DDS ') return { kind: 3, w: 0, h: 0, mips: 1, data: d };
    const v = view(d), h = v.getUint32(12, true), w = v.getUint32(16, true), mips = Math.max(1, v.getUint32(28, true)), four = latin(d, 84, 88);
    const kind = four === 'DXT1' ? 1 : four === 'DXT5' ? 2 : null;
    if (kind) return { kind, w, h, mips, data: d.subarray(128) };
    if (v.getUint32(88, true) !== 32) throw new Error(`DDS format ${four}`);
    // 32-bit pixels: the red mask says which end the colours start from
    const px = d.slice(128, 128 + w * h * 4);
    if (v.getUint32(92, true) !== 0xff) for (let i = 0; i < px.length; i += 4) { const b = px[i]; px[i] = px[i + 2]; px[i + 2] = b; }
    return { kind: 0, w, h, mips: 1, data: px };
  }
}

/** the packages in a folder, and in the folders in it when `deep`, as the game looks for the player's own; what is damaged or no package is left out */
export function packagesIn(disk: Disk, dir: string, deep = false): Package[] {
  return disk.list(dir).flatMap((f) => {
    const path = `${dir}/${f}`;
    if (!/\.crp$/i.test(f)) return deep ? packagesIn(disk, path, true) : [];
    try { return [new Package(disk, path)]; } catch { return []; }
  });
}
