// Fast regex-based reader for CSLMapView export XML (.cslmap).
// The files are large (10-25 MB) but very regular, so scanning the raw string
// is several times faster than DOMParser and needs far less memory.

import { FormatError } from './vellummap';

export interface Vec3 { x: number; y: number; z: number }

export interface CNode {
  id: number; x: number; y: number; z: number; ug: boolean; srv: string; subsrv: string; /** district id, 0 = none */ dist: number;
  /** game's OnGround flag (`og`); null when the export doesn't carry it */ og: boolean | null;
  /** game's node elevation step (`elev`, 0 = at grade); 0 when absent */ elev: number;
}

export interface CSeg {
  id: number; sn: number; en: number; icls: string; width: number;
  name: string; customName: string; pts: Vec3[]; path: number[] | null;
}

export interface CBuilding { id: number; name: string; /** name the player gave in game */ myname: string; srv: string; subsrv: string; icls: string;
  /** `prntb`: previous building in the asset's sub-building chain (0 = none); see buildingGroups */ parent: number;
  /** `subb`: next building in that chain (0 = none) */ sub: number; pts: Vec3[];
  /** the model's height in metres, where the file has it (Cities: Skylines II); others are estimated from the kind of building */ height?: number;
  /** what it looks like from above, where the file has it (Cities: Skylines II); others are looked up by their name (shapes.ts) */ shape?: import('./shapes').Shape }

export interface CLane { type: string; vType: string; dir: string; pos: number; width: number; speed: number }
export interface CSegType { name: string; highway: boolean; lanes: CLane[] }

export interface CArea { id: number; name: string; x: number; y: number; z: number; type?: string }

export interface CTransport { id: number; name: string; type: string; color: [number, number, number]; stops: number[] }

export interface CityData {
  name: string;
  generated: string;
  seaLevel: number;
  nodes: Map<number, CNode>;
  segs: CSeg[];
  buildings: CBuilding[];
  segTypes: Map<string, CSegType>;
  districts: CArea[];
  parks: CArea[];
  transports: CTransport[];
  /** terrain height in metres, row-major, row = +z */
  height: Float32Array;
  /** water depth in metres */
  water: Float32Array;
  terrainSize: number;
  /** metres from the middle to the edge, where a mod made the map larger than the game's 8640 */
  half?: number;
  /** forest density 0-255, row-major, row = +z */
  forest: Uint8Array;
  forestSize: number;
  /** set by readers of other formats (see vellummap.ts); absent for .cslmap, which has everything */
  extras?: CityExtras;
}

/** `slow` for the whole day; `t0`…`t3` around 0:00, 6:00, 12:00 and 18:00. `f`… is the way the road was drawn, `b`… the
 *  other. -1 where no car drove or the map was kept before these were read. `head`: COMPASS' index of the way it was drawn */
export type RoadNow = { id: number; slow: number; busy: number; head: number } & Record<'f' | 'b' | `${'t' | 'f' | 'b'}${0 | 1 | 2 | 3}`, number>;
/** a Cities: Skylines II save: the city at the moment it was saved. Kept and shared with the map, since the save itself isn't */
export interface CityNow {
  /** in-game year */
  year: number;
  /** roads that had cars on them: how much slower than without anyone in the way these drove (0-100 %), and the share of
   *  roads with less traffic (0-100 %) */
  roads: RoadNow[];
  /** cars drive on the left */
  left: boolean;
  /** people aboard, how many fit, vehicles, people waiting, and the seconds the game aims for between two vehicles */
  lines: { id: number; riders: number; room: number; vehicles: number; waiting: number; every: number }[];
  /** people waiting, per stop and line */
  waiting: { stop: number; line: number; n: number }[];
  /** line vehicles: the stop each heads for, where it is, people aboard */
  vehicles: { line: number; stop: number; x: number; z: number; riders: number }[];
  /** zoned land in rectangles: middle, direction (radians), size in cells of 8 m, and ZONES' index */
  zones: { x: number; z: number; turn: number; w: number; d: number; kind: number }[];
  /** buildings people live, work or study in: residents, of which children and teens, seniors, and those with a job or a
   *  school anywhere; their mean happiness (0-100, -1 where nobody lives); people working there, how many could; students */
  people: { id: number; residents: number; young: number; senior: number; away: number; happy: number; workers: number; jobs: number; students: number }[];
  /** residents by home and by the workplace or school (`school` 1) they go to, both on the map */
  trips: { home: number; to: number; school: number; n: number }[];
  /** the city month by month, oldest first; empty when the save's record can't be read. `month`: year × 12 + month (0-11);
   *  happiness and highly educated residents in %, -1 where unknown; passengers of public transport that
   *  month, -1 while it isn't over */
  past: { month: number; population: number; money: number; happy: number; educated: number; passengers: number }[];
  /** 0-255 per square of DIRT over the playable map, row by row from the south-west; missing when it can't be read */
  pollution?: Record<Dirt, Uint8Array>;
}
export type Dirt = 'ground' | 'air' | 'noise';
/** the squares a side of the second game's pollution grids, and how wide they are (m) */
export const DIRT = { side: 256, cell: 56 };
/** zoned land by use, low to high density */
export const ZONES = ['Low-density housing', 'Medium-density housing', 'High-density housing', 'Low-density shops', 'High-density shops', 'Industry', 'Offices'] as const;

