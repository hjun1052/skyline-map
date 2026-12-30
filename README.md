# Skyline Map

**Google Maps for your Cities: Skylines city.** Open a [CSLMapView](https://steamcommunity.com/sharedfiles/filedetails/?id=845665815) export in the browser and get a real map with search, directions, an automatic metro map, travel-time maps and, if you add your save file, traffic, city stats and people on the move.

**[Open the app →](https://skylinemap.app)** · **[Try the sample city →](https://skylinemap.app/?sample)**

[![CI](https://github.com/hjun1052/skyline-map/actions/workflows/ci.yml/badge.svg)](https://github.com/hjun1052/skyline-map/actions/workflows/ci.yml)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](LICENSE)

![Skyline Map showing a city with transit lines, stations and terrain](public/showcase/d-hero-1600.webp)

## What it does

[![City flow: everyone on the move in a city, one dot per person, coloured by how they travel](public/showcase/flow-poster.webp)](https://skylinemap.app/showcase#flow)

- **A real map:** roads at their true width, buildings and lots, water, forests, terrain and labels, in Default, Terrain and Night styles, with 3D buildings.
- **Search and info panels:** stations, districts, roads, buildings and lines.
- **Directions:** by car, transit, walking and bike, with alternatives, turn-by-turn steps, transfers, tolls and fares.
- **Navigation simulation:** drive a car route virtually with a tilted follow camera, turn-by-turn banner, optional voice guidance (English, Korean, Russian or Simplified Chinese, depending on device voices) and playback controls. With a matched save: traffic colours on the route, "+N min" callouts on sustained traffic, and the traffic lights and stop/yield signs facing you at each junction.
- **Transit map:** a metro-style schematic drawn automatically from your lines.
- **Travel range:** Areas reachable in 15, 30, 45 or 60 minutes.
- **Close a road or station:** Close a road, bridge or station and see which trips and lines break.
- **City time-lapse:** watch the city grow in the order it was built, from one save, or by date across older exports.
- **On the real map:** lay your city over Seoul, New York or any other place at its true size, or compare them side by side. Map data © OpenStreetMap contributors, tiles by OpenFreeMap.
- **Save file (optional):** load your `.crp` save for traffic, line ridership, land value, noise, crime and pollution. Directions then follow your TM:PE one-ways, speed limits, U-turn bans and lane arrows, with an optional traffic-aware mode. Export it as a small `.skysave` (about 1% of the save's size, with your fares and tolls) to reopen or share it with the same map export.
- **City data from the save:** what was going on at the moment you saved, on the map:
  - **On the move:** the citizens who were on their way somewhere, all at once, and the same for freight and city services. Follow one citizen from door to door, or save the animation as a video.
  - **Who lives and works where:** where a workplace's employees or a school's students live, and map layers for age, wealth and day and night population.
  - **Transit:** the next vehicles at a stop, where each one ends, and the passengers aboard, and a station's full-screen departure board. Times are estimates.
  - **Places:** the busiest shops, parks and sights, park and tour figures, and buildings with problems.
  - **Compare saves:** population, jobs, happiness, transit and more over several saves of your city.
- **CSLModernMap exports (experimental):** `.cmm` files (and the older `.cmm.gz`) open with the full map, lanes, exact one-way streets and speed limits (including TM:PE limits), the game's district boundaries and directions. Transit paths the file leaves out are rebuilt for ferries and walking tours and marked as estimated; ship and airplane lines aren't drawn. See `docs/research/cmm-format.md`.
- **Saves without an export (experimental):** open a `.crp` save of the first game by itself, without a mod. Roads, buildings, terrain, districts and transit lines come from the save; what a road or building type is comes from a list of known types, and unknown Workshop items are estimated and counted in the menu. Names the game made up itself aren't in a save. A save newer than its export can be opened the same way. See `docs/research/save-map.md`.
- **Cities: Skylines II saves (experimental):** open a `.cok` save directly, without a mod: roads, tracks and paths with their lanes, one-way streets and speed limits, buildings with their real heights and outlines, the lawns, paving, hedges, fences and trees around them, districts, terrain and water, transit lines on the way they run, and directions. City data comes along from the same file: where cars were held up, zoned land, ground and air pollution, noise, building levels, residents and their happiness, jobs, who works or studies where, passengers aboard and waiting, and charts of the city month by month (population, happiness, education, passengers, money). Satellite view, street view and the time-lapse are for the first game. Tested with seven saves made between November 2023 and February 2026; a save from a newer version of the game may not open. Street names the game made up itself aren't in the save. See `docs/research/cs2-save.md`.
- **Vellum Bridge exports:** `.vellummap` files open as a map, with approximate directions. These files have no lane data, so speeds and one-way streets are estimated from each road's type and every route is labelled approximate. Adding the save (`.crp`) the export was made from brings traffic, ridership, the overlays and city statistics, and routes on the save's real lanes and one-way streets.
- **Lines that belong together:** a real line often takes several of the game's: one each way round a circle, one per branch, a local and an express. Press a line, then "Group as one line", and the list of lines and the search show them as one, with its services listed when you press it. The transit map draws it as a single line with its branches (or, at the press of a button, every line by itself), and stations and departure boards go by its name. Lines on mostly the same stations are suggested. Groups are kept in the browser with the city's fares, and a city you share shows them to everyone who opens it (after a change, update the link); directions and times still go by the game's lines.
- **Share a city:** sign in with Google, press "Share" above the map, and anyone can open the map by its link, without an account or the game. What the save adds and satellite pictures of the city can go along. It is shown in the public [gallery](https://skylinemap.app/gallery) with the cities others shared, where one city after another opens beside the list. People can like it and comment on it, if you let them; a station or road clicked on the map while writing goes into the comment and gets a numbered pin, and you can leave notes of your own on your city's map. You can delete it at any time.
- **English, Korean, Russian and Simplified Chinese** interface, desktop and phone layouts, with metric or imperial units.

Everything runs in the browser. Map and save files are read on the visitor's own device. A city is uploaded only when its owner signs in and shares it. Made for the first Cities: Skylines; saves of the second open as an experiment.

## Run it locally

You need Node.js 20.19+ or 22.12+ (CI uses Node 24).

```bash
git clone https://github.com/hjun1052/skyline-map.git
cd skyline-map
npm ci
npm run dev
```

Open the address Vite prints and click **Try the sample city**, or choose or drop your own `.cslmap` file.

The dev server also lists the exports in your CSLMapView folder on the start screen. On macOS it looks in `~/Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView`; set `CSLMAP_DIR=/path/to/folder` to use another folder.

| Command | What it does |
|---|---|
| `npm run dev` | Dev server with hot reload |
| `npm run build` | Type check and production build into `dist/` |
| `npm run preview` | Serve the production build |
| `npm run local` | Serve the production build and find the models of your own game for street view (below) |
| `npm run check` | Geometry, transit-time, pricing and file-finder self-checks |
| `npm run check:i18n` | Checks all supported translations and their placeholders |
| `npm run check:data` | Runs 16 data checks (routing, transit, tolls, districts, reach…) on the sample city |
| `npm run check:<name> [files…]` | Runs one data check on your own exports (see [docs/architecture.md](docs/architecture.md)) |
| `npm run check:street` | Street view geometry and the local model server |
| `npm run check:sim` | Save-file checks; needs real saves and exports on your computer, so it doesn't run in CI |

### Street view with your own game

Street view puts you on a street of your city, with the buildings, roads, trees and props of the game. The models are read from the Cities: Skylines and Workshop files on your computer, by your browser, and never leave it. Skyline Map neither contains nor uploads any of them.

1. Open a `.cslmap` export and add the save it was made from (**City data**).
2. Click the person button at the right edge. The first time it asks for your game: drop Steam's `steamapps` folder on the page. To find it, right-click Cities: Skylines in Steam, choose **Manage → Browse local files** and go up three folders. The game's own folder and Steam's `workshop` folder, dropped one after the other, work as well. On a Mac, drop `~/Library/Application Support` instead: your exports, saves and the game are all in it, and each map then finds its own save.

What your city needs of the game is kept in your browser (1.3 GB for a city full of Workshop items), so the next visit needs no folder. The start screen says how much it is and can remove it. You are only asked again when the city has something new in it.
3. Click a street on the map.

You move along the streets: click an arrow or the road ahead, or use the arrow keys; drag to look around. The small map in the corner shows where you are; click a street on it to go there.

When you run Skyline Map on your computer, `npm run local` (after `npm ci` and `npm run build`) finds the game by itself, so there is no folder to drop. If it isn't in your Steam libraries, name its folder: `npm run local -- --game "/path/to/Cities_Skylines"`. `npm run dev` works too (set `CS_GAME_DIR` for another folder).

**Satellite** in the layer button turns the map into satellite pictures of the city, with every vehicle where it was when the game was saved, and road names, places and transit lines on top. The pictures are taken on your computer with the same models, starting with what is on screen: a street takes seconds, the whole map about a minute and a half on a recent Mac. They are kept in the browser, for each save and time of day (slider at the bottom).

**3D → Real models** stands the buildings and trees of your own game on the tilted map in place of the plain blocks. It works on every map style, on satellite pictures and with 3D terrain, from close up (about a kilometre across the screen).

The city stands as it was when the game was saved. There are no vehicles or people yet, and anything whose Workshop item you don't have is listed instead of drawn.

### Desktop app (trial)

`desktop/` is a small app for Windows and macOS with the site in its window. It finds the game by itself, so your exported cities, their saves and the game's models are there when it opens; a new export shows up on its own; and it works without the internet. To sign in it opens your browser. It isn't released yet. To try it from the source:

```
npm ci && npm run build
cd desktop && npm ci && npm start
```

## Project layout

| Path | What's there |
|---|---|
| `src/` | The app. Parsing, map building and routing run in a Web Worker (`worker.ts`, `build.ts`, `router.ts`); the page handles the map and UI (`main.ts` and the `*-ui.ts` files) |
| `src/sim/` | Readers for game saves (`.crp`) and TM:PE data |
| `src/street/` | Street view and satellite pictures: roads, buildings and ground in 3D (three.js) |
| `desktop/` | The desktop app (Electron): the window, finding the game's folders, the copy of the site for when there is no internet |
| `local/` | Reads the game's own model files, in the browser or for `npm run local` |
| `tools/` | Check scripts and the blog generator |
| `docs/` | How features work ([architecture.md](docs/architecture.md)), save-file data ([sim-data.md](docs/sim-data.md)) and research notes |
| `public/` | Static files: icons, fonts, showcase screenshots and the sample city |
| `blog/`, `showcase.html`, `privacy.html` | Extra pages built alongside the app |

## Contributing

Questions, or a map to show? [Chat with us on Discord](https://discord.gg/SjQvVB7Eb8).

Four ways to help:

- **Report a bug or share an idea.** [Open an issue](https://github.com/hjun1052/skyline-map/issues/new/choose). You don't need to know any code.
- **Try a Cities: Skylines II save.** Support is experimental. [Tell us](https://github.com/hjun1052/skyline-map/issues/new?template=cs2_save.yml) if yours doesn't open or looks wrong; saves from recent versions of the game help most.
- **Translate.** The app speaks English, Korean, Russian and Simplified Chinese. [Improve one of them or add another](CONTRIBUTING.md#translations).
- **Change the code.** Look through the [good first issues](https://github.com/hjun1052/skyline-map/labels/good%20first%20issue), then read [CONTRIBUTING.md](CONTRIBUTING.md): it covers setup, the checks to run and how reviews work.

Whoever helps gets the contributor badge beside their nickname in the [gallery](https://skylinemap.app/gallery). To get yours, share a city there and write your nickname in the issue or pull request.

To report a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Credits

- Map exports come from the [CSLMapView](https://steamcommunity.com/sharedfiles/filedetails/?id=845665815) mod. Its original web viewer inspired the format knowledge; no code from it is used.
- Rendering by [MapLibre GL JS](https://maplibre.org/). Font: [Pretendard](https://github.com/orioncactus/pretendard) (SIL OFL 1.1).
- Lane-arrow rules follow [TM:PE](https://github.com/CitiesSkylinesMods/TMPE)'s behaviour.
- The sample city is the maintainer's own city, with labels translated to English.
- Russian translation by [craftersmine](https://github.com/craftersmine).

Cities: Skylines is a trademark of Paradox Interactive. This project is not affiliated with Paradox Interactive or Colossal Order.

## License

[GNU Affero General Public License v3.0](LICENSE). You may use, change and share the code. If you run a modified version as a public website, you must publish your source code under the same license.
