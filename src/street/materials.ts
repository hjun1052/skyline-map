// The game's textures on three's physically based material. The game packs several masks into one texture per kind of
// object: ACI (cut-out, recolour, lights), APR (cut-out, pavement, road surface), XYS (normal, shine), XYCA (trees).
import * as T from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import type { Mat, MeshData, TextureData } from './assets';

export type Family = 'object' | 'tree' | 'road' | 'bridge' | 'decal' | 'wire';
/** how to draw a game shader; null = not part of the visible city (editor markers, pipes, tunnels) */
export function family(m: Mat): Family | null {
  const s = m.shader;
  if (/Marker|Particles|^Hidden|Building\/Water|Metro$|Net\/Water|Overlay|Vehicle\/Billboard/.test(s)) return null; // the last: the glow of a lamp
  if (/Trees\//.test(s)) return 'tree';
  if (/Decal/.test(s)) return 'decal';
  if (/Net\/Electricity/.test(s)) return 'wire';
  if (/Net\/Road$/.test(s)) return 'road';
  if (/Net\//.test(s)) return 'bridge';
  return m.tex._MainTex ? 'object' : null;
}

export function texture(d: TextureData, colour: boolean, max: number): Promise<T.Texture> | T.Texture {
  const done = <X extends T.Texture>(t: X) => { t.colorSpace = colour ? T.SRGBColorSpace : T.NoColorSpace; t.wrapS = t.wrapT = T.RepeatWrapping; t.anisotropy = 8; t.needsUpdate = true; return t; };
  if (d.kind === 3) return createImageBitmap(new Blob([d.data as BlobPart]), { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).then((b) => { const t = done(new T.Texture(b as unknown as HTMLImageElement)); t.flipY = false; return t; });
  const mips: { data: Uint8Array; width: number; height: number }[] = [];
  let { w, h } = d, p = 0;
  for (let i = 0; i < d.mips; i++) {
    const n = d.kind === 0 ? w * h * 4 : Math.max(1, (w + 3) >> 2) * Math.max(1, (h + 3) >> 2) * (d.kind === 1 ? 8 : 16);
    if (p + n > d.data.length) break;
    // a texture finer than the screen will ever show it costs four times the memory for nothing
    if (Math.max(w, h) <= max || i === d.mips - 1) mips.push({ data: d.data.slice(p, p + n), width: w, height: h });
    p += n; w = Math.max(1, w >> 1); h = Math.max(1, h >> 1);
  }
  const whole = mips.length > 1 && mips[mips.length - 1].width === 1 && mips[mips.length - 1].height === 1;
  if (!whole) mips.length = 1;
  if (d.kind !== 0) wholeBlocks(mips);
  const { data, width, height } = mips[0];
  const t = d.kind === 0 ? new T.DataTexture(data as Uint8Array<ArrayBuffer>, width, height, T.RGBAFormat) : new T.CompressedTexture(mips as T.CompressedTextureMipmap[], width, height, d.kind === 1 ? T.RGB_S3TC_DXT1_Format : T.RGBA_S3TC_DXT5_Format);
  if (d.kind === 0) t.generateMipmaps = true;
  t.onUpdate = () => { for (const m of mips) m.data = null!; (t.image as { data?: unknown }).data = null; }; // the graphics card has it now: no second copy
  t.magFilter = T.LinearFilter;
  t.minFilter = mips.length > 1 || d.kind === 0 ? T.LinearMipmapLinearFilter : T.LinearFilter;
  return done(t);
}

/** Graphics cards only take block-compressed textures whose size is a multiple of 4, which a big one may no longer be after it was halved. Its last
 * blocks are complete all the same, so it is passed off as the next size up, with as many of the smaller levels as then still have the right number of blocks */
export function wholeBlocks(mips: { width: number; height: number }[]) {
  const up = (n: number) => (n + 3) >> 2, w = 4 * up(mips[0].width), h = 4 * up(mips[0].height);
  for (const [i, m] of mips.entries()) {
    const a = Math.max(1, w >> i), b = Math.max(1, h >> i);
    if (up(a) !== up(m.width) || up(b) !== up(m.height)) { mips.length = i; return; }
    m.width = a; m.height = b;
  }
}

/** game coordinates are left-handed: z is turned round, and with it the winding and the tangents' sign */
export function geometry(m: { pos: Float32Array; normal: ArrayLike<number> | null; tangent: ArrayLike<number> | null; uv: Float32Array | null; index: Uint32Array }, signed: number): T.BufferGeometry {
  const n = m.pos.length / 3, g = new T.BufferGeometry(), pos = new Float32Array(m.pos), index = new Uint32Array(m.index.length);
  for (let i = 0; i < n; i++) pos[3 * i + 2] *= -1;
  for (let i = 0; i < index.length; i += 3) { index[i] = m.index[i]; index[i + 1] = m.index[i + 2]; index[i + 2] = m.index[i + 1]; }
  g.setAttribute('position', new T.BufferAttribute(pos, 3));
  g.setIndex(new T.BufferAttribute(index, 1));
  const k = 1 / signed, step = signed === 1 ? 3 : 4;
  if (m.normal) { const a = new Float32Array(3 * n); for (let i = 0; i < n; i++) { a[3 * i] = m.normal[step * i] * k; a[3 * i + 1] = m.normal[step * i + 1] * k; a[3 * i + 2] = -m.normal[step * i + 2] * k; } g.setAttribute('normal', new T.BufferAttribute(a, 3)); } else g.computeVertexNormals();
  // some models have corners without a normal, or with a tangent along it: dividing by their zero length left black holes
  const nor = g.attributes.normal as T.BufferAttribute, v = new T.Vector3(), w = new T.Vector3();
  let faces: T.BufferAttribute | null = null;
  for (let i = 0; i < n; i++) if (v.fromBufferAttribute(nor, i).lengthSq() < 0.01) {
    if (!faces) { const f = new T.BufferGeometry().setAttribute('position', g.attributes.position).setIndex(g.index); f.computeVertexNormals(); faces = f.attributes.normal as T.BufferAttribute; }
    if (v.fromBufferAttribute(faces, i).lengthSq() < 0.01) v.set(0, 1, 0);
    nor.setXYZ(i, v.x, v.y, v.z);
  }
  const t = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) { if (m.tangent) { t[4 * i] = m.tangent[4 * i] * k; t[4 * i + 1] = m.tangent[4 * i + 1] * k; t[4 * i + 2] = -m.tangent[4 * i + 2] * k; t[4 * i + 3] = -m.tangent[4 * i + 3] * k; } else { t[4 * i] = 1; t[4 * i + 3] = -1; }
    v.fromBufferAttribute(nor, i).normalize(); w.fromArray(t, 4 * i);
    if (w.lengthSq() < 0.01 || w.normalize().cross(v).lengthSq() < 1e-4) { w.set(Math.abs(v.x) < 0.9 ? 1 : 0, 0, Math.abs(v.x) < 0.9 ? 0 : 1).cross(v).normalize().toArray(t, 4 * i); t[4 * i + 3] ||= -1; }
  }
  g.setAttribute('tangent', new T.BufferAttribute(t, 4));
  g.setAttribute('uv', new T.BufferAttribute(m.uv ?? new Float32Array(2 * n), 2));
  return g;
}
export const modelGeometry = (m: MeshData) => geometry(m, 127);
/** a decal's box, seen from above: one flat square */
export function decalGeometry(m: Mat): T.BufferGeometry {
  const [w, , l] = m.color._DecalSize ?? [1, 1, 1], [tx, , tz] = m.color._DecalTiling ?? [1, 0, 1], g = new T.PlaneGeometry(w, l).rotateX(-Math.PI / 2), uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * tx, uv.getY(i) * tz);
  g.setAttribute('tangent', new T.BufferAttribute(new Float32Array([1, 0, 0, -1, 1, 0, 0, -1, 1, 0, 0, -1, 1, 0, 0, -1]), 4));
  return g;
}

export interface Ground3 { grass: T.Texture; pavement: T.Texture; gravel: T.Texture; ruined: T.Texture; cliff: T.Texture; sand: T.Texture; road: T.Texture; tiling: { grass: number; pavement: number; gravel: number; ruined: number; cliff: number } }
/** The sun at an hour: it rises in the east at 6 and stands 55 degrees high at noon; three's z points south. `to`: where the light comes from, the moon's when the sun is low */
export function sunAt(h: number) {
  const t = (h - 6) / 12 * Math.PI, dir = new T.Vector3(Math.cos(t), Math.sin(t) * Math.sin(55 * Math.PI / 180), Math.sin(t) * 0.57).normalize(), low = dir.y <= 0.03, warm = T.MathUtils.smoothstep(dir.y, 0, 0.45);
  return { dir, low, warm, to: low ? new T.Vector3(-dir.x, 0.6, -0.5).normalize() : dir, color: low ? new T.Color(0.55, 0.68, 1) : new T.Color(1, 0.62 + 0.33 * warm, 0.35 + 0.5 * warm), night: 1 - T.MathUtils.smoothstep(dir.y, -0.02, 0.22) };
}

/** shared by every material: how dark it is outside, 0-1, and the seconds since the view opened */
export const LAMPS = 28;
export const shared = { night: { value: 0 }, /** whether the light is one with a glint: the sky's is in the reflections already */ glint: { value: 1 }, /** the light of all of the sky at once, as spherical harmonics, and how much of it there is */ open: { value: 0 }, skyLight: { value: Array.from({ length: 9 }, () => new T.Vector3()) }, time: { value: 0 }, lamps: { value: Array.from({ length: LAMPS }, () => new T.Vector4()) }, lampCount: { value: 0 } };

/** changes a part of one of three's shaders; an update of three that has no such part must not go unnoticed */
export function swap(code: string, was: string, now: string) { if (!code.includes(was)) throw new Error(`three's shader has no "${was}"`); return code.replace(was, now); }

/** three's sky is black without a sun: a blue hour, then stars; and its clouds are greyer and less glaring */
export const skyCode = (code: string) => swap(swap(code, 'vec3 aerialCloud =', 'cloudColor = mix( vec3( dot( cloudColor, vec3( .33 ) ) ), cloudColor, .3 ) * .75;\nvec3 aerialCloud ='),
    'gl_FragColor = vec4( texColor, 1.0 );', `
    float up = max(direction.y, 0.), dusk = smoothstep(.12, -.12, vSunDirection.y), late = smoothstep(-.05, -.3, vSunDirection.y);
    vec3 blue = mix(vec3(.16, .2, .32), vec3(.012, .024, .07), pow(up, .45)), glow = vec3(.75, .3, .1) * pow(1. - up, 9.) * max(0., dot(normalize(direction.xz), normalize(vSunDirection.xz + 1e-4)) * .5 + .5);
    vec3 q = floor(direction * 160.), off = fract(direction * 160.) - .5; float star = fract(sin(dot(q, vec3(12.99, 78.23, 37.72))) * 43758.55);
    texColor += dusk * (blue * mix(1., .16, late) + glow * (1. - late)) + late * smoothstep(.993, 1., star) * smoothstep(.22, .05, length(off)) * smoothstep(.02, .3, up) * 1.4;
    gl_FragColor = vec4( texColor, 1.0 );`);

// One pixel without a value, or brighter than a picture can hold, would spread through everything that is blurred out of it: the reflections, and from
// there the whole street turns black and stays so. No material may hand one on.
T.ShaderChunk.lights_physical_pars_fragment = `uniform float glint, open; uniform vec3 skyLight[9];
  vec3 fromSky(vec3 n) {
    return .886227 * skyLight[0] + 1.023328 * (skyLight[1] * n.y + skyLight[2] * n.z + skyLight[3] * n.x) + .858086 * (skyLight[4] * n.x * n.y + skyLight[5] * n.y * n.z + skyLight[7] * n.x * n.z)
      + (.743125 * n.z * n.z - .247708) * skyLight[6] + .429043 * (n.x * n.x - n.y * n.y) * skyLight[8];
  }\n${swap(T.ShaderChunk.lights_physical_pars_fragment, 'irradiance * specularBRDF', 'glint * irradiance * specularBRDF')}`;
// three has no such light of its own any more. What it does have, reflections of the light from above and below, would be there twice: windows and wet roads reflect the picture taken all round
T.ShaderChunk.lights_fragment_begin = swap(swap(T.ShaderChunk.lights_fragment_begin, 'vec3 irradiance = getAmbientLightIrradiance( ambientLightColor );', `$&
  #ifdef STANDARD
    if (open > 0.) irradiance += open * fromSky(transformNormalByInverseViewMatrix(geometryNormal, viewMatrix));
  #endif`), 'vec3 radiance = getIndirectLightRadiance( reflect( - geometryViewDir, radianceNormal ), radianceNormal, material.roughness );', 'vec3 radiance = vec3( 0.0 );');
T.ShaderChunk.opaque_fragment = `if (any(isnan(outgoingLight)) || any(isinf(outgoingLight))) outgoingLight = vec3(0.);\noutgoingLight = min(outgoingLight, vec3(64.));\n${T.ShaderChunk.opaque_fragment}`;

/** wear and tear: soft blotches (r), fine grain (g), cracks (b) and long streaks (a), drawn once, repeated without a seam */
const worn = new T.WebGLRenderTarget(1024, 1024, { generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter, wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping, anisotropy: 8, depthBuffer: false });
export function wear(r: T.WebGLRenderer) {
  const q = new FullScreenQuad(new T.ShaderMaterial({ vertexShader: 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0., 1.); }', fragmentShader: `varying vec2 at;
    vec2 h(vec2 p, float n) { p = mod(p, n); vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973) + n * .017); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
    float v(vec2 p, vec2 n) { p *= n; vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); float m = n.x * 7. + n.y;
      vec2 a = mod(i, n), b = mod(i + 1., n); return mix(mix(h(a, m).x, h(vec2(b.x, a.y), m).x, f.x), mix(h(vec2(a.x, b.y), m).x, h(b, m).x, f.x), f.y); }
    float fbm(vec2 p, vec2 n) { float s = 0., a = .5; for (int i = 0; i < 6; i++) { s += a * v(p, n); n *= 2.; a *= .5; } return s / .984; }
    float crack(vec2 p, float n) { p *= n; vec2 i = floor(p), f = fract(p); float a = 9., b = 9.; for (float y = -1.; y <= 1.; y++) for (float x = -1.; x <= 1.; x++) { vec2 g = vec2(x, y); float d = length(g + h(i + g, n) - f); if (d < a) { b = a; a = d; } else b = min(b, d); } return b - a; }
    void main() { vec2 bend = vec2(fbm(at, vec2(8.)), fbm(at.yx + .37, vec2(8.))) * .09 + vec2(fbm(at, vec2(40.)), fbm(at.yx, vec2(40.))) * .02;
      float line = 1. - smoothstep(.0, .035, crack(at + bend, 7.)), some = smoothstep(.45, .62, fbm(at + .5, vec2(5.)));
      gl_FragColor = vec4(fbm(at, vec2(6.)), v(at, vec2(512.)) * .5 + v(at + .3, vec2(230.)) * .5, line * some, fbm(at, vec2(48., 3.))); }` }));
  r.setRenderTarget(worn); q.render(r); r.setRenderTarget(null); (q.material as T.Material).dispose(); q.dispose();
}

/** what every material's lighting shares */
export function lit(s: { uniforms: Record<string, unknown> }) { Object.assign(s.uniforms, { glint: shared.glint, open: shared.open, skyLight: shared.skyLight }); }
/** the street lamps nearby, added to a material's own lighting: three's lights would cost far more for as many */
export function lampLit(s: { uniforms: Record<string, unknown>; fragmentShader: string }) {
  lit(s); Object.assign(s.uniforms, { lamps: shared.lamps, lampCount: shared.lampCount });
  s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\nuniform vec4 lamps[${LAMPS}]; uniform int lampCount;`).replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
    if (lampCount > 0) {
      vec3 place = cameraPosition - (vec4(vViewPosition, 0.) * viewMatrix).xyz, face = (vec4(normal, 0.) * viewMatrix).xyz, sum = vec3(0.);
      for (int i = 0; i < lampCount; i++) {
        vec3 to = lamps[i].xyz - place; float d2 = dot(to, to), reach = lamps[i].w; if (d2 > reach * reach * 9.) continue;
        vec3 l = to * inversesqrt(d2); float edge = 1. - d2 / (reach * reach * 9.);
        // it shines down: a cone, and a little to the sides
        sum += max(0., dot(face, l) * .85 + .15) * edge * edge * mix(.12, 1., smoothstep(.1, .75, l.y)) * reach * reach / (d2 + 4.);
      }
      reflectedLight.directDiffuse += diffuseColor.rgb * sum * vec3(1., .7, .4) * 2.4;
    }`);
}

/** how much of what is around shows in things that aren't glass */
const GLOSS = '.55';
const CLOSE = `vec3 close(sampler2D m, vec2 p, float k) {
        // the game's ground textures are made for a camera high up: near the eye a finer copy adds the grain they lack
        float near = 1. - smoothstep(4., 26., distance(vSpot, cameraPosition)); vec3 c = texture2D(m, p).rgb;
        return near > 0. ? mix(c, c * texture2D(m, p.yx * k).rgb / max(textureLod(m, vec2(.5), 9.).rgb, vec3(.02)), near * .75) : c; }`;
const NORMAL = `vec3 xys = texture2D(normalMap, vNormalMapUv).xyz; vec3 mapN = vec3((xys.xy * 2. - 1.) * FLAT, 0.); mapN.z = sqrt(max(0., 1. - dot(mapN.xy, mapN.xy))); normal = normalize(tbn * mapN);`;
const SHINE = `#include <lights_physical_fragment>
  material.specularColor = vec3(mix(.015, .11, shine)); material.specularF90 = mix(.35, 1., shine);`;
const VERT = `varying vec3 vSpot;\n#include <common>`;
const SPOT = `#include <worldpos_vertex>
  { vec4 s = vec4(transformed, 1.);
  #ifdef USE_INSTANCING
  s = instanceMatrix * s;
  #endif
  vSpot = (modelMatrix * s).xyz; }`;

