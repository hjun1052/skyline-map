import { isPackedMap, packCity, packMap, unpackMap } from './skycity';
import { parseCity } from './parse';
import { buildCity, buildContours } from './build';
import { Router } from './router';
import { inferOneWay } from './oneway';
import { detectTolls } from './tolls';
import { setLang } from './i18n';
import { setNorth } from './geo';
import { bestSchematic } from './schematic-render';
import type { SchemInput } from './schematic';
import { reachGrid } from './reach';
import { discover } from './discover';
import { createClosures, segInfoFrom } from './closure';
import { builtById } from './built';
import { cityKeys, scanExport, scanIdentities, bornById, exportTime, type HistoryKeys } from './history';
import type { CityData } from './parse';
import type { LaneCatalog } from './lane-infer';
import { loadSim, transferables, type SimData } from './sim';
import { areasOfNow } from './sim/areas';
import { commuteOf, commuteOfNow, buildingCentres, type SimPeople } from './sim/people';
import { lineRidersOf } from './sim/riders';
import { localsOn } from './sim/locals';
import { haulFlow } from './sim/hauls';
import { flowOf, followMap, followOf, pickMover, type FollowMap } from './sim/follow';
import { isSkysave, loadSkysave, makeSkysave } from './skysave';
import { briefOf } from './sim/brief';
import type { Scenery } from './sim/scenery';
import { SaveError } from './sim/reader';
import { loadBytes } from './gunzip';
import { isCok, readCok } from './cs2save';
import { joinEnds } from './ends';
import { blocksOf, cornersOf, shapeOf, type Blocks, type Outlines, type Shapes } from './shapes';
import { inWords, isCrp, readSaveMap, type AssetNames } from './savemap';
import type { Found } from './street/folder';
import { readVellummap, vellumToCity, vellumIdentities, isZip, FormatError } from './vellummap';
import { isCmm, cmmIdentities, readCmm } from './cmm';
import { setMapExtent, USUAL_HALF } from './geo';

let router: Router | null = null;
let closures: ReturnType<typeof createClosures> | null = null;
/** a map without lanes (.vellummap): what rebuilding the router needs when a save names the real prefabs (see 'sim') */
let vellumCtx: { cat: LaneCatalog; routingCopy: typeof import('./lane-infer')['routingCopy']; est: ReturnType<typeof import('./lane-infer')['routingCopy']>;
  stopNames: Map<number, string>; closable: Parameters<typeof segInfoFrom>[0]; savedRouter: boolean } | null = null;
/** the router and closure tools for a routing copy (estimated lanes, or the real prefabs of a matched save) */
function routeOn(rc: { city: CityData; oneway: ReturnType<typeof inferOneWay>; tolls: ReturnType<typeof detectTolls>; roads: Set<number> }, stopNames: Map<number, string>, closable: Parameters<typeof segInfoFrom>[0]) {
  router = new Router(rc.city, stopNames, rc.oneway, rc.tolls);
  closures = createClosures(rc.city, router, segInfoFrom(closable, rc.roads), stopNames);
}
let schemInput: SchemInput | null = null;
const schemCache = new Map<string, unknown>();

/** the open map's ground above its sea, for the contour lines */
let lastHeight: { h: Float32Array; size: number } | null = null;
/** the one-way roads the open map was drawn with, where it is sure of the direction */
let drawnWays = new Map<number, 1 | -1>();
let lastCity: CityData | null = null;
/** the list of building outlines, once a city needed it, and those the open city has besides: from the player's game files, or sent along with it */
let list: Shapes | null = null, outlines = new Map<string, Outlines[number][1]>();
/** station name per stop node of that map */
let stopNames = new Map<number, string>();
/** the loaded save's full result (with its routing rules and prefabs), for exporting a .skysave of it, and the map it is for */
let lastSim: { sim: SimData; city: CityData } | null = null;
/** the loaded save's citizens and vehicles added up (sim/people.ts); the page asks for one building at a time ('commute') */
let lastPeople: { people: SimPeople; city: CityData; centres?: Map<number, [number, number]>; hops?: Map<string, number>; follow?: FollowMap } | null = null;
/** where the loaded save's buildings, roads, props and trees stand, for the street view ('scenery') */
let lastScenery: { scenery: Scenery; city: CityData } | null = null;
let history: HistoryKeys | null = null;
/** bumped by every sim load and clear: an older load that finishes late must not apply its rules */
let simToken = 0;

