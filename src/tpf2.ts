// Reader for `.tpf2map` (and `.tpf2map.gz`), exported from Transport Fever 2 by the
// companion Lua exporter mod (`skyline_map_exporter_1`).
//
// Maps Transport Fever 2's world (Z-up, variable rectangular bounds, Hermite-tangent
// streets & tracks, towns, stations, industries, town buildings, and lines) onto
// Skyline Map's `CityData` so rendering, routing, schematic transit maps, travel-time
// areas, closures, and sharing work through the same pipeline.
import type { CArea, CBuilding, CityData, CityExtras, CLane, CNode, CSeg, CSegType, CTransport, Vec3 } from './parse';
import type { OneWayResult, OneWaySource } from './oneway';
import { FormatError, type DistrictStats, type StopInfo } from './vellummap';

// i18n-keys: reading errors, shown translated by the page
void [
  'This .tpf2map is damaged: {detail}',
  'This .tpf2map uses format {version}, which Skyline Map does not read yet.',
];
// end i18n-keys
const damaged = (detail: string) => new FormatError('This .tpf2map is damaged: {detail}', { detail });

/** Detects a `.tpf2map` UTF-8 JSON document by its leading `"format": "tpf2map"` marker. */
export function isTpf2(b: Uint8Array): boolean {
  let i = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x0a || b[i] === 0x0d || b[i] === 0x09)) i++;
  if (b[i] !== 0x7b) return false;
  return /"format"\s*:\s*"tpf2map"/.test(new TextDecoder().decode(b.subarray(i, Math.min(b.length, i + 256))));
}

interface Tpf2StreetType {
  name?: string;
  cat?: string;
  width?: number;
  sidewalk?: number;
  speed?: number;
  oneway?: boolean;
  lanes?: number;
}

interface Tpf2TrackType {
  name?: string;
  speed?: number;
  width?: number;
}

interface Tpf2Station {
  id: number;
  groupId?: number;
  name?: string;
  x: number;
  y: number;
  z?: number;
  carrier?: string;
  cargo?: boolean;
  nodeIds?: number[];
}

interface Tpf2Building {
  id: number;
  name?: string;
  kind?: string;
  carrier?: string;
  lot?: boolean;
  x: number;
  y: number;
  z?: number;
  w?: number;
  d?: number;
  h?: number;
  rot?: number;
  pts?: [number, number][];
}

interface Tpf2Town {
  id: number;
  name?: string;
  x: number;
  y: number;
  z?: number;
  pop?: number;
}

interface Tpf2Line {
  id: number;
  name?: string;
  color?: [number, number, number];
  carrier?: string;
  cargo?: boolean;
  stops?: number[];
  /** optional pre-resolved edge id lists per stop-to-stop leg */
  legEdges?: number[][];
  vehicles?: number;
  freq?: number;
}

const num = (v: unknown, where: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw damaged(`${where}: expected number`);
  return v;
};
const optNum = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Decode base64 to Uint8Array (works in browser Web Workers and Node). */
function fromBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return Uint8Array.from(Buffer.from(clean, 'base64'));
}

/** Convert TF2 world coords (X east, Y north, Z up) to Skyline Map (x east, y up, z north). */
const toVec3 = (x: number, y: number, z: number): Vec3 => ({ x, y: z, z: y });

/** Sample a 3D cubic Hermite curve (in TF2 coords) into Skyline Map Vec3 points. */
function sampleHermite(
  p0x: number, p0y: number, p0z: number,
  p1x: number, p1y: number, p1z: number,
  t0x: number, t0y: number, t0z: number,
  t1x: number, t1y: number, t1z: number,
): Vec3[] {
  const dx = p1x - p0x, dy = p1y - p0y;
  const chord = Math.hypot(dx, dy);
  // Deviation of cubic Bezier control points from the chord measures curvature
  const c1x = p0x + t0x / 3, c1y = p0y + t0y / 3;
  const c2x = p1x - t1x / 3, c2y = p1y - t1y / 3;
  const ux = chord > 1e-6 ? dx / chord : 1, uy = chord > 1e-6 ? dy / chord : 0;
  const bend1 = Math.abs((c1x - p0x) * -uy + (c1y - p0y) * ux);
  const bend2 = Math.abs((c2x - p0x) * -uy + (c2y - p0y) * ux);
  const bend = Math.max(bend1, bend2);

  let steps = 1;
  if (bend > 0.25) {
    steps = Math.max(3, Math.min(16, Math.ceil(Math.max(chord / 18, Math.sqrt(bend) * 2.5))));
  } else if (chord > 120) {
    steps = Math.min(8, Math.ceil(chord / 80));
  }

  const pts: Vec3[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps, u2 = u * u, u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const x = h00 * p0x + h10 * t0x + h01 * p1x + h11 * t1x;
    const y = h00 * p0y + h10 * t0y + h01 * p1y + h11 * t1y;
    const z = h00 * p0z + h10 * t0z + h01 * p1z + h11 * t1z;
    pts.push(toVec3(x, y, z));
  }
  return pts;
}

