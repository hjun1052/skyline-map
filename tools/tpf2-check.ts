// .tpf2map (Transport Fever 2) reader checks: src/tpf2.ts + non-square map sizing.
//
// 1. Always (CI): synthetic rectangular (2:1, 20 km × 10 km) Transport Fever 2 map testing
//    format detection, error handling, Hermite curve sampling, road/rail classification,
//    exact one-ways, bridges/tunnels, passenger vs cargo line filtering, transit leg
//    reconstruction, routing, schematic layout, reach grid, contours, and skycity round-trip.
// 2. Optional: pass one or more real .tpf2map(.gz) files on the command line to validate them:
//      npm run check:tpf2 -- path/to/map.tpf2map
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { isTpf2, readTpf2 } from '../src/tpf2';
import { buildCity, buildContours } from '../src/build';
import { Router } from '../src/router';
import { detectTolls } from '../src/tolls';
import { discover } from '../src/discover';
import { reachGrid } from '../src/reach';
import { packMap, unpackMap } from '../src/skycity';
import { bestSchematic } from '../src/schematic-render';
import { FormatError } from '../src/vellummap';

let failures = 0;
const fail = (m: string) => { failures++; console.error('  ✗ ' + m); };
const ok = (cond: boolean, m: string) => { if (!cond) fail(m); };
const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));

function encodeHeights(w: number, h: number, fn: (i: number, j: number) => number, scale = 10): string {
  const buf = new ArrayBuffer(w * h * 2);
  const dv = new DataView(buf);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      dv.setInt16((j * w + i) * 2, Math.round(fn(i, j) * scale), true);
    }
  }
  return Buffer.from(buf).toString('base64');
}

