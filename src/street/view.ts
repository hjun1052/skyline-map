// The street view: the city as its models look, from where a person would stand.
import * as T from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { City, type CityScene, LEAVES } from './city';
import { shared, wear } from './materials';
import { Post, spread } from './post';
import { Glide, wrap, type Exit, type Leg, type Spot } from './streets';

/** the camera's height, as on the car's roof; the arrows lie in a circle in front of it, so that every one is in the picture */
const EYE = 2.4, AHEAD = 7, ROUND = 1.9;
/** how many pictures are added up while one stands still, and the pixels drawn while moving, per one of the page */
const STILL = 64, DENSE = 1.5;
/** the places in the sky light comes from while standing still: evenly over the dome, each picture from another one */
const DOME = Array.from({ length: STILL * 3 / 4 }, (_, i) => { const y = 0.1 + 0.9 * (i + 0.5) / (STILL * 3 / 4), a = i * 2.39996, w = Math.sqrt(1 - y * y); return new T.Vector3(Math.cos(a) * w, y, Math.sin(a) * w); });
/** how strong the sky is against the sun */
const SKY = 0.85;
/** how much of the sky one sees from a usual spot in a street */
const OPEN = 0.7;
const UP = new T.Vector3(0, 1, 0), v3 = new T.Vector3(), still = matchMedia('(prefers-reduced-motion: reduce)');
type Aim = { exit: Exit } | { legs: Leg[] };
export interface Place { x: number; z: number; heading: number; pitch?: number; hour?: number }

/** a white shape lying on the road, seen through whatever is in front */
function mark(shape: T.BufferGeometry, opacity: number) {
  const m = new T.Mesh(shape, new T.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: T.DoubleSide }));
  m.renderOrder = 9500; return m;
}
const flat = (g: T.BufferGeometry) => g.rotateX(-Math.PI / 2);
const chevron = (r: number) => { const w = 1.15 + r, k = r * Math.SQRT2; return flat(new T.ShapeGeometry(new T.Shape([[0, 0.85 + k], [w, 0.85 + k - w], [w, 0.2 - k - w], [0, 0.2 - k], [-w, 0.2 - k - w], [-w, 0.85 + k - w]].map(([x, y]) => new T.Vector2(x, y))))); };
const CHEVRON = chevron(0), RIM = chevron(0.09);

const SHADE = Object.assign(mark(CHEVRON, 0.35).material, { color: new T.Color(0x000000) });

