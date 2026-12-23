// The game's textures on three's physically based material. The game packs several masks into one texture per kind of
// object: ACI (cut-out, recolour, lights), APR (cut-out, pavement, road surface), XYS (normal, shine), XYCA (trees).
import * as T from 'three';
import type { Mat, MeshData, TextureData } from './assets';

export type Family = 'object' | 'tree' | 'road' | 'bridge' | 'decal' | 'wire';
/** how to draw a game shader; null = not part of the visible city (editor markers, pipes, tunnels) */
export function family(m: Mat): Family | null {
  const s = m.shader;
  if (/Marker|Particles|^Hidden|Building\/Water|Metro$|Net\/Water|Overlay/.test(s)) return null;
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
  const { data, width, height } = mips[0];
  const t = d.kind === 0 ? new T.DataTexture(data as Uint8Array<ArrayBuffer>, width, height, T.RGBAFormat) : new T.CompressedTexture(mips as T.CompressedTextureMipmap[], width, height, d.kind === 1 ? T.RGB_S3TC_DXT1_Format : T.RGBA_S3TC_DXT5_Format);
  if (d.kind === 0) t.generateMipmaps = true;
  t.magFilter = T.LinearFilter;
  t.minFilter = whole || d.kind === 0 ? T.LinearMipmapLinearFilter : T.LinearFilter;
  return done(t);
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

export interface Ground3 { grass: T.Texture; pavement: T.Texture; gravel: T.Texture; ruined: T.Texture; cliff: T.Texture; road: T.Texture; tiling: { grass: number; pavement: number; gravel: number; ruined: number; cliff: number } }
/** shared by every material: how dark it is outside, 0-1, and the seconds since the view opened */
export const LAMPS = 28;
export const shared = { night: { value: 0 }, time: { value: 0 }, lamps: { value: Array.from({ length: LAMPS }, () => new T.Vector4()) }, lampCount: { value: 0 } };

/** the street lamps nearby, added to a material's own lighting: three's lights would cost far more for as many */
export function lampLit(s: { uniforms: Record<string, unknown>; fragmentShader: string }) {
  Object.assign(s.uniforms, { lamps: shared.lamps, lampCount: shared.lampCount });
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

/** `surface`: what the road's open parts show: the pavement, gravel or grass around it */
export function material(f: Family, tex: Textures, ground: Ground3, tint: number[], surface: 'pavement' | 'gravel' | 'grass', floor: number): T.Material {
  if (f === 'wire') return new T.MeshStandardMaterial({ color: 0x101010, roughness: 0.6, side: T.DoubleSide });
  const m = new T.MeshStandardMaterial({ map: tex.main ?? null, normalMap: tex.normal ?? null, roughness: 1, metalness: 0 });
  const own: Record<string, { value: unknown }> = { maskMap: { value: tex.mask ?? null }, night: shared.night };
  const road = f === 'road' || f === 'bridge';
  if (f === 'tree') { m.side = T.DoubleSide; m.alphaToCoverage = true; }
  if (f === 'object') m.alphaToCoverage = !!tex.mask;
  if (f === 'decal') { m.transparent = true; m.depthWrite = false; m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -8; }
  if (road) Object.assign(own, { tintColor: { value: new T.Color().setRGB(tint[0], tint[1], tint[2], T.SRGBColorSpace) }, roadMap: { value: ground.road }, surfMap: { value: ground[surface] }, pavedMap: { value: ground.pavement }, grassMap: { value: ground.grass }, tiles: { value: new T.Vector2(ground.tiling[surface], ground.tiling.grass) } });
  if (f === 'object') own.floorHeight = { value: floor };
  const sharp = `float edge = clamp((.5 - gone) / max(fwidth(gone), 1e-3) + .5, 0., 1.); if (edge <= 0.02) discard; diffuseColor.a = edge;`;
  // a road without a mask is all its own texture
  const body: Record<Family, string> = {
    wire: '',
    object: `vec3 aci = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0.)'}; vec4 own = texture2D(map, vMapUv);
      ${tex.mask ? `float gone = aci.r; ${sharp}` : ''} diffuseColor.rgb = own.rgb * mix(vTint.rgb, vec3(1.), aci.g);`,
    decal: `vec3 aci = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0.)'}; diffuseColor.rgb = texture2D(map, vMapUv).rgb * mix(vTint.rgb, vec3(1.), aci.g); ${tex.mask ? `
      { // coarse pictures seen from close by: round off the steps between their pixels
        vec2 e = 1. / vec2(textureSize(maskMap, 0)); float big = 1. - smoothstep(.3, 1., length(fwidth(vMapUv) / e)), s = 0.;
        if (big > 0.) { for (float i = 0.; i < 12.; i++) { float a = i * 2.39996; s += texture2D(maskMap, vMapUv + vec2(cos(a), sin(a)) * sqrt((i + .5) / 12.) * 2.2 * e).r / 12.; } aci.r = mix(aci.r, smoothstep(.22, .78, s), big); }
      }` : ''} diffuseColor.a = 1. - aci.r; if (diffuseColor.a < .01) discard;`,
    tree: `vec4 xyca = ${tex.mask ? 'texture2D(maskMap, vMapUv)' : 'vec4(.5, .5, 1., 0.)'}; float gone = xyca.a; ${sharp} vec3 own = texture2D(map, vMapUv).rgb; diffuseColor.rgb = mix(own, own * vTint.rgb, xyca.b);`,
    road: '', bridge: '',
  };
  body.road = body.bridge = `vec3 apr = ${tex.mask ? 'texture2D(maskMap, vMapUv).rgb' : 'vec3(0., 1., 0.)'}; vec2 at = vec2(vSpot.x, -vSpot.z);
    ${f === 'bridge' ? 'if (apr.r > .5) discard;' : ''}
    vec4 sheet = ${tex.main ? 'texture2D(map, vMapUv)' : 'vec4(.05, .05, .05, 1.)'}; float worn = .9 + .2 * texture2D(roadMap, at * .0071).g / max(.05, textureLod(roadMap, vec2(.5), 9.).g) * .5;
    vec3 own = mix(sheet.rgb, tintColor * close(roadMap, at * .0625, 3.7) * worn, apr.b) + max(vec3(0.), sheet.rgb - .035) * apr.b * 1.3; // the last part: lane markings, too faint from close by otherwise
    own = mix(close(surfMap, at * tiles.x, 6.3), own, apr.g);
    // a kerb is a sliver of the texture drawn out over its height: stone instead
    vec3 out3 = normalize(cross(dFdx(vSpot), dFdy(vSpot))); float kerb = 1. - smoothstep(.35, .7, abs(out3.y));
    if (kerb > 0.) own = mix(own, texture2D(pavedMap, vec2(dot(vSpot.xz, normalize(vec2(-out3.z, out3.x) + 1e-5)), vSpot.y) * .35).rgb * 1.25, kerb * ${f === 'road' ? '1.' : '0.'});
    ${f === 'road' ? 'own = mix(own, texture2D(grassMap, at * tiles.y).rgb, apr.r);' : ''} diffuseColor.rgb = own;`;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, own);
    s.vertexShader = s.vertexShader.replace('#include <common>', VERT + (road ? '' : '\nattribute vec4 tint; varying vec4 vTint; varying vec3 vCell; varying float vFace;'))
      .replace('#include <worldpos_vertex>', SPOT + (road ? '' : '\nvTint = tint; vCell = position; vFace = abs(normal.x) > abs(normal.z) ? 0. : 1.;'));
    let fs = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vSpot; uniform sampler2D maskMap; uniform float night;
      ${road ? 'uniform sampler2D roadMap, surfMap, grassMap, pavedMap; uniform vec3 tintColor; uniform vec2 tiles;' : 'varying vec4 vTint; varying vec3 vCell; varying float vFace; uniform float floorHeight;'}
      ${CLOSE}
      float hash(vec3 p) { p = fract(p * vec3(.1031, .11369, .13787)); p += dot(p, p.yzx + 19.19); return fract((p.x + p.y) * p.z); }`)
      .replace('#include <map_fragment>', `float shine = 0.; ${body[f]}`)
      .replace('#include <normal_fragment_maps>', tex.normal && f !== 'tree' ? NORMAL.replace('FLAT', road ? '(1. - .85 * apr.b)' : '1.') + ' shine = 1. - xys.b;' : '')
      .replace('#include <lights_physical_fragment>', `roughnessFactor = mix(.95, .16, shine);\n${SHINE}`);
    if (f === 'object' && tex.mask) fs = fs.replace('#include <emissivemap_fragment>', `
      if (aci.b > .48) {
        // each window has a shade of its own in the mask; which shades are lit differs from building to building
        vec2 at = sin(vTint.a * vec2(311., 173.)) * .125 + vec2(.615, .885), on = smoothstep(0., 1., (aci.b - at) * vec2(-5., 5.));
        float warm = hash(vec3(floor(vTint.a * 997.), floor(vCell.y / floorHeight), floor(aci.b * 40.))), up = smoothstep(vTint.a * .6, vTint.a * .6 + .15, night);
        totalEmissiveRadiance += (on.x + on.y) * up * mix(vec3(1., .62, .3), vec3(.85, .92, 1.), warm * warm * .8) * (.25 + own.rgb) * .9;
      } else totalEmissiveRadiance += own.rgb * smoothstep(.02, .3, aci.b) * mix(.12, 2., night);`);
    if (f === 'tree') fs = fs.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      // leaves let some of the sun through
      reflectedLight.directDiffuse += .6 * diffuseColor.rgb * reflectedLight.indirectDiffuse / max(vec3(.02), diffuseColor.rgb);`);
    s.fragmentShader = fs;
    lampLit(s);
  };
  m.customProgramCacheKey = () => [f, !!tex.mask, !!tex.normal, !!tex.main].join();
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