/** what the ground around buildings is covered with */
export const GROUNDS = ['grass', 'paving', 'soil'] as const;
/** a piece of ground: which of GROUNDS, and its corners */
export interface CGround { kind: number; ring: [x: number, z: number][] }

/** what stands in gardens and along streets, in whole decimetres: x, z of each tree and bush; x, z of both ends of each straight piece of fence and hedge */
export interface CGarden { trees: Int32Array; bushes: Int32Array; fences: Int32Array; hedges: Int32Array }
/** the numbers one of each takes */
export const GARDEN = { trees: 2, bushes: 2, fences: 4, hedges: 4 } as const;

export interface Unnamed { districts: number[]; parks: number[]; lines: { id: number; kind: string; n: number }[] }
export interface CityExtras {
  source: 'vellummap' | 'cmm' | 'cs2' | 'save';
  /** what the file carries: lanes (routing, one-way streets, speeds) and sub-building chains */
  caps: { lanes: boolean; buildingParts: boolean; /** routing copy only: lanes estimated from road class and width (lane-infer.ts) */ lanesEstimated?: boolean };
  /** routing copy only: segments whose lanes are their real prefab's, named by a matched save (the rest are estimated) */
  exactLanes?: Set<number>;
  producer: string;
  /** cars drive on the left, where the file says */
  left?: boolean;
  /** a Cities: Skylines II save's city data, when it could be read */
  now?: CityNow;
  /** a Cities: Skylines II save's ground around buildings; what lies on top comes later */
  ground?: CGround[];
  /** a Cities: Skylines II save's trees, fences and hedges in the built-up area */
  garden?: CGarden;
  /** the order it was built in, where the map comes from a save */
  built?: import('./built').Built;
  /** 900² cells x (4 area ids + 4 alphas), the game's own district grid */
  districtGrid?: Uint8Array;
  districtStats: Map<number, import('./vellummap').DistrictStats>;
  /** per stop node: the name the file gives it (derived from a street or landmark, or set by a mod) and its station building */
  stopInfo: Map<number, import('./vellummap').StopInfo>;
  /** .cmm: exact one-way directions from the file (the game's lanes with its per-segment Invert flag applied) */
  oneway?: import('./oneway').OneWayResult;
  /** .cmm: the effective car speed limit per direction (start→end, end→start), m/s; null where cars may not drive */
  carSpeed?: Map<number, [number | null, number | null]>;
  /** .cmm: transit legs whose path was rebuilt from the network (the file has none for them): an estimate */
  inferredLegs?: Set<number>;
  /** .cmm: road and path segments whose lanes come from the file's facts alone (prefab unknown to the lane catalogue) */
  factsOnly?: Set<number>;
  /** 'save': roads and buildings of a type the names table doesn't have, whose class or service is an estimate */
  guessed?: { roads: number; buildings: number };
  /** 'save': areas and lines that still have the name the game made up, which no save holds: called by their number (`inWords` in savemap.ts) */
  unnamed?: Unnamed;
  /** 'cs2': the parts of the save left out as their layout is another than the one known here */
  unread?: string[];
  /** .cmm: what the reader found, for the check tool and the docs */
  cmm?: import('./cmm').CmmInfo;
}

/** squares along a side of the ground, water and forest: no game map has more */
export const MAX_SIDE = 2048;
/** the farthest edge of a map made larger by a mod (`CityData.half`): 262 km from side to side */
export const MAX_HALF = 131_072;
const ATTR = /([\w:]+)(?:="([^"]*)")?/g; // the value left open: a long word without one is passed over once, not once a letter

function attrs(s: string): Record<string, string> {
  const o: Record<string, string> = {};
  ATTR.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ATTR.exec(s))) if (m[2] !== undefined) o[m[1]] = m[2];
  return o;
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : all;
    }
    return ENT[e] ?? all;
  });
}

