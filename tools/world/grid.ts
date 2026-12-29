// Arithmetic on grids of heights, for the world of shared cities (build.ts). Rows run north, W cells to a row.

const hash = (i: number, j: number, s: number) => { let x = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(s, 1274126177); x = Math.imul(x ^ (x >>> 13), 1103515245); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
/** gradient noise, about -0.7 … 0.7: the same at the same place every time */
export function noise(x: number, y: number, seed: number): number {
  const i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, ease = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const at = (a: number, b: number) => { const g = hash(i + a, j + b, seed) * 2 * Math.PI; return Math.cos(g) * (u - a) + Math.sin(g) * (v - b); };
  const f = ease(u), low = at(0, 0) + (at(1, 0) - at(0, 0)) * f, high = at(0, 1) + (at(1, 1) - at(0, 1)) * f;
  return low + (high - low) * ease(v);
}
/** noise on noise: `wave` metres for the widest hills, each further octave half as wide */
export function hills(x: number, y: number, seed: number, wave: number, octaves: number): number {
  let v = 0;
  for (let o = 0, a = 1; o < octaves; o++, a /= 2, wave /= 2) v += a * noise(x / wave, y / wave, seed + o);
  return v;
}
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** 0 below a, 1 above b, smooth between */
export const ramp = (v: number, a: number, b: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/** the mean over (2r+1)² cells */
export function blur(a: Float32Array, W: number, H: number, r: number): Float32Array {
  const t = new Float32Array(a.length), out = new Float32Array(a.length), n = 2 * r + 1, sum = new Float64Array(W);
  for (let y = 0; y < H; y++) {
    const q = y * W; let s = 0;
    for (let x = -r; x <= r; x++) s += a[q + clamp(x, 0, W - 1)];
    for (let x = 0; x < W; x++) { t[q + x] = s / n; s += a[q + Math.min(W - 1, x + r + 1)] - a[q + Math.max(0, x - r)]; }
  }
  for (let y = -r; y <= r; y++) { const q = clamp(y, 0, H - 1) * W; for (let x = 0; x < W; x++) sum[x] += t[q + x]; }
  for (let y = 0; y < H; y++) {
    const q = y * W, next = Math.min(H - 1, y + r + 1) * W, last = Math.max(0, y - r) * W;
    for (let x = 0; x < W; x++) { out[q + x] = sum[x] / n; sum[x] += t[next + x] - t[last + x]; }
  }
  return out;
}

/** half as many cells each way: the mean of those that count, and whether at least `need` of the four do */
export function halve(a: Float32Array, known: Uint8Array, W: number, H: number, need = 2): { a: Float32Array; known: Uint8Array; W: number; H: number } {
  const w = Math.ceil(W / 2), h = Math.ceil(H / 2), v = new Float32Array(w * h), k = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0, n = 0;
    for (let j = 2 * y; j < Math.min(H, 2 * y + 2); j++) for (let i = 2 * x; i < Math.min(W, 2 * x + 2); i++) if (known[j * W + i]) { s += a[j * W + i]; n++; }
    const q = y * w + x; v[q] = n ? s / n : 0; k[q] = n >= need ? 1 : 0;
  }
  return { a: v, known: k, W: w, H: h };
}
/** twice as many cells each way, along smooth curves through the old ones */
export function double(a: Float32Array, w: number, h: number, W: number, H: number): Float32Array {
  const t = new Float32Array(W * h), out = new Float32Array(W * H);
  // the middle of a new cell lies a quarter of an old one off that one's middle: Catmull-Rom at 1/4 and 3/4
  const at = (p: number, q: number, r: number, s: number, first: boolean) => (first ? -0.0703125 * p + 0.8671875 * q + 0.2265625 * r - 0.0234375 * s : -0.0234375 * p + 0.2265625 * q + 0.8671875 * r - 0.0703125 * s);
  for (let x = 0; x < W; x++) {
    const f = x & 1, m = (x >> 1) - 1 + f, i = [0, 1, 2, 3].map((d) => clamp(m - 1 + d, 0, w - 1));
    for (let y = 0; y < h; y++) { const q = y * w; t[y * W + x] = at(a[q + i[0]], a[q + i[1]], a[q + i[2]], a[q + i[3]], !!f); }
  }
  for (let y = 0; y < H; y++) {
    const f = y & 1, m = (y >> 1) - 1 + f, i = [0, 1, 2, 3].map((d) => clamp(m - 1 + d, 0, h - 1) * W), q = y * W;
    for (let x = 0; x < W; x++) out[q + x] = at(t[i[0] + x], t[i[1] + x], t[i[2] + x], t[i[3] + x], !!f);
  }
  return out;
}

/** what is known spreads over the rest, smoother the further away */
export function spread(a: Float32Array, known: Uint8Array, W: number, H: number): Float32Array {
  if (W < 3 || H < 3) { let s = 0, n = 0; a.forEach((v, p) => { if (known[p]) { s += v; n++; } }); return new Float32Array(a.length).fill(n ? s / n : 0); }
  const c = halve(a, known, W, H, 1), up = double(spread(c.a, c.known, c.W, c.H), c.W, c.H, W, H);
  for (let p = 0; p < up.length; p++) if (known[p]) up[p] = a[p];
  return up;
}

/** An elastic plate through what is known, so that slopes go on into the rest: Δ²h = tension·Δh there, by conjugate gradients
 *  from coarse cells to fine ones */
export function plate(a: Float32Array, known: Uint8Array, W: number, H: number, tension: number, rounds = 200): Float32Array {
  let x: Float32Array;
  if (Math.min(W, H) > 24) { const c = halve(a, known, W, H); x = double(plate(c.a, c.known, c.W, c.H, tension * 4, rounds), c.W, c.H, W, H); } else x = spread(a, known, W, H);
  const n = W * H, lap = new Float32Array(n), r = new Float32Array(n), d = new Float32Array(n), Ad = new Float32Array(n);
  for (let p = 0; p < n; p++) if (known[p]) x[p] = a[p];
  const laplace = (v: Float32Array, out: Float32Array) => {
    for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) { const p = y * W + i, c = v[p]; out[p] = (i ? v[p - 1] : c) + (i < W - 1 ? v[p + 1] : c) + (y ? v[p - W] : c) + (y < H - 1 ? v[p + W] : c) - 4 * c; }
  };
  const apply = (v: Float32Array, out: Float32Array) => { laplace(v, lap); laplace(lap, out); for (let p = 0; p < n; p++) out[p] = known[p] ? 0 : out[p] - tension * lap[p]; };
  apply(x, r); let rr = 0;
  for (let p = 0; p < n; p++) { r[p] = -r[p]; d[p] = r[p]; rr += r[p] * r[p]; }
  for (let k = 0; k < rounds && rr > 1e-4 * n; k++) {
    apply(d, Ad); let dAd = 0; for (let p = 0; p < n; p++) dAd += d[p] * Ad[p];
    const step = rr / dAd; let next = 0;
    for (let p = 0; p < n; p++) { x[p] += step * d[p]; r[p] -= step * Ad[p]; next += r[p] * r[p]; }
    const more = next / rr; rr = next; for (let p = 0; p < n; p++) d[p] = r[p] + more * d[p];
  }
  return x;
}

