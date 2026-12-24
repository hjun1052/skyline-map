// Where a road's models go: the game stores one straight mesh per road piece and bends it along two edge curves, or, at a
// junction, blends it between four. This works those curves out from the save's nodes and directions the way the game does
// (NetSegment.CalculateCorner / CalculateControlMatrix, NetNode.RefreshEndData / RefreshBendData / RefreshJunctionData),
// and bends mesh data along them. Game coordinates throughout: left-handed, y up, metres.
import type { SaveNet } from '../sim/net';
import type { FlagTest, MeshData, Model, Net } from './assets';

export type V3 = [number, number, number];
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const dotXZ = (a: V3, b: V3) => a[0] * b[0] + a[2] * b[2];
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const flat = (v: V3): V3 => { const l = Math.hypot(v[0], v[2]) || 1; return [v[0] / l, 0, v[2] / l]; };
const neg = (v: V3): V3 => [-v[0], -v[1], -v[2]];
/** to the left of a direction, on the ground (Vector3.Cross(dir, up).normalized) */
const side = (d: V3): V3 => { const l = Math.hypot(d[0], d[2]) || 1; return [-d[2] / l, 0, d[0] / l]; };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export type Curve = [V3, V3, V3, V3];
export const at = ([a, b, c, d]: Curve, t: number): V3 => { const u = 1 - t, w = [u * u * u, 3 * t * u * u, 3 * t * t * u, t * t * t]; return [0, 1, 2].map((k) => a[k] * w[0] + b[k] * w[1] + c[k] * w[2] + d[k] * w[3]) as V3; };
export const tangent = ([a, b, c, d]: Curve, t: number): V3 => { const u = 1 - t, w = [3 * u * u, 6 * u * t, 3 * t * t]; return [0, 1, 2].map((k) => (b[k] - a[k]) * w[0] + (c[k] - b[k]) * w[1] + (d[k] - c[k]) * w[2]) as V3; };

/** the curve between two points that leave along given directions (NetSegment.CalculateMiddlePoints) */
export function curve(sp: V3, sd: V3, ep: V3, ed: V3, smoothStart: boolean, smoothEnd: boolean, sr = 0.3, er = 0.3): Curve {
  const len = Math.hypot(ep[0] - sp[0], ep[2] - sp[2]), dir: V3 = len > 0 ? [(ep[0] - sp[0]) / len, 0, (ep[2] - sp[2]) / len] : [0, 0, 0];
  const dot = dotXZ(sd, ed);
  if (dot < -0.999 && dotXZ(sd, dir) > 0.999) return [sp, add(sp, sd, len * (smoothStart ? 0.3 : 0.15)), add(ep, ed, len * (smoothEnd ? 0.3 : 0.15)), ep];
  const den = sd[0] * ed[2] - sd[2] * ed[0];
  if (dot >= -0.999 && den !== 0) {
    const x = sp[0] - ep[0], z = sp[2] - ep[2];
    const u = clamp((z * ed[0] - x * ed[2]) / den, len * 0.1, len), v = clamp((sd[0] * z - sd[2] * x) / den, len * 0.1, len);
    return [sp, add(sp, sd, Math.min(u, (u + v) * sr)), add(ep, ed, Math.min(v, (u + v) * er)), ep];
  }
  return [sp, add(sp, sd, len * sr), add(ep, ed, len * er), ep];
}

const STEPS = 16;
type Line = Float64Array; // x, z pairs
const sample = (c: Curve): Line => { const o = new Float64Array(2 * STEPS + 2); for (let i = 0; i <= STEPS; i++) { const p = at(c, i / STEPS); o[2 * i] = p[0]; o[2 * i + 1] = p[2]; } return o; };
/** where line a first crosses line b, as a share of a's length in steps; -1 = nowhere */
function crossing(a: Line, b: Line): number {
  const n = a.length / 2 - 1, m = b.length / 2 - 1;
  for (let i = 0; i < n; i++) {
    const ax = a[2 * i], az = a[2 * i + 1], rx = a[2 * i + 2] - ax, rz = a[2 * i + 3] - az;
    for (let j = 0; j < m; j++) {
      const bx = b[2 * j], bz = b[2 * j + 1], sx = b[2 * j + 2] - bx, sz = b[2 * j + 3] - bz, den = rx * sz - rz * sx;
      if (!den) continue;
      const t = ((bx - ax) * sz - (bz - az) * sx) / den, u = ((bx - ax) * rz - (bz - az) * rx) / den;
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return (i + t) / n;
    }
  }
  return -1;
}
/** the point `d` metres further along a curve (Bezier2.Travel) */
function travel(l: Line, t: number, d: number): number {
  const n = l.length / 2 - 1;
  let p = t * n;
  while (p < n && d > 0) {
    const i = Math.min(n - 1, Math.floor(p)), len = Math.hypot(l[2 * i + 2] - l[2 * i], l[2 * i + 3] - l[2 * i + 1]) || 1e-6, left = (i + 1 - p) * len;
    if (d < left) return (p + d / len) / n;
    d -= left; p = i + 1;
  }
  return Math.min(1, p / n);
}

