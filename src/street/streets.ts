// Moving about in the street view: always on a street, along it, and at junctions into another one. Pure geometry in
// game coordinates; the city hands in each street's middle line and what meets at a node.
import type { V3 } from './roads';

/** a place on a street: metres along its line from the segment's start */
export interface Spot { seg: number; s: number }
/** part of a way: from one distance to another on a segment, forwards or back */
export interface Leg { seg: number; from: number; to: number }
/** one way to go on from a spot; heading as a compass angle in radians (0 = north, clockwise) */
export interface Exit { seg: number; way: 1 | -1; heading: number }
export interface Net {
  /** a segment's middle line from node to node, null where one can't go; its height is the surface one stands on */
  line(seg: number): V3[] | null;
  /** how far right of the middle one travels, to stay off a planted median */
  aside(seg: number): number;
  nodes(seg: number): [number, number];
  at(node: number): number[];
}
interface Line { p: V3[]; d: number[]; len: number }

export const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const NEAR = 0.05;

export class Streets {
  private lines = new Map<number, Line | null>();
  constructor(private readonly net: Net) {}

  private line(seg: number): Line | null {
    let l = this.lines.get(seg);
    if (l === undefined) {
      const raw = this.net.line(seg), p: V3[] = [], d: number[] = [];
      for (const q of raw ?? []) { const z = p[p.length - 1], step = z ? Math.hypot(q[0] - z[0], q[2] - z[2]) : 0; if (!z || step > 0.2) { p.push(q); d.push(z ? d[d.length - 1] + step : 0); } }
      this.lines.set(seg, l = p.length > 1 ? { p, d, len: d[d.length - 1] } : null);
    }
    return l;
  }
  private joined(node: number) { return this.net.at(node).filter((s) => this.line(s)); }
  /** the node a spot is on, 0 when it is between two */
  private node({ seg, s }: Spot) { const [a, b] = this.net.nodes(seg); return s < NEAR ? a : s > this.line(seg)!.len - NEAR ? b : 0; }

  at({ seg, s }: Spot): V3 {
    const { p, d } = this.line(seg)!;
    let i = 1;
    while (i < p.length - 1 && d[i] < s) i++;
    const u = Math.max(0, Math.min(1, (s - d[i - 1]) / (d[i] - d[i - 1]))), a = p[i - 1], b = p[i];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }
  private heading(seg: number, s: number, way: 1 | -1) {
    const { len } = this.line(seg)!, a = this.at({ seg, s }), b = this.at({ seg, s: Math.max(0, Math.min(len, s + way * 12)) });
    return Math.atan2(b[0] - a[0], b[2] - a[2]);
  }
  /** the ways to go on: along the street, or into every street that meets here */
  exits(spot: Spot): Exit[] {
    const node = this.node(spot), both: (1 | -1)[] = [1, -1];
    if (!node) return both.map((way) => ({ seg: spot.seg, way, heading: this.heading(spot.seg, spot.s, way) }));
    return this.joined(node).map((seg) => { const way = this.net.nodes(seg)[0] === node ? 1 : -1; return { seg, way, heading: this.heading(seg, way === 1 ? 0 : this.line(seg)!.len, way) }; });
  }
  /** the way that lies closest to a direction, unless it is more than `within` off */
  toward(spot: Spot, heading: number, within: number): Exit | null {
    let best = within, out: Exit | null = null;
    for (const e of this.exits(spot)) { const d = Math.abs(wrap(e.heading - heading)); if (d < best) { best = d; out = e; } }
    return out;
  }
  /** the way from a spot into an exit: so many metres, but never past a junction and not to just short of one */
  step(from: Spot, exit: Exit, metres: number): Leg[] {
    const legs: Leg[] = [];
    let { seg, way } = exit, s = seg === from.seg && !this.node(from) ? from.s : way === 1 ? 0 : this.line(seg)!.len, left = metres;
    for (let guard = 0; guard < 50; guard++) {
      const end = way === 1 ? this.line(seg)!.len : 0, room = Math.abs(end - s), node = this.net.nodes(seg)[way === 1 ? 1 : 0], on = this.joined(node);
      if (left < room - (on.length === 2 ? 0 : 7)) { legs.push({ seg, from: s, to: s + way * left }); break; }
      legs.push({ seg, from: s, to: end }); left -= room;
      if (on.length !== 2 || left <= NEAR) break;
      const next = on[0] === seg ? on[1] : on[0];
      if (next === seg) break;
      seg = next; way = this.net.nodes(seg)[0] === node ? 1 : -1; s = way === 1 ? 0 : this.line(seg)!.len;
    }
    return legs;
  }
  /** the shortest way between two spots along the streets, null when it is longer than `most` */
  route(from: Spot, to: Spot, most: number): Leg[] | null {
    const cost = new Map<number, number>(), via = new Map<number, Leg & { before: number }>(), open = new Set<number>(), done = new Set<number>();
    const offer = (node: number, c: number, leg: Leg, before: number) => { if (c <= most && c < (cost.get(node) ?? Infinity)) { cost.set(node, c); via.set(node, { ...leg, before }); open.add(node); } };
    const L = (seg: number) => this.line(seg)!.len, [fa, fb] = this.net.nodes(from.seg), [ta, tb] = this.net.nodes(to.seg);
    offer(fa, from.s, { seg: from.seg, from: from.s, to: 0 }, 0); offer(fb, L(from.seg) - from.s, { seg: from.seg, from: from.s, to: L(from.seg) }, 0);
    let best = from.seg === to.seg ? Math.abs(to.s - from.s) : Infinity, last = 0, tail: Leg = { seg: to.seg, from: from.s, to: to.s };
    while (open.size) {
      let n = 0, c = Infinity;
      for (const o of open) if (cost.get(o)! < c) { n = o; c = cost.get(o)!; }
      open.delete(n); done.add(n);
      if (c >= best) break;
      if (n === ta && c + to.s < best) { best = c + to.s; last = n; tail = { seg: to.seg, from: 0, to: to.s }; }
      if (n === tb && c + L(to.seg) - to.s < best) { best = c + L(to.seg) - to.s; last = n; tail = { seg: to.seg, from: L(to.seg), to: to.s }; }
      for (const seg of this.joined(n)) { const [a, b] = this.net.nodes(seg), out = a === n; if (!done.has(out ? b : a)) offer(out ? b : a, c + L(seg), { seg, from: out ? 0 : L(seg), to: out ? L(seg) : 0 }, n); }
    }
    if (best > most) return null;
    const legs = [tail];
    for (let n = last; n; n = via.get(n)!.before) { const { before: _b, ...leg } = via.get(n)!; legs.unshift(leg); }
    return legs.filter((l) => Math.abs(l.to - l.from) > NEAR);
  }
  /** the line one travels on for a way: on the driving side where the middle is planted */
  points(legs: Leg[], leftHand: boolean): V3[] {
    const out: V3[] = [];
    for (const { seg, from, to } of legs) {
      const l = this.line(seg)!, way = to > from ? 1 : -1, off = this.net.aside(seg) * (leftHand ? -1 : 1);
      const stops = [from, ...l.d.filter((d) => way === 1 ? d > from && d < to : d < from && d > to).sort((a, b) => way * (a - b)), to];
      const pts = stops.map((s) => this.at({ seg, s }));
      pts.forEach((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], ex = b[0] - a[0], ez = b[2] - a[2], k = off / (Math.hypot(ex, ez) || 1); out.push([p[0] + ez * k, p[1], p[2] - ex * k]); });
    }
    return out;
  }
  /** the street closest to a point among some segments; near a junction, the junction itself */
  nearest([x, y, z]: V3, segs: Iterable<number>, reach: number): { spot: Spot; d: number } | null {
    let best = reach, spot: Spot | null = null;
    for (const seg of segs) {
      const l = this.line(seg);
      if (l) for (let q = 0; q + 1 < l.p.length; q++) {
        const p = l.p[q], r = l.p[q + 1], ex = r[0] - p[0], ez = r[2] - p[2], u = Math.max(0, Math.min(1, ((x - p[0]) * ex + (z - p[2]) * ez) / (ex * ex + ez * ez)));
        const d = Math.hypot(x - p[0] - ex * u, z - p[2] - ez * u) + (Number.isFinite(y) ? Math.abs(p[1] + (r[1] - p[1]) * u - y) : 0);
        if (d < best) { best = d; spot = { seg, s: l.d[q] + (l.d[q + 1] - l.d[q]) * u }; }
      }
    }
    if (!spot) return null;
    const { len } = this.line(spot.seg)!, [a, b] = this.net.nodes(spot.seg);
    if (spot.s < 7 && this.joined(a).length !== 2) spot.s = 0; else if (spot.s > len - 7 && this.joined(b).length !== 2) spot.s = len;
    return { spot, d: best };
  }
}

