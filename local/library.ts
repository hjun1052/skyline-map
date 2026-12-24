// One catalogue over the installed game and the subscribed Workshop assets: looks a prefab up by the name a save uses
// and describes it the same way whichever of the two it came from.
import { latin, type Disk } from './disk';
import { UnityGame, type Fields, type Material, type Ref } from './unity';
import { Package, type GameObject } from './package';
import { MOM, momTrack, readObj } from './mom';
import { packMesh, packTexture, type Building, type FlagTest, type Ground, type Info, type Kind, type LaneItem, type Mat, type Model, type Net, type PlacedItem, type Prefab, type Prop, type Tree, type Vehicle } from '../src/street/assets';

export interface Folders { game: string; workshop: string | null; addons: string | null }

/** where a mesh, material or texture lives: in the game's files, in a package, or loose in a mod's folder */
type Src = { game: Ref } | { pack: Package; sum: string } | Loose;
type Loose = { file: string; flows: boolean };

const CLASS: Record<Kind, string> = { building: 'BuildingInfo', prop: 'PropInfo', tree: 'TreeInfo', net: 'NetInfo', vehicle: 'VehicleInfo' };
const flags = (f: Fields, req: string, forb: string): FlagTest => [f[req] ?? 0, f[forb] ?? 0, f[`${req}2`] ?? 0, f[`${forb}2`] ?? 0];

/** reads prefab parts from one source; `ref` is whatever that source uses to point at things */
interface Reader { src(ref: any): Src | null; prefab(ref: any): string | undefined; part(ref: any): { info: Fields; mesh: Src | null; mat: Src | null } | null; lod(ref: any): { mesh: Src | null; mat: Src | null } | null }

export class Library {
  readonly game: UnityGame;
  private readonly packs = new Map<string, Package[]>();
  private readonly folders = new Map<string, string>();
  private readonly keys = new Map<string, Src>();
  private readonly keyOf = new Map<string, string>();
  private readonly mats = new Map<string, Mat | null>();
  private readonly cache = new Map<string, Prefab | null>();
  private readonly assets: string[];

  /** plain: keys say themselves where the data is, so that several libraries over the same files understand each other's. Only for a page reading its own files: a server must not be told where to look */
  constructor(private readonly disk: Disk, at: Folders, private readonly plain = false) {
    this.game = new UnityGame(disk, at.game);
    if (at.workshop) for (const d of disk.list(at.workshop)) if (/^\d+$/.test(d)) this.folders.set(d, `${at.workshop}/${d}`);
    // assets saved in the game's own asset editor
    if (at.addons) for (const p of this.open(at.addons)) this.packs.set(p.name, [...(this.packs.get(p.name) ?? []), p]);
    this.assets = [...this.folders.keys(), ...this.packs.keys()].sort();
  }

  info(): Info { return { game: true, prefabs: [...this.game.prefabs.values()].reduce((n, m) => n + m.size, 0), packages: this.folders.size, themes: this.game.properties.get('TerrainProperties')?.length ?? 0, assets: this.assets }; }

  private open(dir: string): Package[] {
    const out: Package[] = [];
    for (const f of this.disk.list(dir)) if (/\.crp$/i.test(f)) { try { out.push(new Package(this.disk, `${dir}/${f}`)); } catch { /* damaged, or not an asset */ } }
    return out;
  }
  private packages(id: string): Package[] {
    let p = this.packs.get(id);
    if (!p) { const dir = this.folders.get(id); this.packs.set(id, p = dir ? this.open(dir) : []); }
    return p;
  }