/** cells to the nearest marked one */
export function distance(marked: Uint8Array, W: number, H: number): Float32Array {
  const d = new Float32Array(W * H), D = Math.SQRT2;
  for (let p = 0; p < d.length; p++) d[p] = marked[p] ? 0 : 1e6;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x; let v = d[p];
    if (x) v = Math.min(v, d[p - 1] + 1);
    if (y) { v = Math.min(v, d[p - W] + 1); if (x) v = Math.min(v, d[p - W - 1] + D); if (x < W - 1) v = Math.min(v, d[p - W + 1] + D); }
    d[p] = v;
  }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) {
    const p = y * W + x; let v = d[p];
    if (x < W - 1) v = Math.min(v, d[p + 1] + 1);
    if (y < H - 1) { v = Math.min(v, d[p + W] + 1); if (x) v = Math.min(v, d[p + W - 1] + D); if (x < W - 1) v = Math.min(v, d[p + W + 1] + D); }
    d[p] = v;
  }
  return d;
}

/** what comes out first is what costs least */
export class Heap {
  private k: Float64Array; private v: Int32Array; n = 0;
  constructor(size = 1 << 16) { this.k = new Float64Array(size); this.v = new Int32Array(size); }
  get least() { return this.k[0]; }
  push(cost: number, v: number) {
    if (this.n === this.k.length) { const k = new Float64Array(2 * this.n), w = new Int32Array(2 * this.n); k.set(this.k); w.set(this.v); this.k = k; this.v = w; }
    let i = this.n++;
    while (i) { const up = (i - 1) >> 1; if (this.k[up] <= cost) break; this.k[i] = this.k[up]; this.v[i] = this.v[up]; i = up; }
    this.k[i] = cost; this.v[i] = v;
  }
  pop(): number {
    const out = this.v[0], cost = this.k[--this.n], v = this.v[this.n]; let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= this.n) break; if (c + 1 < this.n && this.k[c + 1] < this.k[c]) c++; if (this.k[c] >= cost) break; this.k[i] = this.k[c]; this.v[i] = this.v[c]; i = c; }
    this.k[i] = cost; this.v[i] = v; return out;
  }
}
/** the eight neighbours, those that share a side first */
export const DX = [1, -1, 0, 0, 1, 1, -1, -1], DY = [0, 0, 1, -1, 1, -1, 1, -1], FAR = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2];
