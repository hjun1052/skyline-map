// The city's buildings and trees standing on the tilted map, with the models of the player's own game: a layer inside the map's own picture,
// so that things hide each other as they should and the map's names stay in front.
import * as T from 'three';
import type { CustomLayerInterface, CustomRenderMethodInput, Map as GlMap } from 'maplibre-gl';
import { fromLngLat } from '../geo';
import { City, LEAVES, type CityScene } from './city';
import { shared, sunAt, wear } from './materials';

const K = 1 / 40075016.68557849;
/** three's metres (x east, y up, z south) in the map's square world */
const WORLD = new T.Matrix4().set(K, 0, 0, 0.5, 0, 0, K, 0.5, 0, K, 0, 0, 0, 0, 0, 1);
const FLIP = new T.Matrix4().makeScale(1, -1, 1);
/** the closest zoom without models, and how far from the middle of the map there are any, metres */
export const FROM = 15; const FAR = 2500;

/** how things are lit and what they stand on */
export interface Look {
  /** over satellite pictures: the time of day they were taken at; null on a drawn map */
  hour: number | null;
  night: boolean;
  /** the height of the ground where it isn't drawn flat */
  lift: ((x: number, z: number) => number) | null;
}

export class Standing implements CustomLayerInterface {
  readonly id = 'standing'; readonly type = 'custom' as const; readonly renderingMode = '3d' as const;
  private map!: GlMap; private renderer: T.WebGLRenderer | null = null; private city!: City; private timer = 0; private fresh = true;
  private scene = new T.Scene(); private camera = new T.PerspectiveCamera(); private sun = new T.DirectionalLight(); private sky = new T.HemisphereLight(0xe4ecf7, 0xb8b2a6); private toSun = new T.Vector3(); private night = 0; private env: T.WebGLRenderTarget | null = null;
  /** the map has no ground of its own for shadows to fall on; pictures from above have them already */
  private floor = new T.Mesh(new T.PlaneGeometry(20000, 20000).rotateX(-Math.PI / 2), new T.ShadowMaterial({ depthWrite: false }));
  /** the buildings whose boxes are put away */
  private boxed = new Set<number>(); private seen = ''; private still = 0; private shade: { at: T.Vector3; reach: number } | null = null; private late = false;

  /** `drawn`: the buildings the map has */
  constructor(private scenery: CityScene, readonly drawn: Set<number>, private look: Look) {}
  set(look: Look) {
    const { look: l } = this;
    if (l.hour === look.hour && l.night === look.night && !l.lift === !look.lift) return;
    if (this.city && !l.lift !== !look.lift) this.city.relay(look.lift);
    this.look = look; this.fresh = true; this.map?.triggerRepaint();
  }
  /** nothing is still to come */
  get settled() { return !!this.city && this.city.settled && !this.late; }
  /** how many buildings stand there now */
  get count() { return this.boxed.size; }

  /** how far from the middle of the map models stand, metres: further when more of it shows */
  private reach() { const { map } = this; return Math.min(FAR, 1.6 * map.getCanvas().clientHeight / 2 / Math.tan(map.getVerticalFieldOfView() * Math.PI / 360) / (K * 512 * 2 ** map.getZoom())); }
  /** whether models stand on all of a square, given by its south-west corner */
  covers(x0: number, z0: number, size: number) {
    const { lng, lat } = this.map.getCenter(), [x, z] = fromLngLat(lng, lat);
    return Math.hypot(Math.max(x - x0, x0 + size - x), Math.max(z - z0, z0 + size - z)) < this.reach() - 100;
  }

