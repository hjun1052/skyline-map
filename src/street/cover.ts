// What lies and grows on the ground close to the viewer: blades of grass, and the water of rivers and lakes.
import * as T from 'three';
import type { Terrain } from './ground';
import { lampLit, shared, type Ground3 } from './materials';

const REACH = 34, STEP = 0.3, HALF = 8640, CELL = 16;

/** tufts around the viewer, wherever `at` finds open grass (its height there, or null) */
export class Grass {
  readonly mesh: T.InstancedMesh; private cx = Infinity; private cz = 0; private readonly max = 26000;
  constructor(g: Ground3) {
    const pos: number[] = [], idx: number[] = [], nor: number[] = [];
    for (let b = 0; b < 7; b++) {
      const a = b * 2.4, r = 0.03 + 0.024 * b, x = Math.cos(a) * r, z = Math.sin(a) * r, w = 0.009, h = 0.6 + ((b * 37) % 10) / 22, lx = Math.cos(a * 1.7) * 0.32, lz = Math.sin(a * 1.7) * 0.32, tx = -Math.sin(a) * w, tz = Math.cos(a) * w, o = pos.length / 3;
      pos.push(x - tx, 0, z - tz, x + tx, 0, z + tz, x - tx * 0.7 + lx * 0.12, h * 0.55, z - tz * 0.7 + lz * 0.12, x + tx * 0.7 + lx * 0.12, h * 0.55, z + tz * 0.7 + lz * 0.12, x + lx * 0.4, h, z + lz * 0.4);
      for (let k = 0; k < 5; k++) nor.push(lx * 0.6, 1, lz * 0.6);
      idx.push(o, o + 1, o + 3, o, o + 3, o + 2, o + 2, o + 3, o + 4);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); geo.setAttribute('normal', new T.Float32BufferAttribute(nor, 3)); geo.setIndex(idx);
    const m = new T.MeshStandardMaterial({ roughness: 0.9, side: T.DoubleSide });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, { grassMap: { value: g.grass }, tile: { value: g.tiling.grass }, time: shared.time });
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform sampler2D grassMap; uniform float tile, time; varying vec3 vOwn; varying float vHigh;')
        .replace('#include <begin_vertex>', `vec3 root = instanceMatrix[3].xyz; float d = distance(root.xz, cameraPosition.xz), k = (1. - smoothstep(${REACH * 0.45}, ${REACH}., d));
          vec3 transformed = position * vec3(1., k, 1.); float wind = sin(time * 1.6 + root.x * .35 + root.z * .27) * .06 + sin(time * 3.1 + root.x * 1.3) * .025; transformed.xz += wind * position.y * position.y * k;
          vHigh = position.y; vec2 p = vec2(root.x, -root.z) * tile; vOwn = textureLod(grassMap, p, 2.).rgb * mix(vec3(1.), textureLod(grassMap, p.yx * .137 + .3, 0.).rgb / max(textureLod(grassMap, vec2(.5), 9.).rgb, vec3(.02)), .55);`);
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vOwn; varying float vHigh;').replace('#include <map_fragment>', 'diffuseColor.rgb = vOwn * mix(.62, 1.5, vHigh);')
        // both sides are lit as the ground is, so the tufts sink into it instead of standing out
        .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vNormal); vec3 nonPerturbedNormal = normal;');
      lampLit(s);
    };
    this.mesh = new T.InstancedMesh(geo, m, this.max);
    this.mesh.frustumCulled = false; this.mesh.receiveShadow = true; this.mesh.count = 0;
  }
  update(eye: T.Vector3, force: boolean, at: (x: number, z: number) => number | null) {
    if (!force && Math.hypot(eye.x - this.cx, eye.z - this.cz) < 3) return;
    this.cx = eye.x; this.cz = eye.z;
    const a = this.mesh.instanceMatrix.array as Float32Array, i0 = Math.floor(eye.x / STEP), j0 = Math.floor(-eye.z / STEP), R = Math.ceil(REACH / STEP);
    let n = 0;
    for (let j = -R; j <= R && n < this.max; j++) for (let i = -R; i <= R && n < this.max; i++) {
      const d = Math.hypot(i, j) * STEP;
      if (d > REACH) continue;
      // the same tuft is in the same place each time, and further out only some of them are drawn
      const p = i0 + i, q = j0 + j, h = Math.imul(p * 374761393 + q * 668265263, 1274126177) >>> 0, r = (h & 1023) / 1023;
      if (r > 1.25 - d / REACH) continue;
      const x = (p + ((h >> 10) & 255) / 255) * STEP, z = (q + ((h >> 18) & 255) / 255) * STEP, y = at(x, z);
      if (y === null) continue;
      const s = 0.1 + 0.13 * (((h >> 5) & 255) / 255) ** 2 + 0.03 * Math.sin(x * 0.21) * Math.cos(z * 0.17), t = h * 0.001, w = s * 2.1, c = Math.cos(t) * w, e = Math.sin(t) * w;
      a.set([c, 0, e, 0, 0, s, 0, 0, -e, 0, c, 0, x, y - 0.01, -z, 1], 16 * n++);
    }
    this.mesh.count = n; this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** the surface of a square of the map's water, or null where it is dry; i, j count 1,024 m squares */
export function water(t: Terrain, i: number, j: number, material: T.Material): T.Mesh | null {
  const n = 64, x0 = i * n, z0 = j * n, w = n + 3, S = t.size, wet = (a: number, b: number) => a >= 0 && b >= 0 && a < S && b < S && t.water[b * S + a] > 0.08;
  const level = new Float32Array(w * w).fill(NaN), deep = new Float32Array(w * w);
  let any = false;
  for (let b = 0; b < w; b++) for (let a = 0; a < w; a++) if (wet(x0 + a - 1, z0 + b - 1)) { const k = (z0 + b - 1) * S + x0 + a - 1; level[b * w + a] = t.height[k] + t.water[k]; deep[b * w + a] = t.water[k]; any = true; }
  if (!any) return null;
  const pos: number[] = [], depth: number[] = [], idx: number[] = [], id = new Int32Array(w * w).fill(-1);
  const vert = (a: number, b: number) => {
    const k = b * w + a;
    if (id[k] >= 0) return id[k];
    let y = level[k];
    // a dry corner takes its wet neighbours' level, so the water runs into the bank instead of stopping at a step
    if (Number.isNaN(y)) { let s = 0, c = 0; for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) { const v = level[(b + q) * w + a + p]; if (a + p >= 0 && a + p < w && b + q >= 0 && b + q < w && !Number.isNaN(v)) { s += v; c++; } } y = c ? s / c : 0; }
    pos.push((x0 + a - 1) * CELL - HALF, y, -((z0 + b - 1) * CELL - HALF)); depth.push(deep[k]);
    return id[k] = pos.length / 3 - 1;
  };
  for (let b = 1; b <= n; b++) for (let a = 1; a <= n; a++) {
    if (![b * w + a, b * w + a + 1, (b + 1) * w + a, (b + 1) * w + a + 1].some((k) => !Number.isNaN(level[k]))) continue;
    const p = vert(a, b), q = vert(a + 1, b), r = vert(a + 1, b + 1), s = vert(a, b + 1);
    idx.push(p, q, r, p, r, s);
  }
  if (!idx.length) return null;
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3)); g.setAttribute('depth', new T.Float32BufferAttribute(depth, 1)); g.setIndex(idx); g.computeVertexNormals();
  const m = new T.Mesh(g, material);
  m.receiveShadow = true; m.renderOrder = 2;
  return m;
}