export interface Corner { p: V3; d: V3; smooth: boolean }
/** a mesh to bend: across from curve l to r (a road piece), or blended with lb and rb as well (a junction's quarter) */
export interface Piece { model: Model; lod: Model | null; l: Edge; r: Edge; lb?: Edge; rb?: Edge; scale: number[]; centre?: number[]; sides?: number[]; color: number[] }
/** four control points, then the texture's V at each */
export interface Edge { c: Curve; v: [number, number, number, number] }

/** a curve with its texture coordinate, stretched so the pattern repeats whole times (CalculateControlMatrix); `o`: the opposite edge */
function edge(c: Curve, scale: number, o?: Curve, shift = 0): Edge {
  let v: Edge['v'];
  if (o) {
    const skew = (p: V3, q: V3, m: V3) => { const d = add(m, p, -1); return ((p[0] - q[0]) * d[0] + (p[1] - q[1]) * d[1] + (p[2] - q[2]) * d[2]) / Math.max(0.001, Math.hypot(...d)) * scale * 0.5; };
    const s = skew(c[0], o[0], c[1]), e = skew(c[3], o[3], c[2]);
    const len = [0, 1, 2].map((i) => dist(add(c[i], o[i]), add(c[i + 1], o[i + 1])) * scale * 0.5), sum = len[0] + len[1] + len[2];
    const k = (sum - s - e) * Math.round(sum * 4) / Math.max(0.01, sum * sum * 4);
    v = [s, s + len[0] * k, s + (len[0] + len[1]) * k, s + sum * k];
  } else {
    const len = [0, 1, 2].map((i) => dist(c[i], c[i + 1]) * scale);
    let sum = len[0] + len[1] + len[2], k = sum ? (dist(c[0], c[3]) * scale * 0.667 + sum * 0.333) / sum : 1;
    sum *= k; k *= sum * Math.round(sum * 4) / Math.max(0.01, sum * sum * 4);
    v = [0, len[0] * k, (len[0] + len[1]) * k, (len[0] + len[1] + len[2]) * k];
  }
  return { c, v: v.map((x) => x + shift) as Edge['v'] };
}

// NetNode.Flags
const END = 0x10, MIDDLE = 0x20, BEND = 0x40, JUNCTION = 0x80, OUTSIDE = 0x400, ASYM = 0x60000000;
/** the high half of NetNode.FlagsLong */
const ON_START = 8, ON_END = 0x10;
// NetSegment.Flags
export const INVERT = 0x10, UNTOUCHABLE = 0x20;
const ALL_GROUPS = 0xfff0fff, ONEWAY = 0x3000, ONEWAY_START = 0x1000, ONEWAY_END = 0x2000, DIRECTIONAL = 0x4000;
const V_SCALE = 0.05;

export const passes = ([req, forb, req2, forb2]: FlagTest, lo: number, hi: number) => (((req | forb) & lo) >>> 0) === (req >>> 0) && (((req2 | forb2) & hi) >>> 0) === (req2 >>> 0);