export class Street {
  readonly canvas = document.createElement('canvas');
  readonly renderer: T.WebGLRenderer; readonly scene = new T.Scene(); readonly camera = new T.PerspectiveCamera(65, 1, 0.2, 9000);
  readonly city: City;
  protected post = new Post(); protected sky = new Sky(); protected sun = new SunLight(0xffffff, 3); private fill = new T.HemisphereLight(0xdce4ee, 0x968c7c, 1); private glow = new T.LightProbe(); private env: T.PMREMGenerator; private envMap: T.WebGLRenderTarget | null = null;
  heading: number; pitch: number; hour = 15;
  readonly pos = new T.Vector3(); readonly keys = new Set<string>(); private last = 0; private frame = 0; private size = new ResizeObserver(() => this.resize());
  /** where on which street one stands, or is on the way to */
  spot: Spot | null = null;
  /** the pointer over the picture (-1 to 1), null when it is elsewhere */
  mouse: [number, number] | null = null; private aim: Aim | null = null; private aimed = '';
  private glide = new Glide(); private fastest = 14; private along: number | null = null; private legs: Leg[] = []; private jump = new T.Vector3(); private ease = 0;
  private arrows = new T.Group(); private ring = mark(flat(new T.RingGeometry(0.75, 1.15, 40)), 0.75); private exits: Exit[] = [];
  private shaded = ''; private shade = 0; private toSun = new T.Vector3(); protected sunlight = { color: new T.Color(), intensity: 0 }; protected dome: T.Color[] = []; private ambient = 1;
  private cube = new T.CubeCamera(0.5, 3000, new T.WebGLCubeRenderTarget(512, { type: T.HalfFloatType })); private seen = new T.Vector3(NaN); private face = 0;
  private over = new T.Scene(); private shown = ''; private scale = 1; private times: number[] = []; private slow = Infinity;
  constructor(private host: HTMLElement, readonly scenery: CityScene, place: Place, progress: () => void, private moved: () => void = () => {}) {
    this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    const r = this.renderer;
    r.setPixelRatio(Math.min(2, devicePixelRatio)); r.shadowMap.enabled = true; r.shadowMap.autoUpdate = false; r.shadowMap.type = T.PCFShadowMap; r.toneMapping = T.AgXToneMapping;
    host.append(this.canvas);
    this.city = new City(scenery, r, progress);
    this.env = new T.PMREMGenerator(r); this.camera.layers.enable(LEAVES); wear(r);
    this.sky.scale.setScalar(8000);
    // the sky model is black without a sun: a blue hour, then stars
    this.sky.material.fragmentShader = this.sky.material.fragmentShader.replace('i < 4;', 'i < 8;').replace('amplitude *= 0.5;', 'amplitude *= 0.56;')
      .replace('cloudColor *= max( dayFactor, 0.03 );', 'cloudColor = mix( vec3( dot( cloudColor, vec3( .33 ) ) ), cloudColor, .3 ) * max( dayFactor, 0.03 );')
      .replace('gl_FragColor = vec4( texColor, 1.0 );', `
      float up = max(direction.y, 0.), dusk = smoothstep(.12, -.12, vSunDirection.y), late = smoothstep(-.05, -.3, vSunDirection.y);
      vec3 blue = mix(vec3(.16, .2, .32), vec3(.012, .024, .07), pow(up, .45)), glow = vec3(.75, .3, .1) * pow(1. - up, 9.) * max(0., dot(normalize(direction.xz), normalize(vSunDirection.xz + 1e-4)) * .5 + .5);
      vec3 q = floor(direction * 160.), off = fract(direction * 160.) - .5; float star = fract(sin(dot(q, vec3(12.99, 78.23, 37.72))) * 43758.55);
      texColor += dusk * (blue * mix(1., .16, late) + glow * (1. - late)) + late * smoothstep(.993, 1., star) * smoothstep(.22, .05, length(off)) * smoothstep(.02, .3, up) * 1.4;
      gl_FragColor = vec4( texColor, 1.0 );`);
    const cast = this.sun.shadow; this.sun.castShadow = true; cast.mapSize.set(2048, 2048); cast.camera.near = 1; cast.camera.far = 260; cast.bias = -0.0004; cast.normalBias = 0.03;
    this.sky.renderOrder = 9000;
    this.scene.add(this.sky, this.fill, this.glow, this.sun, this.city.group);
    this.heading = place.heading; this.pitch = place.pitch ?? 0;
    this.pos.set(place.x, 0, -place.z);
    this.setHour(place.hour ?? 15);
    this.size.observe(host); this.resize();
  }
  /** stands on the nearest street, looking along it the way that is closest to where one looked; false when there is none */
  async open(): Promise<boolean> {
    await this.city.open();
    if (this.frame === -1) return true; // closed while it loaded
    if (!this.stand(this.pos.x, -this.pos.z, 250)) return false;
    this.over.add(this.arrows, this.ring);
    this.frame = requestAnimationFrame(this.draw);
    return true;
  }
  /** moves to the street nearest to a place, if there is one within reach */
  stand(px: number, pz: number, reach: number): boolean {
    const { streets } = this.city, spot = this.city.nearest([px, NaN, pz], reach);
    if (!spot) return false;
    const exit = streets.toward(spot, this.heading, 9)!, [x, y, z] = streets.points(streets.step(spot, exit, 1), this.scenery.leftHand)[0];
    this.glide.stop(); this.jump.set(0, 0, 0); this.ease = 0; this.along = null;
    this.spot = spot; this.heading = exit.heading; this.pos.set(x, y, -z);
    return true;
  }
  close() { cancelAnimationFrame(this.frame); this.frame = -1; this.size.disconnect(); this.city.close(); this.envMap?.dispose(); this.env.dispose(); this.cube.renderTarget.dispose(); this.post.dispose(); this.renderer.dispose(); this.canvas.remove(); }
  private resize() { const { clientWidth: w, clientHeight: h } = this.host; if (!w || !h) return; this.renderer.setSize(w, h, false); const k = this.scale * Math.min(1, DENSE / this.renderer.getPixelRatio()); this.post.resize(Math.round(this.canvas.width * k), Math.round(this.canvas.height * k), this.canvas.width, this.canvas.height); this.shown = ''; this.camera.aspect = w / h; this.camera.fov = w < h ? 80 : 65; this.camera.updateProjectionMatrix(); }