/** the ground: grass, paving, gravel and soil by the painted mask, rock where it is steep */
export function groundMaterial(g: Ground3, mask: T.Texture): T.Material {
  const m = new T.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { maskMap: { value: mask }, grassMap: { value: g.grass }, pavedMap: { value: g.pavement }, gravelMap: { value: g.gravel }, soilMap: { value: g.ruined }, rockMap: { value: g.cliff }, tileA: { value: new T.Vector4(g.tiling.grass, g.tiling.pavement, g.tiling.gravel, g.tiling.ruined) }, tileB: { value: g.tiling.cliff } });
    s.vertexShader = s.vertexShader.replace('#include <common>', VERT + '\nvarying vec2 vMask; varying float vUp;').replace('#include <worldpos_vertex>', SPOT + '\nvMask = uv; vUp = normal.y;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vSpot; varying vec2 vMask; varying float vUp; uniform sampler2D maskMap, grassMap, pavedMap, gravelMap, soilMap, rockMap; uniform vec4 tileA; uniform float tileB;
      ${CLOSE}`)
      .replace('#include <map_fragment>', `vec3 cover = texture2D(maskMap, vMask).rgb; if (min(cover.r, min(cover.g, cover.b)) > .6) discard;
      vec2 at = vec2(vSpot.x, -vSpot.z);
      vec3 fine = close(grassMap, at * tileA.x, 11.7), wide = texture2D(grassMap, at.yx * tileA.x * .137 + .3).rgb, mean = textureLod(grassMap, vec2(.5), 9.).rgb;
      vec3 own = fine * mix(vec3(1.), wide / max(mean, vec3(.02)), .55);
      own = mix(own, texture2D(rockMap, vec2(at.x + at.y, vSpot.y) * tileB).rgb, 1. - smoothstep(.72, .84, vUp));
      own = mix(own, close(soilMap, at * tileA.w, 6.3), cover.b); own = mix(own, close(gravelMap, at * tileA.z, 6.3), cover.g); own = mix(own, close(pavedMap, at * tileA.y, 6.3), cover.r);
      diffuseColor.rgb = own;`);
    lampLit(s);
  };
  m.customProgramCacheKey = () => 'ground';
  return m;
}