export class Roads {
  /** segment ids at each node, lowest first */
  readonly at = new Map<number, number[]>();
  private readonly corners = new Map<number, Corner>();
  /** `info`: a segment's road type, or null when it isn't known; `angle`: a building's rotation */
  constructor(readonly net: SaveNet, readonly info: (seg: number) => Net | null, private readonly angle: (building: number) => number) {
    for (let s = 1; s < net.segCount; s++) if (net.segFlags[s] & 1 && !(net.segFlags[s] & 2)) for (const n of new Set([net.segStart[s], net.segEnd[s]])) { const l = this.at.get(n); if (l) l.push(s); else this.at.set(n, [s]); }
  }
  pos(n: number): V3 { return [this.net.nodeX[n], this.net.nodeY[n], this.net.nodeZ[n]]; }
  node(seg: number, start: boolean) { return start ? this.net.segStart[seg] : this.net.segEnd[seg]; }
  /** which way a segment leaves its start or end node */
  dir(seg: number, start: boolean): V3 { const d = start ? this.net.segStartDir : this.net.segEndDir; return [d[3 * seg], d[3 * seg + 1], d[3 * seg + 2]]; }
  private others(node: number, seg: number) { return (this.at.get(node) ?? []).filter((s) => s !== seg && this.info(s)); }
  /** forgets the corners, once a road type that was missing has loaded */
  reset() { this.corners.clear(); }

  /** one of a segment's four corners: where its mesh stops, short of the roads it meets */
  corner(seg: number, start: boolean, left: boolean): Corner {
    const key = seg * 4 + (start ? 2 : 0) + (left ? 1 : 0);
    let c = this.corners.get(key);
    if (!c) this.corners.set(key, c = this.findCorner(seg, start, left));
    return c;
  }
  private findCorner(seg: number, start: boolean, left: boolean): Corner {
    const net = this.net, info = this.info(seg)!, node = this.node(seg, start), flags = net.nodeFlags[node];
    const from = this.pos(node), to = this.pos(this.node(seg, !start)), sd = this.dir(seg, start), ed = this.dir(seg, !start);
    const w = left ? info.halfWidth : -info.halfWidth, smooth = (flags & MIDDLE) !== 0, others = this.others(node, seg);
    const away = (s: number) => this.dir(s, net.segStart[s] === node);
    let d = sd;
    if (smooth && others.length) { const o = away(others[0]), v: V3 = [d[0] - o[0], d[1] - o[1], d[2] - o[2]], l = Math.hypot(v[0], v[2]); if (l > 1e-5) d = [v[0] / l, v[1] / l, v[2] / l]; }
    let across = side(d);
    if (info.twistEnds) {
      const b = net.nodeBuilding[node];
      let line: V3 | null = null;
      if (b) line = [Math.cos(this.angle(b)), 0, Math.sin(this.angle(b))];
      else if (flags & JUNCTION) { const fixed = others.filter((s) => net.segFlags[s] & UNTOUCHABLE); if (fixed.length === 1) { const o = away(fixed[0]); line = [o[2], 0, -o[0]]; } }
      if (line) across = dotXZ(across, line) >= 0 ? line : neg(line);
    }
    const lift = net.nodeLift[node] / 64, a = add(from, across, w);
    const done = (p: V3, dir: V3): Corner => ({ p: [p[0], from[1] + lift, p[2]], d: dir, smooth });
    const clips = (flags & JUNCTION && info.clipEnds) || flags & (BEND | OUTSIDE), offset = this.minOffset(seg, node, info);
    if (!clips && !(flags & JUNCTION && offset >= 0.01)) return { p: add(a, [0, lift, 0]), d, smooth };
    const far = side(ed);
    const near = curve(a, d, add(to, far, -w), ed, false, false), opp = curve(add(from, across, -w), d, add(to, far, w), ed, false, false);
    const lnear = sample(near), lopp = sample(opp);
    let t = -1, t2 = -1;
    if (clips) {
      let width = info.halfWidth * 0.5, sharp = false, met = 0;
      const meets = others.filter((s) => this.info(s)!.clipEnds === info.clipEnds);
      for (const s of meets) { width = Math.max(width, this.info(s)!.halfWidth * 0.5); met++; }
      if (!met && !(flags & OUTSIDE)) return { p: add(a, [0, lift, 0]), d, smooth };
      for (const s of meets) {
        const os = net.segStart[s] === node, end = this.pos(this.node(s, !os)), oe = this.dir(s, !os), half = Math.max(width, this.info(s)!.halfWidth) * (left ? 1 : -1);
        let o = this.dir(s, os);
        const here = (o[2] * d[0] - o[0] * d[2] > 0) === left, dot = dotXZ(d, o);
        if (!here && dot >= 0) o = [o[0] - d[0] * dot * 2, o[1], o[2] - d[2] * dot * 2];
        const k = here ? 1 : -1, b = sample(curve(add(from, side(o), -half * k), o, add(end, side(oe), half * k), oe, false, false));
        const own = here ? lnear : lopp, e0: V3 = near[3], e1: V3 = opp[3];
        let hit = crossing(own, b);
        if (hit < 0) hit = crossing(own, Float64Array.of(b[0], b[1], b[0] - o[0] * 16, b[1] - o[2] * 16));
        if (hit < 0 && crossing(b, here ? Float64Array.of(e0[0] + (e0[0] - e1[0]) * 0.01, e0[2] + (e0[2] - e1[2]) * 0.01, e1[0], e1[2]) : Float64Array.of(e0[0], e0[2], e1[0] + (e1[0] - e0[0]) * 0.01, e1[2] + (e1[2] - e0[2]) * 0.01)) >= 0) hit = 1;
        if (here) { t = Math.max(t, hit); if (dot >= -0.75) sharp = true; } else t2 = Math.max(t2, hit);
      }
      if (flags & (JUNCTION | BEND) && !sharp) t = Math.max(t, t2);
      if (flags & OUTSIDE) {
        const H = 8640, box = [[-H, -H], [-H, H], [H, H], [H, -H]];
        for (let i = 0; i < 4; i++) t = Math.max(t, crossing(lnear, Float64Array.of(...box[i], ...box[(i + 1) % 4])));
        const p = at(near, clamp(t, 0, 1));
        return done(p, this.level(tangent(near, clamp(t, 0, 1)), info, d));
      }
    }
    const min = flags & ASYM && clips ? Math.max(offset, 8) : offset;
    const along = (l: Line, c: Curve, s: number) => { if (s < 0) s = info.halfWidth < 4 ? 0 : travel(l, 0, 8); s = clamp(s, 0, 1); const p = at(c, s); return travel(l, s, Math.max(min - Math.hypot(p[0] - c[0][0], p[2] - c[0][2]), 2)); };
    t = along(lnear, near, t);
    if (info.straightEnds) t = Math.max(t, along(lopp, opp, t2));
    return done(at(near, t), this.level(tangent(near, t), info, d));
  }
  private level(t: V3, info: Net, d: V3): V3 { const v = flat(t); return info.flatJunctions ? v : [v[0], d[1], v[2]]; }
  /** RoadAI.GetMinCornerOffset: a road that ends between two crossing paths leaves them room */
  private minOffset(seg: number, node: number, info: Net): number {
    const all = this.at.get(node) ?? [];
    if (info.ai === 'RoadAI' && all.length >= 3) {
      const paths = all.filter((s) => /^Pedestrian/.test(this.info(s)?.ai ?? ''));
      if (paths.length >= 2 && all.length - paths.length === 1) { const r = Math.min(8, info.halfWidth); return Math.max((this.info(paths[0])!.halfWidth + this.info(paths[1])!.halfWidth) * 0.5 + r - info.pavementWidth / info.halfWidth * r + 1, info.minCornerOffset); }
    }
    return info.minCornerOffset;
  }