  setHour(h: number) {
    this.hour = h; this.post.forget();
    // a sun that rises in the east at 6 and stands 55 degrees high at noon; three's z points south
    const t = (h - 6) / 12 * Math.PI, up = Math.sin(t) * Math.sin(55 * Math.PI / 180), dir = new T.Vector3(Math.cos(t), up, Math.sin(t) * 0.57).normalize(), day = T.MathUtils.smoothstep(dir.y, -0.08, 0.25);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 4; u.rayleigh.value = 1.4 + (1 - day) * 1.6; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8; u.sunPosition.value.copy(dir); if (u.cloudCoverage) u.cloudCoverage.value = 0.42;
    const low = dir.y <= 0.03, warm = T.MathUtils.smoothstep(dir.y, 0, 0.45);
    this.toSun.copy(low ? new T.Vector3(-dir.x, 0.6, -0.5).normalize() : dir); this.sun.position.copy(this.toSun).multiplyScalar(100);
    this.sun.color.setRGB(1, 0.62 + 0.33 * warm, 0.35 + 0.5 * warm); if (low) this.sun.color.setRGB(0.55, 0.68, 1);
    this.sun.intensity = low ? 0.45 : 0.8 + 4 * warm;
    shared.night.value = 1 - T.MathUtils.smoothstep(dir.y, -0.02, 0.22);
    this.renderer.toneMappingExposure = 1.5 + 0.05 * (1 - warm) + 0.35 * (1 - day);
    u.showSunDisc && (u.showSunDisc.value = 0);
    const s = this.scene2();
    // until the first picture all round is taken, windows reflect grey houses across the street, not a bright haze under the horizon
    const across = new T.Mesh(new T.SphereGeometry(5000, 24, 12, 0, 2 * Math.PI, 1.2), new T.MeshBasicMaterial({ color: new T.Color(0.2, 0.21, 0.22).multiplyScalar(0.05 + 0.95 * day), side: T.BackSide, fog: false })); s.add(across);
    this.envMap?.dispose(); this.envMap = this.env.fromScene(s, 0, 0.1, 9000, { size: 512 }); /* the size of the pictures taken all round: another one would mean new shaders */ this.scene.add(this.sky);
    s.remove(across); across.geometry.dispose(); across.material.dispose(); u.showSunDisc && (u.showSunDisc.value = 1);
    this.scene.environment = this.envMap.texture; this.scene.environmentIntensity = 0.13 + 0.12 * day * (1 - warm); this.ambient = 0.3 + 1.1 * day; this.sunlight = { color: this.sun.color.clone(), intensity: this.sun.intensity }; this.seen.setScalar(NaN); this.city.refresh();
    // distant things fade into the sky just above the horizon, away from the sun
    const rt = new T.WebGLRenderTarget(16, 1, { type: T.FloatType }), eye = new T.PerspectiveCamera(2, 60, 1, 20000), px = new Float32Array(64), sky = this.scene2();
    // the colour of every place light comes from
    const spots = new T.WebGLRenderTarget(DOME.length, 1, { type: T.FloatType }), cs = new Float32Array(4 * DOME.length), one = new T.PerspectiveCamera(12, 1, 1, 20000), clear = this.renderer.autoClear;
    spots.scissorTest = true; this.renderer.autoClear = false;
    DOME.forEach((d, i) => { one.lookAt(d); spots.viewport.set(i, 0, 1, 1); spots.scissor.set(i, 0, 1, 1); this.renderer.setRenderTarget(spots); this.renderer.render(sky, one); });
    this.renderer.autoClear = clear; this.renderer.readRenderTargetPixels(spots, 0, 0, DOME.length, 1, cs); spots.dispose();
    // a camera's white balance takes half the blue out of the shade
    this.dome = DOME.map((_, i) => { const c = [0, 1, 2].map((k) => Math.min(6, cs[4 * i + k])), g = 0.21 * c[0] + 0.72 * c[1] + 0.07 * c[2]; return new T.Color(...c.map((v) => v * 0.45 + g * 0.55) as [number, number, number]); });
    // the same light all at once: what falls on a surface facing any way
    const sh = this.glow.sh.zero(), band = new Array<number>(9);
    DOME.forEach((d, i) => { T.SphericalHarmonics3.getBasisAt(d, band); band.forEach((b, k) => sh.coefficients[k].addScaledVector(v3.setFromColor(this.dome[i]), b * SKY * 2 * Math.PI / DOME.length)); });
    eye.lookAt(-dir.x, 0.045, -dir.z); this.renderer.setRenderTarget(rt); this.renderer.render(sky, eye); this.renderer.readRenderTargetPixels(rt, 0, 0, 16, 1, px); this.renderer.setRenderTarget(null); rt.dispose(); this.scene.add(this.sky);
    const mean = [0, 1, 2].map((c) => { let n = 0; for (let i = 0; i < 16; i++) n += px[4 * i + c] / 16; return n; }), haze = new T.Color(mean[0], mean[1], mean[2]).multiplyScalar(0.9);
    this.scene.fog = new T.FogExp2(haze, 0.0004);
  }