/** Build a CSegType for a TF2 street type + bridge/tunnel/tram variant. */
function makeStreetType(
  key: string,
  st: Tpf2StreetType,
  bt: number,
  tram: boolean,
  legacySpeedMs = false,
): { segType: CSegType; icls: string; width: number; speedKmh: number; oneway: boolean } {
  const cat = (st.cat || '').toLowerCase();
  const rawName = (st.name || '').toLowerCase();
  const isHighway = cat === 'highway' || /highway|autobahn|motorway/.test(rawName);
  const oneway = !!st.oneway || cat === 'one-way' || isHighway || /one_way|oneway/.test(rawName);
  const width = Math.max(4, optNum(st.width, isHighway ? 10 : 8));
  const sidewalk = isHighway ? 0 : Math.max(0, optNum(st.sidewalk, cat === 'country' ? 0 : 2.5));
  const rawSpeed = optNum(st.speed, isHighway ? 100 : cat === 'country' ? 80 : 50);
  const speedKmh = Math.max(10, Math.min(200, Math.round(legacySpeedMs ? rawSpeed * 3.6 : rawSpeed)));
  const speedVal = speedKmh / 50; // Skyline Map stores CS1 lane speed units where km/h = speed * 50

  // Infer drivable car lane count from explicit count or carriageway width
  const rawLanes = optNum(st.lanes, Math.max(oneway ? 1 : 2, Math.round(width / 4)));
  const adjLanes = legacySpeedMs && sidewalk > 0 && rawLanes >= 4 ? rawLanes - 2 : rawLanes;
  const laneCount = Math.max(1, Math.min(8, Math.round(adjLanes)));
  const lanes: CLane[] = [];
  const laneW = width / laneCount;
  for (let i = 0; i < laneCount; i++) {
    const pos = -width / 2 + (i + 0.5) * laneW;
    const dir = oneway ? 'Forward' : i < laneCount / 2 ? 'Backward' : 'Forward';
    lanes.push({ type: 'Vehicle', vType: 'Car', dir, pos, width: laneW, speed: speedVal });
    if (tram && ((oneway && i === laneCount - 1) || (!oneway && (i === 0 || i === laneCount - 1)))) {
      lanes.push({ type: 'Vehicle', vType: 'Tram', dir, pos, width: laneW, speed: Math.min(speedVal, 1.2) });
    }
  }
  if (sidewalk > 0) {
    lanes.push({ type: 'Pedestrian', vType: 'None', dir: 'Both', pos: -(width / 2 + sidewalk / 2), width: sidewalk, speed: 0.25 });
    lanes.push({ type: 'Pedestrian', vType: 'None', dir: 'Both', pos: width / 2 + sidewalk / 2, width: sidewalk, speed: 0.25 });
  }

  const btSuffix = bt === 1 ? ' Bridge' : bt === 2 ? ' Tunnel' : '';
  const baseClass = isHighway
    ? (laneCount <= 1 ? 'Highway Ramp' : 'Highway')
    : laneCount >= 6 || width >= 18 ? 'Large Road'
      : laneCount >= 4 || width >= 12 ? 'Medium Road'
        : cat === 'country' ? 'Medium Road'
          : 'Small Road';
  const name = `${baseClass}${btSuffix} [${key}]`;
  const icls = isHighway ? 'Highway' : 'Road';

  return { segType: { name, highway: isHighway, lanes }, icls, width: width + sidewalk * 2, speedKmh, oneway };
}