  /** a segment's left and right edges, start to end */
  edges(seg: number): [Curve, Curve] {
    const a = this.corner(seg, true, true), b = this.corner(seg, false, false), c = this.corner(seg, true, false), d = this.corner(seg, false, true);
    return [curve(a.p, a.d, b.p, b.d, a.smooth, b.smooth), curve(c.p, c.d, d.p, d.d, c.smooth, d.smooth)];
  }
  /** a lane's centre line (NetAI.UpdateLanes) and the directions its corner props turn to */
  lane(seg: number, pos: number, y: number): Curve {
    const info = this.info(seg)!, a = this.corner(seg, true, true), b = this.corner(seg, false, false), c = this.corner(seg, true, false), d = this.corner(seg, false, true);
    let k = pos / (info.halfWidth * 2) + 0.5;
    if (this.net.segFlags[seg] & INVERT) k = 1 - k;
    const s = mix(a.p, c.p, k), e = mix(b.p, d.p, k);
    s[1] += y; e[1] += y;
    return curve(s, mix(a.d, c.d, k), e, mix(b.d, d.d, k), a.smooth, b.smooth);
  }
  angles(seg: number): [number, number] {
    const a = this.corner(seg, true, true).p, c = this.corner(seg, true, false).p, d = this.corner(seg, false, true).p, b = this.corner(seg, false, false).p, k = this.net.segFlags[seg] & INVERT ? -1 : 1;
    return [Math.atan2((a[2] - c[2]) * k, (a[0] - c[0]) * k), Math.atan2((b[2] - d[2]) * k, (b[0] - d[0]) * k)];
  }

