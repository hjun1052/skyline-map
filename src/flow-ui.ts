// "City flow": everyone who was on the move when the game saved, all at once, each on the way the game had planned for
// them (sim/follow.ts flowOf). A dot per person, moved here on the CPU and drawn by a WebGL layer over a darkened map.
import type { CustomLayerInterface, Map as MLMap } from 'maplibre-gl';
import { FLOW_KINDS, type Flow } from './sim/follow';
import { toLngLat } from './geo';
import { elevationAt } from './dem';
import { isPhone } from './sheet';
import { canRecord, recordMap } from './map-video';
import { t, locale } from './i18n';

const DOTS = 'sim-flow';
const N = FLOW_KINDS.length, GONE = N; // GONE: arrived, not drawn
const COLOR = ['#ffd27a', '#5fe08a', '#ff6f61', '#4db5ff', '#c08cff', '#38e0d8', '#ff8fd0'];
/** typical metres a second, an estimate (the panel says so), and how much faster than that the animation runs */
const PACE = [1.4, 4.6, 11, 8, 18, 8, 60], RATE = 60;
/** the night the map is dimmed to: colour times opacity, opacity */
const DIM = [0.021, 0.034, 0.067, 0.78];
/** older places of each dot drawn behind it, and milliseconds between them */
const TRAIL = 6, GAP = 70;
// i18n-keys
const LABEL = ['Walk', 'Cycling', 'Drive', 'Bus', 'Rail or cable car', 'Ferry or ship', 'Aircraft'];
// end i18n-keys
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** everyone's place along their way; `dots`: x, z, height, kind for each person */
export function flowRun(f: Flow) {
  const n = f.start.length - 1, dots = new Float32Array(n * 4), leg = new Uint32Array(n), pt = new Uint32Array(n), left = new Int32Array(N);
  const put = (i: number, p: number) => { dots[i * 4 + 3] = p < f.start[i + 1] ? f.kind[f.way[p]] : GONE; };
  const run = {
    dots, left,
    restart() {
      left.fill(0);
      for (let i = 0; i < n; i++) {
        dots[i * 4] = f.at[i * 2]; dots[i * 4 + 1] = f.at[i * 2 + 1];
        pt[i] = f.from[f.way[leg[i] = f.start[i]]];
        put(i, leg[i]); left[dots[i * 4 + 3]]++;
      }
    },
    /** everyone moves on by so many seconds at their pace; false once all have arrived */
    step(sec: number): boolean {
      left.fill(0);
      let any = false;
      for (let i = 0, o = 0; i < n; i++, o += 4) {
        if (dots[o + 3] === GONE) continue;
        // a fifth faster or slower, so that people who set off together (a stop, a train) spread out
        let time = sec * (0.8 + 0.4 * ((i * 0.618034) % 1)), x = dots[o], z = dots[o + 1];
        while (time > 0) {
          const w = f.way[leg[i]];
          if (pt[i] >= f.from[w + 1]) {
            put(i, ++leg[i]);
            if (dots[o + 3] === GONE) break;
            pt[i] = f.from[f.way[leg[i]]];
            continue;
          }
          const q = pt[i] * 2, dx = f.pts[q] - x, dz = f.pts[q + 1] - z, need = Math.hypot(dx, dz) / PACE[dots[o + 3]];
          if (need > time) { x += dx * time / need; z += dz * time / need; break; }
          x = f.pts[q]; z = f.pts[q + 1]; time -= need; pt[i]++;
        }
        dots[o] = x; dots[o + 1] = z;
        if (dots[o + 3] !== GONE) { left[dots[o + 3]]++; any = true; }
      }
      return any;
    },
  };
  run.restart();
  return run;
}

