// The satellite map's pictures: squares of the city from straight above, taken with the street view's models and light.
import * as T from 'three';
import { HALF } from '../geo';
import type { CityScene } from './city';
import { shared } from './materials';
import { Street } from './view';

/** From this far up, metres, every picture sees things from the same side: a tower cut by the edge of one goes on in the next. */
const HIGH = 60000;
/** pictures added up for one, and the pixels taken beyond its edges, so that a light's glow reaches across them */
const TAKES = 32, RIM = 16;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Above extends Street {
  private night = 0; private cut = document.createElement('canvas');
  constructor(scenery: CityScene, hour: number) {
    super(document.createElement('div'), scenery, { x: 0, z: 0, heading: 0, hour }, () => {});
    this.renderer.setPixelRatio(1); this.post.round = 0; this.post.punch = 0.93; this.sky.visible = false; this.scene.fog = null; this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.night = shared.night.value;
  }
  override async open(): Promise<boolean> { await this.city.open(true); return true; }
  override setHour(h: number) { this.sky.visible = true; super.setHour(h); this.sky.visible = false; this.scene.fog = null; this.night = shared.night.value; this.renderer.toneMappingExposure *= 1 + 1.6 * this.night; /* a longer look at the dark */
    // through all that air the sun is what counts: deep shadows, only a little blue
    const day = 1 - this.night; for (const c of this.dome) c.lerp(new T.Color(1, 1, 1).multiplyScalar(0.21 * c.r + 0.72 * c.g + 0.07 * c.b), 0.6 * day).multiplyScalar(1 - 0.25 * day); this.sunlight.color.lerp(new T.Color(1, 0.89, 0.74), day); this.renderer.toneMappingExposure *= 1 - 0.18 * day; }

  /** The square whose south-west corner is x0, z0, `size` metres wide, as an image of px by px pixels. `rest` is awaited
   * between the steps: the map goes first. Null when `rest` says that nobody wants it any more. */
  async photo(x0: number, z0: number, size: number, px: number, rest: () => Promise<boolean>): Promise<Blob | null> {
    const { city, camera: c, renderer: r, post, scenery: s } = this, fine = size / px, half = size / 2, x = x0 + half, z = z0 + half, eye = new T.Vector3(x, 0, -z), t0 = performance.now();
    city.above = { half, fine }; city.refresh();
    do {
      if (!await rest()) return null;
      shared.night.value = this.night; // the street view may have been open at another time of day
      city.update(eye); await sleep(30);
    } while (!city.settled && performance.now() - t0 < 60000);

    // as little depth as there is, for fine shadows
    let low = Infinity, high = -Infinity;
    const cell = 17280 / (s.size - 1), at = (v: number) => Math.max(0, Math.min(s.size - 1, Math.round((v + 8640) / cell)));
    for (let j = at(z0) - 1; j <= at(z0 + size) + 1; j++) for (let i = at(x0) - 1; i <= at(x0 + size) + 1; i++) { const h = s.height[Math.max(0, Math.min(s.size - 1, j)) * s.size + Math.max(0, Math.min(s.size - 1, i))]; low = Math.min(low, h); high = Math.max(high, h); }
    const mid = (low + high) / 2, wide = px + 2 * RIM;
    c.position.set(x, mid + HIGH, -z); c.rotation.set(-Math.PI / 2, 0, 0); c.aspect = 1; c.fov = 2 * Math.atan(size * wide / px / 2 / HIGH) * 180 / Math.PI;
    c.near = HIGH - (high - mid) - 450; c.far = HIGH + (mid - low) + 40; c.updateProjectionMatrix(); c.updateMatrixWorld();
    const cast = this.sun.shadow; cast.camera.far = c.far; cast.bias = -0.15 / (2 * HIGH);
    if (this.canvas.width !== wide) { r.setSize(wide, wide, false); post.resize(wide, wide, wide, wide); this.cut.width = this.cut.height = px; }
    post.forget(); post.count = 0;
    for (let i = 0; i <= TAKES; i++) {
      this.lamp(i); r.shadowMap.needsUpdate = true; post.render(r, this.scene, c, !i);
      if (i % 2) { r.getContext().flush(); if (!await rest()) return null; shared.night.value = this.night; }
    }
    post.present(r, new T.Scene(), c, this.night);
    const g = this.cut.getContext('2d')!, inside = (a: number) => Math.max(0, Math.min(px, a / fine)), l = inside(-HALF - x0), t = inside(z0 + size - HALF);
    g.clearRect(0, 0, px, px); g.save(); g.beginPath(); g.rect(l, t, inside(HALF - x0) - l, inside(z0 + size + HALF) - t); g.clip(); // nothing beyond the edge of the map
    g.drawImage(this.canvas, -RIM, -RIM); g.restore();
    return new Promise((ok, no) => this.cut.toBlob((b) => b ? ok(b) : no(new Error('no picture')), 'image/webp', 0.9));
  }
}