/** glides along a line of points: speeds up, slows down before its end, and rounds the corners */
export class Glide {
  private p: V3[] = []; private d: number[] = []; private s = 0; private v = 0;
  get left() { return this.p.length ? this.d[this.d.length - 1] - this.s : 0; }
  start(points: V3[]) { this.p = []; this.d = []; this.s = 0; this.v = Math.min(this.v, 8); this.extend(points); }
  extend(points: V3[]) {
    // what is well behind isn't needed any more
    let cut = 0;
    while (cut + 2 < this.p.length && this.d[cut + 1] < this.s - 10) cut++;
    if (cut) { const b = this.d[cut]; this.p.splice(0, cut); this.d.splice(0, cut); this.d = this.d.map((x) => x - b); this.s -= b; }
    for (const q of points) { const z = this.p[this.p.length - 1], step = z ? Math.hypot(q[0] - z[0], q[2] - z[2]) : 0; if (!z || step > 0.05) { this.p.push(q); this.d.push(z ? this.d[this.d.length - 1] + step : 0); } }
  }
  stop() { this.p = []; this.d = []; this.s = this.v = 0; }
  private on(s: number): V3 {
    const { p, d } = this;
    let i = 1;
    while (i < p.length - 1 && d[i] < s) i++;
    if (p.length < 2) return p[0];
    const u = Math.max(0, Math.min(1, (s - d[i - 1]) / (d[i] - d[i - 1]))), a = p[i - 1], b = p[i];
    return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
  }
  /** where one is after dt seconds, and which way that part of the line runs; null when there is nowhere to go */
  move(dt: number, fastest: number): { at: V3; heading: number } | null {
    if (this.p.length < 2) { this.stop(); return null; }
    this.v = Math.min(fastest, this.v + fastest * 2.5 * dt, Math.sqrt(4 * fastest * this.left) + 0.2);
    this.s = Math.min(this.d[this.d.length - 1], this.s + this.v * dt);
    const w = Math.min(5, this.s, this.left), a = this.on(this.s - w), m = this.on(this.s), b = this.on(this.s + w), e = Math.max(w, 1), h0 = this.on(this.s - e), h1 = this.on(this.s + e);
    const out = { at: [0, 1, 2].map((k) => (a[k] + 2 * m[k] + b[k]) / 4) as V3, heading: Math.atan2(h1[0] - h0[0], h1[2] - h0[2]) };
    if (this.left < 0.02) this.stop();
    return out;
  }
}