export interface Textures { main?: T.Texture; mask?: T.Texture; normal?: T.Texture }

/**
 * The game's wires are bands 2 or 4 m high whose second texture coordinate says how many metres a spot lies from the wire
 * in the middle: only that is drawn. The band is turned to face the eye, or a wire right overhead would be seen edge on.
 */
function wire(): T.Material {
  const w = new T.MeshStandardMaterial({ color: 0x101010, roughness: 0.6, side: T.DoubleSide, alphaToCoverage: true });
  w.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', 'varying float vOff;\n#include <common>').replace('#include <begin_vertex>', `#include <begin_vertex>
      vOff = uv.y;
      if (abs(normal.y) < .7) {
        mat4 place = modelMatrix;
        #ifdef USE_INSTANCING
        place = place * instanceMatrix;
        #endif
        vec3 mid = position - vec3(0., uv.y, 0.), side = cross(cross(vec3(0., 1., 0.), normal), (inverse(place) * vec4(cameraPosition, 1.)).xyz - mid);
        if (dot(side, side) > 1e-6) transformed = mid + normalize(side) * uv.y;
      }`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', 'varying float vOff;\n#include <common>').replace('#include <map_fragment>', `
      // 4 cm thick; one thinner than a pixel is drawn a pixel wide and fainter instead
      float px = max(fwidth(vOff), 1e-5), thick = max(.02, px * .5); diffuseColor.a = clamp((thick - abs(vOff)) / px + .5, 0., 1.) * .02 / thick; if (diffuseColor.a < .02) discard;`);
    lit(s);
  };
  w.customProgramCacheKey = () => 'wire';
  return w;
}

/** `floor`: how high a storey is, 0 for things without lit windows; `surface`: what the road's open parts show: the pavement, gravel or grass around it */
export function material(f: Family, tex: Textures, ground: Ground3, tint: number[], surface: 'pavement' | 'gravel' | 'grass', floor: number, above = false): T.Material {
  if (f === 'wire') return wire();
  const m = new T.MeshStandardMaterial({ map: tex.main ?? null, normalMap: tex.normal ?? null, roughness: 1, metalness: 0 });
  const own: Record<string, { value: unknown }> = { maskMap: { value: tex.mask ?? null }, night: shared.night, wornMap: { value: worn.texture } };
  const road = f === 'road' || f === 'bridge';
  if (f === 'tree') { m.userData.leafy = true; m.side = T.DoubleSide; m.alphaToCoverage = true; }
  if (f === 'object') m.alphaToCoverage = !!tex.mask;
  if (f === 'decal') { m.transparent = true; m.depthWrite = false; m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -8; }
  if (road) Object.assign(own, { tintColor: { value: new T.Color().setRGB(tint[0], tint[1], tint[2], T.SRGBColorSpace) }, roadMap: { value: ground.road }, surfMap: { value: ground[surface] }, pavedMap: { value: ground.pavement }, grassMap: { value: ground.grass }, tiles: { value: new T.Vector2(ground.tiling[surface], ground.tiling.grass) } });
  if (f === 'object') own.floorHeight = { value: floor };
  const sharp = `float edge = clamp((.5 - gone) / max(fwidth(gone), 1e-3) + .5, 0., 1.); if (edge <= 0.02) discard; diffuseColor.a = edge;`;
  // a road without a mask is all its own texture
  const body: Record<Family, string> = {
    wire: '',
    object: `vec3 aci = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0.)'}; vec4 own = texture2D(map, vMapUv);
      ${tex.mask ? `float gone = aci.r; ${sharp}` : ''} diffuseColor.rgb = own.rgb * mix(vTint.rgb, vec3(1.), aci.g);
      float lod = log2(max(1e-6, length(fwidth(vMapUv)) * .7 * float(textureSize(map, 0).x)));
      ${tex.normal ? 'float shiny = 1. - textureLod(normalMap, vMapUv, max(lod, 2.5)).b;' : 'float shiny = 0.;'} glass = max(smoothstep(.3, .5, shiny), smoothstep(.46, .5, aci.b) * smoothstep(.12, .35, shiny)) * (1. - vTop);
      weather(diffuseColor.rgb, 1. - glass); // many windows have clouds painted on: those give way to what is really there
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(textureLod(map, vMapUv, 5.).rgb * .35, own.rgb * .5, smoothstep(.5, 2.5, lod)), glass);`,
    decal: `vec3 aci = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0.)'}; diffuseColor.rgb = texture2D(map, vMapUv).rgb * mix(vTint.rgb, vec3(1.), aci.g); ${tex.mask ? `
      { // coarse pictures seen from close by: round off the steps between their pixels
        vec2 e = 1. / vec2(textureSize(maskMap, 0)); float big = 1. - smoothstep(.3, 1., length(fwidth(vMapUv) / e)), s = 0.;
        if (big > 0.) { for (float i = 0.; i < 12.; i++) { float a = i * 2.39996; s += texture2D(maskMap, vMapUv + vec2(cos(a), sin(a)) * sqrt((i + .5) / 12.) * 2.2 * e).r / 12.; } aci.r = mix(aci.r, smoothstep(.22, .78, s), big); }
      }` : ''} diffuseColor.a = 1. - aci.r; if (diffuseColor.a < .01) discard;`,
    tree: `vec4 xyca = ${tex.mask ? 'texture2D(maskMap, vMapUv)' : 'vec4(.5, .5, 1., 0.)'}; float gone = xyca.a; ${sharp} vec3 own = texture2D(map, vMapUv).rgb${above ? ' * mix(vec3(1.3, 1.4, 1.1), vec3(2.1, 1.9, 1.3), vTint.a)' : ''}; diffuseColor.rgb = mix(own, own * vTint.rgb, xyca.b);`,
    road: '', bridge: '',
  };
  body.road = body.bridge = `vec3 apr = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0., 1., 0.)'}; vec2 at = vec2(vSpot.x, -vSpot.z);
    ${f === 'bridge' ? 'if (apr.r > .5) discard;' : ''}
    vec4 sheet = ${tex.main ? 'texture2D(map, vMapUv)' : 'vec4(.05, .05, .05, 1.)'}; float worn = .9 + .2 * texture2D(roadMap, at * .0071).g / max(.05, textureLod(roadMap, vec2(.5), 9.).g) * .5;
    vec4 w1 = texture2D(wornMap, at * .021), w2 = texture2D(wornMap, at.yx * .13), w3 = texture2D(wornMap, at * .9);
    vec3 own = mix(sheet.rgb, tintColor * close(roadMap, at * .0625, 3.7) * worn, apr.b) + max(vec3(0.), sheet.rgb - .035) * apr.b * 1.3; // the last part: lane markings, too faint from close by otherwise
    own = mix(close(surfMap, at * tiles.x, 6.3), own, apr.g);
    // a kerb is a sliver of the texture drawn out over its height: stone instead
    vec3 out3 = cross(dFdx(vSpot), dFdy(vSpot)); out3 = dot(out3, out3) > 1e-20 ? normalize(out3) : vec3(0., 1., 0.); float kerb = 1. - smoothstep(.35, .7, abs(out3.y));
    if (kerb > 0.) own = mix(own, texture2D(pavedMap, vec2(dot(vSpot.xz, normalize(vec2(-out3.z, out3.x) + 1e-5)), vSpot.y) * .35).rgb * 1.25, kerb * ${f === 'road' ? '1.' : '0.'});
    ${f === 'road' ? 'own = mix(own, texture2D(grassMap, at * tiles.y).rgb, apr.r);' : ''} 
    { // mended squares, cracks, drips of oil: a street that has been driven on
      float mend = smoothstep(.56, .575, w1.r) * .16, oil = smoothstep(.62, .8, w2.r) * .28; float hard = 1. - apr.r;
      own *= mix(vec3(1.), vec3(1. - mend - oil * apr.b - w2.b * .5 * mix(.6, 1., apr.b)) * (.9 + .24 * w1.r) * (.86 + .28 * w3.g), hard) * mix(vec3(1.), vec3(.55 + .9 * texture2D(wornMap, at * .21).g) * mix(vec3(1.), vec3(1.2, 1.05, .7), smoothstep(.45, .8, w2.r) * .6), apr.r); high = (w3.g * .004 - w2.b * .01) * hard;
    }
    diffuseColor.rgb = own;`;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, own);
    s.vertexShader = s.vertexShader.replace('#include <common>', VERT + (road ? '' : '\nattribute vec4 tint; varying vec4 vTint; varying vec3 vCell; varying float vFace, vTop;'))
      .replace('#include <worldpos_vertex>', SPOT + (road ? '' : '\nvTint = tint; vCell = position; vFace = abs(normal.x) > abs(normal.z) ? 0. : 1.; vTop = abs(normal.y);'));
    let fs = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vSpot; uniform sampler2D maskMap; uniform float night;
      ${road ? 'uniform sampler2D roadMap, surfMap, grassMap, pavedMap; uniform vec3 tintColor; uniform vec2 tiles;' : 'varying vec4 vTint; varying vec3 vCell; varying float vFace, vTop; uniform float floorHeight;'}
      uniform sampler2D wornMap;
      ${f === 'object' ? `void weather(inout vec3 c, float wall) {
        // rain runs down in streaks, the street splashes up, and nothing is one even colour
        vec2 p = (vTop > .7 ? vCell.xz : vec2(mix(vCell.z, vCell.x, vFace), vCell.y)) + vTint.a * 37.; float side = 1. - smoothstep(.3, .7, vTop);
        vec4 a = texture2D(wornMap, p * .045), b = texture2D(wornMap, p * vec2(.09, .05)); float fine = texture2D(wornMap, p * .55).g;
        float dirt = smoothstep(.48, .75, b.a) * .5 * side + (1. - smoothstep(.1, .5 + 1.6 * a.r, vCell.y)) * .45 * side + smoothstep(.45, .8, a.r) * .35;
        c *= mix(vec3(1.), vec3(.6, .56, .5), min(1., dirt) * wall * .75) * (1. + (fine - .5) * .22 * wall) * (1.04 - .1 * a.g);
        ${above ? `c /= 1. + 1.1 * max(0., dot(c, vec3(.3, .6, .1)) - .2); { // roofs are the dirtiest thing in a city, and no white one stays white
          float roof = smoothstep(.5, .8, vTop) * wall; vec4 s = texture2D(wornMap, p.yx * .021 + .3); float l = dot(c, vec3(.3, .6, .1));
          c = mix(c, mix(c, vec3(l) * vec3(1.03, 1., .94), .25) * (.55 + .75 * s.r) * (1. - .25 * smoothstep(.5, .8, s.a)), roof); }` : ''}
        }` : ''}
      ${CLOSE}
      float hash(vec3 p) { p = fract(p * vec3(.1031, .11369, .13787)); p += dot(p, p.yzx + 19.19); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <map_fragment>', `float shine = 0., glass = 0., high = 0.; ${body[f]}`)
      .replace('#include <normal_fragment_maps>', tex.normal && f !== 'tree' ? NORMAL.replace('FLAT', road ? '(1. - .85 * apr.b)' : '1.') + ' shine = 1. - xys.b;' : '')
      .replace('#include <lights_physical_fragment>', `${f === 'object' || road ? `{
        // relief from the picture itself: what is painted darker lies a little deeper
        high += dot(diffuseColor.rgb, vec3(.33)) * ${road ? '.012' : '.03 * (1. - glass)'}; vec3 px = dFdx(vViewPosition), py = dFdy(vViewPosition), r1 = cross(py, normal), r2 = cross(normal, px); float det = dot(px, r1), near = 1. - smoothstep(12., 60., length(vViewPosition));
        vec3 slope = sign(det) * (dFdx(high) * r1 + dFdy(high) * r2); float most = .5 * abs(det) / max(length(slope), 1e-6); vec3 bent = abs(det) * normal + slope * min(1., most) * near; if (dot(bent, bent) > 1e-20) normal = normalize(bent); // a face seen edge on has no slopes
      }` : ''}
      ${f === 'object' ? `if (glass > 0.) { // no two panes hang quite straight
        vec3 pane = vec3(floor(vec2(mix(vCell.z, vCell.x, step(.5, vFace)), vCell.y) / vec2(1.6, 3.1) + vTint.a * 9.), vTint.a * 50.), tilt = vec3(hash(pane), hash(pane + 7.), hash(pane + 13.)) - .5; vec2 bow = textureLod(wornMap, vec2(vCell.x + vCell.z, vCell.y) * .035, 5.5).rr - textureLod(wornMap, vec2(vCell.y, vCell.x + vCell.z) * .035 + .4, 5.5).rr;
        normal = normalize(mix(normal, nonPerturbedNormal, glass) + (viewMatrix * vec4(tilt * .03 + bow.xyx * .06, 0.)).xyz * glass); }` : ''}
      roughnessFactor = mix(mix(.95, .16, shine), mix(.04, .16, smoothstep(20., 200., length(vViewPosition))), glass);\n${SHINE}
      material.specularColor = mix(material.specularColor, vec3(.13), glass); material.specularF90 = mix(material.specularF90, ${above ? '.12' : '1.'}, glass);
      ${f === 'tree' ? 'material.specularColor = vec3(0.); material.specularF90 = 0.;' : ''} material.specularColorBlended = material.specularColor;`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>
      #ifdef USE_ENVMAP
      radiance *= mix(${GLOSS}, 1., max(glass, shine * shine * .5)) / max(envMapIntensity, .01);
      #endif`);
    if (f === 'object' && tex.mask) fs = fs.replace('#include <emissivemap_fragment>', `
      if (floorHeight <= 0.) {} else if (aci.b > .48) {
        // each window has a shade of its own in the mask; which shades are lit differs from building to building
        vec2 at = sin(vTint.a * vec2(311., 173.)) * .125 + vec2(.615, .885), on = smoothstep(0., 1., (aci.b - at) * vec2(-5., 5.));
        float warm = hash(vec3(floor(vTint.a * 997.), floor(vCell.y / floorHeight), floor(aci.b * 40.))), up = smoothstep(vTint.a * .6, vTint.a * .6 + .15, night);
        totalEmissiveRadiance += (on.x + on.y) * up * mix(vec3(1., .62, .3), vec3(.85, .92, 1.), warm * warm * .8) * (.25 + own.rgb) * .9;
      } else totalEmissiveRadiance += own.rgb * smoothstep(.02, .3, aci.b) * mix(.12, 2., night);`);
    // light goes through leaves: one lit from behind glows, and none is quite dark; nor do they shine like paint
    if (f === 'tree') fs = fs.replace('#include <lights_physical_pars_fragment>', swap(T.ShaderChunk.lights_physical_pars_fragment, 'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );', 'float dotNL = dot( geometryNormal, directLight.direction ); dotNL = .22 + ( dotNL > 0. ? .68 : -.5 ) * dotNL;'))
      // and the sky, all at once, lights them the same on every side
      .replace('#include <lights_fragment_begin>', swap(T.ShaderChunk.lights_fragment_begin, 'fromSky(transformNormalByInverseViewMatrix(geometryNormal, viewMatrix))', 'fromSky(vec3(0., 1., 0.))'));
    s.fragmentShader = fs;
    lampLit(s);
  };
  m.customProgramCacheKey = () => [f, !!tex.mask, !!tex.normal, !!tex.main, above].join();
  return m;
}