  // ------------------------------------------------------------ keys and binary data
  private key(kind: 'm' | 't', s: Src): string {
    if (this.plain) return kind + ('file' in s ? ['l', s.file, s.flows ? 1 : 0] : 'game' in s ? ['g', s.game.file.name, s.game.id] : ['p', s.pack.file, s.sum]).join('|');
    const id = kind + ('file' in s ? s.file : 'game' in s ? `${s.game.file.name}:${s.game.id}` : `${s.pack.file}:${s.sum}`);
    let k = this.keyOf.get(id);
    if (!k) { k = kind + this.keyOf.size.toString(36); this.keyOf.set(id, k); this.keys.set(k, s); }
    return k;
  }
  private source(key: string): Src | undefined {
    if (!this.plain) return this.keys.get(key);
    const [how, file, id] = key.slice(1).split('|');
    if (how === 'l') return { file, flows: id === '1' };
    if (how === 'g') { const f = this.game.file(file); return f ? { game: { file: f, id: +id } } : undefined; }
    for (const pack of [...this.packages(file.split('/').at(-2)!), ...[...this.packs.values()].flat()]) if (pack.file === file) return { pack, sum: id };
  }
  /** the bytes behind a key this library handed out, of a texture only the levels up to `max` pixels; null for any other name */
  data(key: string, max = Infinity): Uint8Array | null {
    const s = this.source(key);
    if (!s) return null;
    if ('file' in s) { const f = this.disk.open(s.file)!, data = f.read(0, f.size); return key[0] === 'm' ? packMesh(readObj(latin(data), s.flows)) : packTexture({ kind: 3, w: 0, h: 0, mips: 1, data }); }
    if (key[0] === 'm') return packMesh('game' in s ? this.game.mesh(s.game) : s.pack.mesh(s.sum));
    return packTexture('game' in s ? this.game.texture(s.game, max) : s.pack.texture(s.sum, max));
  }
  private mat(s: Exclude<Src, Loose>): Mat | null {
    const id = 'game' in s ? `${s.game.file.name}:${s.game.id}` : `${s.pack.file}:${s.sum}`;
    let m = this.mats.get(id);
    if (m === undefined) {
      try {
        const r: Material<any> = 'game' in s ? this.game.material(s.game) : s.pack.material(s.sum);
        const tex: Mat['tex'] = {};
        for (const [k, v] of Object.entries(r.tex)) if (/^_(MainTex|XYSMap|ACIMap|APRMap|XYCAMap)$/.test(k)) tex[k] = this.key('t', 'game' in s ? { game: v } : { pack: s.pack, sum: v });
        m = { shader: r.shader, tex, color: r.color, float: r.float };
      } catch { m = null; }
      this.mats.set(id, m);
    }
    return m;
  }
  private model(p: { mesh: Src | null; mat: Src | null } | null): Model | null {
    if (!p?.mesh || !p.mat || 'file' in p.mat) return null;
    const mat = this.mat(p.mat);
    return mat && { mesh: this.key('m', p.mesh), mat };
  }

  // ------------------------------------------------------------ the two sources
  private readonly gameReader: Reader = {
    src: (r: Ref | null) => r && { game: r },
    prefab: (r: Ref | null) => { if (!r) return undefined; try { const go = r.file.ref(r.file.read(r.id, 12)); return go ? this.game.nameOf(go) : undefined; } catch { return undefined; } },
    part: (r: Ref | null) => {
      if (!r) return null;
      const cls = this.game.className(r), info = this.game.fields(r, cls), m = info.go && this.game.model(info.go);
      return { info, mesh: m?.mesh ? { game: m.mesh } : null, mat: m?.mat ? { game: m.mat } : null };
    },
    lod: (go: Ref | null) => { if (!go) return null; const m = this.game.model(go); return { mesh: m.mesh && { game: m.mesh }, mat: m.mat && { game: m.mat } }; },
  };
  private packReader(pack: Package): Reader {
    const models = (o: GameObject) => {
      const f = o.components.find((c) => c.mesh), r = o.components.find((c) => c.mats?.length);
      return { mesh: f?.mesh ? { pack, sum: f.mesh } : null, mat: r ? { pack, sum: r.mats![0] } : null };
    };
    return {
      src: (sum: string | null) => sum ? { pack, sum } : null,
      prefab: (n: string | null) => n || undefined,
      part: (sum: string | null) => { if (!sum) return null; const o = pack.object({ checksum: sum }); return { info: this.infoOf(o), ...models(o) }; },
      lod: (sum: string | null) => sum ? models(pack.object({ checksum: sum })) : null,
    };
  }
  /** the prefab's own component: the one named *Info (the AI and any mod's components sit beside it) */
  private infoOf(o: GameObject): Fields { return o.components.find((c) => /Info(Base|Sub)?$/.test(c.type) && c.fields)?.fields ?? {}; }