/** the bytes of an opened file */
const gunzip = (buf: ArrayBuffer) => loadBytes(buf).catch(() => { throw new FormatError('This file is damaged or incomplete. Copy or export it again.'); });
const laneCatalog = async () => { const m = await import('./lane-catalog.json'); return (m.default ?? m) as unknown as LaneCatalog; };
/** open any format: a zip is a .vellummap, cmm JSON or a zip with city.json a .cmm (CSLModernMap), anything else is read as .cslmap XML */
/** the folder with the game's things, if one was opened, for the types only it knows */
async function filesOf(found: Found) {
  const [{ assetFiles }, { diskOf }] = await Promise.all([import('./asset-files'), import('./street/folder')]), reader = new FileReaderSync();
  return assetFiles(diskOf(found, (b) => reader.readAsArrayBuffer(b)));
}
async function readCity(buf: ArrayBuffer, p: (s: string) => void, found?: Found): Promise<CityData> {
  const bytes = await gunzip(buf);
  if (isPackedMap(bytes)) { p('Reading nodes'); return unpackMap(bytes); }
  if (isCmm(bytes)) { p('Reading nodes'); return readCmm(bytes, await laneCatalog()); } // (before the zip: a newer .cmm is one too)
  if (isCrp(bytes)) { p('Reading nodes'); const m = await import('./asset-names.json'); return readSaveMap(bytes, (m.default ?? m) as unknown as AssetNames, found && await filesOf(found)); }
  if (isCok(bytes)) { p('Reading nodes'); return readCok(bytes); }
  if (isZip(bytes)) { p('Reading nodes'); return vellumToCity(await readVellummap(bytes)); }
  return parseCity(new TextDecoder('utf-8').decode(bytes), p);
}

