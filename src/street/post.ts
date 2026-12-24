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

const buffer = () => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4, depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType) });

export class Post {
  // the picture itself, and a smaller one for while moving, when nobody sees the detail but everybody sees a stutter
  private full = buffer(); private quick = buffer();
  private half = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false }));
  private glow = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false }));
  // a: how open a spot is; rgb: the light its neighbours throw on it, which is what tells a photo from a clay model
  private shade = pass(`${DEPTH} uniform sampler2D image; uniform vec2 lens, size; uniform float turned;
    vec3 spot(vec2 p) { float d = away(p); return vec3((p * 2. - 1.) * lens * d, d); }
    void main() {
      vec3 p = spot(at); if (p.z > 220.) { gl_FragColor = vec4(0., 0., 0., 1.); return; }
      vec2 e = 1. / size; vec3 l = spot(at - vec2(e.x, 0.)), r = spot(at + vec2(e.x, 0.)), b = spot(at - vec2(0., e.y)), t = spot(at + vec2(0., e.y));
      vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l, dy = abs(t.z - p.z) < abs(p.z - b.z) ? t - p : p - b, n = cross(dy, dx); n = dot(n, n) > 0. ? normalize(n) : vec3(0., 0., 1.);
      float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + turned) * 6.2832, sum = 0.; vec3 near3 = vec3(0.);
      const float N = 14.; float wide = 1.1 + p.z * .012;
      for (float i = 0.; i < N; i++) {
        float a = turn + i * 2.39996, k = sqrt((i + .5) / N); vec2 o = vec2(cos(a), sin(a)) * k * wide / (lens * p.z * 2.);
        o = clamp(o, -.18, .18); vec3 v = spot(at + o) - p; float d2 = dot(v, v);
        sum += max(0., dot(v, n) - .02 * p.z * .08 - .015) / (d2 + .06) * max(0., 1. - d2 / (wide * wide * 2.));
        // the same places, further out, as little lamps
        vec2 q = at + clamp(o * 3.2, -.3, .3); v = spot(q) - p; d2 = dot(v, v); float up = max(0., dot(v, n) - .02) / sqrt(d2 + .01);
        near3 += min(texture2D(image, q).rgb, vec3(4.)) * up * max(0., 1. - d2 / (wide * wide * 16.));
      }
      float gone = smoothstep(120., 220., p.z); gl_FragColor = vec4(near3 / N * (1. - gone), mix(clamp(1. - sum * 1.9 / N * wide, 0., 1.), 1., gone));
    }`, { image: this.full.texture, depth: this.full.depthTexture, near: 1, far: 1, lens: new T.Vector2(), size: new T.Vector2(), turned: 0 });
  private smooth = pass(`${DEPTH} uniform sampler2D shade; uniform vec2 step; void main() {
      float d = away(at), w = 0.; vec4 s = vec4(0.); for (float i = -3.; i <= 3.; i++) { vec2 p = at + step * i; float k = exp(-i * i * .14) * max(0.001, 1. - abs(away(p) - d) / (.03 * d + .05)); s += texture2D(shade, p) * k; w += k; }
      gl_FragColor = s / w; }`, { depth: this.full.depthTexture, near: 1, far: 1, shade: null, step: new T.Vector2() });
  private bright = pass(`uniform sampler2D first, sum; uniform float over, count, enough; void main() { vec3 c = min(mix(texture2D(first, at).rgb, texture2D(sum, at).rgb / max(count, 1.), smoothstep(0., enough, count)), vec3(12.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * max(0., l - over) / max(l, .001), 1.); }`, { first: null, sum: null, over: 1, count: 1, enough: 40 });
  private blur = pass(`uniform sampler2D image; uniform vec2 step; void main() { vec3 s = vec3(0.); float w = 0.; for (float i = -8.; i <= 8.; i++) { float k = exp(-i * i / 24.); s += texture2D(image, at + step * i).rgb * k; w += k; } gl_FragColor = vec4(s / w, 1.); }`, { image: null, step: new T.Vector2() });
  private add = pass(`uniform sampler2D image, shade; uniform vec2 aside; uniform bool exact, corners; void main() {
      vec2 p = at + aside, size = vec2(textureSize(image, 0)); vec3 c = exact ? texelFetch(image, ivec2(clamp(p * size, vec2(0.), size - 1.)), 0).rgb : texture2D(image, p).rgb;
      if (any(isnan(c)) || any(isinf(c))) c = vec3(0.);
      c = min(c, vec3(30.)); if (!corners) { gl_FragColor = vec4(c, 1.); return; } vec4 a = texture2D(shade, p); if (any(isnan(a)) || any(isinf(a))) a = vec4(0., 0., 0., 1.); vec3 own = c / max(max(c.r, max(c.g, c.b)), .01); c *= mix(vec3(a.a), vec3(1.), .12 * c / (c + .4));
      gl_FragColor = vec4(c + a.rgb * own * .5, 1.); }`, { image: this.full.texture, shade: null, aside: new T.Vector2(), exact: false, corners: true });
  // How much more or less light each place got in the finished picture than in the quick one (rgb), and how far away it is (a). It goes along with the
  // places as one moves, so that setting off doesn't take away the soft shadows that were just there.
  private light = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter }));
  private learn = pass(`${DEPTH} uniform sampler2D first, sum, plain, light; uniform float count; void main() {
      float d = away(at), w = 0.; vec3 a = vec3(0.), b = vec3(0.); vec2 e = 1. / vec2(textureSize(light, 0));
      for (float y = -2.; y <= 2.; y++) for (float x = -2.; x <= 2.; x++) { vec2 p = at + vec2(x, y) * e * 1.5; float k = exp(-(x * x + y * y) * .2) * max(.001, 1. - abs(away(p) - d) / (.03 * d + .05)); a += k * min(MIXED, vec3(8.)); b += k * min(texture2D(plain, p).rgb, vec3(8.)); }
      // soft shadows have hardly a colour, and far off a place is smaller than what this can tell apart
      vec3 r = (a + .01) / (b + .01); r = mix(vec3(dot(a + .01, vec3(.21, .72, .07)) / dot(b + .01, vec3(.21, .72, .07))), r, .4); gl_FragColor = vec4(mix(clamp(r, .3, 2.5), vec3(1.), smoothstep(60., 160., d)), min(d, 6e4)); }`.replace('MIXED', 'mix(texture2D(first, p).rgb * texture2D(light, p).rgb, texture2D(sum, p).rgb / max(count, 1.), smoothstep(0., 40., count))'), { depth: this.full.depthTexture, near: 1, far: 1, first: null, sum: null, plain: null, light: null, count: 0 });
  private carry = pass(`${DEPTH} uniform sampler2D light; uniform vec2 lens, was; uniform mat4 back; void main() {
      float d = away(at); vec4 v = back * vec4((at * 2. - 1.) * lens * d, -d, 1.); float z = -v.z; vec2 p = v.xy / (max(z, .01) * was) * .5 + .5, size = vec2(textureSize(light, 0)), q = p * size;
      vec4 s = vec4(1., 1., 1., 0.) * 1e-4; s.a = 1e-4;
      if (z > .1) for (float y = -1.; y <= 1.; y++) for (float x = -1.; x <= 1.; x++) {
        vec2 c = floor(q) + vec2(x, y) + .5, o = c - q; if (c.x < 0. || c.y < 0. || c.x > size.x || c.y > size.y) continue;
        vec4 l = texelFetch(light, ivec2(c), 0); float k = exp(-dot(o, o) * 2.5) * max(0., 1. - abs(l.a - z) / (.06 * z + .15)); s += vec4(l.rgb, 1.) * k; }
      gl_FragColor = vec4(s.rgb / s.a, min(d, 6e4)); }`, { depth: this.full.depthTexture, near: 1, far: 1, light: null, lens: new T.Vector2(), was: new T.Vector2(), back: new T.Matrix4() });
  private show = pass(`${DEPTH} uniform sampler2D first, sum, glow, light; uniform float count, enough, shine, round, punch; void main() {
      vec3 c = texture2D(first, at).rgb;
      if (count < enough) { // of the four nearest places, those that are as far away
        vec2 size = vec2(textureSize(light, 0)), q = at * size - .5, i = floor(q), f = q - i; float d = min(away(at), 6e4); vec4 s = vec4(1., 1., 1., 1.) * 1e-4;
        for (float y = 0.; y <= 1.; y++) for (float x = 0.; x <= 1.; x++) { vec4 l = texelFetch(light, ivec2(clamp(i + vec2(x, y), vec2(0.), size - 1.)), 0); s += vec4(l.rgb, 1.) * abs(1. - x - f.x) * abs(1. - y - f.y) * max(1e-3, 1. - abs(l.a - d) / (.06 * d + .15)); }
        c *= s.rgb / s.a;
      }
      if (count > 0.) c = mix(c, texture2D(sum, at).rgb / count, smoothstep(0., enough, count));
      c = max(c + texture2D(glow, at).rgb * shine, 0.);
      vec2 v = at - .5; c *= 1. - dot(v, v) * round; c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, punch); c = pow(max(c, 0.) / .1, vec3(punch)) * .1; gl_FragColor = vec4(c, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) + fract(sin(dot(gl_FragCoord.xy, vec2(39.346, 11.135))) * 24634.6345) - 1.;
      gl_FragColor.rgb += grain * .012; // a sensor's grain; it also hides bands in the sky
    }`, { first: null, sum: null, glow: null, light: null, depth: null, near: 1, far: 1, count: 0, enough: 40, shine: 0.25, round: 0.3, punch: 1 });
  private first = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false });
  private plain = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false });
  private known = false; private view = new T.Matrix4(); private lens = new T.Vector2();
  private sum = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false });
  /** how much darker the corners are, as with a lens */
  round = 0.3;
  /** how strong the contrast and the colours are */
  punch = 1.16;
  /** seen from far above, one finished picture after the other: too far for the shadows in corners, and nothing to show in the meantime, so that there
   * is no first picture and every one counts alike. Enough of them smooth the edges without the graphics card's help. Set before `resize` */
  flat = false;
  /** pictures added up so far, not counting the first, which is all there is while moving */
  count = 0;
  /** the light has changed: what was known about it is of no use */
  forget() { this.known = false; }
  /** w, h: what is drawn; the picture shown can have more pixels */
  resize(w: number, h: number, shownW: number, shownH: number) { this.count = 0; this.known = false; this.full.samples = this.flat ? 0 : 4; this.plain.setSize(w >> 1, h >> 1); for (const t of this.light) t.setSize(w >> 2, h >> 2); this.full.setSize(w, h); this.quick.setSize(Math.round(w * 0.75), Math.round(h * 0.75)); this.first.setSize(shownW, shownH); for (const t of this.half) t.setSize(w >> 1, h >> 1); for (const t of this.glow) t.setSize(w >> 2, h >> 2); this.sum.setSize(shownW, shownH); }
  private to(r: T.WebGLRenderer, p: FullScreenQuad, target: T.WebGLRenderTarget | null, u: Record<string, unknown>) { const m = p.material as T.ShaderMaterial; for (const k in u) m.uniforms[k].value = u[k]; r.setRenderTarget(target); p.render(r); }
  /** draws one more picture, or the first again; or that one as it would be now, not to be shown, but to know what the finished one adds to it */
  render(r: T.WebGLRenderer, scene: T.Scene, c: T.PerspectiveCamera, again: boolean, plain = false) {
    const [now, next] = this.light, near = c.near, far = c.far;
    if (again && !plain && this.count && this.known) this.to(r, this.learn, next, { near, far, depth: this.full.depthTexture, first: this.first.texture, sum: this.sum.texture, plain: this.plain.texture, light: now.texture, count: this.count }), this.light.reverse();
    const n = again ? 0 : this.count + 1, x = n ? spread(n, 2) - 0.5 : 0, z = n ? spread(n, 3) - 0.5 : 0;
    if (!plain) this.count = n;
    if (n) c.setViewOffset(this.full.width, this.full.height, x, z, this.full.width, this.full.height);
    const from = n ? this.full : this.quick; r.setRenderTarget(from); r.render(scene, c);
    if (n) c.clearViewOffset();
    const y = Math.tan(c.fov * Math.PI / 360), { width: w, height: h } = this.half[0], lens = { near: c.near, far: c.far }, [a, b] = this.half;
    if (!this.flat) {
      this.to(r, this.shade, a, { ...lens, image: from.texture, depth: from.depthTexture, lens: new T.Vector2(y * c.aspect, y), size: new T.Vector2(w, h), turned: n * 0.618 });
      this.to(r, this.smooth, b, { ...lens, depth: from.depthTexture, shade: a.texture, step: new T.Vector2(1 / w, 0) });
      this.to(r, this.smooth, a, { ...lens, depth: from.depthTexture, shade: b.texture, step: new T.Vector2(0, 1 / h) });
    }
    Object.assign(this.add.material as T.Material, n > 1 ? { blending: T.CustomBlending, blendSrc: T.OneFactor, blendDst: T.OneFactor, blendEquation: T.AddEquation } : { blending: T.NoBlending });
    const clear = r.autoClear; r.autoClear = false;
    this.to(r, this.add, n ? this.sum : plain ? this.plain : this.first, { image: from.texture, shade: a.texture, aside: new T.Vector2(-x / this.full.width, z / this.full.height), exact: n > 0, corners: !this.flat });
    r.autoClear = clear;
    if (!again || plain) return;
    const [old, fresh] = this.light, wide = new T.Vector2(y * c.aspect, y);
    const back = this.view.multiply(c.matrixWorld);
    // nothing known, or a jump to somewhere else: a place that is nowhere, so that every light stays as it is
    if (!this.known || back.elements.slice(12, 15).some((v) => Math.abs(v) > 20)) back.makeScale(1, 1, -1);
    this.to(r, this.carry, fresh, { near, far, depth: from.depthTexture, light: old.texture, lens: wide, was: this.lens, back });
    this.light.reverse(); this.known = true; this.view.copy(c.matrixWorldInverse); this.lens.copy(wide);
  }
  /** puts the picture on the canvas, with things on top that aren't part of it */
  present(r: T.WebGLRenderer, over: T.Scene, c: T.Camera, night: number) {
    const [g, k] = this.glow;
    this.to(r, this.bright, g, { first: this.first.texture, sum: this.sum.texture, count: this.count, enough: this.flat ? 1 : 40, over: 1.4 - night * 0.7 });
    this.to(r, this.blur, k, { image: g.texture, step: new T.Vector2(1 / g.width, 0) });
    this.to(r, this.blur, g, { image: k.texture, step: new T.Vector2(0, 1 / g.height) });
    this.to(r, this.show, null, { first: this.first.texture, sum: this.sum.texture, glow: g.texture, light: this.light[0].texture, depth: this.quick.depthTexture, near: (c as T.PerspectiveCamera).near, far: (c as T.PerspectiveCamera).far, count: this.count, enough: this.flat ? 1 : 40, shine: 0.12 + night * 0.4, round: this.round, punch: this.punch });
    const clear = r.autoClear; r.autoClear = false; r.render(over, c); r.autoClear = clear;
  }
  dispose() { for (const t of [this.full, this.quick]) t.depthTexture?.dispose(); for (const t of [this.full, this.quick, this.first, this.plain, this.sum, ...this.light, ...this.half, ...this.glow]) t.dispose(); for (const p of [this.shade, this.smooth, this.bright, this.blur, this.add, this.learn, this.carry, this.show]) { (p.material as T.Material).dispose(); p.dispose(); } }
}