  // ------------------------------------------------------------ prefabs
  /** each asked for as kind/name; null for what isn't there */
  prefabs(ask: unknown[]): (Prefab | null)[] { return ask.map((q) => { if (typeof q !== 'string') return null; const i = q.indexOf('/'), kind = q.slice(0, i); return Object.hasOwn(CLASS, kind) ? this.prefab(kind as Kind, q.slice(i + 1)) : null; }); }
  prefab(kind: Kind, name: string): Prefab | null {
    const id = `${kind}/${name}`;
    let p = this.cache.get(id);
    if (p === undefined) {
      try { p = this.describe(kind, name); } catch { p = null; }
      this.cache.set(id, p);
    }
    return p;
  }

  private describe(kind: Kind, name: string): Prefab | null {
    const base = this.game.prefabs.get(CLASS[kind])?.get(name);
    if (base) {
      const info = this.game.fields(base, CLASS[kind]), m = info.go ? this.game.model(info.go) : null;
      let ai = '';
      if (kind === 'net' && info.go) {
        const c = info.go.file.read(info.go.id);
        for (let n = c.i32(); n > 0; n--) { const r = info.go.file.ref(c), t = r ? this.game.className(r) : ''; if (/AI$/.test(t)) ai = t; }
      }
      return this.build(kind, info, { mesh: m?.mesh ? { game: m.mesh } : null, mat: m?.mat ? { game: m.mat } : null }, this.gameReader, ai);
    }
    const dot = name.indexOf('.'), mod = this.folders.get(MOM);
    if (kind === 'net' && mod) {
      const t = momTrack(name, (n) => this.prefab('net', n) as Net | null, (p, flows = false) => { const file = `${mod}/${p}`; return this.disk.open(file) ? this.key(p.endsWith('.obj') ? 'm' : 't', { file, flows }) : null; });
      if (t) return t;
    }
    // the mod also turns train stations into metro stations and the other way round: the same building on other tracks
    if (kind === 'building' && name.includes('_XANALOGX_')) return this.prefab(kind, name.slice(0, name.indexOf('_XANALOGX_')));
    if (dot < 0) return null;
    for (const pack of this.packages(name.slice(0, dot))) {
      const e = pack.entries.find((x) => x.type === 1 && x.name === name.slice(dot + 1));
      if (!e) continue;
      const o = pack.object({ checksum: e.checksum }), r = this.packReader(pack);
      const own = o.components.find((c) => c.type === CLASS[kind]);
      if (!own) continue;
      const f = o.components.find((c) => c.mesh), t = o.components.find((c) => c.mats?.length);
      return this.build(kind, own.fields!, { mesh: f?.mesh ? { pack, sum: f.mesh } : null, mat: t ? { pack, sum: t.mats![0] } : null }, r, o.components.find((c) => /AI$/.test(c.type))?.type ?? '');
    }
    return null;
  }