const VERT = `#version 300 es
uniform mat4 u_m; uniform float u_size; uniform vec3 u_c[${N}];
in vec4 a; out vec3 c;
void main() {
  // no size: a triangle over the whole map, to dim it
  if (u_size == 0.) { gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.); c = vec3(0.); return; }
  int k = int(a.w);
  c = k < ${N} ? u_c[k] : vec3(0.);
  gl_Position = k < ${N} ? u_m * vec4(a.xyz, 1.) : vec4(2., 2., 2., 1.);
  gl_PointSize = u_size;
}`;
const FRAG = `#version 300 es
precision mediump float;
uniform float u_a; uniform vec4 u_dim; in vec3 c; out vec4 o;
void main() { if (u_a == 0.) { o = u_dim; return; } float d = 1. - 2. * length(gl_PointCoord - .5); if (d <= 0.) discard; float k = u_a * min(1., d * 1.6); o = vec4(c * k, k); }`;

export function createFlow(map: MLMap, deps: {
  loaded: () => boolean;
  /** ask the worker for everyone's way */
  ask: () => void;
  openPanel: (title: string, sub: string, body: string, refresh: () => void, low?: boolean) => void;
  closePanel: () => void;
  section: (rows: string) => string;
  fit: (pts: [number, number][]) => void;
  toast: (m: string) => void;
  /** the city's name and the save's in-game date, for a video's caption */
  title: () => { city: string; date: string };
}) {
  type Shown = { run: ReturnType<typeof flowRun>; playing: boolean; /** not where the last frame had them: no trails */ jumped: boolean; lost: number; people: { shown: number; moving: number } };
  let video: ReturnType<typeof recordMap> | null = null;
  let cur: Shown | null = null, last = 0, told = 0, people = { shown: 0, moving: 0 };

  function layer(s: Shown): CustomLayerInterface {
    let prog: WebGLProgram, bufs: { vao: WebGLVertexArrayObject; buf: WebGLBuffer }[] = [], head = 0, turned = 0, high = 0, turn = 0;
    const n = s.run.dots.length / 4, trail = isPhone() ? 3 : TRAIL, u: Record<string, WebGLUniformLocation | null> = {};
    return {
      id: DOTS, type: 'custom', renderingMode: '2d',
      onAdd(_m, gl) {
        prog = gl.createProgram()!;
        for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]] as const) { const sh = gl.createShader(type)!; gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh); gl.deleteShader(sh); }
        gl.bindAttribLocation(prog, 0, 'a'); gl.linkProgram(prog);
        for (const k of ['u_m', 'u_size', 'u_c', 'u_a', 'u_dim']) u[k] = gl.getUniformLocation(prog, k);
        bufs = Array.from({ length: trail + 1 }, () => {
          const vao = gl.createVertexArray()!, buf = gl.createBuffer()!;
          gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, s.run.dots, gl.DYNAMIC_DRAW);
          gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
          return { vao, buf };
        });
        gl.bindVertexArray(null);
      },
      onRemove(_m, gl) { for (const b of bufs) { gl.deleteVertexArray(b.vao); gl.deleteBuffer(b.buf); } gl.deleteProgram(prog); },
      render(gl, args) {
        const now = performance.now(), dt = Math.min(100, now - last), dots = s.run.dots; // (a tab left in the background doesn't jump ahead)
        last = now;
        if (s.playing) {
          if (!s.run.step((dt / 1000) * RATE)) { video?.stop(); /* one run is the longest video */ s.run.restart(); s.jumped = true; }
          if (now - turned > GAP) { head = (head + 1) % bufs.length; turned = now; }
          if (now - told > 250) { told = now; counts(s); if (video) { button(s); if (s.run.left.reduce((a, b) => a + b, 0) < dots.length / 400) video.stop(); /* the last 1% on an empty map make no video */ } }
          map.triggerRepaint();
        }
        // on 3D terrain an eighth of the dots get their height each frame (it is slow, and they move a few metres), all when they jumped
        const h = map.getTerrain()?.exaggeration ?? 0, all = s.jumped || h !== high;
        if (all || (h && s.playing)) { turn = (turn + 1) % 8; for (let o = all ? 0 : turn * 4; o < dots.length; o += all ? 4 : 32) if (dots[o + 3] !== GONE) dots[o + 2] = h ? elevationAt(dots[o], dots[o + 1])! * h : 0; }
        high = h; s.jumped = false;
        for (const b of all ? bufs : [bufs[head]]) { gl.bindBuffer(gl.ARRAY_BUFFER, b.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, dots); }
        // metres to clip space, multiplied here in doubles: dots would jitter at street level in the shader's floats
        const M = args.defaultProjectionData.mainMatrix as ArrayLike<number>, k = 1 / 40075016.68557849, m = new Float32Array(16);
        for (let r = 0; r < 4; r++) { m[r] = M[r] * k; m[4 + r] = -M[4 + r] * k; m[8 + r] = M[8 + r] * k; m[12 + r] = M[12 + r] + (M[r] + M[4 + r]) / 2; }
        gl.useProgram(prog);
        gl.uniformMatrix4fv(u.u_m, false, m);
        gl.uniform3fv(u.u_c, COLOR.flatMap((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255)));
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.STENCIL_TEST);
        gl.uniform4fv(u.u_dim, DIM); gl.uniform1f(u.u_size, 0); gl.uniform1f(u.u_a, 0);
        gl.bindVertexArray(bufs[0].vao); gl.drawArrays(gl.TRIANGLES, 0, 3);
        const size = Math.min(14, 3.2 * 2 ** ((map.getZoom() - 12) * 0.45)) * map.getPixelRatio();
        for (let i = bufs.length - 1; i >= 0; i--) { // the oldest first
          const age = i / bufs.length;
          gl.uniform1f(u.u_size, size * (1 - age * 0.6)); gl.uniform1f(u.u_a, i ? 0.3 * (1 - age) : 0.85);
          gl.bindVertexArray(bufs[(head - i + bufs.length) % bufs.length].vao);
          gl.drawArrays(gl.POINTS, 0, n);
        }
        gl.bindVertexArray(null);
      },
    };
  }
  const num = (n: number) => n.toLocaleString(locale());
  function counts(s: Shown) {
    const box = document.querySelector('#panel .flow');
    if (!box) return;
    box.querySelector('.follow-now')!.textContent = t('{n} still on the way', { n: num(s.run.left.reduce((a, b) => a + b, 0)) });
    box.querySelectorAll('[data-flow-n]').forEach((x, k) => { x.textContent = num(s.run.left[k]); });
  }
  function button(s: Shown) {
    const b = document.querySelector('#panel [data-flow="play"]');
    if (b) { b.textContent = s.playing ? t('Pause') : t('Play'); b.setAttribute('aria-pressed', String(s.playing)); }
    const v = document.querySelector('#panel [data-flow="video"]'), sec = video?.seconds() ?? 0;
    if (v) v.textContent = video ? t('Stop and save {time}', { time: `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` }) : t('Save as video');
  }
  /** a video of the map from the start of the run, until stopped or nearly everyone has arrived */
  function record(s: Shown) {
    if (video) { video.stop(); return; }
    const { city, date } = deps.title();
    s.run.restart(); s.jumped = true; s.playing = true;
    try {
      video = recordMap(map, city, { title: [city, date].filter(Boolean).join(' · '), note: `${t('Where people were going when the game was saved, at an estimated pace')} · skyline.codz.me`, legend: COLOR.map((c, k) => [c, t(LABEL[k])]) },
        () => !!map.getLayer(DOTS) && !!cur?.playing, (ok, broke) => { video = null; if (cur) button(cur); deps.toast(ok ? broke ? t('The recording broke off; what there was is saved') : t('Video saved') : t('Your browser couldn\'t record the video')); });
    } catch { deps.toast(t('Your browser couldn\'t record the video')); }
  }
  function hide() {
    video?.stop();
    cur = null;
    if (map.getLayer(DOTS)) map.removeLayer(DOTS);
  }
  function show(s: Shown) {
    const rows = FLOW_KINDS.map((_, k) => `<div class="p-row"><span><i class="flow-dot" style="background:${COLOR[k]}"></i>${esc(t(LABEL[k]))}</span><span data-flow-n></span></div>`).join('');
    // opening the panel calls hide()
    deps.openPanel(t('City flow'), t('Everyone on the move, all at once'), `<div class="flow"><div class="p-actions"><button class="pill" data-flow="play"></button><button class="pill" data-flow="restart">${t('Restart')}</button>${canRecord() ? '<button class="pill" data-flow="video"></button>' : ''}</div>` + deps.section(`<p class="follow-now"></p>${rows}
      <p>${esc(t('Each dot is a person, from where they were when the game was saved along the way the game had planned for them. How fast they move is an estimate, and nobody waits at stops: the save doesn\'t say how long they will. Where this map lacks the lane of a ship or plane, they go straight.'))} ${esc(crowd(s.people))}${s.lost ? ' ' + esc(t('The save has no place for {n} of the people shown: they start where their way does.', { n: num(s.lost) })) : ''}</p>`) + '</div>', () => (deps.loaded() ? show(s) : deps.closePanel()), true);
    cur = s; last = performance.now();
    map.addLayer(layer(s)); counts(s); button(s);
  }
  const crowd = (n: { shown: number; moving: number }) => t('{moving} people were on the move when the game was saved. The way ahead of {shown} of them can be shown; for the others, this map or the save lacks part of it.', { moving: num(n.moving), shown: num(n.shown) });

  document.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-flow]');
    if (!b) return;
    if (b.dataset.flow === 'open') { (b as HTMLButtonElement).disabled = true; b.textContent = t('Working out everyone\'s way…'); deps.ask(); return; }
    if (!cur) return;
    if (b.dataset.flow === 'restart') { cur.run.restart(); cur.jumped = true; } else if (b.dataset.flow === 'video') record(cur); else { cur.playing = !cur.playing; video?.sync(); }
    last = performance.now();
    counts(cur); button(cur); map.triggerRepaint();
  });

  /** draw again after the style changed */
  const refresh = () => { if (cur && !map.getLayer(DOTS)) map.addLayer(layer(cur)); };
  // the browser took the graphics back (a phone's background tab): MapLibre restores its own layers only
  map.on('webglcontextrestored', () => { void map.once('idle', refresh); });

  return {
    hide, refresh,
    /** the worker's answer */
    answer(f: Flow | null) {
      if (!f) return;
      const run = flowRun(f), d = run.dots;
      show({ run, jumped: true, lost: f.lost, playing: !matchMedia('(prefers-reduced-motion: reduce)').matches, people });
      // the city, without the few far out on their way in; on a phone its busy middle, as the map can't move the whole city clear of the sheet
      const x: number[] = [], z: number[] = [];
      for (let i = 0; i < d.length; i += 4) { x.push(d[i]); z.push(d[i + 1]); }
      x.sort((a, b) => a - b); z.sort((a, b) => a - b);
      const at = (l: number[], q: number) => l[Math.floor((l.length - 1) * q)], cut = isPhone() ? 0.15 : 0.03;
      // (once the sheet has come to rest: the view keeps clear of it)
      setTimeout(() => { if (cur?.run === run) deps.fit([toLngLat(at(x, cut), at(z, cut)), toLngLat(at(x, 1 - cut), at(z, 1 - cut))]); }, isPhone() ? 400 : 0);
    },
    /** the card's button; it remembers how many people there are */
    buttonHtml: (n: { shown: number; moving: number }) => { people = n; return `<button class="pill" data-flow="open">${t('Play the city flow')}</button>`; },
    crowd,
  };
}