// ------------------------------------------------------------------ 1. synthetic 2:1 (20 km × 10 km) TF2 map
function toyDoc() {
  const w = 65, h = 33;
  // River through x ≈ 0, hills on the east side
  const heightB64 = encodeHeights(w, h, (i, j) => {
    const x = -10000 + (i / (w - 1)) * 20000;
    const y = -5000 + (j / (h - 1)) * 10000;
    if (Math.abs(x) < 400) return -8;
    return 10 + Math.max(0, x / 100) + Math.sin(y / 1500) * 15;
  });
  return {
    format: 'tpf2map',
    version: 1,
    producer: 'skyline-map-tpf2 test',
    name: 'River Valley',
    generated: '2026-12-29T16:00:00Z',
    bounds: { halfX: 10000, halfY: 5000 },
    waterLevel: 0,
    terrain: { w, h, scale: 10, heightB64 },
    streetTypes: {
      '0': { name: 'standard/town_medium_new.lua', cat: 'urban', width: 12, sidewalk: 3, speed: 50, oneway: false, lanes: 2 },
      '1': { name: 'standard/country_large_one_way_new.lua', cat: 'highway', width: 12, sidewalk: 0, speed: 100, oneway: true, lanes: 3 },
    },
    trackTypes: {
      '0': { name: 'standard.lua', speed: 120, width: 5 },
      '1': { name: 'high_speed.lua', speed: 300, width: 5 },
    },
    nodes: [
      // West town road loop + bridge across river to East town
      [1, -2000, 0, 10],
      [2, -1000, 0, 10],
      [3, -500, 0, 12],
      [4, 500, 0, 12],
      [5, 2000, 0, 30],
      [6, -1000, 800, 10],
      // Station access streets beside rail stations so pedestrians can board
      [7, -3050, -370, 10],
      [8, -2950, -370, 10],
      [9, 5950, -370, 20],
      [15, 6050, -370, 20],
      // Rail line West -> East via bridge & tunnel
      [10, -3000, -400, 10],
      [11, -500, -400, 18],
      [12, 500, -400, 18],
      [13, 3000, -400, 40],
      [14, 6000, -400, 20],
    ],
    edges: [
      // Urban roads
      [100, 1, 2, 0, 0, 0, 1000, 0, 0, 1000, 0, 0, 0],
      [101, 2, 3, 0, 0, 0, 500, 0, 0, 500, 0, 0, 0],
      [102, 3, 4, 0, 0, 1, 1000, 200, 0, 1000, -200, 0, 0], // curved bridge over river
      [103, 4, 5, 0, 0, 0, 1500, 0, 20, 1500, 0, 20, 0],
      [104, 2, 6, 0, 1, 0, 0, 800, 0, 0, 800, 0, 0], // one-way highway
      [105, 1, 7, 0, 0, 0, -1000, -370, 0, -1000, -370, 0, 0], // road from Westbrook to Westbrook Hbf
      [106, 7, 8, 0, 0, 0, 100, 0, 0, 100, 0, 0, 0], // Westbrook Hbf forecourt
      [107, 5, 9, 0, 0, 0, 3950, -370, 0, 3950, -370, 0, 0], // road from Eastford to Summit Stn
      [108, 9, 15, 0, 0, 0, 100, 0, 0, 100, 0, 0, 0], // Summit Stn forecourt
      // High-speed rail with bridge and tunnel
      [200, 10, 11, 1, 1, 0, 2500, 0, 8, 2500, 0, 8, 8],
      [201, 11, 12, 1, 1, 1, 1000, 0, 0, 1000, 0, 0, 8],
      [202, 12, 13, 1, 1, 0, 2500, 0, 22, 2500, 0, 22, 8],
      [203, 13, 14, 1, 1, 2, 3000, 0, -20, 3000, 0, -20, 8],
    ],
    towns: [
      { id: 1, name: 'Westbrook', x: -1500, y: 100, z: 10, pop: 420 },
      { id: 2, name: 'Eastford', x: 2200, y: 100, z: 32, pop: 680 },
    ],
    stations: [
      { id: 500, groupId: 500, name: 'Westbrook Hbf', x: -3000, y: -400, z: 10, carrier: 'RAIL', cargo: false, nodeIds: [10] },
      { id: 501, groupId: 501, name: 'Eastford Hbf', x: 3000, y: -400, z: 40, carrier: 'RAIL', cargo: false, nodeIds: [13] },
      { id: 502, groupId: 502, name: 'Summit Stn', x: 6000, y: -400, z: 20, carrier: 'RAIL', cargo: false, nodeIds: [14] },
      { id: 503, groupId: 503, name: 'Westbrook Bus', x: -2000, y: 0, z: 10, carrier: 'ROAD', cargo: false, nodeIds: [1] },
      { id: 504, groupId: 504, name: 'Eastford Bus', x: 2000, y: 0, z: 30, carrier: 'ROAD', cargo: false, nodeIds: [5] },
      { id: 505, groupId: 505, name: 'Timber Freight', x: -2800, y: -600, z: 10, carrier: 'RAIL', cargo: true, nodeIds: [10] },
    ],
    buildings: [
      { id: 700, name: 'Sawmill', kind: 'industry', x: -2500, y: -700, z: 10, w: 30, d: 20, h: 12, rot: 0 },
      { id: 701, name: 'House', kind: 'residential', x: -1400, y: 150, z: 10, w: 14, d: 10, h: 9, rot: 0.2 },
      { id: 702, name: 'Shop', kind: 'commercial', x: 2100, y: 120, z: 31, w: 18, d: 14, h: 14, rot: 0 },
    ],
    lines: [
      { id: 900, name: 'ICE 1', color: [220, 40, 40], carrier: 'RAIL', cargo: false, stops: [500, 501, 502] },
      { id: 901, name: 'Bus 10', color: [40, 120, 220], carrier: 'ROAD', cargo: false, stops: [503, 504] },
      { id: 902, name: 'Freight Timber', color: [150, 95, 40], carrier: 'RAIL', cargo: true, stops: [505, 501] },
    ],
  };
}

