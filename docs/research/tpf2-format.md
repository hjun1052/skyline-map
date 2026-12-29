# Transport Fever 2 map exports (`.tpf2map`)

Skyline Map reads Transport Fever 2 maps exported by the companion Lua mod (`skyline_map_exporter_1`) into the same `CityData` intermediate representation used by `.cslmap`, `.cmm`, `.vellummap`, `.crp`, and `.cok` files (`src/tpf2.ts`).

## Why a Lua exporter mod instead of reading `.sav` directly?

A real Transport Fever 2 `.sav` file (e.g. a modded late-game save) is a single continuous Zstandard stream (`0xFD2FB528`) that can decompress to ~925 MB of positional C++ binary data (`tf**` header, no self-describing component schema). Moreover, `.sav` only stores street/track `.lua` filenames — not lane counts, road widths, one-way rules, or speed limits of modded assets.

Inside the running game, TF2's Lua API (`api.engine`, `api.res`, `api.type`) exposes:
- exact map bounds (`api.engine.terrain.isValidCoordinate`) and terrain heights (`getBaseHeightAt`),
- water level from `WATER_MESH` shoreline vertices,
- every street/track edge (`BASE_EDGE`, `BASE_EDGE_STREET`, `BASE_EDGE_TRACK`) with full-length Hermite tangents, bridge/tunnel flags, and resolved `streetTypeRep` / `trackTypeRep` widths, speeds, categories, and lanes,
- towns, industries, stations, depots, town buildings, and transit lines (`LINE` + `NAME` + `COLOR`).

The exported `.tpf2map` is a single UTF-8 JSON file (optionally gzipped as `.tpf2map.gz`), typically 2–15 MB instead of ~900 MB.

## Coordinate system

- **Transport Fever 2**: world origin at map centre, metres, `+X` east, `+Y` north, `+Z` up.
- **Skyline Map**: world origin at map centre, metres, `+x` east, `+z` north, `+y` up.
- `src/tpf2.ts` maps `(tx, ty, tz) → { x: tx, y: tz, z: ty }`.

## File schema (`format: "tpf2map"`, `version: 1`)

```jsonc
{
  "format": "tpf2map",
  "version": 1,
  "producer": "skyline-map-tpf2 0.1.0",
  "name": "Map Name",
  "generated": "2026-12-29T16:00:00Z",
  "year": 1995,
  "bounds": { "halfX": 8192, "halfY": 4096 },
  "waterLevel": 0,

  "terrain": {
    "w": 513,
    "h": 257,
    "scale": 10,          // Int16 values divided by scale => metres (0.1 m precision)
    "heightB64": "..."    // little-endian Int16[w * h], row-major from y = -halfY to +halfY
  },

  "streetTypes": {
    "0": {
      "name": "standard/town_medium_new.lua",
      "cat": "urban",     // categories[1]: highway | country | urban | one-way | ...
      "width": 12.0,      // carriageway width (m)
      "sidewalk": 3.0,    // sidewalk width per side (m)
      "speed": 50,        // km/h
      "oneway": false,
      "lanes": 2          // drivable car/road lanes
    }
  },
  "trackTypes": {
    "0": { "name": "standard.lua", "speed": 120, "width": 5.0 }
  },

  // Compact arrays for nodes and edges:
  // node: [id, x, y, z]
  "nodes": [[1, 100.5, -20.0, 12.3]],
  // edge: [id, n0, n1, kind(0=street,1=track), typeId, bt(0=ground,1=bridge,2=tunnel),
  //        t0x, t0y, t0z, t1x, t1y, t1z, flags(bit0=busLane, bit1=tram, bit2=tramElec, bit3=catenary)]
  "edges": [[10, 1, 2, 0, 0, 0, 40, 0, 0, 40, 0, 0, 0]],

  "towns": [{ "id": 1, "name": "Springfield", "x": 120, "y": -50, "z": 12, "pop": 450 }],

  "stations": [
    {
      "id": 500, "groupId": 600, "name": "Springfield Central",
      "x": 150, "y": -40, "z": 12,
      "carrier": "RAIL",  // RAIL | ROAD | TRAM | WATER | AIR
      "cargo": false,
      "nodeIds": [1, 2]   // optional linked network nodes for snapping
    }
  ],

  "buildings": [
    {
      "id": 700, "name": "Factory", "kind": "industry",
      // kind: residential | commercial | industrial | station | depot | industry
      "x": 300, "y": 400, "z": 12,
      "w": 24, "d": 16, "h": 12, "rot": 0.5,
      "pts": [[288, 392], [312, 392], [312, 408], [288, 408]] // optional exact footprint
    }
  ],

  "lines": [
    {
      "id": 900, "name": "Line 1", "color": [40, 110, 210],
      "carrier": "RAIL",  // RAIL | ROAD | TRAM | WATER | AIR
      "cargo": false,
      "stops": [600, 601], // station groupIds (or stationIds) in order
      "vehicles": 3,
      "freq": 180         // target interval in seconds (optional)
    }
  ]
}
```

## Handling non-square & large TF2 maps

Transport Fever 2 maps range from 4 km × 4 km to 24 km × 24 km (and 1:2, 1:3, 1:5 aspect ratios up to ~40 km × 8 km). `CityData` carries optional `halfX`, `halfZ`, `terrainW`, `terrainH` so rectangular and large maps render at their true aspect ratio and scale without resampling to Cities: Skylines' 17.28 km × 17.28 km square.
