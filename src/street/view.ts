// The street view: the city as its models look, from where a person would stand.
import * as T from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { City, type CityScene } from './city';
import { shared } from './materials';
import { Post } from './post';

const EYE = 1.7;
export interface Place { x: number; z: number; heading: number; pitch?: number; hour?: number }

export class Street {
  readonly canvas = document.createElement('canvas');
  readonly renderer: T.WebGLRenderer; readonly scene = new T.Scene(); readonly camera = new T.PerspectiveCamera(65, 1, 0.2, 9000);
  readonly city: City;
  private post = new Post(); private sky = new Sky(); private sun = new SunLight(0xffffff, 3); private fill = new T.HemisphereLight(0xdce4ee, 0x968c7c, 1); private env: T.PMREMGenerator; private envMap: T.WebGLRenderTarget | null = null;
  heading: number; pitch: number; hour = 15;
  readonly pos = new T.Vector3(); readonly keys = new Set<string>(); private last = 0; private frame = 0; private size = new ResizeObserver(() => this.resize());
  private target: T.Vector3 | null = null; private shaded = ''; private shade = 0; private times: number[] = [];
  constructor(private host: HTMLElement, readonly scenery: CityScene, place: Place, progress: () => void) {
    this.renderer = new T.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: 'high-performance' });
    const r = this.renderer;
    r.setPixelRatio(Math.min(1.5, devicePixelRatio)); r.shadowMap.enabled = true; r.shadowMap.autoUpdate = false; r.shadowMap.type = T.PCFShadowMap; r.toneMapping = T.AgXToneMapping;
    host.append(this.canvas);
    this.city = new City(scenery, r, progress);
    this.env = new T.PMREMGenerator(r);
    this.sky.scale.setScalar(8000);
    // the sky model is black without a sun: a blue hour, then stars
    this.sky.material.fragmentShader = this.sky.material.fragmentShader.replace('gl_FragColor = vec4( texColor, 1.0 );', `
      float up = max(direction.y, 0.), dusk = smoothstep(.12, -.12, vSunDirection.y), late = smoothstep(-.05, -.3, vSunDirection.y);
      vec3 blue = mix(vec3(.16, .2, .32), vec3(.012, .024, .07), pow(up, .45)), glow = vec3(.75, .3, .1) * pow(1. - up, 9.) * max(0., dot(normalize(direction.xz), normalize(vSunDirection.xz + 1e-4)) * .5 + .5);
      vec3 q = floor(direction * 160.), off = fract(direction * 160.) - .5; float star = fract(sin(dot(q, vec3(12.99, 78.23, 37.72))) * 43758.55);
      texColor += dusk * (blue * mix(1., .16, late) + glow * (1. - late)) + late * smoothstep(.993, 1., star) * smoothstep(.22, .05, length(off)) * smoothstep(.02, .3, up) * 1.4;
      gl_FragColor = vec4( texColor, 1.0 );`);
    const cast = this.sun.shadow; this.sun.castShadow = true; cast.mapSize.set(2048, 2048); cast.camera.near = 1; cast.camera.far = 260; cast.bias = -0.0004; cast.normalBias = 0.03;
    this.sky.renderOrder = 9000;
    this.scene.add(this.sky, this.fill, this.sun, this.city.group);
    this.heading = place.heading; this.pitch = place.pitch ?? 0;
    this.pos.set(place.x, 0, -place.z);
    this.setHour(place.hour ?? 15);
    this.size.observe(host); this.resize();
  }
  /** stands on the nearest road, looking along it the way that is closest to where one looked */
  async open() {
    await this.city.open();
    if (this.frame === -1) return; // closed while it loaded
    const near = this.city.street(this.pos.x, -this.pos.z, 60);
    if (near) { this.pos.x = near.x; this.pos.z = -near.z; this.heading = near.heading + (Math.cos(near.heading - this.heading) < 0 ? Math.PI : 0); }
    this.pos.y = this.city.floor(this.pos.x, -this.pos.z, 1e5); this.frame = requestAnimationFrame(this.draw);
  }
  close() { cancelAnimationFrame(this.frame); this.frame = -1; this.size.disconnect(); this.city.close(); this.envMap?.dispose(); this.env.dispose(); this.post.dispose(); this.renderer.dispose(); this.canvas.remove(); }
  private resize() { const { clientWidth: w, clientHeight: h } = this.host; if (!w || !h) return; this.renderer.setSize(w, h, false); this.post.resize(this.canvas.width, this.canvas.height); this.camera.aspect = w / h; this.camera.fov = w < h ? 80 : 65; this.camera.updateProjectionMatrix(); }

  setHour(h: number) {
    this.hour = h;
    // a sun that rises in the east at 6 and stands 55 degrees high at noon; three's z points south
    const t = (h - 6) / 12 * Math.PI, up = Math.sin(t) * Math.sin(55 * Math.PI / 180), dir = new T.Vector3(Math.cos(t), up, Math.sin(t) * 0.57).normalize(), day = T.MathUtils.smoothstep(dir.y, -0.08, 0.25);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 4; u.rayleigh.value = 1.4 + (1 - day) * 1.6; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8; u.sunPosition.value.copy(dir); if (u.cloudCoverage) u.cloudCoverage.value = 0.42;
    const low = dir.y <= 0.03, warm = T.MathUtils.smoothstep(dir.y, 0, 0.45);
    this.sun.position.copy(low ? new T.Vector3(-dir.x, 0.6, -0.5).normalize() : dir).multiplyScalar(100);
    this.sun.color.setRGB(1, 0.62 + 0.33 * warm, 0.35 + 0.5 * warm); if (low) this.sun.color.setRGB(0.55, 0.68, 1);
    this.sun.intensity = low ? 0.45 : 0.8 + 4 * warm;
    shared.night.value = 1 - T.MathUtils.smoothstep(dir.y, -0.02, 0.22);
    this.renderer.toneMappingExposure = 1.15 + 0.6 * (1 - day);
    u.showSunDisc && (u.showSunDisc.value = 0);
    const s = this.scene2();
    this.envMap?.dispose(); this.envMap = this.env.fromScene(s, 0, 0.1, 9000); this.scene.add(this.sky);
    u.showSunDisc && (u.showSunDisc.value = 1);
    this.scene.environment = this.envMap.texture; this.scene.environmentIntensity = 0.13; this.fill.intensity = 0.3 + 1.1 * day; this.city.refresh();
    // distant things fade into the sky just above the horizon, away from the sun
    const rt = new T.WebGLRenderTarget(16, 1, { type: T.FloatType }), eye = new T.PerspectiveCamera(2, 60, 1, 20000), px = new Float32Array(64);
    eye.lookAt(-dir.x, 0.045, -dir.z); this.renderer.setRenderTarget(rt); this.renderer.render(this.scene2(), eye); this.renderer.readRenderTargetPixels(rt, 0, 0, 16, 1, px); this.renderer.setRenderTarget(null); rt.dispose(); this.scene.add(this.sky);
    const mean = [0, 1, 2].map((c) => { let n = 0; for (let i = 0; i < 16; i++) n += px[4 * i + c] / 16; return n; }), haze = new T.Color(mean[0], mean[1], mean[2]).multiplyScalar(0.9);
    this.scene.fog = new T.FogExp2(haze, 0.0004);
  }

  /** the sky alone, around the origin */
  private scene2() { const s = new T.Scene(); this.sky.position.set(0, 0, 0); s.add(this.sky); return s; }
  look(dx: number, dy: number) { this.heading += dx; this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch + dy)); }
  /** draws fewer pixels on a computer that can't keep up */
  private pace(dt: number) {
    if (this.city.loading || dt >= 0.1) { this.times.length = 0; return; }
    if (this.times.push(dt) < 60) return;
    const mid = this.times.sort((a, b) => a - b)[30], now = this.renderer.getPixelRatio();
    this.times.length = 0;
    if (mid > 0.024 && now > 0.6) { this.renderer.setPixelRatio(Math.max(0.6, now * 0.8)); this.resize(); }
  }
  zoom(by: number) { this.camera.fov = Math.max(20, Math.min(85, this.camera.fov * by)); this.camera.updateProjectionMatrix(); }
  /** walks to the ground seen at a point of the picture (-1 to 1), at most 90 m at a time */
  goTo(x: number, y: number) {
    const from = this.camera.position, to = new T.Vector3(x, y, 0.5).unproject(this.camera).sub(from).normalize(), p = new T.Vector3();
    for (let d = 1; d <= 90; d += 0.5) { p.copy(from).addScaledVector(to, d); if (p.y <= this.city.floor(p.x, -p.z, p.y)) break; }
    this.target = p.clone();
  }
  private walk(dt: number) {
    const k = this.keys, f = (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0), r = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0), turn = (k.has('arrowright') ? 1 : 0) - (k.has('arrowleft') ? 1 : 0);
    this.heading += turn * dt * 1.6;
    if (this.target) {
      const dx = this.target.x - this.pos.x, dz = this.target.z - this.pos.z, d = Math.hypot(dx, dz), v = Math.min(d, Math.max(6, d * 3) * dt);
      if (f || r || d < 0.3) this.target = null; else { this.pos.x += dx / d * v; this.pos.z += dz / d * v; }
    }
    if (f || r) { const v = (k.has('shift') ? 26 : 7) * dt / Math.hypot(f, r), s = Math.sin(this.heading), c = Math.cos(this.heading); this.pos.x += (s * f + c * r) * v; this.pos.z += (-c * f + s * r) * v; }
    const y = this.city.floor(this.pos.x, -this.pos.z, this.pos.y); this.pos.y += (y - this.pos.y) * Math.min(1, dt * 8);
  }
  private draw = (now: number) => {
    if (this.frame === -1) return;
    const dt = Math.min(0.1, (now - this.last) / 1000); this.last = now;
    this.walk(dt); shared.time.value += dt;
    this.camera.position.set(this.pos.x, this.pos.y + EYE, this.pos.z);
    this.camera.rotation.set(this.pitch, -this.heading, 0, 'YXZ');
    this.sky.position.copy(this.camera.position);
    if (this.city.update(this.camera.position)) this.shade = 0;
    // the sun stands still, so its shadows only change with the view: every third frame of a movement is enough
    const at = `${this.pos.x.toFixed(2)} ${this.pos.z.toFixed(2)} ${this.heading.toFixed(3)} ${this.pitch.toFixed(3)} ${this.camera.fov.toFixed(1)} ${this.camera.aspect.toFixed(3)} ${this.hour}`;
    if (at !== this.shaded && ++this.shade >= 3 || !this.shade) { this.renderer.shadowMap.needsUpdate = true; this.shaded = at; this.shade = 1; }
    this.pace(dt);
    this.post.render(this.renderer, this.scene, this.camera, shared.night.value);
    this.frame = requestAnimationFrame(this.draw);
  };
}