/** Build a CSegType for a TF2 railway track type + bridge/tunnel variant. */
function makeTrackType(key: string, tt: Tpf2TrackType, bt: number): { segType: CSegType; icls: string; width: number } {
  const speedKmh = Math.max(40, Math.min(360, optNum(tt.speed, 120)));
  const speedVal = speedKmh / 50;
  const width = Math.max(4, optNum(tt.width, 5));
  const btSuffix = bt === 1 ? ' Bridge' : bt === 2 ? ' Tunnel' : '';
  const name = `Train Track${btSuffix} [${key}]`;
  const lanes: CLane[] = [
    { type: 'Vehicle', vType: 'Train', dir: 'Both', pos: 0, width, speed: speedVal },
  ];
  return { segType: { name, highway: false, lanes }, icls: 'Train Track', width };
}

/** Convert a TF2 building (either explicit polygon `pts` or centre + w/d/rot) into Skyline Map Vec3 footprint. */
function buildingFootprint(b: Tpf2Building): Vec3[] {
  const y = optNum(b.z, 0);
  if (Array.isArray(b.pts) && b.pts.length >= 3) {
    return b.pts.slice(0, 16).map((p) => toVec3(optNum(p[0], b.x), optNum(p[1], b.y), y));
  }
  const hw = Math.max(3, optNum(b.w, 12) / 2);
  const hd = Math.max(3, optNum(b.d, 10) / 2);
  const rot = optNum(b.rot, 0);
  const ca = Math.cos(rot), sa = Math.sin(rot);
  const corners: [number, number][] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]];
  return corners.map(([lx, ly]) => toVec3(b.x + lx * ca - ly * sa, b.y + lx * sa + ly * ca, y));
}

function buildingService(kind: string, carrier?: string): [string, string, string] {
  switch (kind.toLowerCase()) {
    case 'residential': return ['Residential', 'ResidentialLow', 'Low Residential - Level1'];
    case 'commercial': return ['Commercial', 'CommercialLow', 'Commercial - Level1'];
    case 'industrial': return ['Industrial', 'IndustrialGeneric', 'Industrial - Level1'];
    case 'industry': return ['Industrial', 'IndustrialGeneric', 'Industry'];
    case 'depot': return ['PublicTransport', 'None', 'Transport Depot'];
    case 'station': {
      const c = (carrier || '').toUpperCase();
      if (c === 'RAIL') return ['PublicTransport', 'PublicTransportTrain', 'Train Station'];
      if (c === 'TRAM') return ['PublicTransport', 'PublicTransportTram', 'Tram Station'];
      if (c === 'WATER') return ['PublicTransport', 'PublicTransportShip', 'Harbor'];
      if (c === 'AIR') return ['PublicTransport', 'PublicTransportPlane', 'Airport'];
      return ['PublicTransport', 'PublicTransportBus', 'Bus Station'];
    }
    default: return ['Commercial', 'CommercialLow', 'Building'];
  }
}

function lineTypeOf(carrier: string): string {
  switch (carrier.toUpperCase()) {
    case 'RAIL': return 'Train';
    case 'TRAM': return 'Tram';
    case 'WATER': return 'Ship';
    case 'AIR': return 'Airplane';
    case 'ROAD':
    default: return 'Bus';
  }
}

/** Shortest path between two network nodes using Dijkstra on the filtered adjacency graph. */
function shortestEdgePath(
  start: number,
  goal: number,
  adj: Map<number, { to: number; segId: number; cost: number }[]>,
  maxVisits = 40_000,
): number[] | null {
  if (start === goal) return [];
  const dist = new Map<number, number>([[start, 0]]);
  const prev = new Map<number, { node: number; segId: number }>();
  // Binary min-heap of [cost, nodeId]
  const heap: [number, number][] = [[0, start]];
  const push = (d: number, u: number) => {
    heap.push([d, u]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] <= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = (): [number, number] => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };

  let visits = 0;
  while (heap.length && visits++ < maxVisits) {
    const [d, u] = pop();
    if (d > (dist.get(u) ?? Infinity)) continue;
    if (u === goal) {
      const out: number[] = [];
      let cur = goal;
      while (cur !== start) {
        const p = prev.get(cur);
        if (!p) return null;
        out.push(p.segId);
        cur = p.node;
      }
      out.reverse();
      return out;
    }
    const edges = adj.get(u);
    if (!edges) continue;
    for (const e of edges) {
      const nd = d + e.cost;
      if (nd < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, nd);
        prev.set(e.to, { node: u, segId: e.segId });
        push(nd, e.to);
      }
    }
  }
  return null;
}

/**
 * Parse a `.tpf2map` JSON byte buffer into Skyline Map's `CityData`.
 */