self.onmessage = async (e: MessageEvent) => {
  const msg = e.data;
  const progress = (step: string, pct: number) => self.postMessage({ type: 'progress', step, pct });
  try {
    if (msg.type === 'load') {
      progress('Decoding file', 4);
      // i18n-keys: progress steps, shown translated by the page
      const steps = ['Reading nodes', 'Reading segments', 'Reading buildings', 'Reading terrain', 'Classifying roads', 'Shaping buildings', 'Tracing transit lines', 'Tracing coastlines', 'Growing forests', 'Mapping built-up areas'];
      void ['Decoding file', 'Preparing directions', 'Finding discoveries', 'Rendering'];
      // end i18n-keys
      const p = (s: string) => progress(s, 8 + (steps.indexOf(s) + 1) * 8.5);
      let city = await readCity(msg.buffer, p, msg.found), kept: Uint8Array | null = null;
      setMapExtent(city.half ?? USUAL_HALF);
      // a save is many times the size of the map in it: the browser keeps the map only, if it can be read back
      if (!msg.shot && (city.extras?.source === 'cs2' || city.extras?.source === 'save')) try {
        const small = await packMap(city), back = await unpackMap(small);
        kept = small;
        if (city.extras.source === 'save') city = back; // the same rounding now as when it is opened again: a .skysave belongs to both
      } catch (err) { console.warn('[atlas] the map can\'t be kept, only its file', err); }
      if (city.extras?.source === 'cs2') city = { ...city, segs: joinEnds(city) };
      vellumCtx = null;
      // a .cmm states each one-way direction exactly; other formats infer them (oneway.ts)
      const oneway = city.extras?.oneway ?? inferOneWay(city);
      const tolls = detectTolls(city);
      // a file without lanes (.vellummap) gets lanes estimated from each road's class and width (lane-infer.ts): the router
      // runs on that separate copy, and the map takes only each road's drawn class and width from it, so the map, records
      // and road panels keep showing what the file holds. If it fails (a stale page after a deploy, odd data) the map still
      // opens as before, with directions off.
      const shown = inWords(city);
      let est: Awaited<ReturnType<typeof import('./lane-infer')['routingCopy']>> | null = null;
      if (city.extras && !city.extras.caps.lanes) {
        try {
          const [{ routingCopy }, cat] = await Promise.all([import('./lane-infer'), laneCatalog()]);
          const e = routingCopy(city, cat);
          if (e.stats.known + e.stats.family > 0) { est = e; vellumCtx = { cat, routingCopy, est: e, stopNames: new Map(), closable: { sources: {} }, savedRouter: false }; }
        } catch (err) { console.warn('[atlas] estimated lanes failed; directions stay off', err); }
      }
      const drawAs = est ? new Map(est.city.segs.flatMap((s) => { const st = est!.city.segTypes.get(s.name); return st && !s.path ? [[s.id, st] as const] : []; })) : undefined;
      // what its buildings look like from above; without the list (a stale page after a deploy) they are drawn as blocks
      const listed = msg.shot || city.extras?.source === 'cs2' ? null : list ??= await import('./building-shapes.json').then((m) => (m.default ?? m) as unknown as Shapes, () => null);
      let along = new Map<string, Outlines[number][1]>(msg.outlines ?? []);
      // a small file from a stranger could ask for a billion corners
      if (along.size && city.buildings.reduce((n, b) => n + cornersOf(along.get(b.name) ?? 0), 0) > 4e6) along = new Map();
      const shape = (name: string) => shapeOf(listed!, name) ?? along.get(name);
      const built = buildCity(shown, p, oneway, tolls, drawAs, listed ? shape : undefined);
      if (listed) built.unshaped = [...new Set(city.buildings.filter((b) => shape(b.name) === undefined).map((b) => b.name))];
      if (msg.shot) { // only its picture is wanted (shot.ts): the whole city, from too far away for houses
        const { buildings: _b, grid: _g, ...sources } = built.sources;
        self.postMessage({ type: 'city', city: { meta: built.meta, dem: built.dem, sources } }, { transfer: [built.dem.surface.buffer] });
        return;
      }
      progress('Finding discoveries', 92);
      // a record that throws must not stop the city from opening
      try { built.discoveries = discover(shown, built); } catch (err) { console.warn('[atlas] discoveries failed', err); built.discoveries = null; }
      progress('Preparing directions', 94);
      const rCity = est?.city ?? shown, rOneway = est?.oneway ?? oneway, rTolls = est?.tolls ?? tolls;
      if (est && built.meta.source) built.meta.source.approxRoutes = true;
      router = new Router(rCity, built.stopNames ?? new Map(), rOneway, rTolls);
      closures = createClosures(rCity, router, segInfoFrom(built, est?.roads), built.stopNames ?? new Map());
      if (vellumCtx) {
        // kept for rebuilding the router on a matched save: stop names and the closable roads and rails (not the whole map)
        vellumCtx.stopNames = built.stopNames ?? new Map();
        vellumCtx.closable = { sources: { roads: { features: built.sources.roads.features.map((f) => ({ properties: f.properties })) }, rails: { features: built.sources.rails.features.map((f) => ({ properties: f.properties })) } } };
      }
      stopNames = built.stopNames ?? new Map();
      const now = city.extras?.now;
      if (now) { const of = (k: keyof (typeof now.vehicles)[number]) => now.vehicles.map((v) => v[k]); built.now = { ...now, trips: [] }; built.areas = areasOfNow(now, buildingCentres(city)); built.arrivals = router.arrivals({ line: of('line'), stop: of('stop'), x: of('x'), z: of('z'), riders: of('riders') }); }
      delete built.stopNames;
      schemInput = built.schem ?? null; schemCache.clear();
      delete built.schem;
      // from here on this is the open city: had it failed above, the page would still show the one before
      lastHeight = { h: city.seaLevel ? city.height.map((v) => v - city.seaLevel) : city.height, size: city.terrainSize };
      lastCity = city; outlines = along; history = null; lastSim = null; lastPeople = null; lastScenery = null;
      progress('Rendering', 96);
      const df = built.districtField;
      drawnWays = new Map([...oneway.dir].filter(([id]) => oneway.source.get(id) !== 'prior'));
      self.postMessage({ type: 'city', city: built, kept }, { transfer: [built.dem.surface.buffer, ...(df ? [df.l1.buffer, df.d1.buffer, df.l2.buffer, df.d2.buffer, df.land.buffer] : [])] });
    } else if (msg.type === 'route') {
      // a trip through stops (points: start, stops…, destination) or, as before, just from and to
      const routes = !router ? [] : Array.isArray(msg.points) && msg.points.length > 2
        ? router.routeVia(msg.points, msg.mode, { avoidTolls: !!msg.avoidTolls, avoidHighways: !!msg.avoidHighways, segs: msg.segs, labels: msg.labels })
        : router.route(msg.from, msg.to, msg.mode, { avoidTolls: !!msg.avoidTolls, avoidHighways: !!msg.avoidHighways, fromSeg: msg.fromSeg, toSeg: msg.toSeg });
      const lp = lastPeople && lastPeople.city === lastCity ? lastPeople : null;
      if (lp?.people.locals) {
        lp.hops ??= new Map(lp.city.segs.filter((s) => s.path).map((s) => [s.sn + ',' + s.en, s.id]));
        for (const r of routes) r.locals = localsOn(lp.people.locals, r, lp.hops);
      }
      self.postMessage({ type: 'route', id: msg.id, mode: msg.mode, routes });
    } else if (msg.type === 'reach') {
      const grid = router ? reachGrid(router.nodePositions(), router.reachTimes(msg.from, msg.mode, msg.max), msg.max) : null;
      self.postMessage({ type: 'reach', id: msg.id, grid }, grid ? { transfer: [grid.t.buffer] } : {});
    } else if (msg.type === 'closure') {
      self.postMessage({ type: 'closure', id: msg.id, result: closures?.analyze(msg.pick) ?? null });
    } else if (msg.type === 'closureReach') {
      const r = router && closures?.reach(msg.pick, msg.from, msg.mode, msg.max);
      const before = r ? reachGrid(router!.nodePositions(), r.before, msg.max) : null, after = r ? reachGrid(router!.nodePositions(), r.after, msg.max) : null;
      self.postMessage({ type: 'closureReach', id: msg.id, before, after }, { transfer: [before?.t.buffer, after?.t.buffer].filter(Boolean) as ArrayBuffer[] });
    } else if (msg.type === 'built') {
      const order = lastCity?.extras?.built ?? (lastSim?.city === lastCity ? lastSim?.sim.built : null);
      self.postMessage({ type: 'built', order: lastCity && order ? builtById(lastCity, order) : null });
    } else if (msg.type === 'historyStart' && lastCity) {
      history = cityKeys(lastCity, exportTime(lastCity.generated));
      self.postMessage({ type: 'historyStart', name: lastCity.name, time: exportTime(lastCity.generated) });
    } else if (msg.type === 'historyFile' && history) {
      const keys = history, read = async () => {
        const bytes = await gunzip(msg.buffer);
        return isCmm(bytes) ? scanIdentities(await cmmIdentities(bytes), keys) : isZip(bytes) ? scanIdentities(await vellumIdentities(bytes), keys) : scanExport(new TextDecoder('utf-8').decode(bytes), keys);
      };
      self.postMessage({ type: 'historyFile', id: msg.id, ...await read().catch(() => ({ bad: true })) }); // cut off or damaged: the others still count
    } else if (msg.type === 'historyDone' && history && lastCity) {
      const born = bornById(lastCity, history);
      history = null;
      self.postMessage({ type: 'history', ...born });
    } else if (msg.type === 'schematic') {
      // which modes exist, and the diagram for the requested ones (cached per mode set)
      const available = [...new Set((schemInput?.lines ?? []).map((l) => l.mode))];
      const modes = (msg.modes as string[]).filter((m) => available.includes(m)).sort();
      const groups = (msg.groups ?? []) as { name: string; lines: number[] }[], k = JSON.stringify([modes, groups]);
      if (!schemCache.has(k)) schemCache.set(k, schemInput && modes.length ? bestSchematic({ ...schemInput, groups }, modes) : null);
      self.postMessage({ type: 'schematic', id: msg.id, available, modes, layout: schemCache.get(k) });
    } else if (msg.type === 'sim') {
      // optional simulation data from a save; never touches the map built above
      // i18n-keys: sim progress steps, shown translated by the page
      void ['Reading save file', 'Checking it matches this map', 'Reading city data'];
      // end i18n-keys
      if (!lastCity) { self.postMessage({ type: 'sim', id: msg.id, result: { ok: false, code: 'corrupt', detail: 'no map open' } }); return; }
      router?.clearRules(); router?.clearTraffic(); router?.clearControls();
      // a new save starts from the estimated lanes again (.vellummap), whatever an earlier save did
      if (vellumCtx?.savedRouter) { routeOn(vellumCtx.est, vellumCtx.stopNames, vellumCtx.closable); vellumCtx.savedRouter = false; }
      // parsing can await (gzip): remember what this load was for, so a stale one never applies its rules
      const token = ++simToken, forRouter = router, forCity = lastCity;
      const vc = vellumCtx;
      lastSim = null; lastPeople = null; lastScenery = null;
      const step = (step: string) => self.postMessage({ type: 'simProgress', id: msg.id, step });
      const vellum = vc ? (saved: Parameters<typeof vc.routingCopy>[2]) => vc.routingCopy(forCity, vc.cat, saved) : undefined;
      // a .skysave (what the app reads from a save, already matched to this export) or the game's own .crp
      const result = isSkysave(new Uint8Array(msg.buffer, 0, Math.min(8, msg.buffer.byteLength)))
        ? await loadSkysave(new Uint8Array(msg.buffer), forCity, step, vellum)
        : await loadSim(msg.buffer, forCity, step, vellum);
      // a matched save's traffic rules drive routing from now on (directions, reach, closures, transit times)
      if (result.ok) {
        const current = router && router === forRouter && lastCity === forCity && token === simToken;
        // .vellummap: the router moves onto the save's real prefabs (lanes, one-ways) before its rules apply
        if (current && vc && result.routing) { routeOn(result.routing, vc.stopNames, vc.closable); vc.savedRouter = true; }
        delete result.routing;
        if (current && result.rules) router!.applyRules(result.rules);
        // traffic lights and signs along driving routes (navigation simulation)
        if (current && result.controls) router!.applyControls(result.controls);
        // densities of matched segments, for traffic-aware routing (used only once the page switches it on)
        if (current && result.traffic) router!.applyTraffic(result.traffic.ids, result.traffic.pct, result.trafficDir ?? undefined);
        // kept whole (the typed arrays below go to the page) so a .skysave can be made of it
        if (current) { const { routing: _r, context: _c, people, scenery, ...keep } = result; lastSim = { sim: structuredClone(keep) as SimData, city: forCity }; if (people) lastPeople = { people, city: forCity }; if (scenery) lastScenery = { scenery, city: forCity }; }
        // after the save's track and speed rules, which change how long a line takes
        if (current && result.lineVehicles) result.arrivals = router!.arrivals(result.lineVehicles);
        // the arrows on the map were worked out from an export, which has no directions: those the save has otherwise are drawn anew
        if (current && result.rules) result.ways = [...result.rules.oneway].filter(([id, way]) => drawnWays.get(id) !== way);
        delete result.rules; delete result.prefabs; delete result.people; delete result.scenery;
        result.commute = !!current && !!lastPeople;
        if (current && lastPeople?.people.movers?.citizen.length) result.follow = { shown: lastPeople.people.movers.citizen.length, moving: lastPeople.people.moving };
        const hauls = current && lastPeople?.people.hauls;
        if (hauls) result.hauls = { freight: hauls.freight.counts, service: hauls.service.counts };
      }
      self.postMessage({ type: 'sim', id: msg.id, result }, { transfer: transferables(result) });
    } else if (msg.type === 'brief') {
      // the whole-city figures of one more save, for the comparison (saves-ui.ts); the loaded save and the map stay as they are
      const result = await briefOf(msg.buffer).catch((err) => ({ error: err instanceof SaveError ? err.code : err instanceof RangeError ? 'truncated' : 'corrupt' }));
      self.postMessage({ type: 'brief', id: msg.id, result });
    } else if (msg.type === 'skysaveExport') {
      // the loaded save as a .skysave (with the city's fares and toll prices when the page passes them)
      if (!lastSim || lastSim.city !== lastCity) { self.postMessage({ type: 'skysave', id: msg.id, buffer: null }); return; }
      const bytes = await makeSkysave(lastSim.sim, lastSim.city, msg.context ?? undefined);
      self.postMessage({ type: 'skysave', id: msg.id, buffer: bytes.buffer }, { transfer: [bytes.buffer as ArrayBuffer] });
    } else if (msg.type === 'share') {
      // the open city as one file for a link, under the name it is shared by. The save's part is tied to the map as whoever opens the link will read it
      const city = lastCity && { ...lastCity, name: String(msg.name) };
      if (!city) { self.postMessage({ type: 'share', id: msg.id, buffer: null }); return; }
      if (!msg.save && city.extras?.now) city.extras = { ...city.extras, now: undefined };
      // reading it back also makes sure that it opens: better no link than a dead one
      const sim = msg.save && lastSim?.city === lastCity ? lastSim!.sim : null, map = await packMap(city), back = await unpackMap(map);
      // the outlines this city needs and the list lacks; those its link has already, where they can't be read here
      const own = new Map([...(msg.outlines ?? []) as Outlines, ...outlines]), sent = [...new Set(city.buildings.map((b) => b.name))].flatMap((n): Outlines => { const s = own.get(n); return s === undefined || (list && shapeOf(list, n) !== undefined) ? [] : [[n, s]]; });
      const bytes = await packCity({ map, save: sim ? await makeSkysave({ ...sim, save: { ...sim.save, city: city.name } }, back) : undefined, above: msg.above ?? undefined, groups: msg.groups, north: msg.north, outlines: sent });
      self.postMessage({ type: 'share', id: msg.id, buffer: bytes.buffer }, { transfer: [bytes.buffer as ArrayBuffer] });
    } else if (msg.type === 'outlines') {
      // building types the list doesn't have, read from the player's game files since the map was opened
      const more = new Map<string, Outlines[number][1]>(msg.outlines), drawn: [number, Blocks][] = [];
      for (const [k, v] of more) outlines.set(k, v);
      for (const b of lastCity?.buildings ?? []) { const l = more.has(b.name) && blocksOf(b, more.get(b.name)); if (l) drawn.push([b.id, l]); }
      self.postMessage({ type: 'outlines', id: msg.id, drawn });
    } else if (msg.type === 'commute') {
      // one matched building's commute view (sim/people.ts commuteOf); null: no save loaded for this map, or a bad id
      const lp = lastPeople && lastPeople.city === lastCity ? lastPeople : null, trips = lastCity?.extras?.now?.trips;
      if (lp && !lp.centres) lp.centres = buildingCentres(lp.city);
      self.postMessage({ type: 'commute', id: msg.id, result: trips ? commuteOfNow(trips, buildingCentres(lastCity!), msg.building, msg.kind) : lp ? commuteOf(lp.people, lp.centres!, msg.building, msg.kind) : null });
    } else if (msg.type === 'riders') {
      // who is on one line now (sim/riders.ts); null as for 'commute', or when the save's vehicles weren't read
      const lp = lastPeople && lastPeople.city === lastCity ? lastPeople : null;
      if (lp && !lp.centres) lp.centres = buildingCentres(lp.city);
      self.postMessage({ type: 'riders', id: msg.id, result: lp?.people.riders ? lineRidersOf(lp.people.riders, msg.line, lp.centres!, stopNames, lp.city.nodes) : null });
    } else if (msg.type === 'follow') {
      // one citizen on the move, linked to a building or anyone (sim/follow.ts); null: nobody, or no save as for 'commute'
      const lp = lastPeople && lastPeople.city === lastCity ? lastPeople : null, m = lp?.people.movers;
      if (lp && m) { lp.centres ??= buildingCentres(lp.city); lp.follow ??= followMap(lp.city); }
      self.postMessage({ type: 'follow', id: msg.id, result: lp && m ? followOf(m, pickMover(m, msg.building, msg.not), lp.follow!, lp.centres!, stopNames) : null });
    } else if (msg.type === 'flow') {
      // the way ahead of everyone on the move, without who they are (sim/follow.ts), or of freight or service vehicles
      // (sim/hauls.ts); null as for 'commute'
      const lp = lastPeople && lastPeople.city === lastCity ? lastPeople : null, m = lp?.people.movers, h = lp?.people.hauls?.[msg.of as 'freight' | 'service'];
      if (lp) { lp.centres ??= buildingCentres(lp.city); lp.follow ??= followMap(lp.city); }
      const f = lp && h ? haulFlow(h, lp.follow!, lp.centres!) : lp && m && msg.of === 'people' ? flowOf(m, lp.follow!, lp.centres!) : null;
      self.postMessage({ type: 'flow', id: msg.id, result: f }, { transfer: f ? [f.at, f.start, f.way, f.from, f.kind, f.pace, f.pts].map((x) => x.buffer as ArrayBuffer) : [] });
    } else if (msg.type === 'scenery') {
      // the street view's scene with the map's ground (null as for 'commute'); a copy, so it can be opened again
      const ls = lastScenery && lastScenery.city === lastCity ? lastScenery : null;
      self.postMessage({ type: 'scenery', id: msg.id, result: ls && { ...ls.scenery, names: new Map(ls.city.segs.flatMap((s) => s.customName ? [[s.id, s.customName] as const] : [])), height: ls.city.height, water: ls.city.water, terrainSize: ls.city.terrainSize } });
    } else if (msg.type === 'simClear') {
      simToken++; lastSim = null; lastPeople = null; lastScenery = null;
      router?.clearRules(); router?.clearTraffic(); router?.clearControls();
      // a Cities: Skylines II map brings its own traffic: how long cars took, not a density to work it out from
      const roads = lastCity?.extras?.now?.roads;
      if (roads) router?.applyTraffic(roads.map((r) => r.id), roads.map((r) => r.slow), { ids: roads.map((r) => r.id), f: roads.map((r) => r.f), b: roads.map((r) => r.b), trusted: roads.map((r) => (r.f >= 0 && r.b >= 0 ? 1 : 0)) }, (slow) => 100 / Math.max(10, 100 - slow));
      // .vellummap: back to the estimated lanes
      if (vellumCtx?.savedRouter) { routeOn(vellumCtx.est, vellumCtx.stopNames, vellumCtx.closable); vellumCtx.savedRouter = false; }
    } else if (msg.type === 'traffic') {
      router?.setTraffic(!!msg.on); router?.setTrafficDir(!!msg.dir);
    } else if (msg.type === 'lang') {
      setLang(msg.lang, false); // directions text is written in the UI language
    } else if (msg.type === 'north') {
      setNorth(msg.north); // "Head north" goes by the city's own
    } else if (msg.type === 'contours' && lastHeight) {
      const fc = buildContours(lastHeight.h, lastHeight.size, msg.interval ?? 10, msg.major ?? 50);
      self.postMessage({ type: 'contours', fc });
    }
  } catch (err) {
    if (err instanceof FormatError) self.postMessage({ type: 'error', message: err.message, key: err.key, params: err.params });
    else self.postMessage({ type: 'error', message: (err as Error).message ?? String(err) });
  }
};