/** above: seen from straight above, where water shows its own depth, not the sky */
export function waterMaterial(colour: number[], above = false): T.Material {
  const c = new T.Color().setRGB(colour[0] ?? 0.09, colour[1] ?? 0.13, colour[2] ?? 0.15), m = new T.MeshStandardMaterial({ color: above ? c.multiplyScalar(0.1) : c, roughness: above ? 1 : 0.06, metalness: 0, transparent: true, envMapIntensity: above ? 0 : 5 });
  m.onBeforeCompile = (s) => {
    s.uniforms.time = shared.time; s.uniforms.glint = shared.glint;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float depth; varying float vDeep; varying vec3 vSpot;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvDeep = depth; vSpot = position;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying float vDeep; varying vec3 vSpot; uniform float time;
      float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float bump(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h2(i), h2(i + vec2(1., 0.)), f.x), mix(h2(i + vec2(0., 1.)), h2(i + 1.), f.x), f.y); }
      float waves(vec2 p) { return bump(p * .35 + time * vec2(.25, .1)) * .9 + bump(p.yx * .9 - time * vec2(.3, .22)) * .4 + bump(p * 2.3 + time * vec2(-.4, .5)) * .16; }`)
      .replace('#include <normal_fragment_maps>', `{ vec2 p = vSpot.xz; float e = .18, far = 1. / (1. + distance(vSpot, cameraPosition) * .02), a = waves(p);
        vec3 up = normalize(vec3((a - waves(p + vec2(e, 0.))) * far * .55 / e * .3, 1., (a - waves(p + vec2(0., e))) * far * .55 / e * .3)); normal = normalize((viewMatrix * vec4(up, 0.)).xyz); }`)
      .replace('#include <map_fragment>', above ? `{ // mud stirred up in the shallows, streaks of current, a fine ripple
        vec2 p = vSpot.xz; float slow = bump(p * .0045) * .5 + bump(p.yx * .013 + 7.) * .3 + bump(p * vec2(.05, .021) + 3.) * .2, deep = smoothstep(.5, 13., vDeep + (slow - .5) * 6.);
        vec3 own = diffuseColor.rgb; own = mix(vec3(.036, .042, .024), own * vec3(.8, 1.05, .95), .25 + .75 * deep) * (.75 + .5 * slow) * (.96 + .08 * bump(p * .55)); diffuseColor.rgb = own; diffuseColor.a = mix(.5, .98, smoothstep(0., 3., vDeep)) * smoothstep(0., .35, vDeep); /* it ends where it is nothing, not at the edge of a square */ }` : 'diffuseColor.a = mix(.72, .96, smoothstep(0., 3., vDeep));');
  };
  return m;
}