export function readTpf2(bytes: Uint8Array): CityData {
  let doc: any;
  try {
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    doc = JSON.parse(text);
  } catch {
    throw damaged('invalid JSON');
  }
  if (!doc || typeof doc !== 'object' || doc.format !== 'tpf2map') {
    throw damaged('not a .tpf2map file');
  }
  const version = doc.version;
  if (version !== 1) {
    throw new FormatError('This .tpf2map uses format {version}, which Skyline Map does not read yet.', { version: String(version ?? '?') });
  }

  const halfX = Math.max(500, Math.min(32_000, num(doc.bounds?.halfX, 'bounds.halfX')));
  const halfZ = Math.max(500, Math.min(32_000, num(doc.bounds?.halfY ?? doc.bounds?.halfZ, 'bounds.halfY')));
  const seaLevel = optNum(doc.waterLevel, 0);

  // ---- terrain & water ----
  const ter = doc.terrain;
  if (!ter || typeof ter !== 'object') throw damaged('missing terrain');
  const tw = Math.trunc(num(ter.w, 'terrain.w'));
  const th = Math.trunc(num(ter.h, 'terrain.h'));
  if (tw < 2 || th < 2 || tw > 2048 || th > 2048 || tw * th > 2048 * 2048) {
    throw damaged(`terrain grid size ${tw}x${th} out of range`);
  }
  const scale = optNum(ter.scale, 10) || 10;
  const height = new Float32Array(tw * th);
  const water = new Float32Array(tw * th);
  if (typeof ter.heightB64 === 'string') {
    const raw = fromBase64(ter.heightB64);
    if (raw.length < tw * th * 2) throw damaged('terrain.heightB64 is truncated');
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0; i < tw * th; i++) height[i] = dv.getInt16(i * 2, true) / scale;
  } else if (Array.isArray(ter.heights) && ter.heights.length >= tw * th) {
    for (let i = 0; i < tw * th; i++) height[i] = optNum(ter.heights[i], 0);
  } else {
    throw damaged('terrain needs heightB64 or heights');
  }
  for (let i = 0; i < tw * th; i++) {
    const d = seaLevel - height[i];
    if (d > 0.05) water[i] = d;
  }

  // ---- nodes ----
  const nodes = new Map<number, CNode>();
  const rawNodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  // Track bridge/tunnel status per node so `og` and `ug` match physical elevation
  const nodeKind = new Map<number, { ground: boolean; bridge: boolean; tunnel: boolean }>();
  const rawPos = new Map<number, [number, number, number]>();
  for (const row of rawNodes) {
    if (!Array.isArray(row) || row.length < 4) continue;
    const id = Math.trunc(optNum(row[0], -1));
    if (id < 0) continue;
    const tx = optNum(row[1], 0), ty = optNum(row[2], 0), tz = optNum(row[3], 0);
    rawPos.set(id, [tx, ty, tz]);
    const p = toVec3(tx, ty, tz);
    nodes.set(id, { id, x: p.x, y: p.y, z: p.z, ug: false, srv: '', subsrv: '', dist: 0, og: true, elev: 0 });
  }

  // ---- street & track type catalogs ----
  const legacyV01 = str(doc.producer) === 'skyline-map-tpf2 0.1.0';
  const streetTypes: Record<string, Tpf2StreetType> = (doc.streetTypes && typeof doc.streetTypes === 'object') ? doc.streetTypes : {};
  const trackTypes: Record<string, Tpf2TrackType> = (doc.trackTypes && typeof doc.trackTypes === 'object') ? doc.trackTypes : {};
  const segTypes = new Map<string, CSegType>();
  const streetMeta = new Map<string, ReturnType<typeof makeStreetType>>();
  const trackMeta = new Map<string, ReturnType<typeof makeTrackType>>();

  // ---- edges ----
  const segs: CSeg[] = [];
  const rawEdges = Array.isArray(doc.edges) ? doc.edges : [];
  const onewayDir = new Map<number, 1 | -1>();
  const onewaySrc = new Map<number, OneWaySource>();
  const carSpeed = new Map<number, [number | null, number | null]>();
  const railAdj = new Map<number, { to: number; segId: number; cost: number }[]>();
  const roadAdj = new Map<number, { to: number; segId: number; cost: number }[]>();
  const tramAdj = new Map<number, { to: number; segId: number; cost: number }[]>();
  const addAdj = (m: Map<number, { to: number; segId: number; cost: number }[]>, a: number, b: number, segId: number, cost: number) => {
    let l = m.get(a);
    if (!l) { l = []; m.set(a, l); }
    l.push({ to: b, segId, cost });
  };
  const railNodeIds: number[] = [];
  const roadNodeIds: number[] = [];
  const railNodeSet = new Set<number>();
  const roadNodeSet = new Set<number>();
  let maxSegId = 0;

  for (const row of rawEdges) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const id = Math.trunc(optNum(row[0], -1));
    const n0 = Math.trunc(optNum(row[1], -1));
    const n1 = Math.trunc(optNum(row[2], -1));
    const p0 = rawPos.get(n0), p1 = rawPos.get(n1);
    if (id < 0 || !p0 || !p1) continue;
    if (id > maxSegId) maxSegId = id;

    const isTrack = row[3] === 1;
    const typeKey = String(row[4] ?? '0');
    const bt = Math.trunc(optNum(row[5], 0)); // 0=ground, 1=bridge, 2=tunnel
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const t0x = optNum(row[6], dx), t0y = optNum(row[7], dy), t0z = optNum(row[8], dz);
    const t1x = optNum(row[9], dx), t1y = optNum(row[10], dy), t1z = optNum(row[11], dz);
    const flags = Math.trunc(optNum(row[12], 0));
    const hasTram = (flags & 2) !== 0 || (flags & 4) !== 0;

    for (const nid of [n0, n1]) {
      let k = nodeKind.get(nid);
      if (!k) { k = { ground: false, bridge: false, tunnel: false }; nodeKind.set(nid, k); }
      if (bt === 1) k.bridge = true;
      else if (bt === 2) k.tunnel = true;
      else k.ground = true;
    }

    const pts = sampleHermite(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], t0x, t0y, t0z, t1x, t1y, t1z);
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
    len = Math.max(1, len);

    if (isTrack) {
      const mk = `t:${typeKey}:${bt}`;
      let meta = trackMeta.get(mk);
      if (!meta) {
        meta = makeTrackType(typeKey, trackTypes[typeKey] ?? {}, bt);
        trackMeta.set(mk, meta);
        segTypes.set(meta.segType.name, meta.segType);
      }
      segs.push({ id, sn: n0, en: n1, icls: meta.icls, width: meta.width, name: meta.segType.name, customName: '', pts, path: null });
      addAdj(railAdj, n0, n1, id, len);
      addAdj(railAdj, n1, n0, id, len);
      if (!railNodeSet.has(n0)) { railNodeSet.add(n0); railNodeIds.push(n0); }
      if (!railNodeSet.has(n1)) { railNodeSet.add(n1); railNodeIds.push(n1); }
    } else {
      const mk = `s:${typeKey}:${bt}:${hasTram ? 1 : 0}`;
      let meta = streetMeta.get(mk);
      if (!meta) {
        meta = makeStreetType(typeKey, streetTypes[typeKey] ?? {}, bt, hasTram, legacyV01);
        streetMeta.set(mk, meta);
        segTypes.set(meta.segType.name, meta.segType);
      }
      segs.push({ id, sn: n0, en: n1, icls: meta.icls, width: meta.width, name: meta.segType.name, customName: '', pts, path: null });
      const speedMs = meta.speedKmh / 3.6;
      carSpeed.set(id, [speedMs, meta.oneway ? null : speedMs]);
      if (meta.oneway) {
        onewayDir.set(id, 1);
        onewaySrc.set(id, 'exact');
      }
      const timeCost = len / Math.max(5, speedMs);
      addAdj(roadAdj, n0, n1, id, timeCost);
      if (!meta.oneway) addAdj(roadAdj, n1, n0, id, timeCost);
      if (hasTram) {
        addAdj(tramAdj, n0, n1, id, timeCost);
        if (!meta.oneway) addAdj(tramAdj, n1, n0, id, timeCost);
      }
      if (!roadNodeSet.has(n0)) { roadNodeSet.add(n0); roadNodeIds.push(n0); }
      if (!roadNodeSet.has(n1)) { roadNodeSet.add(n1); roadNodeIds.push(n1); }
    }
  }

  for (const [nid, k] of nodeKind) {
    const nd = nodes.get(nid);
    if (!nd) continue;
    if (k.tunnel && !k.ground && !k.bridge) { nd.ug = true; nd.og = false; nd.elev = -12; }
    else if (k.bridge && !k.ground) { nd.og = false; nd.elev = 10; }
    else { nd.og = true; nd.elev = 0; }
  }

  // ---- towns -> districts ----
  const districts: CArea[] = [];
  const districtStats = new Map<number, DistrictStats>();
  const rawTowns: Tpf2Town[] = Array.isArray(doc.towns) ? doc.towns : [];
  for (let i = 0; i < rawTowns.length; i++) {
    const twItem = rawTowns[i];
    if (!twItem || typeof twItem !== 'object') continue;
    const id = Math.trunc(optNum(twItem.id, i + 1)) || (i + 1);
    const p = toVec3(optNum(twItem.x, 0), optNum(twItem.y, 0), optNum(twItem.z, 0));
    districts.push({ id, name: str(twItem.name) || `Town ${id}`, x: p.x, y: p.y, z: p.z });
    if (typeof twItem.pop === 'number' && Number.isFinite(twItem.pop)) {
      districtStats.set(id, { population: Math.round(twItem.pop) });
    }
  }

  // Assign nearest town to nodes within 600 m so districts have smooth coverage
  if (districts.length > 0) {
    for (const nd of nodes.values()) {
      let bestId = 0, bestD = 600;
      for (const d of districts) {
        const dist = Math.hypot(nd.x - d.x, nd.z - d.z);
        if (dist < bestD) { bestD = dist; bestId = d.id; }
      }
      nd.dist = bestId;
    }
  }

  // ---- buildings (town buildings, industries, depots, stations, and oriented ground lots) ----
  const buildings: CBuilding[] = [];
  const rawBuildings: Tpf2Building[] = Array.isArray(doc.buildings) ? doc.buildings : [];
  const hasExplicitLots = rawBuildings.some((b) => b && b.lot === true);
  const exportedStationNames = new Set<string>();
  let maxBldId = 0;
  for (let i = 0; i < rawBuildings.length; i++) {
    const b = rawBuildings[i];
    if (!b || typeof b !== 'object') continue;
    const id = Math.trunc(optNum(b.id, i + 1));
    if (id > maxBldId) maxBldId = id;
    const kind = str(b.kind) || 'commercial';
    const [srv, subsrv, icls] = buildingService(kind, b.carrier);
    const nm = str(b.name);
    if (kind === 'station' && nm) exportedStationNames.add(nm);
    const isLot = b.lot === true;
    buildings.push({
      id,
      name: nm || icls,
      myname: !isLot && (kind === 'industry' || kind === 'station' || kind === 'depot') ? nm : '',
      srv,
      subsrv,
      icls,
      parent: 0,
      sub: 0,
      pts: buildingFootprint(b),
      ...(isLot ? { height: 0 } : typeof b.h === 'number' && b.h > 0 && b.h < 500 ? { height: b.h } : {}),
    });
    // Backwards compat for v0.1/v0.2 exports without explicit lots: add a parcel lot under town buildings
    if (!hasExplicitLots && !isLot && (kind === 'residential' || kind === 'commercial' || kind === 'industrial')) {
      const lotId = ++maxBldId + 20_000_000;
      const w = Math.max(8, optNum(b.w, 12) * 1.45), d = Math.max(8, optNum(b.d, 10) * 1.45);
      buildings.push({
        id: lotId, name: icls, myname: '', srv, subsrv, icls, parent: 0, sub: 0,
        pts: buildingFootprint({ ...b, w, d, pts: undefined }),
        height: 0,
      });
    }
  }

  // ---- stations & stop nodes ----
  const rawStations: Tpf2Station[] = Array.isArray(doc.stations) ? doc.stations : [];
  const stationByKey = new Map<number, Tpf2Station>();
  const stopInfo = new Map<number, StopInfo>();
  let nextNodeId = 1_000_000;
  for (const id of nodes.keys()) if (id >= nextNodeId) nextNodeId = id + 1;

  // Map station groupId/id -> dedicated transit stop node id + snapped network node
  const stopNodeOf = new Map<number, { stopNode: number; netNode: number | null; station: Tpf2Station }>();
  const nearestNetNode = (x: number, z: number, pool: number[], maxDist: number): number | null => {
    let best: number | null = null, bd = maxDist;
    for (const nid of pool) {
      const nd = nodes.get(nid)!;
      const d = Math.hypot(nd.x - x, nd.z - z);
      if (d < bd) { bd = d; best = nid; }
    }
    return best;
  };

  for (const st of rawStations) {
    if (!st || typeof st !== 'object') continue;
    const key = Math.trunc(optNum(st.groupId, st.id));
    if (!stationByKey.has(key)) stationByKey.set(key, st);
    if (!stationByKey.has(st.id)) stationByKey.set(st.id, st);

    // Add a station building footprint for passenger/cargo rail, water, and air stations if none was exported
    const carrier = (st.carrier || 'ROAD').toUpperCase();
    const p = toVec3(optNum(st.x, 0), optNum(st.y, 0), optNum(st.z, 0));
    const hasExportedStation = !!st.name && exportedStationNames.has(st.name);
    if (!hasExportedStation && carrier !== 'ROAD' && !st.cargo) {
      const [srv, subsrv, icls] = buildingService('station', carrier);
      const sz = carrier === 'AIR' ? 60 : carrier === 'RAIL' ? 32 : 24;
      const bid = ++maxBldId;
      buildings.push({
        id: bid,
        name: str(st.name) || icls,
        myname: str(st.name),
        srv,
        subsrv,
        icls,
        parent: 0,
        sub: 0,
        pts: buildingFootprint({ id: bid, x: st.x, y: st.y, z: st.z, w: sz, d: sz * 0.6 }),
        height: 10,
      });
    } else if (st.cargo && st.name) {
      const bid = ++maxBldId;
      buildings.push({
        id: bid,
        name: `${carrier} Cargo Station`,
        myname: str(st.name),
        srv: 'Industrial',
        subsrv: 'IndustrialGeneric',
        icls: 'Cargo Station',
        parent: 0,
        sub: 0,
        pts: buildingFootprint({ id: bid, x: st.x, y: st.y, z: st.z, w: 24, d: 16 }),
        height: 8,
      });
    }

    if (!stopNodeOf.has(key)) {
      const stopId = nextNodeId++;
      let netNode: number | null = null;
      if (Array.isArray(st.nodeIds)) {
        for (const cand of st.nodeIds) if (nodes.has(cand)) { netNode = cand; break; }
      }
      if (netNode === null) {
        if (carrier === 'RAIL') netNode = nearestNetNode(p.x, p.z, railNodeIds, 250);
        else if (carrier === 'ROAD' || carrier === 'TRAM') netNode = nearestNetNode(p.x, p.z, roadNodeIds, 120);
      }
      const subsrv = carrier === 'RAIL' ? 'PublicTransportTrain'
        : carrier === 'TRAM' ? 'PublicTransportTram'
          : carrier === 'WATER' ? 'PublicTransportShip'
            : carrier === 'AIR' ? 'PublicTransportPlane'
              : 'PublicTransportBus';
      let dist = 0, bestD = 800;
      for (const d of districts) {
        const dd = Math.hypot(p.x - d.x, p.z - d.z);
        if (dd < bestD) { bestD = dd; dist = d.id; }
      }
      nodes.set(stopId, { id: stopId, x: p.x, y: p.y, z: p.z, ug: false, srv: 'PublicTransport', subsrv, dist, og: true, elev: 0 });
      stopInfo.set(stopId, { name: str(st.name) || undefined, stationId: key });
      stopNodeOf.set(key, { stopNode: stopId, netNode, station: st });
    }
  }

  // ---- transit lines (passenger lines go into `transports`; cargo lines stay out of passenger routing) ----
  const transports: CTransport[] = [];
  const inferredLegs = new Set<number>();
  const legAdded = new Set<string>();
  const rawLines: Tpf2Line[] = Array.isArray(doc.lines) ? doc.lines : [];
  let nextSegId = Math.max(maxSegId + 1, 1_000_000);

  for (const ln of rawLines) {
    if (!ln || typeof ln !== 'object') continue;
    if (ln.cargo) continue; // Keep freight lines out of passenger directions & metro schematic
    const rawStops = Array.isArray(ln.stops) ? ln.stops : [];
    const carrier = (ln.carrier || 'ROAD').toUpperCase();
    const resolved: { stopNode: number; netNode: number | null }[] = [];
    for (const sKey of rawStops) {
      const k = Math.trunc(optNum(sKey, -1));
      const entry = stopNodeOf.get(k);
      if (entry) resolved.push(entry);
    }
    if (resolved.length < 2) continue;

    const lineType = lineTypeOf(carrier);
    const col = Array.isArray(ln.color) && ln.color.length >= 3
      ? [Math.round(optNum(ln.color[0], 40)), Math.round(optNum(ln.color[1], 110)), Math.round(optNum(ln.color[2], 210))] as [number, number, number]
      : [40, 110, 210] as [number, number, number];
    const lineId = Math.trunc(optNum(ln.id, transports.length + 1));
    transports.push({
      id: lineId,
      name: str(ln.name) || `${lineType} ${lineId}`,
      type: lineType,
      color: col,
      stops: resolved.map((r) => r.stopNode),
    });

    // Reconstruct or attach stop-to-stop leg paths
    const adj = carrier === 'RAIL' ? railAdj : carrier === 'TRAM' && tramAdj.size > 0 ? tramAdj : roadAdj;
    for (let i = 0; i < resolved.length; i++) {
      const a = resolved[i], b = resolved[(i + 1) % resolved.length];
      const legKey = `${a.stopNode},${b.stopNode}`;
      if (legAdded.has(legKey)) continue;
      legAdded.add(legKey);

      const exportedLeg = Array.isArray(ln.legEdges) && Array.isArray(ln.legEdges[i]) && ln.legEdges[i].length > 0 ? ln.legEdges[i] : null;
      let path: number[] | null = exportedLeg;
      let inferred = false;
      if (!path && (carrier === 'RAIL' || carrier === 'ROAD' || carrier === 'TRAM')) {
        if (a.netNode !== null && b.netNode !== null) {
          path = shortestEdgePath(a.netNode, b.netNode, adj);
          if (!path && carrier === 'TRAM') path = shortestEdgePath(a.netNode, b.netNode, roadAdj);
          if (path && path.length > 0) inferred = true;
        }
      } else if (!path && (carrier === 'WATER' || carrier === 'AIR')) {
        // Synthetic direct waterway / flight leg so ferries draw cleanly
        const na = nodes.get(a.stopNode)!, nb = nodes.get(b.stopNode)!;
        const synthId = nextSegId++;
        const icls = carrier === 'WATER' ? 'Ferry Path' : 'Airplane Path';
        segs.push({ id: synthId, sn: a.stopNode, en: b.stopNode, icls, width: 8, name: icls, customName: '', pts: [{ x: na.x, y: na.y, z: na.z }, { x: nb.x, y: nb.y, z: nb.z }], path: null });
        path = [synthId];
        inferred = true;
      }

      if (path && path.length > 0) {
        const legId = nextSegId++;
        const na = nodes.get(a.stopNode)!, nb = nodes.get(b.stopNode)!;
        segs.push({
          id: legId,
          sn: a.stopNode,
          en: b.stopNode,
          icls: `${lineType} Line`,
          width: 0,
          name: `${lineType} Line`,
          customName: '',
          pts: [{ x: na.x, y: na.y, z: na.z }, { x: nb.x, y: nb.y, z: nb.z }],
          path,
        });
        if (inferred) inferredLegs.add(legId);
      }
    }
  }

  const oneway: OneWayResult = {
    dir: onewayDir,
    source: onewaySrc,
    truth: new Map(onewayDir),
    stats: {
      oneway: onewayDir.size,
      groups: 0,
      conflicts: 0,
      bySource: { transit: 0, keepright: 0, prior: 0, exact: onewayDir.size },
    },
  };

  const extras: CityExtras = {
    source: 'tpf2',
    caps: { lanes: true, buildingParts: false },
    producer: str(doc.producer) || 'Transport Fever 2',
    districtStats,
    stopInfo,
    oneway,
    carSpeed,
    ...(inferredLegs.size > 0 ? { inferredLegs } : {}),
  };

  // ---- optional forest density grid ----
  let forest: Uint8Array = new Uint8Array(0);
  let forestSize = 0;
  if (doc.forest && typeof doc.forest === 'object' && typeof doc.forest.dataB64 === 'string') {
    const fs = Math.trunc(optNum(doc.forest.size, 0));
    if (fs >= 16 && fs <= 1024) {
      const raw = fromBase64(doc.forest.dataB64);
      if (raw.length >= fs * fs) {
        forest = raw.subarray(0, fs * fs);
        forestSize = fs;
      }
    }
  }

  return {
    name: str(doc.name) || 'Transport Fever 2 Map',
    generated: str(doc.generated),
    seaLevel,
    nodes,
    segs,
    buildings,
    segTypes,
    districts,
    parks: [],
    transports,
    height,
    water,
    terrainSize: Math.max(tw, th),
    terrainW: tw,
    terrainH: th,
    halfX,
    halfZ,
    forest,
    forestSize,
    extras,
  };
}