/** cuts the same holes into an object's shadow */
export function shadowMaterial(f: Family, tex: Textures): T.Material | undefined {
  if (!tex.mask || !tex.main || (f !== 'tree' && f !== 'object')) return undefined;
  const m = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, map: tex.main, side: f === 'tree' ? T.DoubleSide : T.FrontSide });
  m.onBeforeCompile = (s) => {
    s.uniforms.maskMap = { value: tex.mask };
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nuniform sampler2D maskMap;').replace('#include <map_fragment>', `if (texture2D(maskMap, vMapUv).${f === 'tree' ? 'a' : 'r'} > .5) discard;`);
  };
  m.customProgramCacheKey = () => f;
  return m;
}

/** Open land from high up is no lawn: fields and meadows from lush to parched, soil showing through, darker under trees, mud along the water.
 * `land`: how much of a spot is under trees (r) and under water (g), the whole map. `soil`: SaveGrids.soil. The colours are those of photographs, for the
 * game's Sunny theme; the others are as far from it as their textures are from its own */
const FIELDS = `{
        vec2 r1 = mat2(.8, .6, -.6, .8) * at, r2 = mat2(.28, .96, -.96, .28) * at, r3 = mat2(-.6, .8, -.8, -.6) * at;
        float big = texture2D(wornMap, r1 * .00043).r, mid = texture2D(wornMap, r2 * .0019).r, small = texture2D(wornMap, r3 * .0087).r, tiny = texture2D(wornMap, r1 * .047).r, grain = texture2D(wornMap, r2 * .19).g;
        vec4 land = texture2D(landMap, at / 17280. + .5); float under = land.r, wet = land.g;
        const vec3 L = vec3(.3, .6, .1); vec4 soil = texture2D(depositMap, at / 17280. + .5); vec2 more = max(vec2(0.), soil.rg * 255. - 129.) / 126., less = max(vec2(0.), 127. - soil.rg * 255.) / 127.;
        float ore = more.r, oil = less.r, sandy = more.g, rich = less.g, foul = soil.b, light = dot(mean, L);
        float dry = big * .42 + mid * .33 + small * .25 + (tiny - .5) * .16 + (1. - vUp) * .5 - wet * .25 + ore * .015 + sandy * .12 - rich * .3;
        vec3 c = mix(vec3(.032, .044, .011), vec3(.06, .066, .02), smoothstep(.36, .5, dry)); c = mix(c, vec3(.112, .096, .044), smoothstep(.5, .62, dry)); c = mix(c, vec3(.17, .135, .085), smoothstep(.62, .74, dry + (small - .5) * .3));
        c = mix(c, mean * dot(c, L) / max(light, .01), .3); // the map's own grass still tells one theme from another
        c *= pow(mean / max(light, .001) / vec3(.87, 1.18, .31), vec3(.6)) * clamp(pow(light / .029, .3), .75, 1.15);
        vec3 rock = textureLod(rockMap, vec2(.5), 9.).rgb, sand = textureLod(sandMap, vec2(.5), 9.).rgb; rock *= pow(vec3(1.09, 1., .75), vec3(-1.)) / max(dot(rock, L), .001); sand /= max(dot(sand, L), .001);
        // ore: thin, stony soil; sand; dark patches where oil comes up; dead grass on polluted ground
        c = mix(c, vec3(.115, .1, .068) * rock * (.6 + .8 * grain), ore * smoothstep(.54, .74, small * .6 + tiny * .25 + mid * .15) * .45);
        c = mix(c, .2 * mix(vec3(1.), sand, .75) * (.8 + .4 * grain), sandy * smoothstep(.3, .6, small * .5 + tiny * .5 + sandy * .25) * .8);
        c *= 1. - .5 * oil * smoothstep(.42, .62, small * .5 + tiny * .5);
        c = mix(c, vec3(.085, .07, .05) * (.6 + .8 * tiny), foul * .7);
        c *= mix(1., dot(fine, L) / max(dot(mean, L), .01), .3) * (.72 + .56 * tiny) * (.8 + .4 * grain) * (.6 + .8 * texture2D(wornMap, r3 * .083).r) * (.7 + .6 * texture2D(wornMap, r1 * .031 + .4).r);
        c = mix(c, vec3(.03, .034, .017) * (.6 + .8 * tiny), smoothstep(.05, .75, under) * .8);
        c = mix(c, vec3(.12, .1, .056) * (.7 + .6 * tiny), smoothstep(.2, .5, wet + (small - .5) * .4) * .7) * (1. - .5 * smoothstep(.5, .9, wet));
        own = mix(c, vec3(.19, .16, .1) * mix(vec3(1.), rock, .7) * (.5 + texture2D(rockMap, at * tileB).g * 2.2) * (.7 + .6 * tiny), .8 * (1. - smoothstep(.7, .88, vUp + (tiny - .5) * .1)));
        own = mix(own, mean * (.8 + .25 * mid + .15 * tiny), smoothstep(.25, .5, light) * smoothstep(.55, .8, vUp) * (1. - .55 * under)); // snow
      }`;
