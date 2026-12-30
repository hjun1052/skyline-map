import * as maplibregl from 'maplibre-gl';

// Serves the game heightmap as Terrarium-encoded raster-dem tiles through a
// custom protocol, so MapLibre's native hillshade, color-relief and 3D
// terrain work directly on game data.

type Dem = { surface: Float32Array; size: number; /** its sea level */ sea: number; /** metres from its middle to its edge */ half: number };
/** the open city's, and that of the city whose picture is being taken (shot.ts; its tiles are csldem://shot/…) */
let dem: Dem | null = null, shotDem: Dem | null = null;
export function setShotDem(d: Dem | null) { shotDem = d; }
const EARTH = 40075016.68557849;

// tile requests wait for the heightmap instead of caching flat placeholder tiles
let resolveReady: () => void = () => {};
let ready = new Promise<void>((r) => (resolveReady = r));
export function setDem(d: Dem) { dem = d; resolveReady(); }

// Catmull-Rom bicubic sample: avoids the diamond artefacts bilinear
// interpolation leaves in hillshading when the 16 m grid is overzoomed.
function cubic(p0: number, p1: number, p2: number, p3: number, t: number) {
  return p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
}

function sample(x: number, z: number, { surface, size, half } = dem!): number {
  const cell = 2 * half / (size - 1);
  const gx = Math.max(0, Math.min(size - 1, (x + half) / cell));
  const gz = Math.max(0, Math.min(size - 1, (z + half) / cell));
  const i = Math.floor(gx), j = Math.floor(gz), fx = gx - i, fz = gz - j;
  const at = (a: number, b: number) => surface[Math.max(0, Math.min(size - 1, b)) * size + Math.max(0, Math.min(size - 1, a))];
  const row = (b: number) => cubic(at(i - 1, b), at(i, b), at(i + 1, b), at(i + 2, b), fx);
  return cubic(row(j - 1), row(j), row(j + 1), row(j + 2), fz);
}

/** Ground/water-surface height in metres at a game position, or null before a map is loaded. */
export function elevationAt(x: number, z: number): number | null { return dem ? sample(x, z) : null; }

/** the same above the sea, as heights are shown */
export function aboveSea(x: number, z: number): number | null { return dem ? sample(x, z) - dem.sea : null; }

let registered = false;
export function registerDemProtocol() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('csldem', async (params) => {
    const m = /csldem:\/\/(shot\/)?(\d+)\/(\d+)\/(\d+)/.exec(params.url);
    if (!m) throw new Error('bad dem url');
    if (!m[1]) await ready;
    const from = m[1] ? shotDem : dem;
    if (!from) throw new Error('csldem: the picture was given up');
    const z = +m[2], tx = +m[3], ty = +m[4];
    const N = 512, size = EARTH / 2 ** z; // must match the source tileSize
    const x0 = -EARTH / 2 + tx * size, y0 = EARTH / 2 - ty * size;
    const canvas = new OffscreenCanvas(N, N);
    const ctx = canvas.getContext('2d')!;
    const img = ctx.createImageData(N, N);
    const d = img.data;
    for (let py = 0; py < N; py++) {
      const wz = y0 - ((py + 0.5) / N) * size;
      for (let px = 0; px < N; px++) {
        const wx = x0 + ((px + 0.5) / N) * size;
        const v = sample(wx, wz, from) + 32768;
        const o = (py * N + px) * 4;
        d[o] = Math.floor(v / 256); d[o + 1] = Math.floor(v) % 256; d[o + 2] = Math.floor((v - Math.floor(v)) * 256); d[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    return { data: await blob.arrayBuffer() };
  });
}
