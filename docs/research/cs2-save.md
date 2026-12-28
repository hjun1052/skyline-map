# Cities: Skylines II saves (`.cok`)

Skyline Map reads a Cities: Skylines II save directly, without a mod, into the same `CityData` as a `.cslmap` (`src/cs2save.ts`). Experimental. This note records what each part means, how sure we are, and what isn't read.

## Sources and how sure each statement is

There is no published specification. What is known comes from two places:

- the public project [JanBzinkowski/CitiesSkylines2_Map_Exporter](https://github.com/JanBzinkowski/CitiesSkylines2_Map_Exporter), read to learn the format: the container, the tables and the packing of columns. It has no licence, so none of its code is used here; the reader is our own;
- one real save (April 2025, 906,112 entities), against which every part below was checked.

**One save, from one version of the game, was tested.** Saves of newer versions may differ. A part that doesn't fit ends in the message that the save couldn't be read, not in a wrong map, wherever the reader can tell.

## Container

- A `.cok` is a zip whose entries are stored: `<city>.SaveGameData`, `.SaveGameMetadata` (JSON with a byte order mark: `cityName`, `population`, …), a picture, and `.cid` files. The zip's own time is when the player saved.
- `SaveGameData`: an 18-byte header, a 16-bit count of tags with their texts, then blocks: raw size, packed size (both 32-bit), one Zstandard frame. The page unpacks them with the decoder that three.js ships.
- Blocks in order: component types (a flag byte and a name), systems, archetypes (entity count, then indices of component types), one block per archetype, one per system.
- Flags of a component type: 1 tag (no data), 2 component, 4 buffer (a list per entity), 8 shared, 16 can be switched off, 32 packed.
- In an archetype's block each component with data is a 32-bit length and its bytes.
- An entity's id is its place counted over all archetypes, from 0; -1 is none. Ids are new in every save, so two saves of a city can't be compared by them: the time-lapse is off.

## Packed columns

A packed column holds the first bytes of all elements, then the second bytes, and so on; each byte is the difference from the one before, in one running sum over the whole column. The element is the component, except for `Net.Curve` (four points, packed per point of 12 bytes) and `Areas.Node` (all counts first, then all corners, the sum going on).

## What is read

| On the map | From | Checked against the real save |
|---|---|---|
| Junctions, roads, tracks, paths | `Net.Node`, `Net.Edge`, `Net.Curve`; the asset's name from `PrefabSystem` | 98.1% of the ends lie within 12 m of their junction |
| Lanes, one-way streets | `Net.Lane` entities whose owner is the road, their curve's direction against the road's. One-way is what the car lanes say: a bus, bicycle or tram lane the other way doesn't change it | transit lines never drive a one-way street backwards (84 driven), except on a bus lane that runs against the cars |
| Speed limits | `Net.CarLane`, metres per second at twice the real speed: the sign says `v × 1.8` km/h | round numbers: 22.2 is 40 km/h, 55.6 is 100 |
| Buildings | `Buildings.Building`, `Objects.Transform`; lot size from `BuildingData` (cells of 8 m), height from `ObjectGeometryData` | sizes agree with asset names that state them (`…_2x4`) |
| Ground | `TerrainSystem`: two maps of 4096 × 4096, first the world (57,344 m wide), then the playable part (14,336 m), 16 bits for 0–4096 m | 95.8% of junctions at ground level are within 3 m of it |
| Water | `WaterSystem`: 2048 × 2048 cells, depth first; negative is dry land | no house stands in water |
| Transit lines | `Routes.*`: stops in order, and `Pathfind.PathElement`, the lanes a vehicle takes to the next stop | all 39 legs have a way, and all their joints meet |
| Districts | `Areas.District` with its corners | |
| Names | `NameSystem`: only what the player typed | |
| Forests | `Objects.Tree` | |

A service building's height can be that of its mast or chimney, so it is only used where it is lower than what the map would assume.

## Not read, and limits

- **Street and district names the game made up** aren't in the save (it keeps a number for a text in the game's own files). Unnamed districts are "District 1", unnamed lines "Bus 7".
- Traffic, population, land value and the other city data are not read. Satellite view, street view and real models need the first game's files.
- Cargo lines and invisible paths are left out.
- Outside the playable area the world map is used, with the sea filled in up to the usual water level; the game doesn't save the water there.
- Everything unpacked is limited to 1 GB, one part to 256 MB. The browser keeps the map that was read, not the save.

`npm run check:cs2` writes a tiny save itself and reads it back, damaged ones too. With `-- <file.cok>`, or a `.cok` in `tools/fixtures/local` (git-ignored), it runs the comparisons of the table on a real one. No real save is in this repository.