/** the ground: grass, paving, gravel and soil by the painted mask, rock where it is steep */
export function groundMaterial(g: Ground3, mask: T.Texture, land: T.Texture | null = null, soil: T.Texture | null = null): T.Material {
  const above = !!land;
  const m = new T.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { maskMap: { value: mask }, grassMap: { value: g.grass }, pavedMap: { value: g.pavement }, gravelMap: { value: g.gravel }, soilMap: { value: g.ruined }, wornMap: { value: worn.texture }, rockMap: { value: g.cliff }, landMap: { value: land }, depositMap: { value: soil }, sandMap: { value: g.sand }, tileA: { value: new T.Vector4(g.tiling.grass, g.tiling.pavement, g.tiling.gravel, g.tiling.ruined) }, tileB: { value: g.tiling.cliff } });
    s.vertexShader = s.vertexShader.replace('#include <common>', VERT + '\nvarying vec2 vMask; varying float vUp;').replace('#include <worldpos_vertex>', SPOT + '\nvMask = uv; vUp = normal.y;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vSpot; varying vec2 vMask; varying float vUp; uniform sampler2D maskMap, grassMap, pavedMap, gravelMap, soilMap, rockMap, wornMap, landMap, depositMap, sandMap; uniform vec4 tileA; uniform float tileB;
      ${CLOSE}`)
      .replace('#include <map_fragment>', `vec3 cover = texture2D(maskMap, vMask).rgb; if (min(cover.r, min(cover.g, cover.b)) > .6) discard;
      vec2 at = vec2(vSpot.x, -vSpot.z);
      vec3 fine = close(grassMap, at * tileA.x, 11.7), wide = texture2D(grassMap, at.yx * tileA.x * .137 + .3).rgb, mean = textureLod(grassMap, vec2(.5), 9.).rgb;
      vec3 own = fine * mix(vec3(1.), wide / max(mean, vec3(.02)), .55);
      ${above ? FIELDS : 'own = mix(own, texture2D(rockMap, vec2(at.x + at.y, vSpot.y) * tileB).rgb, 1. - smoothstep(.72, .84, vUp));'}
      own = mix(own, close(soilMap, at * tileA.w, 6.3), cover.b); own = mix(own, close(gravelMap, at * tileA.z, 6.3), cover.g); own = mix(own, close(pavedMap, at * tileA.y, 6.3), cover.r);
      vec4 w1 = texture2D(wornMap, at * .017), w2 = texture2D(wornMap, at.yx * .11); own *= (.82 + .36 * w1.r) * (.88 + .24 * w2.r) * (1. - .4 * w2.b * cover.r);
      ${above ? 'own = mix(own, own * vec3(1.06, 1., .9), max(cover.r, cover.g));' : 'own *= mix(.55 + .9 * texture2D(wornMap, at * .21).g, 1., max(cover.r, cover.g)); own = mix(own, own * vec3(1.18, 1.05, .72), smoothstep(.5, .75, w1.r) * .5 * (1. - max(cover.r, cover.g)));'}
      diffuseColor.rgb = own;`)
      .replace('#include <lights_fragment_maps>', `#include <lights_fragment_maps>\nradiance *= ${GLOSS} / max(envMapIntensity, .01);`);
    lampLit(s);
  };
  m.customProgramCacheKey = () => 'ground' + above;
  return m;
}