function section(xml: string, tag: string): string {
  const a = xml.indexOf(`<${tag}>`);
  if (a < 0) return '';
  const b = xml.indexOf(`</${tag}>`, a);
  return xml.slice(a + tag.length + 2, b < 0 ? undefined : b);
}

/** up to the last `</tag>`: looking for an end that never comes, from every start, takes minutes in a broken file */
const closed = (s: string, tag: string) => { const z = s.lastIndexOf(`</${tag}>`); return z < 0 ? '' : s.slice(0, z + tag.length + 3); };

function tagText(xml: string, tag: string): string {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  return m ? unescapeXml(m[1]) : '';
}

const P_RE = /<P x="([^"]+)" y="([^"]+)" z="([^"]+)"/g;
function points(s: string): Vec3[] {
  const out: Vec3[] = [];
  P_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = P_RE.exec(s))) out.push({ x: +m[1], y: +m[2], z: +m[3] });
  if (out.length === 0) {
    // attribute order differs in some exporter versions
    const re = /<P ([^<>]*)\/>/g;
    while ((m = re.exec(s))) { const a = attrs(m[1]); out.push({ x: +a.x, y: +a.y, z: +a.z }); }
  }
  return out;
}

/** A depth in metres, as the exporters write it. Where ground was raised beside water, as at a dam, it is below zero, and 16 bits make that 1,010 m and more. */
export const waterDepth = (m: number): number => m < 512 ? m : 0;

/** a file that was cut off while it was written or copied looks like a city with parts missing */
export function whole(xml: string) { if (xml.lastIndexOf('</CSLExportXML>') < 0) throw new FormatError('This .cslmap is incomplete. Copy or export it again.'); }