  /** what a segment draws between its corners */
  segment(seg: number): Piece[] {
    const info = this.info(seg)!, out: Piece[] = [];
    if (!info.segments.length) return out;
    const [l, r] = this.edges(seg), le = edge(l, V_SCALE, r), re = edge(r, V_SCALE, l);
    for (const s of info.segments) {
      const fw = passes(s.forward, this.net.segFlags[seg], this.net.segFlags2[seg]);
      if (!fw && !passes(s.backward, this.net.segFlags[seg], this.net.segFlags2[seg])) continue;
      const k = fw ? 1 : -1;
      out.push({ model: s.model, lod: s.lod, l: le, r: re, scale: [k * 0.5 / info.halfWidth, k / info.segmentLength], color: tint(info) });
    }
    return out;
  }

  /** what a node draws: an end cap, a bend, or a junction's quarters and the tracks and wires that run through it */
  junction(node: number): Piece[] {
    const net = this.net, flags = net.nodeFlags[node], segs = (this.at.get(node) ?? []).filter((s) => this.info(s)), out: Piece[] = [];
    if (!segs.length) return out;
    const hi = (seg: number) => net.nodeFlags2[node] | ((net.segStart[seg] === node) === !(net.segFlags[seg] & INVERT) ? ON_START : ON_END);
    const c = (seg: number, left: boolean) => this.corner(seg, net.segStart[seg] === node, left), lift = net.nodeLift[node] / 64, here = this.pos(node);
    if (flags & JUNCTION) {
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) this.direct(node, segs[i], segs[j], flags, hi, out);
      const dir = new Map(segs.map((s) => [s, this.dir(s, net.segStart[s] === node)]));
      const reach = (s: number) => { let m = -1; for (const o of segs) if (o !== s && this.joins(s, o)) m = Math.max(m, dotXZ(dir.get(s)!, dir.get(o)!)); return Math.max(2 + m * 2, this.info(s)!.minCornerOffset * 0.4); };
      const delta = new Map(segs.map((s) => [s, dir.get(s)!.map((v) => v * reach(s)) as V3]));
      for (const s of segs) {
        const info = this.info(s)!, parts = info.nodes.filter((n) => !n.direct && passes(n.flags, flags, hi(s)));
        if (!parts.length) continue;
        const joined = segs.filter((o) => o !== s && this.joins(s, o));
        let mid = add(here, delta.get(s)!);
        for (const o of joined) mid = add(mid, delta.get(o)!);
        if (joined.length === 1) {
          const o = joined[0], a = c(s, false), b = c(s, true), e = c(o, true), f = c(o, false);
          mid = mix(at(curve(a.p, neg(a.d), e.p, neg(e.d), true, true), 0.5), at(curve(b.p, neg(b.d), f.p, neg(f.d), true, true), 0.5), 0.5);
        }
        // the roads next to this one, right and left
        let r = 0, l = 0, rd = -4, ld = -4;
        const own = dir.get(s)!;
        for (const o of segs) {
          if (o === s || !this.sameService(s, o)) continue;
          const v = dir.get(o)!, dot = dotXZ(own, v), right = v[2] * own[0] - v[0] * own[2] < 0;
          if ((right ? dot : -2 - dot) > rd) { rd = right ? dot : -2 - dot; r = o; }
          if ((right ? -2 - dot : dot) > ld) { ld = right ? -2 - dot : dot; l = o; }
        }
        out.push(...this.quarter(parts, info, c(s, false), c(s, true), here, [mid[0], here[1] + lift, mid[2]], r && l ? [[r, rd], [l, ld]] : null, c));
      }
    } else if (flags & BEND) {
      if (segs.length < 2) return out;
      const [s, o] = segs, info = this.info(s)!, inv = !!(net.segFlags[s] & INVERT), first = (net.segStart[s] === node) === inv;
      const [p, q] = first ? [s, o] : [o, s];
      const [l, r] = this.link(c(p, false), c(p, true), c(q, true), c(q, false)), scale = [0.5 / info.halfWidth, 1 / info.segmentLength];
      if (info.bendNodes || info.bendSegments) for (const m of info.segments) {
        const fw = passes(m.forward, net.segFlags[s], net.segFlags2[s]);
        if (!fw && !passes(m.backward, net.segFlags[s], net.segFlags2[s])) continue;
        out.push({ model: m.model, lod: m.lod, l, r, scale: fw ? scale : scale.map((v) => -v), color: tint(info) });
      }
      for (const n of info.nodes) {
        if (!n.direct || !passes(n.flags, flags, hi(p)) || (n.group && !(n.group & info.group & ALL_GROUPS))) continue;
        const turn = this.oneway(node, p, q, n.group, false);
        if (turn) out.push({ model: n.model, lod: n.lod, l, r, scale: scale.map((v) => v * turn), color: tint(info) });
      }
    } else if (flags & END) {
      const s = segs[0], info = this.info(s)!, parts = info.nodes.filter((n) => !n.direct && passes(n.flags, flags, hi(s)));
      if (parts.length) out.push(...this.quarter(parts, info, c(s, false), c(s, true), here, [here[0], here[1] + lift, here[2]], null, c));
    }
    return out;
  }

  private sameService(a: number, b: number) { const x = this.info(a)!, y = this.info(b)!; return family(x) === family(y) && (!(x.sameGroupOnly || y.sameGroupOnly) || (x.group & y.group) !== 0); }
  private groups(n: Net) { let g = 0; for (const x of n.nodes) if (x.direct) g |= x.group & ALL_GROUPS; return g; }
  private joins(a: number, b: number) { const x = this.info(a)!, y = this.info(b)!; return this.sameService(a, b) || (this.groups(x) & y.group) !== 0 || (this.groups(y) & x.group) !== 0; }

  /** the two edges of a piece that runs across a node */
  private link(a: Corner, b: Corner, e: Corner, f: Corner): [Edge, Edge] {
    const l = curve(a.p, neg(a.d), e.p, neg(e.d), true, true), r = curve(b.p, neg(b.d), f.p, neg(f.d), true, true);
    return [edge(l, V_SCALE, r), edge(r, V_SCALE, l)];
  }
  /** a node part that only runs with, or against, one-way roads: 1 or -1 for its way round, 0 when it isn't drawn */
  private oneway(node: number, a: number, b: number, group: number, junction: boolean): number {
    if (!(group & ONEWAY)) return 1;
    const net = this.net, from = (s: number) => (net.segStart[s] === node) === !(net.segFlags[s] & INVERT), fa = from(a);
    const lanes = this.info(b)!.lanes, back = lanes.some((l) => l.direction & 2 && l.type & 0x51), forth = lanes.some((l) => l.direction & 1 && l.type & 0x51);
    if ((!junction || back !== forth || group & DIRECTIONAL) && fa === from(b)) return 0;
    return fa ? (group & ONEWAY_START ? 1 : 0) : group & ONEWAY_END ? -1 : 0;
  }
  /** rails, wires and the like that continue from one segment into another through a junction */
  private direct(node: number, a: number, b: number, flags: number, hi: (s: number) => number, out: Piece[]) {
    const net = this.net;
    let x = this.info(a)!, y = this.info(b)!;
    if (!this.joins(a, b) || dotXZ(this.dir(a, net.segStart[a] === node), this.dir(b, net.segStart[b] === node)) >= 0.01 - Math.min(x.turnCos, y.turnCos)) return;
    const can = (p: Net, q: Net) => p.nodes.some((n) => n.direct) && (!this.groups(p) || (this.groups(p) & q.group) !== 0);
    const rank = (p: Net, q: Net) => can(p, q) ? p.halfWidth + (p.ai === 'RoadAI' ? 1000 : 0) : -1;
    if (rank(x, y) < 0 && rank(y, x) < 0) return;
    if (rank(y, x) > rank(x, y)) { [x, y] = [y, x]; [a, b] = [b, a]; }
    const c = (s: number, left: boolean) => this.corner(s, net.segStart[s] === node, left);
    const e = c(b, true), f = c(b, false), k = x.halfWidth / y.halfWidth * 0.5 - 0.5, v = add(f.p, e.p, -1);
    const [l, r] = this.link(c(a, false), c(a, true), { ...e, p: add(e.p, v, -k) }, { ...f, p: add(f.p, v, k) });
    for (const n of x.nodes) {
      if (!n.direct || (n.group && !(n.group & y.group & ALL_GROUPS)) || !passes(n.flags, flags, hi(a)) || !tagged(n.tags, y.tags)) continue;
      const turn = this.oneway(node, a, b, n.group, true);
      if (turn) out.push({ model: n.model, lod: n.lod, l, r, scale: [turn * 0.5 / x.halfWidth, turn / x.segmentLength], color: tint(x) });
    }
  }
  /** one road's share of a junction, reaching to the neighbours on both sides; without neighbours, a rounded end */
  private quarter(parts: Net['nodes'], info: Net, a: Corner, b: Corner, here: V3, mid: V3, next: [number, number][] | null, c: (s: number, left: boolean) => Corner): Piece[] {
    const pave = info.pavementWidth / info.halfWidth * 0.5;
    let e: Edge[], sides = [pave, 1, pave, 1];
    if (next) {
      e = []; sides = [];
      for (const [s, dot] of next) {
        const o = this.info(s)!, p = o.pavementWidth / o.halfWidth * 0.5, sharp = dot > -0.5 && info.pavementWidth > 0;
        const k1 = sharp ? clamp(0.6 * p / (pave + p), 0.05, 0.7) : 0.3, k2 = sharp ? clamp(0.6 * pave / (pave + p), 0.05, 0.7) : 0.3, x = c(s, true), y = c(s, false);
        e.push(edge(curve(a.p, neg(a.d), x.p, neg(x.d), true, true, k1, k2), V_SCALE), edge(curve(b.p, neg(b.d), y.p, neg(y.d), true, true, k1, k2), V_SCALE));
        sides.push((pave + p) * 0.5, 2 * info.halfWidth / (info.halfWidth + o.halfWidth));
      }
      e = [e[0], e[1], e[2], e[3]];
    } else {
      const r = (/^Pedestrian/.test(info.ai) ? 0 : /^(Road|Pedestrian|Highway)/.test(info.ai) ? Math.min(8, info.halfWidth) : Math.min(13, info.halfWidth)) * 4 / 3;
      const cap = (p: Corner, q: Corner, k: number) => edge([p.p, add(p.p, p.d, k * r), add(q.p, q.d, k * r), q.p], V_SCALE / 1.5, undefined, 0.2);
      e = [cap(a, b, -1), cap(b, a, 1), cap(a, b, 1), cap(b, a, -1)];
      mid = [(a.p[0] + b.p[0]) / 2, mid[1], (a.p[2] + b.p[2]) / 2];
      if (!(this.at.size && dist(mid, here) > 0.01)) mid = [here[0], mid[1], here[2]];
    }
    const v = e.reduce((n, x) => n + x.v[1] + x.v[2], 0) * 0.125;
    return parts.map((n) => ({ model: n.model, lod: n.lod, l: e[0], r: e[1], lb: e[2], rb: e[3], scale: [0.5 / info.halfWidth, 1 / info.segmentLength, 0.5 - pave, pave], centre: [...mid, v], sides, color: tint(info) }));
  }
}

