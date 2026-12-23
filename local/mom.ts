// Metro Overhaul Mod (Workshop 816260433) has no tracks of its own on disk: while the game starts, it copies the game's
// metro tracks and swaps in the loose .obj and .png files from its folder. This puts the same tracks together from the
// same files. Tunnels stay the game's, as nobody sees them from the street.
import type { FlagTest, Mat, Model, Net } from '../src/street/assets';

export const MOM = '816260433';

// NetNode.Flags and NetInfo.ConnectGroup
const UNDER = 0x80000, TRANSITION = 0x100000, CROSSING = 0x200000, START = 0x1000, END = 0x2000;
const WIDE = 2, DOUBLE = 0x80, SINGLE_TWO_WAY = 0x200, DOUBLE_ONE_WAY = 0x400, SINGLE_ONE_WAY = 0x800, STATION = 0x20000;

export interface Track { steel: boolean; station: boolean; place: 'Ground' | 'Elevated' | 'Bridge' | 'Slope' | 'Tunnel'; width: '6m' | '10m' | '18m' | '19m' | '31m'; oneWay: boolean; bar: boolean }
/** what the mod's name for a track says about it; null for any other name */
export function track(name: string): Track | null {
  const m = /^(Steel )?Metro (Station )?Track (Ground|Elevated|Bridge|Slope|Tunnel|Sunken)( Small| Large| Island)?( Dual Island| Two-Way| Two-Lane One-Way)?( NoBar)?$/.exec(name);
  if (!m) return null;
  const dual = m[5] === ' Dual Island', width = dual ? '31m' : m[4] === ' Island' ? '19m' : m[4] === ' Large' ? '18m' : m[4] === ' Small' ? '6m' : '10m';
  return { steel: !!m[1], station: !!m[2], place: m[3] === 'Sunken' ? 'Ground' : m[3] as Track['place'], width, oneWay: m[5] === ' Two-Lane One-Way' || (width === '6m' && !m[2] && m[5] !== ' Two-Way'), bar: !m[6] && !m[2] };
}