  private build(kind: Kind, f: Fields, own: { mesh: Src | null; mat: Src | null }, r: Reader, ai: string): Prefab {
    const lod = this.model(r.lod(f.m_lodObject ?? null));
    const vars = (key: string) => ((f.m_variations ?? []) as Fields[]).map((v) => ({ name: r.prefab(v[key]) ?? '', prob: v.m_probability })).filter((v) => v.name);
    if (kind === 'prop') return { kind, main: this.model(own), lod, varied: !!f.m_useColorVariations, scale: [f.m_minScale, f.m_maxScale], lights: (f.m_effects ?? []).filter((e: Fields) => typeof e.m_effect === 'string' ? /light|lamp/i.test(e.m_effect) : e.m_effect && this.game.className(e.m_effect) === 'LightEffect').map((e: Fields) => e.m_position), variations: vars('m_prop') } satisfies Prop;
    if (kind === 'tree') return { kind, main: this.model(own), lod: null, scale: [f.m_minScale, f.m_maxScale], roadScale: [f.m_minRoadScale, f.m_maxRoadScale], brightness: [f.m_minBrightness, f.m_maxBrightness], variations: vars('m_tree') } satisfies Tree;
    if (kind === 'vehicle') {
      const parts: Vehicle['parts'] = [];
      // what always shows; the rest are blinking lights, open doors and loads
      for (const s of (f.m_subMeshes ?? []) as Fields[]) if (!s.m_vehicleFlagsRequired) { const p = r.part(s.m_subInfo), model = p && this.model(p); if (model) parts.push({ model, lod: this.model(r.lod(p.info.m_lodObject ?? null)) }); }
      return { kind, main: this.model(own), lod, parts, varied: !!f.m_useColorVariations } satisfies Vehicle;
    }
    if (kind === 'building') {
      const over = r.src(f.m_overrideMainMesh ?? null);
      const parts: Building['parts'] = [];
      for (const s of (f.m_subMeshes ?? []) as Fields[]) {
        const p = r.part(s.m_subInfo), model = p && this.model({ mesh: r.src(p.info.m_overrideMainMesh ?? null) ?? p.mesh, mat: p.mat });
        if (model) parts.push({ model, lod: this.model(r.lod(p.info.m_lodObject ?? null)), flags: flags(s, 'm_flagsRequired', 'm_flagsForbidden'), pos: s.m_position, angle: s.m_angle });
      }
      const items: PlacedItem[] = ((f.m_props ?? []) as Fields[]).map((p) => ({ prop: r.prefab(p.m_prop), tree: r.prefab(p.m_tree), pos: p.m_position, angle: p.m_angle, prob: p.m_probability, fixed: !!p.m_fixedHeight }));
      let mat = own.mat;
      if (f.m_overrideMainRenderer?.file) { const m = this.game.rendererMaterial(f.m_overrideMainRenderer); if (m) mat = { game: m }; }
      return {
        kind, main: this.model({ mesh: over ?? own.mesh, mat }), lod, parts, items, varied: !!f.m_useColorVariations, width: f.m_cellWidth, length: f.m_cellLength, circular: !!f.m_circular,
        surfaces: f.m_cellSurfaces ?? [], paved: f.m_pavementAreas ?? [], expandFront: !!f.m_expandFrontYard, roadside: f.m_placementMode === 0, fullPavement: !!f.m_fullPavement, fullGravel: !!f.m_fullGravel, clip: !!f.m_clipTerrain, flatten: !!f.m_flattenTerrain, flattenAll: !!f.m_flattenFullArea, elevated: !!f.m_elevated,
      };
    }
    const pair = (s: Fields, mesh: string, mat: string) => this.model({ mesh: r.src(s[mesh]), mat: r.src(s[mat]) });
    const lanes: Net['lanes'] = ((f.m_lanes ?? []) as Fields[]).map((l) => {
      let props: Fields[] = [];
      try { props = l.m_laneProps?.file ? this.game.fields(l.m_laneProps, 'NetLaneProps').m_props : l.m_laneProps?.m_props ?? []; } catch { /* lane without props */ }
      return { pos: l.m_position, width: l.m_width, y: l.m_verticalOffset, direction: l.m_direction, type: l.m_laneType, items: props.map((p): LaneItem => ({
        prop: r.prefab(p.m_prop), tree: r.prefab(p.m_tree), lane: [p.m_flagsRequired, p.m_flagsForbidden], start: flags(p, 'm_startFlagsRequired', 'm_startFlagsForbidden'), end: flags(p, 'm_endFlagsRequired', 'm_endFlagsForbidden'),
        pos: p.m_position, angle: p.m_angle, offset: p.m_segmentOffset, repeat: p.m_repeatDistance, minLength: p.m_minLength, corner: p.m_cornerAngle, prob: p.m_probability, colorMode: p.m_colorMode, upgradable: !!p.m_upgradable,
      })).filter((p) => p.prop || p.tree) };
    });
    const cls = f.m_class, service = cls?.file ? (() => { const c = cls.file.read(cls.id); c.p += 28; return c.str() as string; })() : String(cls ?? '');
    return {
      kind: 'net', halfWidth: f.m_halfWidth, pavementWidth: f.m_pavementWidth, segmentLength: f.m_segmentLength, minCornerOffset: f.m_minCornerOffset, surfaceLevel: f.m_surfaceLevel, buildHeight: f.m_buildHeight, minHeight: f.m_minHeight, maxHeight: f.m_maxHeight,
      pavement: !!f.m_createPavement, gravel: !!f.m_createGravel, flatten: !!f.m_flattenTerrain, lower: !!f.m_lowerTerrain, clip: !!f.m_clipTerrain, follow: !!f.m_followTerrain, flatJunctions: !!f.m_flatJunctions, clipEnds: !!f.m_clipSegmentEnds,
      twistEnds: !!f.m_twistSegmentEnds, straightEnds: !!f.m_straightSegmentEnds, bendNodes: !!f.m_enableBendingNodes, bendSegments: !!f.m_enableBendingSegments, middleNodes: !!f.m_enableMiddleNodes, crossLanes: !!f.m_canCrossLanes, turnCos: Math.cos(f.m_maxTurnAngle * Math.PI / 180),
      group: f.m_connectGroup ?? 0, sameGroupOnly: !!f.m_onlySameConnectionGroup, tags: f.m_tags ?? [], ai, service, lanes,
      segments: ((f.m_segments ?? []) as Fields[]).flatMap((s) => { const model = pair(s, 'm_mesh', 'm_material'); return model ? [{ model, lod: pair(s, 'm_lodMesh', 'm_lodMaterial'), forward: flags(s, 'm_forwardRequired', 'm_forwardForbidden'), backward: flags(s, 'm_backwardRequired', 'm_backwardForbidden') }] : []; }),
      nodes: ((f.m_nodes ?? []) as Fields[]).flatMap((s) => { const model = pair(s, 'm_mesh', 'm_material'); return model ? [{ model, lod: pair(s, 'm_lodMesh', 'm_lodMaterial'), flags: flags(s, 'm_flagsRequired', 'm_flagsForbidden'), group: s.m_connectGroup, direct: !!s.m_directConnect,
        tags: { required: s.m_tagsRequired, forbidden: s.m_tagsForbidden, any: !!s.m_forbidAnyTags, same: [s.m_minSameTags, s.m_maxSameTags], other: [s.m_minOtherTags, s.m_maxOtherTags] } } satisfies Net['nodes'][number]] : []; }),
    } satisfies Net;
  }

