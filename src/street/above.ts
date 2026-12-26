// The satellite map's pictures: squares of the city from straight above, taken with the street view's models and light.
import * as T from 'three';
import { HALF } from '../geo';
import type { CityScene } from './city';
import { shared } from './materials';
import { Street } from './view';

/** how far up the camera is, metres */
const HIGH = 60000;
/** pictures added up for one, and the pixels taken beyond its edges, so that a light's glow reaches across them */
const TAKES = 16, RIM = 16;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Above extends Street {
  private night = 0; private lost = false;
  /** how many pictures are added up in one go: as many as the graphics card finishes in time for the page to stay smooth */
  private burst = 2;
  constructor(scenery: CityScene, hour: number) {
    super(document.createElement('div'), scenery, { x: 0, z: 0, heading: 0, hour }, () => {});
    this.renderer.setPixelRatio(1); this.post.flat = true; this.post.round = 0; this.post.punch = 0.93; this.sky.visible = false; this.scene.fog = null; this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.night = shared.night.value;
    // every picture sees things from the same side, however high they are: a bridge cut by the edge of one goes on in the next
    const c = this.camera, usual = c.updateProjectionMatrix;
    c.updateProjectionMatrix = () => {
      usual.call(c);
      const e = c.projectionMatrix.elements, deep = c.far - c.near;
      e[0] /= HIGH; e[5] /= HIGH; e[12] = -e[8]; e[13] = -e[9]; e[8] = e[9] = e[11] = 0; e[10] = -2 / deep; e[14] = -(c.far + c.near) / deep; e[15] = 1; c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
    };
    this.canvas.addEventListener('webglcontextlost', () => { this.lost = true; });
  }
  override async open(): Promise<boolean> { await this.city.open(true); return true; }
  override setHour(h: number) { this.sky.visible = true; super.setHour(h); this.sky.visible = false; this.scene.fog = null; this.night = shared.night.value; this.renderer.toneMappingExposure *= 1 + 1.6 * this.night; /* a longer look at the dark */
    // through all that air the sun is what counts: deep shadows, only a little blue
    // the few lights a picture has stand for four places of the sky each: whether one of them happens to be a cloud must not make all of it darker
    const day = 1 - this.night; this.dome = this.dome.map((_, i, all) => all.slice(i - i % 4, i - i % 4 + 4).reduce((sum, c) => sum.add(c), new T.Color(0, 0, 0)).multiplyScalar(1 / 4)); for (const c of this.dome) c.lerp(new T.Color(1, 1, 1).multiplyScalar(0.21 * c.r + 0.72 * c.g + 0.07 * c.b), 0.6 * day).multiplyScalar(1 - 0.44 * day); this.sunlight.color.lerp(new T.Color(1, 0.89, 0.74), day); this.renderer.toneMappingExposure *= 1 - 0.18 * day; }

  /** The square whose south-west corner is x0, z0, `size` metres wide, as four pictures of half its px by px pixels each: north-west, north-east,
   * south-west, south-east. All at once takes half as long as one after the other. `rest` is awaited between the steps: the map goes first. Null when
   * `rest` says that nobody wants it any more. What the square at `then` (its corner) needs is loaded in the meantime. `draft` gets the four with what
   * is there so far, now and then, when loading takes long. `ghosts`: the buildings to leave out, and the trees with them. */
  async photo(x0: number, z0: number, size: number, px: number, rest: () => Promise<boolean>, then?: [number, number], draft?: (four: OffscreenCanvas[]) => void, ghosts: Set<number> | null = null): Promise<OffscreenCanvas[] | null> {
    const { city } = this, half = size / 2, eye = new T.Vector3(x0 + half, 0, -z0 - half), after = then && new T.Vector3(then[0] + half, 0, -then[1] - half), t0 = performance.now();
    let soon = t0 + 600;
    city.above = { half, fine: size / px }; city.ghosts = ghosts; city.refresh();
    do {
      if (!await rest()) return null;
      shared.night.value = this.night; // the street view may have been open at another time of day
      city.update(eye); await sleep(16);
      if (draft && performance.now() > soon && city.grounded && !city.settled) { city.update(eye, true); if (!await this.expose(x0, z0, size, px, 4, rest)) return null; draft(this.cut(x0, z0, size, px, 4)); soon = performance.now() + 800; }
    } while (!city.settled && performance.now() - t0 < 60000);
    if (!city.settled) city.update(eye, true); // not all of it came: what did is shown
    return await this.expose(x0, z0, size, px, TAKES, () => { if (after) city.ahead(after); return rest(); }) ? this.cut(x0, z0, size, px, 2) : null;
  }
  private async expose(x0: number, z0: number, size: number, px: number, takes: number, rest: () => Promise<boolean>): Promise<boolean> {
    const { camera: c, renderer: r, post, scenery: s } = this, x = x0 + size / 2, z = z0 + size / 2;
    // as little depth as there is, for fine shadows
    let low = Infinity, high = -Infinity;
    const cell = 17280 / (s.size - 1), at = (v: number) => Math.max(0, Math.min(s.size - 1, Math.round((v + 8640) / cell)));
    for (let j = at(z0) - 1; j <= at(z0 + size) + 1; j++) for (let i = at(x0) - 1; i <= at(x0 + size) + 1; i++) { const h = s.height[Math.max(0, Math.min(s.size - 1, j)) * s.size + Math.max(0, Math.min(s.size - 1, i))]; low = Math.min(low, h); high = Math.max(high, h); }
    const mid = (low + high) / 2, wide = px + 2 * RIM;
    c.position.set(x, mid + HIGH, -z); c.rotation.set(-Math.PI / 2, 0, 0); c.aspect = 1; c.fov = 2 * Math.atan(size * wide / px / 2 / HIGH) * 180 / Math.PI;
    c.near = HIGH - (high - mid) - 450; c.far = HIGH + (mid - low) + 40; c.updateProjectionMatrix(); c.updateMatrixWorld();
    const cast = this.sun.shadow; cast.camera.far = c.far; cast.bias = -0.15 / (2 * HIGH);
    if (this.canvas.width !== wide) { r.setSize(wide, wide, false); post.resize(wide, wide, wide, wide); }
    post.forget(); post.count = 0; this.takes = takes;
    let last = performance.now(), run = 0;
    for (let i = 1; i <= takes; i++) {
      this.lamp(i); r.shadowMap.needsUpdate = true; post.render(r, this.scene, c, false);
      r.getContext().flush();
      if (++run < this.burst && i < takes) continue;
      run = 0; if (!await rest()) return false; shared.night.value = this.night;
      const now = performance.now(), took = now - last; last = now;
      this.burst = took < 25 ? Math.min(8, this.burst + 1) : took > 50 ? Math.max(1, this.burst >> 1) : this.burst;
    }
    post.present(r, new T.Scene(), c, this.night);
    if (this.lost) throw new Error('the graphics card let go'); // a black picture must not be kept
    return true;
  }
  /** what was exposed, in four, `less` times smaller */
  private cut(x0: number, z0: number, size: number, px: number, less: number): OffscreenCanvas[] {
    const inside = (a: number) => Math.max(0, Math.min(px, a / size * px)), l = inside(-HALF - x0), t = inside(z0 + size - HALF), w = px / 2;
    return [0, 1, 2, 3].map((i) => {
      const g = new OffscreenCanvas(px / less, px / less).getContext('2d')!;
      g.scale(2 / less, 2 / less); g.translate(-(i & 1) * w, -(i >> 1) * w); g.beginPath(); g.rect(l, t, inside(HALF - x0) - l, inside(z0 + size + HALF) - t); g.clip(); // nothing beyond the edge of the map
      g.drawImage(this.canvas, -RIM, -RIM);
      return g.canvas;
    });
  }
}