async function run() {
  console.log('1. Synthetic 20 km × 10 km .tpf2map checks');
  const raw = enc(toyDoc());
  ok(isTpf2(raw), 'isTpf2 detects valid .tpf2map');
  ok(!isTpf2(enc({ format: 'other', version: 1 })), 'isTpf2 rejects non-tpf2map JSON');

  // Error checks
  for (const [label, bytes] of [
    ['bad json', new TextEncoder().encode('{broken')],
    ['wrong version', enc({ ...toyDoc(), version: 99 })],
    ['missing terrain', enc({ ...toyDoc(), terrain: null })],
  ] as [string, Uint8Array][]) {
    try {
      readTpf2(bytes);
      fail(`${label}: should have thrown`);
    } catch (e) {
      ok(e instanceof FormatError, `${label}: threw FormatError`);
    }
  }

  const city = readTpf2(raw);
  ok(city.halfX === 10000 && city.halfZ === 5000, 'preserves rectangular 10000 × 5000 half-bounds');
  ok(city.terrainW === 65 && city.terrainH === 33, 'preserves rectangular 65 × 33 terrain grid');
  ok(city.transports.length === 2, `filters out cargo lines (got ${city.transports.length}, want 2)`);
  ok(city.extras?.source === 'tpf2', 'sets extras.source = tpf2');
  ok(city.extras?.oneway?.dir.get(104) === 1, 'records exact one-way on highway edge 104');

  // Curved bridge edge 102 should be sampled into multiple points
  const bridge = city.segs.find((s) => s.id === 102);
  ok(!!bridge && bridge.pts.length > 2, `curved bridge sampled into >2 pts (got ${bridge?.pts.length})`);

  // Full downstream pipeline: buildCity, contours, discover, router, reachGrid, schematic, packMap/unpackMap
  const built = buildCity(city, () => {}, city.extras?.oneway, detectTolls(city));
  ok(built.meta.source?.format === 'tpf2', 'built.meta.source.format === tpf2');
  ok(built.dem.w === 65 && built.dem.h === 33 && built.dem.halfX === 10000 && built.dem.halfZ === 5000, 'dem preserves rectangular metadata');
  ok(built.sources.roads.features.length >= 5, `built roads (${built.sources.roads.features.length})`);
  ok(built.sources.rails.features.length >= 4, `built rails (${built.sources.rails.features.length})`);
  ok(built.sources.transit.features.length > 0, `built transit paths (${built.sources.transit.features.length})`);
  ok(built.sources.water.features.length > 0, `traced river water polygons (${built.sources.water.features.length})`);

  const contours = buildContours(city.height, city.terrainW!, 10, 50, city.terrainH!, city.halfX!, city.halfZ!);
  ok(contours.features.length > 0, `built rectangular contours (${contours.features.length})`);

  const disc = discover(city, built);
  ok(disc !== null, 'discoveries run cleanly');

  const router = new Router(city, built.stopNames ?? new Map(), city.extras!.oneway!, detectTolls(city));
  const drive = router.route([-2000, 0], [2000, 0], 'drive');
  ok(drive.length > 0, 'driving route across river bridge succeeds');
  const transit = router.route([-3000, -400], [6000, -400], 'transit');
  ok(transit.length > 0, 'transit route on reconstructed ICE 1 rail succeeds');

  const reach = reachGrid(router.nodePositions(), router.reachTimes([-1000, 0], 'drive', 1800), 1800, 10000);
  ok(reach !== null && reach.half === 10000, 'reachGrid handles custom half=10000');

  const schem = built.schem ? bestSchematic(built.schem, ['train', 'bus']) : null;
  ok(schem !== null, 'schematic transit diagram lays out cleanly');

  // Shared city packing round-trip
  const packed = await packMap(city);
  const back = await unpackMap(packed);
  ok(back.halfX === 10000 && back.halfZ === 5000 && back.terrainW === 65 && back.terrainH === 33, 'packMap/unpackMap round-trips rectangular bounds and terrain');
  ok(back.extras?.source === 'tpf2', 'packMap/unpackMap preserves tpf2 source');

  // Optional real files passed via CLI
  for (const file of process.argv.slice(2)) {
    if (file.startsWith('-')) continue;
    console.log(`\n2. Checking real file: ${file}`);
    let bytes: Uint8Array = readFileSync(file);
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes);
    ok(isTpf2(bytes), `${file}: isTpf2`);
    const real = readTpf2(bytes);
    const rb = buildCity(real, () => {}, real.extras?.oneway, detectTolls(real));
    console.log(`   ${real.name}: ${(real.halfX! * 2 / 1000).toFixed(1)} × ${(real.halfZ! * 2 / 1000).toFixed(1)} km, `
      + `${real.nodes.size} nodes, ${rb.sources.roads.features.length} roads, ${rb.sources.rails.features.length} rails, `
      + `${real.transports.length} passenger lines, ${real.districts.length} towns, ${real.buildings.length} buildings`);
  }

  if (failures) {
    console.error(`\nFAILED (${failures} checks)`);
    process.exit(1);
  }
  console.log('\nAll .tpf2map checks passed.');
}

void run();
