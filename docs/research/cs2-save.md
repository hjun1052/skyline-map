# Cities: Skylines II saves (`.cok`)

Skyline Map reads a Cities: Skylines II save directly, without a mod, into the same `CityData` as a `.cslmap` (`src/cs2save.ts`). Experimental. This note records what each part means, how sure we are, and what isn't read.

## Sources and how sure each statement is

There is no published specification. What is known comes from two places:

- the public project [JanBzinkowski/CitiesSkylines2_Map_Exporter](https://github.com/JanBzinkowski/CitiesSkylines2_Map_Exporter), read to learn the format: the container, the tables and the packing of columns. It has no licence, so none of its code is used here; the reader is our own;
- seven real saves that players had made public, against which the parts below were checked (next table).

| Saved | Format | City | Junctions on the ground within 3 m of it | Road ends at their junctions | Transit legs with a way |
|---|---|---|---|---|---|
| November 2023 | 14 | 103,085 people | 94.7% | 98.9% | 214 of 214 |
| February 2024 | 14 | 2,271 people | 97.1% | 98.0% | no lines |
| February 2024 | 14 | 13,395 people | 96.4% | 98.2% | 74 of 74 |
| November 2024 | 14 | a new city, many mods | 90.8% | 97.8% | no lines |
| April 2025 | 87 | 906,112 entities | 95.8% | 98.6% | 39 of 39 |
| August 2025 | 282 | 103,333 people | 97.7% | 98.0% | 61 of 66 |
| February 2026 | 875 | 312,021 people, 280 mods | 91.8% | 97.7% | 284 of 309 |

In all seven no line drives against a one-way street, no house stands wholly in water, and every joint of a transit leg meets. The legs without a way are flights (26), three hops of 28 m between bus stops, and one subway leg.

**No save made after February 2026 was tested.** Newer versions may differ. A part that doesn't fit ends in the message that the save couldn't be read, not in a wrong map, wherever the reader can tell.

## Container

- A `.cok` is a zip whose entries are stored: `<city>.SaveGameData`, `.SaveGameMetadata` (JSON with a byte order mark: `cityName`, `population`, …), a picture, and `.cid` files. The zip's own time is when the player saved.
- `SaveGameData`: an 18-byte header that begins with the format's number, a 16-bit count of tags with their texts (format 14 has neither count nor tags), then blocks: raw size, packed size (both 32-bit), one Zstandard frame. The page unpacks them with the decoder that three.js ships.
- Blocks in order: component types (a flag byte and a name), systems, archetypes (entity count, then indices of component types), one block per archetype, one per system.
- Flags of a component type: 1 tag (no data), 2 component, 4 buffer (a list per entity), 8 shared, 16 can be switched off, 32 packed.
- In an archetype's block each component with data is a 32-bit length and its bytes.
- An entity's id is its place counted over all archetypes, from 0; -1 is none. Ids are new in every save, so two saves of a city can't be compared by them: the time-lapse is off.

## Packed columns

A packed column holds the first bytes of all elements, then the second bytes, and so on; each byte is the difference from the one before, in one running sum over the whole column. The element is the component, except for `Net.Curve` (four points, packed per point of 12 bytes) and `Areas.Node` (all counts first, then all corners, the sum going on).

## What is read

| On the map | From | Checked against the real saves |
|---|---|---|
| Junctions, roads, tracks, paths | `Net.Node`, `Net.Edge`, `Net.Curve`; the asset's name from `PrefabSystem` | at least 97.7% of the ends lie within the road's width (12 m or more) of their junction |
| Lanes, one-way streets | `Net.Lane` entities whose owner is the road, their curve's direction against the road's. One-way is what the car lanes say: a bus, bicycle or tram lane the other way doesn't change it | transit lines never drive a one-way street backwards (586 driven in the largest save), except on a bus lane that runs against the cars |
| Speed limits | `Net.CarLane`, metres per second at twice the real speed: the sign says `v × 1.8` km/h | round numbers: 22.2 is 40 km/h, 55.6 is 100 |
| Buildings | `Buildings.Building`, `Objects.Transform`; lot size from `BuildingData` (cells of 8 m), height from `ObjectGeometryData` | sizes agree with asset names that state them (`…_2x4`) |
| Ground | `TerrainSystem`: two maps of 4096 × 4096, each after its width and height: first the world (0 × 0 where the map has none), then the playable part, 16 bits a place. After them the metres of the highest value, the lowest, and where both maps begin and how far they go. Format 14 and 87 have a 16-byte id in front | at least 90.8% of junctions at ground level are within 3 m of it |
| Water | `WaterSystem`: 2048 × 2048 cells, depth first; negative is dry land | no house stands wholly in water |
| Transit lines | `Routes.*`: stops in order, and `Pathfind.PathElement`, the lanes a vehicle takes to the next stop | all joints of the legs meet |
| Districts | `Areas.District` with its corners | |
| Names | `NameSystem`: only what the player typed. A text's length is counted in UTF-16 units, its letters are UTF-8; asset names too, which since 2026 at the latest have a 16-byte id after them | |
| Forests | `Objects.Tree` | |
| Building levels | `Prefabs.SpawnableBuildingData`: the zone and the level of an asset that grows by itself | the same as the asset's name says for 839 of 841 |
| Traffic | `Net.Road`: 8 sums of time, then 8 of way (around 0:00, 6:00, 12:00 and 18:00, twice; the two halves aren't the directions). A car counts towards the two times next to it: in the four saves, new roads have values at two neighbouring times (never at one alone), and mostly at the last two before the save was made. By direction: `Net.LaneFlow` of the road's lanes, 4 sums of time and 4 of way, by the way each lane runs; left out where they disagree with the road's own value by more than 10 points. Way ÷ time is 1 where nobody was held up, never more. The unit isn't known, so the map shows only how much slower cars were, and how a road's traffic compares with the others' | long queues lie before junctions |
| Zoned land | `Zones.Block` (middle, direction, size) and `Zones.Cell` (6 bytes: flags, of which the first takes the cell away, zone number, height); the number's meaning from `Prefabs.ZoneData` | all cells under grown buildings have the building's zone (154,738 in the largest save) |
| Passengers | `Creatures.CurrentVehicle`, `Vehicles.LayoutElement` (the cars of a train), `Routes.CurrentRoute`, `Prefabs.PublicTransportVehicleData` (places); who waits from `Routes.WaitingPassengers`, the interval the game aims for from `Routes.TransportLine` | everyone aboard is in a vehicle that exists; a few buses are up to 8% over their places |
| Residents | `Citizens.Citizen` (age in the first two bits: 0 child, 1 adult, 2 teen, 3 senior; wellbeing and health a byte each at 2 and 3), its `HouseholdMember` and that household's `PropertyRenter`. Without the dead, tourists, commuters and those moving away; households on their way in count or not, whichever is nearer to `City.Population` | with those without a home, within 5 of the city's own number in two saves and equal in a third; the mean of (wellbeing + health) ÷ 2, rounded down, is the city's own happiness in all four |
| Jobs, schools, commutes | `Citizens.Worker` and `Citizens.Student` (the workplace or school first), `Companies.WorkProvider` (how many can work there); a company is in the building it rents | at most 12 places of a save have more workers than jobs |
| The city month by month | `City.CityStatistic`: per statistic a count and 16 bytes a value (the value, a running total; whole numbers before format 80, fractions since), 32 values a month, the last one unfinished. The asset's name says which statistic, `City.StatisticParameter` which kind of it. A statistic added by an update is shorter and ends at the same moment. Used: population, money, wellbeing and health, the five levels of education, passengers by type of transport without taxis, added up over each month that is over; the others as they were at the end of each month and at the save | as many months as the calendar has run in four saves; the last population within 4 % of the residents counted; the last happiness within 0.3 of the residents' mean in the three saves that have it; the five levels add up to the population |
| Ground and air pollution, noise | `GroundPollutionSystem`, `AirPollutionSystem`, `NoisePollutionSystem`: a 12-byte head (the number of cells, negative, at 4; the length at 8), then 256 × 256 cells of 56 m over the playable map, row by row from the south-west, packed cell by cell. The amount is the first 2 bytes of a cell (2 bytes for air and newer ground, 4 for noise and older ground). Kept in 256 steps up to 32,767, noise up to 8,192: the colours show how strong it is compared with that, not the game's own scale, which wasn't checked. Traces under half a step count as none | on average over industrial land, ground pollution is at least 30 times what it is with the map turned round; noise at busy roads at least 5 times. Air pollution trails off to one side of industry, so it can be stronger elsewhere |
| In-game year | `Common.TimeData` and the frame in `SimulationSystem`; 262,144 frames are a day, which is a month of the calendar | the year the save's own description gives |

These city data show one moment and are kept and shared with the map (`CityNow` in `src/parse.ts`). A part whose layout is another stays away; the map opens all the same. They were not compared with the numbers in the running game.

A service building's height can be that of its mast or chimney, so it is only used where it is lower than what the map would assume.

## Not read, and limits

- **Street and district names the game made up** aren't in the save (it keeps a number for a text in the game's own files). Unnamed districts are "District 1", unnamed lines "Bus 7".
- Land value isn't read, nor are residents without a home. Workers from outside the city count at their workplace, but have no line on the map. Satellite view, street view and real models need the first game's files.
- Cargo lines and invisible paths are left out.
- Outside the playable area the world map is used, with the sea filled in up to the usual water level; the game doesn't save the water there. A map without a world map goes on as its edge is, smoothed: that ground is made up.
- Everything unpacked is limited to 1 GB (once for the map, once more for the city data), one part to 256 MB. The browser keeps the map that was read, not the save.

When a save can't be read, the message has a link to a form on GitHub, filled in with the format's number and the part that failed. Nothing is sent by itself, and the save stays in the browser.

`npm run check:cs2` writes a tiny save itself and reads it back, damaged ones too. With `-- <file.cok>`, or a `.cok` in `tools/fixtures/local` (git-ignored), it runs the comparisons of the table on a real one. No real save is in this repository.