  onAdd(map: GlMap) { this.map = map; }
  /** at the first picture, not when the layer is added: only then does the map expect somebody else to use its graphics context */
  private open(gl: WebGL2RenderingContext) {
    const { map, scene, sun, camera: c } = this, r = this.renderer = new T.WebGLRenderer({ canvas: map.getCanvas(), context: gl, antialias: true }), cast = sun.shadow;
    r.autoClear = false; r.toneMapping = T.ACESFilmicToneMapping; r.shadowMap.enabled = true; r.shadowMap.type = T.PCFShadowMap; r.shadowMap.autoUpdate = false;
    wear(r);
    sun.castShadow = true; cast.mapSize.set(4096, 4096); cast.bias = -0.0006; cast.normalBias = 0.4;
    this.floor.position.y = 0.05; this.floor.receiveShadow = true; this.floor.renderOrder = 1e6;
    c.matrixAutoUpdate = false; c.matrixWorldAutoUpdate = false; c.layers.enable(LEAVES);
    this.city = new City(this.scenery, r, () => {}); this.city.flat = { drawn: this.drawn, lift: this.look.lift, reach: FAR, pixel: 0.001, at: new T.Vector3() }; void this.city.open();
    scene.add(sun, sun.target, this.sky, this.floor, this.city.group);
    this.timer = window.setInterval(() => { if (this.city.busy && map.getZoom() >= FROM || this.late) map.triggerRepaint(); }, 100);
  }
  private light() {
    const { hour, night, lift } = this.look, r = this.renderer!, { sun, sky } = this, a = sunAt(hour ?? (night ? 23 : 11)), n = this.night = a.night, day = 1 - n;
    sun.color.copy(a.color).lerp(new T.Color(1, 1, 1), 0.4 * day); sun.intensity = a.low ? 0.5 : 1.6 + 3.6 * a.warm; sky.intensity = 0.7 + (hour === null ? 3.3 : 2.4) * day; /* pictures from above have deeper shadows than a drawn map */ this.city.leaves(hour === null ? 1 : 1.5); r.toneMappingExposure = 1.1 + 0.35 * day;
    if (hour === null) this.toSun.set(-0.45, 0.75, 0.5).normalize(); else this.toSun.copy(a.to);
    this.floor.visible = hour === null && !lift; this.floor.material.opacity = 0.2 + 0.12 * day;
    // what windows reflect: a pale sky over grey houses
    const pm = new T.PMREMGenerator(r), s = new T.Scene(), dome = new T.Mesh(new T.SphereGeometry(100, 32, 16), new T.ShaderMaterial({ side: T.BackSide, uniforms: { day: { value: 0.1 + 0.9 * day } }, vertexShader: 'varying vec3 at; void main() { at = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: 'varying vec3 at; uniform float day; void main() { float u = normalize(at).y; gl_FragColor = vec4(mix(vec3(.24, .25, .26), mix(vec3(.85, .92, 1.), vec3(.25, .45, .8), smoothstep(0., .8, u)), smoothstep(-.03, .05, u)) * day, 1.); }' }));
    s.add(dome); this.env?.dispose(); this.env = pm.fromScene(s); this.scene.environment = this.env.texture; this.scene.environmentIntensity = 0.06 + 0.29 * day;
    dome.geometry.dispose(); dome.material.dispose(); pm.dispose();
    this.fresh = false; this.shade = null;
  }
  onRemove() {
    clearInterval(this.timer);
    for (const id of this.boxed) this.map.removeFeatureState({ source: 'buildings', id }, 'real');
    if (!this.renderer) return;
    this.city.close(); this.env?.dispose(); this.sun.shadow.dispose(); this.floor.geometry.dispose(); this.floor.material.dispose(); this.renderer.dispose();
  }

  render(gl: WebGL2RenderingContext, a: CustomRenderMethodInput) {
    const { camera: c, map } = this, { width: w, height: h } = map.getCanvas();
    if (map.getZoom() < FROM) { this.boxes(new Set()); return; }
    if (!this.renderer) this.open(gl);
    const r = this.renderer!, { city } = this, f = city.flat!, was = shared.night.value, lamps = shared.lampCount.value, open = shared.open.value;
    r.resetState();
    if (this.fresh) this.light();
    // the map's camera as one in metres, so that shine and distance come out right
    const p = new T.Matrix4().fromArray(a.projectionMatrix), v = p.clone().invert().multiply(new T.Matrix4().fromArray(a.defaultProjectionData.mainMatrix)).multiply(WORLD);
    if (v.determinant() < 0) { v.premultiply(FLIP); p.multiply(FLIP); }
    const s = Math.cbrt(v.determinant());
    c.matrixWorldInverse.copy(v).premultiply(new T.Matrix4().makeScale(1 / s, 1 / s, 1 / s)); c.projectionMatrix.copy(p).multiply(new T.Matrix4().makeScale(s, s, s));
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert(); c.matrixWorld.copy(c.matrixWorldInverse).invert();
    const eye = new T.Vector3().setFromMatrixPosition(c.matrixWorld), { lng, lat } = map.getCenter(), [x, z] = fromLngLat(lng, lat), now = performance.now(), view = c.matrixWorldInverse.elements.join();
    f.at.set(x, f.lift?.(x, z) ?? 0, -z); f.pixel = a.fov / h; f.reach = this.reach();
    shared.night.value = this.night; shared.lampCount.value = 0; shared.open.value = 0; // the street view and the pictures have an hour of their own
    if (view !== this.seen) { this.seen = view; this.still = now + 150; }
    if (city.onMap(eye)) { this.boxes(city.shown); this.late = true; }
    // Drawing all the shadows takes longer than everything else together. They wait until the map stands still, unless one leaves the part that has them
    if (!this.shade || this.late && (now > this.still || this.shade.at.distanceTo(f.at) > 0.5 * this.shade.reach)) this.shadows(f.at, f.reach);
    r.setViewport(0, 0, w / r.getPixelRatio(), h / r.getPixelRatio()); r.render(this.scene, c); r.resetState();
    shared.night.value = was; shared.lampCount.value = lamps; shared.open.value = open;
  }
  private shadows(at: T.Vector3, reach: number) {
    const g = reach + 150, { sun } = this, k = sun.shadow.camera;
    sun.target.position.copy(at); sun.position.copy(this.toSun).multiplyScalar(2 * g + 600).add(at); sun.target.updateMatrixWorld();
    Object.assign(k, { left: -g, right: g, top: g, bottom: -g, near: 1, far: 4 * g + 1200 }); k.updateProjectionMatrix(); this.renderer!.shadowMap.needsUpdate = true;
    this.shade = { at: at.clone(), reach }; this.late = false;
  }
  /** a building's box is put away once its model stands there, and comes back without it */
  private boxes(shown: Set<number>) {
    const { map, boxed } = this;
    for (const id of boxed) if (!shown.has(id)) { map.removeFeatureState({ source: 'buildings', id }, 'real'); boxed.delete(id); }
    for (const id of shown) if (!boxed.has(id)) { map.setFeatureState({ source: 'buildings', id }, { real: true }); boxed.add(id); }
  }

  /** the building seen at a spot of the page, if a model stands there */
  at(px: number, py: number): number | null {
    if (!this.renderer || this.map.getZoom() < FROM) return null;
    const { clientWidth: w, clientHeight: h } = this.map.getCanvas(), ray = new T.Raycaster(), far = new T.Vector3(px / w * 2 - 1, 1 - py / h * 2, 0.9).applyMatrix4(this.camera.projectionMatrixInverse).applyMatrix4(this.camera.matrixWorld);
    ray.ray.origin.setFromMatrixPosition(this.camera.matrixWorld); ray.ray.direction.copy(far).sub(ray.ray.origin).normalize();
    for (const hit of ray.intersectObjects(this.city.group.children.filter((o) => o.visible && o.userData.ids), false)) { const id = (hit.object.userData.ids as (number | undefined)[])[hit.instanceId!]; if (id !== undefined) return id; }
    return null;
  }
}