interface Part { file: string; flags: [number, number]; group: number; direct: boolean }
/** the files a track is made of. A file the mod doesn't have for some width is left out later. */
export function parts(t: Track): { segments: string[]; nodes: Part[]; group: number } {
  const { steel, station, place, width, bar } = t, small = width === '6m', island = width === '19m' || width === '31m', st = steel ? '_Steel' : '', raised = place === 'Elevated' || place === 'Bridge';
  const segments: string[] = [], nodes: Part[] = [];
  const node = (file: string, need = 0, never = CROSSING, group = 0, direct = false) => nodes.push({ file, flags: [need, never], group, direct });
  const rail = small && (place === 'Ground' || steel) ? 'Ground_Rail' : 'Rail';
  if (station) {
    const deck = raised ? `Elevated_Station_Pavement${st}` : 'Ground_Station_Pavement', own = island || (small && !steel);
    segments.push(deck, own ? 'Station_Rail' : rail, own ? 'Station_ThirdRail' : 'ThirdRail');
    if (raised && !steel) segments.push(own ? 'Station_Boosted_Rail' : 'Boosted_Station_Rail');
    node(raised ? (steel && !small && !island ? 'Elevated_Node_Pavement_Steel' : `Elevated_Station_Node_Pavement${st}`) : island ? 'Ground_Station_Node_Pavement' : 'Ground_Node_Pavement');
  } else if (place === 'Slope') {
    segments.push(rail, 'ThirdRail', `Slope_Pavement${st}`);
    if (steel) segments.push('Slope_Pavement_Steel_Ground', bar ? 'Slope_Pavement_Steel_Fence' : 'Slope_Pavement_Steel_Bar'); else segments.push('Boosted_Rail');
    node(`Slope_Node_Pavement${st}`, 0, UNDER | CROSSING);
    node(small && steel ? 'Tunnel_Node_Pavement_Steel' : `Slope_U_Node_Pavement${st}`, UNDER);
    if (bar) node(small && steel ? 'Slope_Node_Pavement_Steel_Fence' : 'Slope_Node_Fence', 0, UNDER | CROSSING);
  } else if (place === 'Ground') {
    segments.push('Ground_Pavement', rail, 'ThirdRail');
    node('Ground_Node_Pavement');
    if (bar) { segments.push(`Ground_Fence${st}`); node(`Ground_Node_Fence${st}`); }
  } else if (!steel) {
    segments.push(`${place}_Pavement`, 'Boosted_Rail', rail, 'ThirdRail', 'Elevated_RailGuards');
    node(small && place === 'Elevated' ? 'Elevated_Pavement' : `${place}_Node_Pavement`, 0, TRANSITION | CROSSING);
    node(`${place}_Trans_Pavement`, TRANSITION);
    if (bar) { segments.push('Elevated_Fence'); node('Elevated_Node_Fence'); }
  } else {
    segments.push(rail, 'ThirdRail');
    const kind = place === 'Elevated' ? 'Pavement_Steel' : bar ? 'Pavement_Steel' : 'Pavement_Steel2';
    segments.push(`${place}_${kind}`);
    node(`${place}_Node_${kind}`, 0, TRANSITION | CROSSING);
    node(small ? 'Elevated_Trans_Pavement_Steel' : `${place}_Trans_${kind}`, TRANSITION);
    if (bar) { segments.push(`${place}_Fence_Steel`); node(`${place}_Node_Fence_Steel`); } else { if (place === 'Elevated') segments.push('Elevated_Bar_Steel'); node('Elevated_Bar_Steel'); }
    if (small) segments.push('Elevated_ThirdRail_Base');
  }
  if (!small) node(island ? 'Station_Node_ThirdRail' : 'ThirdRail_Node');

  // the rails that run on into the next track: straight on into tracks of the same kind, or splitting and merging
  const group = station ? (small ? SINGLE_TWO_WAY : width === '10m' ? STATION : 0) : small ? (t.oneWay ? SINGLE_ONE_WAY : SINGLE_TWO_WAY) : width === '18m' ? WIDE : t.oneWay ? DOUBLE_ONE_WAY : DOUBLE;
  const same = small ? (t.oneWay ? [SINGLE_ONE_WAY, SINGLE_TWO_WAY] : [SINGLE_TWO_WAY]) : island ? [] : station ? (width === '18m' ? [WIDE] : [STATION, DOUBLE, DOUBLE_ONE_WAY]) : [group];
  const split: [string, number][] = small ? (t.oneWay ? [['', DOUBLE], ['_Merge', DOUBLE_ONE_WAY], ['_Quad', WIDE]] : [['_Merge', DOUBLE | DOUBLE_ONE_WAY]])
    : station ? [['_Station_Merge', DOUBLE], ['_Merge', DOUBLE_ONE_WAY], ['_Single_Merge', SINGLE_ONE_WAY | SINGLE_TWO_WAY], ['_Station_Quad', WIDE]]
    : width === '18m' ? [['_Merge', DOUBLE], ['_Single_Merge', SINGLE_TWO_WAY]] : t.oneWay ? [['_Merge', DOUBLE], ['', WIDE]] : [];
  const through = (names: string[], groups: number, need = 0, never = CROSSING) => { for (const n of names) node(n, need, never, groups, true); };
  const inserts = (v: string) => steel && raised ? [`Boosted_Rail_Steel_Insert${v}`, `Elevated_Node_Pavement_Steel_Insert${v}`] : [];
  const likes = same.reduce((a, b) => a | b, 0), at = station && !small ? 'Station_' : '';
  if (same.length) {
    through([station && !small ? 'Station_Node_Rail' : 'Rail', ...(steel && raised && !at ? [] : [station && !small ? 'Boosted_Station_Node_Rail' : 'Boosted_Rail']), ...inserts('')], likes);
    through([`LevelCrossing_${at}Rail`, `LevelCrossing_${at}Rail_Insert`], likes, CROSSING, 0);
  }
  node(`${raised ? 'Elevated' : place}_LevelCrossing_Pavement`, CROSSING, 0);
  if (raised && !steel) node('Elevated_Node_Pavement_Short', CROSSING, 0);
  for (const [v, to] of split) {
    if (same.some((g) => g & to)) continue;
    for (const [e, way] of t.oneWay ? [['_Start', START], ['_End', END]] as const : [['', 0]] as const) {
      through([`Rail${v}${e}`, ...(steel && raised ? inserts(v + e) : [`Boosted_Rail${v}${e}`]), ...(width === '31m' && place === 'Ground' ? [`Ground_Station_Node_Pavement_Insert${v}`] : [])], to | way);
      through([`LevelCrossing_Rail${v}${e}`, `LevelCrossing_Rail_Insert${v}${e}`], to | way, CROSSING, 0);
    }
  }
  return { segments, nodes, group };
}