export function parseCity(xml: string, progress: (msg: string) => void = () => {}): CityData {
  if (xml.charCodeAt(0) === 0xfeff) xml = xml.slice(1);
  if (xml.indexOf('<CSLExportXML') < 0) throw new FormatError('This file isn\'t a map of a city. Open a map export or a save from the game.');
  whole(xml);

  const name = tagText(xml, 'City') || 'Untitled city';
  const generated = tagText(xml, 'Generated');
  const seaLevel = +tagText(xml, 'SeaLevel') || 0;

  progress('Reading nodes');
  const nodes = new Map<number, CNode>();
  {
    const re = /<Node ([^<>]*)>\s*<Pos ([^<>]*)\/>/g;
    const s = section(xml, 'Nodes');
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const a = attrs(m[1]); const p = attrs(m[2]);
      const id = +a.id;
      nodes.set(id, { id, x: +p.x, y: +p.y, z: +p.z, ug: a.ug === 'true', srv: a.srv ?? '', subsrv: a.subsrv ?? '', dist: +(a.dist ?? 0) || 0, og: a.og === undefined ? null : a.og === 'true', elev: +(a.elev ?? 0) || 0 });
    }
  }

  progress('Reading segments');
  const segs: CSeg[] = [];
  {
    const re = /<Seg ([^<>]*)>([\s\S]*?)<\/Seg>/g;
    const s = closed(section(xml, 'Segments'), 'Seg');
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const a = attrs(m[1]); const body = m[2];
      let path: number[] | null = null;
      const pi = body.indexOf('<Path');
      if (pi >= 0) {
        path = [];
        const sg = /<Sg>(\d+)<\/Sg>/g; sg.lastIndex = pi;
        let q: RegExpExecArray | null;
        while ((q = sg.exec(body))) path.push(+q[1]);
      }
      segs.push({
        id: +a.id, sn: +a.sn, en: +a.en, icls: a.icls ?? '', width: +a.width || 8,
        name: tagText(body, 'Name'), customName: tagText(body, 'CustomName'),
        pts: points(pi >= 0 ? body.slice(0, pi) : body), path,
      });
    }
  }

  progress('Reading buildings');
  const buildings: CBuilding[] = [];
  {
    const re = /<Buil ([^<>]*)>([\s\S]*?)<\/Buil>/g;
    const s = closed(section(xml, 'Buildings'), 'Buil');
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const a = attrs(m[1]);
      buildings.push({ id: +a.id, name: unescapeXml(a.name ?? ''), myname: unescapeXml(a.myname ?? '').trim(), srv: a.srv ?? '', subsrv: a.subsrv ?? '', icls: a.icls ?? '', parent: +(a.prntb ?? 0), sub: +(a.subb ?? 0), pts: points(m[2]) });
    }
  }

  const segTypes = new Map<string, CSegType>();
  {
    // a type without lanes can be `<ST … />`; after the last `</ST>` only those are left
    const all = section(xml, 'SegmentTypes'), s = closed(all, 'ST');
    for (const m of [...s.matchAll(/<ST ([^<>]*?)(?:\/>|>([\s\S]*?)<\/ST>)/g), ...all.slice(s.length).matchAll(/<ST ([^<>]*?)\/>/g)]) {
      const a = attrs(m[1]);
      const lanes: CLane[] = [];
      if (m[2]) {
        const lr = /<Lane ([^<>]*)\/>/g; let q: RegExpExecArray | null;
        while ((q = lr.exec(m[2]))) {
          const l = attrs(q[1]);
          lanes.push({ type: l.type ?? '', vType: l.vType ?? '', dir: l.dir ?? '', pos: +l.pos || 0, width: +l.width || 0, speed: +l.speed || 0 });
        }
      }
      const nm = unescapeXml(a.name ?? '');
      segTypes.set(nm, { name: nm, highway: a.highway === 'true', lanes });
    }
  }

  const areas = (tag: string, el: string): CArea[] => {
    const out: CArea[] = [];
    const re = new RegExp(`<${el} ([^<>]*)>([\\s\\S]*?)</${el}>`, 'g');
    const s = closed(section(xml, tag), el);
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const a = attrs(m[1]); const p = points(m[2])[0];
      if (!p) continue;
      const t = /<type>([^<]*)<\/type>/.exec(m[2]);
      out.push({ id: +a.id, name: unescapeXml(a.name ?? ''), x: p.x, y: p.y, z: p.z, type: t?.[1] });
    }
    return out;
  };
  const districts = areas('Districts', 'Dist');
  const parks = areas('Parks', 'Park');

  const transports: CTransport[] = [];
  {
    const re = /<Trans ([^<>]*)>([\s\S]*?)<\/Trans>/g;
    const s = closed(section(xml, 'Transports'), 'Trans');
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const a = attrs(m[1]);
      const c = /<color ([^<>]*)\/>/.exec(m[2]);
      const ca = c ? attrs(c[1]) : { r: '128', g: '128', b: '128' };
      const stops: number[] = [];
      const sr = /<Stop node="(\d+)"/g; let q: RegExpExecArray | null;
      while ((q = sr.exec(m[2]))) stops.push(+q[1]);
      transports.push({ id: +a.id, name: unescapeXml(a.name ?? ''), type: a.type ?? '', color: [+ca.r, +ca.g, +ca.b], stops });
    }
  }

  progress('Reading terrain');
  const ter = closed(section(xml, 'Terrains'), 'Ter');
  const terText = /<Ter>([\s\S]*?)<\/Ter>/.exec(ter)?.[1] ?? '';
  let count = 0;
  for (let i = 0; i < terText.length; i++) if (terText.charCodeAt(i) === 44) count++;
  count++;
  const terrainSize = Math.round(Math.sqrt(count));
  const height = new Float32Array(terrainSize * terrainSize);
  const water = new Float32Array(terrainSize * terrainSize);
  {
    // hand-rolled number scan: ~1.2M "h:w" pairs
    let idx = 0, cur = 0, first = 0, sawColon = false;
    const n = terText.length;
    for (let i = 0; i <= n; i++) {
      const c = i < n ? terText.charCodeAt(i) : 44;
      if (c >= 48 && c <= 57) cur = cur * 10 + (c - 48);
      else if (c === 58) { first = cur; cur = 0; sawColon = true; }
      else if (c === 44) {
        if (idx < height.length) {
          if (sawColon) { height[idx] = first / 64; water[idx] = waterDepth(cur / 64); }
          else { height[idx] = cur / 64; }
        }
        idx++; cur = 0; sawColon = false;
      }
    }
  }

  const rows = section(xml, 'Forests').match(/<Forest>([^<]*)<\/Forest>/g) ?? [];
  if (rows.length > MAX_SIDE) throw new FormatError('This .cslmap is incomplete. Copy or export it again.');
  const forestSize = rows.length || 512;
  const forest = new Uint8Array(forestSize * forestSize);
  rows.forEach((row, y) => {
    const vals = row.slice(8, -9).split(',');
    for (let x = 0; x < forestSize && x < vals.length; x++) forest[y * forestSize + x] = +vals[x] | 0;
  });

  return { name, generated, seaLevel, nodes, segs, buildings, segTypes, districts, parks, transports, height, water, terrainSize, forest, forestSize };
}
