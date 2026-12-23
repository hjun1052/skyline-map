// What happens to the picture after it is drawn: soft contact shadows in corners and under things, a glow around bright
// lights, then the tones a camera would give it.
import * as T from 'three';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

const VERT = 'varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0., 1.); }';
const pass = (fragmentShader: string, uniforms: Record<string, unknown>) => new FullScreenQuad(new T.ShaderMaterial({ vertexShader: VERT, fragmentShader: 'varying vec2 at;\n' + fragmentShader, uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])), depthTest: false, depthWrite: false }));
const DEPTH = 'uniform sampler2D depth; uniform float near, far; float away(vec2 p) { float d = texture2D(depth, p).r; return near * far / (far - d * (far - near)); }';

export class Post {
  private full = new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, samples: 4, depthTexture: new T.DepthTexture(1, 1, T.UnsignedIntType) });
  private half = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.UnsignedByteType, depthBuffer: false }));
  private glow = [0, 1].map(() => new T.WebGLRenderTarget(1, 1, { type: T.HalfFloatType, depthBuffer: false }));
  private shade = pass(`${DEPTH} uniform vec2 lens, size;
    vec3 spot(vec2 p) { float d = away(p); return vec3((p * 2. - 1.) * lens * d, d); }
    void main() {
      vec3 p = spot(at); if (p.z > 220.) { gl_FragColor = vec4(1.); return; }
      vec2 e = 1. / size; vec3 l = spot(at - vec2(e.x, 0.)), r = spot(at + vec2(e.x, 0.)), b = spot(at - vec2(0., e.y)), t = spot(at + vec2(0., e.y));
      vec3 dx = abs(r.z - p.z) < abs(p.z - l.z) ? r - p : p - l, dy = abs(t.z - p.z) < abs(p.z - b.z) ? t - p : p - b, n = normalize(cross(dy, dx));
      float turn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715)))) * 6.2832, sum = 0.;
      const float N = 14.; float wide = 1.1 + p.z * .012;
      for (float i = 0.; i < N; i++) {
        float a = turn + i * 2.39996, k = sqrt((i + .5) / N); vec2 o = vec2(cos(a), sin(a)) * k * wide / (lens * p.z * 2.);
        o = clamp(o, -.18, .18); vec3 v = spot(at + o) - p; float d2 = dot(v, v);
        sum += max(0., dot(v, n) - .02 * p.z * .08 - .015) / (d2 + .06) * max(0., 1. - d2 / (wide * wide * 2.));
      }
      gl_FragColor = vec4(vec3(mix(clamp(1. - sum * 1.9 / N * wide, 0., 1.), 1., smoothstep(120., 220., p.z))), 1.);
    }`, { depth: this.full.depthTexture, near: 1, far: 1, lens: new T.Vector2(), size: new T.Vector2() });
  private smooth = pass(`${DEPTH} uniform sampler2D shade; uniform vec2 step; void main() {
      float d = away(at), s = 0., w = 0.; for (float i = -3.; i <= 3.; i++) { vec2 p = at + step * i; float k = exp(-i * i * .14) * max(0.001, 1. - abs(away(p) - d) / (.03 * d + .05)); s += texture2D(shade, p).r * k; w += k; }
      gl_FragColor = vec4(vec3(s / w), 1.); }`, { depth: this.full.depthTexture, near: 1, far: 1, shade: null, step: new T.Vector2() });
  private bright = pass(`uniform sampler2D image; uniform float over; void main() { vec3 c = min(texture2D(image, at).rgb, vec3(12.)); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * max(0., l - over) / max(l, .001), 1.); }`, { image: this.full.texture, over: 1 });
  private blur = pass(`uniform sampler2D image; uniform vec2 step; void main() { vec3 s = vec3(0.); float w = 0.; for (float i = -8.; i <= 8.; i++) { float k = exp(-i * i / 24.); s += texture2D(image, at + step * i).rgb * k; w += k; } gl_FragColor = vec4(s / w, 1.); }`, { image: null, step: new T.Vector2() });
  private final = pass(`uniform sampler2D image, shade, glow; uniform float shine; void main() {
      vec3 c = texture2D(image, at).rgb; float a = texture2D(shade, at).r; c *= mix(vec3(a), vec3(1.), .12 * c / (c + .4));
      c += texture2D(glow, at).rgb * shine; vec2 v = at - .5; c *= 1. - dot(v, v) * .22; c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, 1.18); gl_FragColor = vec4(max(c, 0.), 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`, { image: this.full.texture, shade: null, glow: null, shine: 0.25 });
  resize(w: number, h: number) { this.full.setSize(w, h); for (const t of this.half) t.setSize(w >> 1, h >> 1); for (const t of this.glow) t.setSize(w >> 2, h >> 2); }
  private to(r: T.WebGLRenderer, p: FullScreenQuad, target: T.WebGLRenderTarget | null, u: Record<string, unknown>) { const m = p.material as T.ShaderMaterial; for (const k in u) m.uniforms[k].value = u[k]; r.setRenderTarget(target); p.render(r); }
  render(r: T.WebGLRenderer, scene: T.Scene, c: T.PerspectiveCamera, night: number) {
    r.setRenderTarget(this.full); r.render(scene, c);
    const y = Math.tan(c.fov * Math.PI / 360), { width: w, height: h } = this.half[0], lens = { near: c.near, far: c.far }, [a, b] = this.half, [g, k] = this.glow;
    this.to(r, this.shade, a, { ...lens, lens: new T.Vector2(y * c.aspect, y), size: new T.Vector2(w, h) });
    this.to(r, this.smooth, b, { ...lens, shade: a.texture, step: new T.Vector2(1 / w, 0) });
    this.to(r, this.smooth, a, { ...lens, shade: b.texture, step: new T.Vector2(0, 1 / h) });
    this.to(r, this.bright, g, { over: 1.4 - night * 0.7 });
    this.to(r, this.blur, k, { image: g.texture, step: new T.Vector2(1 / g.width, 0) });
    this.to(r, this.blur, g, { image: k.texture, step: new T.Vector2(0, 1 / g.height) });
    this.to(r, this.final, null, { shade: a.texture, glow: g.texture, shine: 0.12 + night * 0.4 });
  }
  dispose() { this.full.depthTexture?.dispose(); for (const t of [this.full, ...this.half, ...this.glow]) t.dispose(); for (const p of [this.shade, this.smooth, this.bright, this.blur, this.final]) { (p.material as T.Material).dispose(); p.dispose(); } }
}
