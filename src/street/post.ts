// What happens to the picture after it is drawn: soft contact shadows in corners and under things, a glow around bright
// lights, then the tones a camera would give it. While nothing moves, picture after picture is added up, each seen from
// a fraction of a pixel aside: edges, leaves and shadows come out as fine as in a photo.
import * as T from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERT = 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const pass = (fragmentShader: string, uniforms: Record<string, unknown>) => new FullScreenQuad(new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: 'varying vec2 at;\n' + fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false }));
const DEPTH = 'uniform sampler2D depth; uniform float near, far; float away(vec2 p) { float d = texture2D(depth, p).r; return near * far / (far - d * (far - near)); }';

/** evenly spread numbers between 0 and 1 (Halton) */
export const spread = (i: number, base: number) => { let f = 1, r = 0; for (; i > 0; i = Math.floor(i / base)) { f /= base; r += f * (i % base); } return r; };

export class Post {
  private full = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4, depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType) });
  private half = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.UnsignedByteType, depthBuffer: false }));
  private glow = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false }));
  private shade = pass(`${DEPTH} uniform vec2 lens, size; uniform float turned;
    vec3 spot(vec2 p) { float d = away(p); return vec3((p * 2. - 1.) * lens * d, d); }
    void main() {
      vec3 p = spot(at); if (p.z > 220.) { gl_FragColor = vec4(1.); return; }
      vec2 e = 1. / size; vec3 l = spot(at - vec2(e.x, 0.)), r = spot(at + vec2(e.x, 0.)), b = spot(at - vec2(0., e.y)), t = spot(at + vec2(0., e.y));
      vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l, dy = abs(t.z - p.z) < abs(p.z - b.z) ? t - p : p - b, n = normalize(cross(dy, dx));
      float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + turned) * 6.2832, sum = 0.;
      const float N = 14.; float wide = 1.1 + p.z * .012;
      for (float i = 0.; i < N; i++) {
        float a = turn + i * 2.39996, k = sqrt((i + .5) / N); vec2 o = vec2(cos(a), sin(a)) * k * wide / (lens * p.z * 2.);
        o = clamp(o, -.18, .18); vec3 v = spot(at + o) - p; float d2 = dot(v, v);
        sum += max(0., dot(v, n) - .02 * p.z * .08 - .015) / (d2 + .06) * max(0., 1. - d2 / (wide * wide * 2.));
      }
      gl_FragColor = vec4(vec3(mix(clamp(1. - sum * 1.9 / N * wide, 0., 1.), 1., smoothstep(120., 220., p.z))), 1.);
    }`, { depth: this.full.depthTexture, near: 1, far: 1, lens: new T.Vector2(), size: new T.Vector2(), turned: 0 });
  private smooth = pass(`${DEPTH} uniform sampler2D shade; uniform vec2 step; void main() {
      float d = away(at), s = 0., w = 0.; for (float i = -3.; i <= 3.; i++) { vec2 p = at + step * i; float k = exp(-i * i * .14) * max(0.001, 1. - abs(away(p) - d) / (.03 * d + .05)); s += texture2D(shade, p).r * k; w += k; }
      gl_FragColor = vec4(vec3(s / w), 1.); }`, { depth: this.full.depthTexture, near: 1, far: 1, shade: null, step: new T.Vector2() });
  private bright = pass(`uniform sampler2D image; uniform float over; void main() { vec3 c = min(texture2D(image, at).rgb, vec3(12.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * max(0., l - over) / max(l, .001), 1.); }`, { image: this.full.texture, over: 1 });
  private blur = pass(`uniform sampler2D image; uniform vec2 step; void main() { vec3 s = vec3(0.); float w = 0.; for (float i = -8.; i <= 8.; i++) { float k = exp(-i * i / 24.); s += texture2D(image, at + step * i).rgb * k; w += k; } gl_FragColor = vec4(s / w, 1.); }`, { image: null, step: new T.Vector2() });
  // bright spots are held back in the sum, or the edge of a lamp would stay jagged
  private add = pass(`uniform sampler2D image, shade, glow; uniform float shine; uniform vec2 aside; uniform bool exact; void main() {
      vec2 p = at + aside, size = vec2(textureSize(image, 0)); vec3 c = exact ? texelFetch(image, ivec2(clamp(p * size, vec2(0.), size - 1.)), 0).rgb : texture2D(image, p).rgb;
      if (any(isnan(c)) || any(isinf(c))) c = vec3(0.);
      float a = texture2D(shade, p).r; c *= mix(vec3(a), vec3(1.), .12 * c / (c + .4));
      c += texture2D(glow, p).rgb * shine; gl_FragColor = vec4(c / (1. + max(c.r, max(c.g, c.b))), 1.); }`, { image: this.full.texture, shade: null, glow: null, shine: 0.25, aside: new T.Vector2(), exact: false });
  private show = pass(`uniform sampler2D sum; uniform float count; void main() {
      vec3 c = max(texture2D(sum, at).rgb / count, 0.); c /= max(1. - max(c.r, max(c.g, c.b)), .001);
      vec2 v = at - .5; c *= 1. - dot(v, v) * .22; c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.22); c = pow(max(c, 0.) / .1, vec3(1.07)) * .1; gl_FragColor = vec4(max(c, 0.), 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) - .5) / 255.; // no bands in the sky
    }`, { sum: null, count: 1 });
  private sum = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter });
  /** pictures added up so far */
  count = 0;
  /** w, h: what is drawn; the picture shown can have more pixels */
  resize(w: number, h: number, shownW: number, shownH: number) { this.count = 0; this.full.setSize(w, h); for (const t of this.half) t.setSize(w >> 1, h >> 1); for (const t of this.glow) t.setSize(w >> 2, h >> 2); this.sum.setSize(shownW, shownH); }
  private to(r: T.WebGLRenderer, p: FullScreenQuad, target: T.WebGLRenderTarget | null, u: Record<string, unknown>) { const m = p.material as T.ShaderMaterial; for (const k in u) m.uniforms[k].value = u[k]; r.setRenderTarget(target); p.render(r); }
  /** draws one more picture, or the first again */
  render(r: T.WebGLRenderer, scene: T.Scene, c: T.PerspectiveCamera, night: number, again: boolean) {
    if (again) this.count = 0;
    const n = this.count++, x = n ? spread(n, 2) - 0.5 : 0, z = n ? spread(n, 3) - 0.5 : 0;
    if (n) c.setViewOffset(this.full.width, this.full.height, x, z, this.full.width, this.full.height);
    r.setRenderTarget(this.full); r.render(scene, c);
    if (n) c.clearViewOffset();
    const y = Math.tan(c.fov * Math.PI / 360), { width: w, height: h } = this.half[0], lens = { near: c.near, far: c.far }, [a, b] = this.half, [g, k] = this.glow;
    this.to(r, this.shade, a, { ...lens, lens: new T.Vector2(y * c.aspect, y), size: new T.Vector2(w, h), turned: n * 0.618 });
    this.to(r, this.smooth, b, { ...lens, shade: a.texture, step: new T.Vector2(1 / w, 0) });
    this.to(r, this.smooth, a, { ...lens, shade: b.texture, step: new T.Vector2(0, 1 / h) });
    this.to(r, this.bright, g, { over: 1.4 - night * 0.7 });
    this.to(r, this.blur, k, { image: g.texture, step: new T.Vector2(1 / g.width, 0) });
    this.to(r, this.blur, g, { image: k.texture, step: new T.Vector2(0, 1 / g.height) });
    Object.assign(this.add.material as T.Material, n ? { blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor, blendEquation: T.AddEquation } : { blending: T.NoBlending });
    const clear = r.autoClear; r.autoClear = false;
    this.to(r, this.add, this.sum, { shade: a.texture, glow: g.texture, shine: 0.12 + night * 0.4, aside: new T.Vector2(-x / this.full.width, z / this.full.height), exact: n > 0 });
    r.autoClear = clear;
  }
  /** puts the picture on the canvas, with things on top that aren't part of it */
  present(r: T.WebGLRenderer, over: T.Scene, c: T.Camera) {
    this.to(r, this.show, null, { sum: this.sum.texture, count: this.count });
    const clear = r.autoClear; r.autoClear = false; r.render(over, c); r.autoClear = clear;
  }
  dispose() { this.full.depthTexture?.dispose(); for (const t of [this.full, this.sum, ...this.half, ...this.glow]) t.dispose(); for (const p of [this.shade, this.smooth, this.bright, this.blur, this.add, this.show]) { (p.material as T.Material).dispose(); p.dispose(); } }
}