/** the kind of network, from the name of its item class; only roads join roads, and so on (ItemClass.m_service) */
const family = (n: Net) => /Road|Highway|Street/.test(n.service) ? 'road' : /Train|Metro|Monorail|Tram|CableCar|Ship|Ferry|Airplane|Airport/.test(n.service) ? 'transport' : /Pedestrian|Landscaping|Beautification/.test(n.service) ? 'park' : n.service;
const tint = (n: Net) => n.segments[0]?.model.mat.color._Color ?? n.nodes[0]?.model.mat.color._Color ?? [0.5, 0.5, 0.5, 1];
const tagged = (t: Net['nodes'][number]['tags'], tags: string[]) => t.required.every((x) => tags.includes(x)) && !(t.any ? tags.length : t.forbidden.some((x) => tags.includes(x)));

/** a bent mesh in game coordinates */
export interface Bent { pos: Float32Array; normal: Float32Array; tangent: Float32Array; uv: Float32Array; index: Uint32Array }

const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
/** bends a road mesh along its piece's edges (NetSegment / NetNode.PopulateGroupData, what the game's vertex shader does) */
export function bend(p: Piece, m: MeshData): Bent {
  const n = m.pos.length / 3, out: Bent = { pos: new Float32Array(3 * n), normal: new Float32Array(3 * n), tangent: new Float32Array(4 * n), uv: new Float32Array(2 * n), index: m.index };
  const [sx, sz, inner, pave] = p.scale, node = !!p.lb, w = [0, 0, 0, 0], dw = [0, 0, 0, 0], P = [0, 0, 0, 0], D = [0, 0, 0], q = [0, 0, 0, 0], g = [0, 0, 0];
  const pick = (e: Edge, o: number[], d: number[]) => { for (let k = 0; k < 3; k++) { o[k] = e.c[0][k] * w[0] + e.c[1][k] * w[1] + e.c[2][k] * w[2] + e.c[3][k] * w[3]; d[k] = e.c[0][k] * dw[0] + e.c[1][k] * dw[1] + e.c[2][k] * dw[2] + e.c[3][k] * dw[3]; } o[3] = e.v[0] * w[0] + e.v[1] * w[1] + e.v[2] * w[2] + e.v[3] * w[3]; };
  const blend = (a: number[], b: number[], t: number) => { for (let k = 0; k < a.length; k++) a[k] += (b[k] - a[k]) * t; };
  const o2 = [0, 0, 0, 0], d2 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const vx = m.pos[3 * i], vy = m.pos[3 * i + 1];
    let x = vx * sx, t = m.pos[3 * i + 2] * sz + 0.5;
    if (node) {
      x = Math.abs(x);
      const [s0, s1] = vx < 0 ? [p.sides![0], p.sides![1]] : [p.sides![2], p.sides![3]];
      const y = clamp(inner ? x / inner : 1, 0, 1) * (0.5 - s0) + (pave ? clamp((x - inner) / pave, 0, 1) : 0) * s0 + clamp(x - 0.5, 0, 1) * s1;
      x = (x + (y - x) * t * t) * Math.sign(vx) + 0.5;
      t *= 0.5;
    } else x += 0.5;
    const u = 1 - t;
    w[0] = u * u * u; w[1] = 3 * t * u * u; w[2] = 3 * t * t * u; w[3] = t * t * t;
    dw[0] = -3 * u * u; dw[1] = 3 * u * (1 - 3 * t); dw[2] = 3 * t * (2 - 3 * t); dw[3] = 3 * t * t;
    pick(p.l, P, D); pick(p.r, q, g);
    if (node) {
      const k = smooth(-1, 1, vx);
      pick(p.lb!, o2, d2); blend(P, o2, k); blend(D, d2, k);
      pick(p.rb!, o2, d2); blend(q, o2, k); blend(g, d2, k);
      blend(P, q, x); blend(D, g, x);
      blend(P, p.centre!, smooth(0.3, 0.5, t - Math.abs(k - 0.5)));
    } else { blend(P, q, x); blend(D, g, x); }
    out.pos[3 * i] = P[0]; out.pos[3 * i + 1] = P[1] + vy; out.pos[3 * i + 2] = P[2];
    // the mesh's own axes, turned along the curve: right, up, forward
    let l = Math.hypot(D[0], D[1], D[2]);
    const fx = l < 0.1 ? 0 : D[0] / l, fy = l < 0.1 ? 0 : D[1] / l, fz = l < 0.1 ? 1 : D[2] / l;
    l = Math.hypot(fx, fz) || 1;
    const rx = fz / l, rz = -fx / l, ux = fy * rz, uy = fz * rx - fx * rz, uz = -fy * rx;
    const turn = (a: Int8Array | null, to: Float32Array, stride: number, up: number) => {
      const ax = a ? a[4 * i] / 127 * (sx < 0 ? -1 : 1) : up ? 0 : 1, ay = a ? a[4 * i + 1] / 127 : up, az = a ? a[4 * i + 2] / 127 * (sz < 0 ? -1 : 1) : 0;
      to[stride * i] = rx * ax + ux * ay + fx * az; to[stride * i + 1] = uy * ay + fy * az; to[stride * i + 2] = rz * ax + uz * ay + fz * az;
    };
    turn(m.normal, out.normal, 3, 1); turn(m.tangent, out.tangent, 4, 0);
    out.tangent[4 * i + 3] = m.tangent ? m.tangent[4 * i + 3] / 127 : 1;
    const c = m.color ? m.color[4 * i + 1] / 255 : 1, v = m.uv ? m.uv[2 * i + 1] : 0;
    out.uv[2 * i] = m.uv ? m.uv[2 * i] : 0;
    out.uv[2 * i + 1] = v + ((node ? Math.min(0.9, P[3]) : P[3]) - v) * c;
  }
  return out;
}