/** the colour, mask and relief pictures that belong on a part, without their endings */
export function pictures(t: Track, file: string, node: boolean): [string, string, string | null] {
  const { steel, place, width } = t, st = steel ? '_Steel' : '', small = width === '6m', island = width === '19m' || width === '31m', all = (n: string): [string, string, string] => [n, n, n];
  const size = width === '18m' ? '_Large' : small || island ? '_Small' : '', mask = island ? '_Island' : size, raised = place === 'Elevated' || place === 'Bridge';
  if (/ThirdRail/.test(file)) return all('ThirdRail');
  if (/LevelCrossing.*Rail/.test(file)) return ['Ground_Level_Crossing_Rail', 'Ground_Segment_Rail', 'Ground_Level_Crossing_Rail'];
  if (/LevelCrossing/.test(file)) return ['Ground_Level_Crossing', 'Ground_Level_Crossing', null];
  if (/^Boosted.*Steel/.test(file)) return ['Elevated_Segment_Steel_Rail', 'Ground_Segment_Rail', 'Elevated_Segment_Steel_Rail'];
  if (!/Pavement|Fence|Guard|Bar/.test(file)) return [`Ground_Segment_Rail${st}`, 'Ground_Segment_Rail', `Ground_Segment_Rail${st}`];
  if (!raised && place !== 'Slope') {
    if (/Fence/.test(file)) return all(`Ground_Fence${st}`);
    const relief = `Ground_Segment_Pavement${size === '_Small' ? '_Small' : ''}`;
    return node ? [`Ground_Node_Pavement${size}`, `Ground_Node_Pavement${mask}`, relief] : [`Ground_Segment_Pavement${st}${size}`, `Ground_Segment_Pavement${mask}`, relief];
  }
  if (!steel) {
    if (place === 'Slope') return node ? ['Tunnel_Node_Pavement', 'Elevated_Node_Pavement', 'Tunnel_Segment_Pavement'] : ['Tunnel_Segment_Pavement', 'Elevated_Segment_Pavement', 'Tunnel_Segment_Pavement'];
    if (!node) return all('Elevated_Segment_Pavement');
    return /^Bridge/.test(file) ? ['Bridge_Node_Pavement', 'Elevated_Node_Pavement', 'Bridge_Node_Pavement'] : ['Elevated_Node_Pavement', 'Elevated_Node_Pavement', 'Ground_Segment_Pavement'];
  }
  if (place === 'Slope') {
    if (node) return ['Ground_Node_Pavement', `Ground_Node_Pavement${size}`, 'Ground_Segment_Pavement_Steel'];
    return /Steel_Ground/.test(file) ? [`Ground_Segment_Pavement_Steel${size}`, `Ground_Segment_Pavement${size}`, 'Ground_Segment_Pavement_Steel'] : ['Tunnel_Segment_Pavement_Steel', 'Ground_Segment_Rail', 'Tunnel_Segment_Pavement_Steel'];
  }
  const kind = /Elevated/.test(file) ? 'Elevated' : 'Bridge', plain = `${kind}_Segment_Pavement_Steel`;
  if (!node) return [/Station/.test(file) ? 'Elevated_Station_Segment_Pavement_Steel' : plain + (small ? '_Small' : ''), plain, plain];
  return kind === 'Elevated' || /Trans_Pavement_Steel2/.test(file) ? ['Elevated_Node_Pavement_Steel', 'Elevated_Node_Pavement_Steel', 'Ground_Segment_Pavement_Steel'] : [small ? plain : 'Bridge_Node_Pavement_Steel', plain, plain];
}