  /** the ground textures of one of the game's map themes, by the name a save gives it (SimulationMetaData.m_environment) */
  ground(theme: string): Ground | null {
    // the game's scenes hold one each, in this order (its build settings)
    const all = this.game.properties.get('TerrainProperties') ?? [], t = all[['Sunny', 'North', 'Tropical', 'Europe', 'Winter'].indexOf(theme)] ?? all[0];
    if (!t) return null;
    const f = this.game.fields(t, 'TerrainProperties'), net = this.game.properties.get('NetProperties')?.find((n) => n.file === t.file);
    const k = (r: Ref | null | undefined) => r ? this.key('t', { game: r }) : null;
    return {
      tex: { grass: k(f.m_grassDiffuse), ruined: k(f.m_ruinedDiffuse), pavement: k(f.m_pavementDiffuse), gravel: k(f.m_gravelDiffuse), cliff: k(f.m_cliffDiffuse), sand: k(f.m_sandDiffuse), road: k(net && this.game.fields(net, 'NetProperties').m_upwardDiffuse) },
      tiling: { grass: f.m_grassTiling, ruined: f.m_ruinedTiling, pavement: f.m_pavementTiling, gravel: f.m_gravelTiling, cliff: f.m_cliffTiling, sand: f.m_sandTiling }, water: f.m_waterColorClean,
    };
  }
}