  /** one of the lights of a picture. While moving: the sun, and all of the sky at once, without its shadows. Standing still, every fourth picture has the sun, from
   * somewhere on its face, and the others one place of the sky each, with its shadows: added up that is how daylight falls into a street */
  protected takes = STILL;
  protected lamp(n: number) {
    const { sun, fill, toSun, sunlight } = this, m = n - 1, k = m - 1 - Math.floor(m / 4);
    fill.intensity = this.ambient; fill.color.setHex(0xdce4ee).multiplyScalar(0.22); fill.groundColor.setHex(0x968c7c).multiplyScalar(0.8);
    this.glow.intensity = n ? 0 : OPEN; shared.glint.value = n && m % 4 ? 0 : 1;
    if (!n || m % 4 === 0) {
      if (n) sun.position.set(1, 0, 0).applyAxisAngle(UP, m * 2.4).multiplyScalar(Math.sqrt(spread(m / 4 + 1, 2)) * 0.9).addScaledVector(toSun, 100); else sun.position.copy(toSun).multiplyScalar(100);
      sun.color.copy(sunlight.color); sun.intensity = sunlight.intensity * (n ? 4 : 1);
    } else {
      const i = this.takes === STILL ? k * 29 % DOME.length : Math.floor((k + 0.5) * DOME.length * 4 / 3 / this.takes); // few of them: spread evenly over all heights
      sun.position.copy(DOME[i]).multiplyScalar(100); sun.color.copy(this.dome[i]); sun.intensity = 2 * Math.PI * 4 / 3 * SKY;
    }
  }
  /** takes a picture all round, one side at a time, for windows to reflect; true while at it */
  private around(): boolean {
    const { cube, renderer: r, camera } = this;
    if (this.seen.distanceTo(camera.position) < 6) return false;
    if (cube.coordinateSystem !== r.coordinateSystem) { cube.coordinateSystem = r.coordinateSystem; cube.updateCoordinateSystem(); }
    cube.position.copy(camera.position); cube.updateMatrixWorld();
    // without the sun itself: its glint on a window comes from the light
    const disc = this.sky.material.uniforms.showSunDisc; disc.value = 0;
    r.shadowMap.needsUpdate = true; r.setRenderTarget(cube.renderTarget, this.face); r.render(this.scene, cube.children[this.face] as T.Camera); r.setRenderTarget(null); disc.value = 1;
    if (++this.face < 6) return true;
    this.face = 0; this.seen.copy(camera.position);
    this.envMap?.dispose(); this.envMap = this.env.fromCubemap(cube.renderTarget.texture); this.scene.environment = this.envMap.texture;
    return true;
  }

