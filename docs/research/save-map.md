# A save as a map, without an export (`.crp`)

Skyline Map opens a save of the first Cities: Skylines as a map of its own (`src/savemap.ts`), for cities that were never exported and for saves newer than their export. Experimental. [crp-vs-cslmap.md](crp-vs-cslmap.md) is the study before it: what a save holds and what only an export says.

## What comes from where

| Part | From |
|---|---|
| Roads, tracks and paths: ends, curves, names, one-way directions | the save, exact |
| Buildings: place, size, names, chains | the save, exact |
| Terrain, water, forests, district areas, transit lines and their stops and paths | the save. The bed of a canal and the ground beside a quay are redone at every load and never saved: worked out again, close but not cell by cell |
| What a road type is: class, width, lanes, speed | `src/asset-names.json`, else estimated |
| What a building type is: service and class | `src/asset-names.json`, else estimated |
| Names the game made up (districts, parks, lines), the usual colour of a line type | not in a save. Areas and lines are called by their number in the language of the page ("District 3", "Metro Line 7", `inWords`), and `extras.unnamed` says which; the page says so when the save is opened, and in the menu. Colours come from a table of our own |

## The names table

A save has only the name of each type. `npm run asset-names` writes the table (it needs the game on the same computer) from the installed game's own files and the `.cslmap` exports in the game's folder. With `-- --shared` it adds the types of Workshop items that only cities shared on the site have: their name, class, width and lanes or service, and only what most of those cities agree on. Nothing else of those cities is taken, and maps that were themselves made from a save are left out. The table doesn't grow by itself: run it again now and then. It holds names and facts (class, width, lanes), no models, pictures or texts of the game. Assets that somebody made only for themselves (no Workshop number) are left out.

## The player's own files

When the Steam folder was opened, a type the table doesn't have is looked up in its asset file (`src/asset-files.ts`, in the browser): class, width and lanes of a road, class of a building. What the Ploppable RICO mod makes of a building comes first, from the author's settings beside the asset and the player's `LocalRICOSettings.xml`. Items that were unsubscribed and roads a mod makes while the game runs have no file and stay estimated.

A type found in neither is estimated: from another variant of the same road (its bridge or tunnel), similar names, the lanes the save shows, the routes that run on them, and who lives or works in a building. The menu says how many roads and buildings that was (`extras.guessed`).

## Measured

Against the export written at the same moment, four cities (13,296 road pieces, 9,664 buildings):

| | Everything in the table | Without any Workshop name | Without them, but with the player's files |
|---|---|---|---|
| Class of roads | 100% | 94.8 to 100% | 100% |
| Width of roads | 100% | 91.2 to 100% | 100% |
| Car lanes | 100% | 98.4 to 100% | 100% |
| Service of buildings | 100% | 81.4 to 95.8% | 100% |

The first column is the best case: the table was made with exports of these very cities. Another player's city, with other Workshop items, is nearer to the second. In thirteen cities that others shared, a table made without that city knows 54 to 100% of the road pieces and 49 to 100% of the buildings; the rest is estimated, or read from the player's files.

All 144 saves on one computer open, in 0.4 to 4 seconds. The formats read are 111015 (early 2019; checked on one save of another player), 117013 (2024), 118011, 121033 and 121034; any other is refused, with the advice to save again in the game.

**Not tested:** saves of other players, cities with left-hand traffic.

## In the app

- A `.crp` on the start page opens as a map, and the same file is its city data (`openFile`). On an open map it is that map's city data, as before; when it doesn't fit, the panel offers to open it as a map.
- A folder with saves: a city without an export is listed from its save, and a city whose newest save is more than ten minutes newer than its newest export has a button for that save (`findCities`). Only the name and date are read for the list.
- The browser keeps the packed map (`packMap`) and, for the last cities, the save.
- With an export open, the save's one-way directions also correct the arrows on the map, which an export doesn't have (`turnArrows`).

`npm run check:save-map` checks the table, refusals and packing. With a real pair in `tools/fixtures/local` (git-ignored), or `-- <save.crp> <map.cslmap>`, it compares the two maps. No real save is in this repository.