/** half the width of a track, and of its edges */
function widths({ station, place, width }: Track): [number, number] {
  const half = { '6m': 3, '10m': 5, '18m': 9, '19m': 9.5, '31m': 15.5 }[width];
  return place === 'Slope' ? [half + 1.5, 3] : [half, place === 'Ground' && !(station && width !== '10m' && width !== '18m') && width !== '6m' ? 2 : 1.5];
}

/** Meshes whose texture runs on along the whole track; on the others it starts anew with every piece. */
const FLOWS = /^(Ground_(Station_)?Pavement|Ground_Station_Node_Pavement.*|Elevated_(Station_)?(Node_|Trans_)?Pavement|Elevated_Station_Pavement_Steel)$|Node_Fence|(Ground|Elevated|Bridge)_Fence|Steel_Ground$/;

/** one of the mod's tracks. `base` looks up the game's own networks, `file` gives a key for a file in the mod's folder. */
export function momTrack(name: string, base: (name: string) => Net | null, file: (path: string, flows?: boolean) => string | null): Net | null {
  const t = track(name);
  if (!t) return null;
  const kind = t.station ? 'Metro Station Track' : 'Metro Track', own = base(t.place === 'Tunnel' ? kind : `${kind} ${t.station && t.place !== 'Ground' ? 'Elevated' : t.place} 01`);
  if (!own || t.place === 'Tunnel') return own;
  const p = parts(t), ground = t.place === 'Ground', [halfWidth, pavementWidth] = widths(t);
  const colour = (own.segments.find((s) => /Net\/(Road|TrainBridge)$/.test(s.model.mat.shader)) ?? own.segments[0]).model.mat;
  const model = (f: string, node: boolean, far = ''): Model | null => {
    const mesh = file(`Meshes/${t.width}/${f}${far}.obj`, FLOWS.test(f) || (f === 'Ground_Node_Pavement' && t.width === '6m')), [main, mask, relief] = pictures(t, f, node), tex: Mat['tex'] = {};
    if (!mesh) return null;
    for (const [slot, path] of [['_MainTex', main + '__MainTex'], ['_APRMap', mask + '__AlphaMap'], ['_XYSMap', relief && relief + '__XYSMap']]) { const k = path && (file(`Textures/${path}${far}.png`) ?? file(`Textures/${path}.png`)); if (k) tex[slot!] = k; }
    return { mesh, mat: { shader: `Custom/Net/${!/Pavement|Fence|Guard|Bar/.test(f) ? 'TrainBridge' : ground && /Pavement/.test(f) ? 'Road' : 'RoadBridge'}`, tex, color: colour.color, float: colour.float } };
  };
  // on a single track the third rail lies on one side: turned round (NetSegment.Flags.Invert) with a segment that is
  const none: FlagTest = [0, 0, 0, 0], way = (f: string): { forward: FlagTest; backward: FlagTest } => t.width === '6m' && /ThirdRail/.test(f) ? { forward: [0, 0x10, 0, 0], backward: [0x10, 0, 0, 0] } : { forward: none, backward: none };
  const tags = { required: [], forbidden: [], any: false, same: [0, 8] as [number, number], other: [0, 8] as [number, number] };
  return {
    ...own, halfWidth, pavementWidth, minCornerOffset: t.station && t.width !== '18m' ? own.minCornerOffset : 18, turnCos: 0.5, group: p.group, pavement: false, gravel: ground && !t.station,
    ...(t.station ? { follow: false, flatten: ground && !/Sunken/.test(name), lower: !ground && own.lower, clip: ground } : {}),
    lanes: own.lanes.map((l) => ({ ...l, y: l.type === 1 ? 0.35 : 1 })),
    segments: p.segments.flatMap((f) => { const m = model(f, false); return m ? [{ model: m, lod: model(f, false, '_LOD'), ...way(f) }] : []; }),
    nodes: p.nodes.flatMap((n) => { const m = model(n.file, true); return m ? [{ model: m, lod: model(n.file, true, '_LOD'), flags: [...n.flags, 0, 0] as FlagTest, group: n.group, direct: n.direct, tags }] : []; }),
  };
}