  /** the sky alone, around the origin */
  private scene2() { const s = new T.Scene(); this.sky.position.set(0, 0, 0); s.add(this.sky); return s; }
  look(dx: number, dy: number) { this.ease = 0; this.heading += dx; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy)); }
  /** draws fewer pixels while moving on a computer that can't keep up, unless that makes no difference: then it is the screen that is slow */
  private pace(dt: number) {
    if (this.city.busy || dt >= 0.1) { this.times.length = 0; return; }
    if (this.times.push(dt) < 60) return;
    const mid = this.times.sort((a, b) => a - b)[30];
    this.times.length = 0;
    if (mid < 0.024) return;
    if (mid > this.slow * 0.92) { this.scale = 1; this.slow = 0; } else if (this.slow && this.scale > 0.5) { this.slow = mid; this.scale *= 0.8; } else return;
    this.resize();
  }
  zoom(by: number) { this.camera.fov = Math.max(20, Math.min(85, this.camera.fov * by)); this.camera.updateProjectionMatrix(); }
  /** what a click at a point of the picture leads to: an arrow, or the street seen there */
  private pick(x: number, y: number): Aim | null {
    const { city } = this, from = this.camera.position, to = new T.Vector3(x, y, 0.5).unproject(this.camera).sub(from).normalize(), p = new T.Vector3();
    if (to.y < 0 && !this.glide.left) {
      p.copy(from).addScaledVector(to, EYE / -to.y);
      let best = 1.1, hit = -1;
      this.arrows.children.forEach((a, i) => { const d = Math.hypot(a.position.x - p.x, a.position.z - p.z); if (d < best) { best = d; hit = i; } });
      if (hit >= 0) return { exit: this.exits[hit] };
    }
    for (let d = 1; d <= 130; d += Math.max(0.5, d * 0.03)) {
      p.copy(from).addScaledVector(to, d);
      const floor = city.floor(p.x, -p.z, p.y);
      if (p.y > floor) continue;
      // along the streets, and no long way round to one that is only seen from here
      const spot = city.nearest([p.x, floor, -p.z], 25), legs = spot && city.streets.route(this.here(), spot, 25 + d * 1.6);
      return legs?.length ? { legs } : null;
    }
    return null;
  }
  /** the place on the street one is passing */
  private here(): Spot { return this.glide.left && this.city.streets.nearest([this.pos.x, this.pos.y, -this.pos.z], this.legs.map((l) => l.seg), 40)?.spot || this.spot!; }
  /** follows an arrow or goes to a place that was clicked; false when there is nothing there */
  go(x: number, y: number): boolean {
    const a = this.pick(x, y);
    if (!a) return false;
    if ('exit' in a) this.set(this.city.streets.step(this.spot!, a.exit, 15), 14, this.heading); else this.set(a.legs, 14, this.heading);
    return true;
  }
  /** facing: the way one is to look when setting off, null when that goes on from where one is headed */
  private set(legs: Leg[], fastest: number, facing: number | null) {
    if (!legs.length) return;
    const { streets } = this.city, points = streets.points(legs, this.scenery.leftHand), last = legs[legs.length - 1];
    if (facing !== null) {
      const [x, y, z] = points[0], next = points.find((p) => Math.hypot(p[0] - x, p[2] - z) > 0.5) ?? points[0];
      this.ease = wrap(Math.atan2(next[0] - x, next[2] - z) - facing);
      this.jump.set(x, y, -z).sub(this.pos).negate(); this.along = null; this.legs = legs; this.glide.start(points);
    } else { this.legs = [...this.legs.slice(-4), ...legs]; this.glide.extend(points); }
    this.fastest = Math.max(fastest, this.glide.left / 2.5);
    this.spot = { seg: last.seg, s: last.to };
  }
  private walk(dt: number) {
    const k = this.keys, on = (...l: string[]) => l.some((x) => k.has(x)) ? 1 : 0, f = on('w', 'arrowup') - on('s', 'arrowdown'), turn = on('d', 'arrowright') - on('a', 'arrowleft'), { streets } = this.city;
    if (turn) this.ease = 0;
    this.heading += turn * dt * 1.6;
    if (f) {
      const to = this.heading + (f < 0 ? Math.PI : 0), back = this.glide.left > 0 && this.along !== null && Math.abs(wrap(this.along - to)) > 2;
      if (back) { this.spot = this.here(); this.glide.stop(); }
      if (this.glide.left < 8) { const exit = streets.toward(this.spot!, to, 1.3); if (exit) this.set(streets.step(this.spot!, exit, 9), k.has('shift') ? 28 : 11, this.glide.left ? null : to); }
      if (this.glide.left < 25) this.fastest = k.has('shift') ? 28 : 11;
    }
    const e = this.ease * Math.min(1, dt * 4); this.ease -= e; this.heading += e;
    const m = this.glide.left ? this.glide.move(dt, still.matches ? 1e5 : this.fastest) : null;
    if (m) {
      // the view turns with the street
      if (this.along !== null) { const d = wrap(m.heading - this.along); if (Math.abs(d) < 1) this.heading += d; }
      this.along = m.heading; this.jump.multiplyScalar(still.matches ? 0 : Math.exp(-dt * 3));
      this.pos.set(m.at[0], m.at[1], -m.at[2]).add(this.jump);
      if (!this.glide.left) this.along = null;
    } else if (this.jump.lengthSq() > 1e-6) { const was = this.jump.clone(); this.jump.multiplyScalar(Math.exp(-dt * 6)); this.pos.add(this.jump).sub(was); }
    this.point();
  }
  /** the arrows on the ground, and the ring where a click would lead */
  private point() {
    const at = `${this.spot!.seg} ${this.spot!.s} ${!this.glide.left}`;
    if (at !== this.arrows.name) {
      this.arrows.name = at; this.exits = this.glide.left ? [] : this.city.streets.exits(this.spot!);
      for (const a of this.arrows.children) (a as T.Mesh<T.BufferGeometry, T.Material>).material.dispose();
      this.arrows.clear();
      for (const x of this.exits) { const a = mark(CHEVRON, 0.8), under = new T.Mesh(RIM, SHADE); under.renderOrder = 9400; a.add(under); a.rotation.y = -x.heading; this.arrows.add(a); }
    }
    this.exits.forEach((x, i) => { const a = this.arrows.children[i] as ReturnType<typeof mark>, hot = this.aim && 'exit' in this.aim && this.aim.exit === x; a.position.set(this.pos.x + Math.sin(this.heading) * AHEAD + Math.sin(x.heading) * ROUND, this.pos.y + 0.05, this.pos.z - Math.cos(this.heading) * AHEAD - Math.cos(x.heading) * ROUND); a.scale.setScalar(hot ? 0.8 : 0.62); a.material.opacity = hot ? 1 : 0.8; });
    const key = this.mouse ? `${this.mouse} ${this.pos.x.toFixed(1)} ${this.pos.z.toFixed(1)} ${this.heading.toFixed(3)} ${this.pitch.toFixed(3)} ${this.camera.fov} ${at}` : '';
    if (key !== this.aimed) {
      this.aimed = key; this.aim = this.mouse && this.pick(...this.mouse);
      const l = this.aim && 'legs' in this.aim ? this.aim.legs : null;
      if ((this.ring.visible = !!l)) { const p = this.city.streets.points(l!, this.scenery.leftHand), [x, y, z] = p[p.length - 1]; this.ring.position.set(x, y + 0.05, -z); }
      this.host.style.cursor = this.aim ? 'pointer' : '';
    }
  }
  private draw = (now: number) => {
    if (this.frame === -1) return;
    this.frame = requestAnimationFrame(this.draw);
    const dt = Math.min(0.1, (now - this.last) / 1000), { camera, post, renderer } = this; this.last = now;
    this.walk(dt);
    camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
    camera.rotation.set(this.pitch, -this.heading, 0, 'YXZ');
    this.sky.position.copy(camera.position);
    const more = this.city.update(camera.position) || this.city.busy;
    const at = `${this.pos.x.toFixed(2)} ${this.pos.y.toFixed(2)} ${this.pos.z.toFixed(2)} ${this.heading.toFixed(4)} ${this.pitch.toFixed(4)} ${camera.fov.toFixed(1)} ${camera.aspect.toFixed(3)} ${this.hour}`, same = at === this.shaded && !more;
    if (!same) { this.shaded = at; this.moved(); this.pace(dt); }
    if (!same) this.face = 0;
    if (!same || post.count < STILL) {
      const first = !same;
      // what windows reflect comes first: the pictures after it all have it
      if (same && !post.count) { this.lamp(0); if (this.around()) return; renderer.shadowMap.needsUpdate = true; post.render(renderer, this.scene, camera, true, true); }
      this.lamp(first ? 0 : post.count + 1);
      // while moving, new shadows every third frame are enough
      if (!first || more || ++this.shade >= 3) { renderer.shadowMap.needsUpdate = true; this.shade = first ? 0 : 3; }
      post.render(renderer, this.scene, camera, first);
      if (post.count % 4 === 0) this.shown = '';
    }
    // the picture is finished: only the marks on it can still change
    const marks = `${this.arrows.name} ${this.aimed}`;
    if (this.shown !== marks) { this.shown = marks; post.present(renderer, this.over, camera, shared.night.value); }
  };
}