/** a Wavefront .obj as the mod's loader reads it: one mesh, no axis turned round */
export function readObj(text: string, flows: boolean) {
  const v: number[][] = [], vt: number[][] = [], vn: number[][] = [], at = new Map<string, number>(), pos: number[] = [], uv: number[] = [], normal: number[] = [], index: number[] = [];
  const corner = (key: string) => {
    let i = at.get(key);
    if (i === undefined) {
      const [a, b, c] = key.split('/').map(Number);
      at.set(key, i = at.size);
      pos.push(...(v[a - 1] ?? [0, 0, 0])); uv.push(...(vt[b - 1] ?? [0, 0])); normal.push(...(vn[c - 1] ?? [0, 0, 0]));
    }
    return i;
  };
  for (const line of text.split('\n')) {
    const [what, ...rest] = line.trim().split(/\s+/);
    if (what === 'v') v.push(rest.slice(0, 3).map(Number)); else if (what === 'vt') vt.push(rest.slice(0, 2).map(Number)); else if (what === 'vn') vn.push(rest.slice(0, 3).map(Number));
    else if (what === 'f') for (let k = 1; k < rest.length - 1; k++) index.push(corner(rest[0]), corner(rest[k]), corner(rest[k + 1]));
  }
  const n = at.size, color = new Uint8Array(4 * n).fill(255), P = Float32Array.from(pos), U = Float32Array.from(uv), N = Float32Array.from(normal), I = Uint32Array.from(index);
  if (!flows) for (let i = 0; i < n; i++) color[4 * i + 1] = 0;
  return { pos: P, normal: N, tangent: tangents(P, N, U, I), uv: U, color, index: I };
}
/** which way the texture runs across each corner; the sign says whether it is mirrored */
function tangents(pos: Float32Array, normal: Float32Array, uv: Float32Array, index: Uint32Array): Float32Array {
  const n = pos.length / 3, s = new Float64Array(3 * n), t = new Float64Array(3 * n), out = new Float32Array(4 * n);
  for (let f = 0; f < index.length; f += 3) {
    const [a, b, c] = index.subarray(f, f + 3), u1 = uv[2 * b] - uv[2 * a], v1 = uv[2 * b + 1] - uv[2 * a + 1], u2 = uv[2 * c] - uv[2 * a], v2 = uv[2 * c + 1] - uv[2 * a + 1], det = u1 * v2 - u2 * v1;
    if (!det) continue;
    for (let k = 0; k < 3; k++) {
      const p1 = pos[3 * b + k] - pos[3 * a + k], p2 = pos[3 * c + k] - pos[3 * a + k];
      for (const i of [a, b, c]) { s[3 * i + k] += (v2 * p1 - v1 * p2) / det; t[3 * i + k] += (u1 * p2 - u2 * p1) / det; }
    }
  }
  for (let i = 0; i < n; i++) {
    const [x, y, z] = normal.subarray(3 * i, 3 * i + 3), d = x * s[3 * i] + y * s[3 * i + 1] + z * s[3 * i + 2], a = s[3 * i] - x * d, b = s[3 * i + 1] - y * d, c = s[3 * i + 2] - z * d, l = Math.hypot(a, b, c);
    if (l < 1e-9) { out[4 * i] = 1; out[4 * i + 3] = 1; continue; }
    out[4 * i] = a / l; out[4 * i + 1] = b / l; out[4 * i + 2] = c / l;
    out[4 * i + 3] = (y * c - z * b) * t[3 * i] + (z * a - x * c) * t[3 * i + 1] + (x * b - y * a) * t[3 * i + 2] < 0 ? -1 : 1;
  }
  return out;
}
