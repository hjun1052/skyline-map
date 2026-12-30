"""Blog posts for skylinemap.app/blog. Run gen.py to write blog/*.html in the project."""

from posts_new import NEW, posts

DATE = '2026-11-09'


def fig(shot, alt, cap, sizes='(min-width: 50rem) 720px, 100vw'):
    return f'''<figure class="frame">
          <img data-shot="{shot}" data-sizes="{sizes}" alt="{alt}" />
          <figcaption>{cap}</figcaption>
        </figure>'''


POSTS = posts(fig) + [
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-city-map',
title='How to turn your Cities: Skylines city into an interactive map',
short='Turn your city into an interactive map',
desc='Export your Cities: Skylines city with the CSLMapView mod and open it as a detailed, interactive map in your browser, on Windows, Mac or Linux. Step by step.',
updated=NEW, other=['cities-skylines-city-map-ko', 'cities-skylines-city-map-ru'],
answer='Press Export in the CSLMapView mod, then drop the .cslmap file it writes on skylinemap.app. You get an interactive map with search, directions and a transit diagram, free, on Windows, Mac or Linux. Nothing is installed besides the mod, and nothing is uploaded unless you share the city.',
lead='Cities: Skylines shows your city one camera angle at a time. With the CSLMapView mod and a browser you can see all of it as a proper map: every road, building and transit line, with directions and a transit diagram on top.',
shot='d-hero',
body=f'''
        <p>This guide takes a city from your save game to a map you can pan, search and plan trips on. It takes about five minutes the first time, and seconds after that.</p>

        <h2>What you need</h2>
        <ul>
          <li><b>Cities: Skylines</b> (the original game, not Cities: Skylines II).</li>
          <li><b>The CSLMapView mod</b> by gansaku, from the <a href="https://steamcommunity.com/sharedfiles/filedetails/?id=845665815" rel="noopener">Steam Workshop</a>. It writes your city to a <code>.cslmap</code> file.</li>
          <li><b>A browser with WebGL</b>, which is any current version of Chrome, Edge, Firefox or Safari.</li>
        </ul>
        <p>The mod ships with its own viewer, CSLMapView.exe, which draws a map image from the file. Its author lists it as 64-bit Windows only. <a href="/">Skyline Map</a> reads the same file in a browser, so it also works on a Mac or Linux machine.</p>

        <h2>Step 1: export the city in game</h2>
        <ol>
          <li>Subscribe to CSLMapView on the Workshop and enable it in Content Manager.</li>
          <li>Load your city.</li>
          <li>Open the mod's options and press <b>Export</b>. The mod also has an <b>Export and launch the viewer</b> button, which opens CSLMapView.exe afterwards on Windows. You don't need it for this.</li>
        </ol>
        <p>The mod can also export every time you save the game, if you turn that on in its settings. Then your newest file is always there when you want it.</p>

        <h2>Step 2: find the file</h2>
        <p>Exports go into a folder called <code>CSLMapView</code> inside the game's install folder. On a default Steam install that is:</p>
        <ul>
          <li>Windows: <code>C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cities_Skylines\\CSLMapView</code></li>
          <li>macOS: <code>~/Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
          <li>Linux: <code>~/.local/share/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
        </ul>
        <p>The file is named after your city, for example <code>Sarrant-20261107-234707.cslmap</code> when timestamps are on, or <code>.cslmap.gz</code> when compression is on. If your Steam library lives somewhere else, see <a href="/blog/where-cslmapview-saves-files">where CSLMapView saves your files</a> for a quick way to get there.</p>

        <h2>Step 3: open it in Skyline Map</h2>
        <p>Go to <a href="/">skylinemap.app</a> and drop the file anywhere on the page, or click <b>+ Open</b>, then <b>Choose a .cslmap file</b>, and pick it. <b>How to get your file</b> in the same menu shows the folder for your system with a button to copy the path, and the shortcut that jumps straight to it in the file picker.</p>
        {fig('e-welcome', 'The Skyline Map start page: a search field, + Open, your cities and the gallery', 'The start page. Drop a .cslmap or .cslmap.gz file.', '(min-width: 50rem) 560px, 100vw')}
        <p class="note">The file is read inside your browser. It isn't uploaded unless you share the city yourself, so it works the same for a city you'd rather keep to yourself.</p>
        <p>Large cities take a few seconds to build: the map draws roads, lots, buildings, water, forests and terrain from the raw data, then the transit network on top.</p>

        <h2>What you can do with it</h2>
        <h3>Read it like a real map</h3>
        <p>Roads are drawn at their true width, with highways, arterials, local streets and paths each in their own style. Zoned lots are tinted by use, with buildings inside them, and every street name is placed along the whole street rather than repeated on each piece. Station and building labels use the names you gave them in game.</p>
        {fig('d-street', 'Street-level view with buildings, lots, a roundabout with one-way arrows and named landmarks', 'Street level: lots, buildings, landmarks and one-way arrows.')}
        <h3>Tilt it, or switch styles</h3>
        <p>Shift-drag or right-drag to rotate and tilt. Buildings rise in 3D when the camera tilts, and the game's heightmap gives you hillshading, optional 3D terrain and a Terrain style with contour lines. There is also a Night style.</p>
        {fig('d-3d-buildings', 'Tilted 3D view of a city centre with extruded buildings, metro lines and a river', 'A city centre tilted, with 3D buildings.')}
        <h3>Plan trips</h3>
        <p>Directions work for driving, transit, walking and cycling, on your city's own road network and transit lines. How that works is in <a href="/blog/cities-skylines-route-planner">route planning in your city</a>.</p>
        <h3>See the transit network as a diagram</h3>
        <p>The Transit map button draws a metro-style diagram of your lines automatically. More in <a href="/blog/cities-skylines-transit-map">making a transit map of your city</a>.</p>
        <h3>See how far you can get</h3>
        <p>Right-click any spot and the map shades everywhere you can reach in 15 to 60 minutes. See <a href="/blog/cities-skylines-travel-time-map">travel-time maps</a>.</p>
        <h3>Watch it grow</h3>
        <p>Load older exports and drag a slider through your city's history. See <a href="/blog/cities-skylines-time-lapse">making a time-lapse</a>.</p>
        <h3>Look at it from above, or from the street</h3>
        <p>With your save and your own game on the same computer, the map turns into <a href="/blog/cities-skylines-satellite-view">satellite pictures of your city</a>, and <a href="/blog/cities-skylines-street-view">street view</a> puts you on any road.</p>
        <h3>See traffic and people</h3>
        <p>Add the save (<code>.crp</code>) the export was made from under <b>City data</b>. The map then shows traffic, line ridership, land value, and who was on the move at the moment you saved.</p>
        <h3>Share it</h3>
        <p><b>Share</b> gives you a link that opens your city in any browser, without the game or an account. See <a href="/blog/share-cities-skylines-city">sharing your city</a>.</p>
        <h3>Measure and search</h3>
        <p>The measure tool gives distance, area and an elevation profile. Search finds stations, roads and landmarks. You can also save the current view as a PNG.</p>

        <h2>Common questions</h2>
        <h3>Does it work with Cities: Skylines II?</h3>
        <p>Yes, as an experiment, and without a mod: open your save, the <code>.cok</code> file in the game's <code>Saves</code> folder. Satellite view and street view work with the first game only.</p>
        <h3>Do I need the mod's Windows viewer?</h3>
        <p>No. Skyline Map only needs the <code>.cslmap</code> file, so the viewer doesn't matter on a Mac or Linux machine. <a href="/blog/open-cslmap-file">The viewers compared</a>.</p>
        <h3>The map looks out of date</h3>
        <p>An export is a snapshot. Export again after you build, or turn on export on save, and open the newest file.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='where-cslmapview-saves-files',
title='Where CSLMapView saves your .cslmap files (Windows, macOS, Linux)',
short='Where CSLMapView saves your files',
desc='The folder CSLMapView exports to on Windows, macOS and Linux, how the files are named, and the fastest way to open that folder from a file picker.',
updated=NEW,
answer='Look in the CSLMapView folder inside the game: steamapps/common/Cities_Skylines/CSLMapView. The quickest way there is Steam: right-click Cities: Skylines, choose Manage, then Browse local files.',
lead='CSLMapView writes each export into a folder inside the Cities: Skylines install, which is a few levels deep on every system. Here is where to look and how to get there in a couple of keystrokes.',
shot='e-welcome',
body=f'''
        <h2>The folder</h2>
        <p>The mod saves exports to a folder named <code>CSLMapView</code> in the game's install folder, <code>steamapps/common/Cities_Skylines</code>. With Steam's default library:</p>
        <div class="table-wrap"><table>
          <thead><tr><th>System</th><th>Folder</th></tr></thead>
          <tbody>
            <tr><td>Windows</td><td><code>C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cities_Skylines\\CSLMapView</code></td></tr>
            <tr><td>macOS</td><td><code>~/Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></td></tr>
            <tr><td>Linux</td><td><code>~/.local/share/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></td></tr>
          </tbody>
        </table></div>
        <p>On macOS, <code>~/Library</code> is hidden in Finder by default, which is why the file can seem to be missing.</p>

        <h2>If your Steam library is somewhere else</h2>
        <p>If you installed the game to another drive or library folder, let Steam find it for you:</p>
        <ol>
          <li>In Steam, right-click <b>Cities: Skylines</b> in your library.</li>
          <li>Choose <b>Manage</b>, then <b>Browse local files</b>.</li>
          <li>Open the <code>CSLMapView</code> folder.</li>
        </ol>
        <p>The mod can also be pointed at a different output folder in its settings. If you or a friend changed that, the files are wherever it was set to.</p>

        <h2>What the files are called</h2>
        <p>Each export is named after your city. With the mod's timestamp setting on, the date and time are added, so exports never overwrite each other:</p>
        <ul>
          <li><code>Sarrant.cslmap</code>, without timestamps</li>
          <li><code>Sarrant-20261107-234707.cslmap</code>, exported on 7 November 2026 at 23:47:07</li>
          <li><code>Sarrant-20261107-234707.cslmap.gz</code>, the same with compression on</li>
        </ul>
        <p>The compressed <code>.gz</code> files are much smaller. <a href="/">Skyline Map</a> opens both kinds, so there is no need to unzip them. With timestamps, sort the folder by date to find your newest one.</p>
        <p>The same folder holds the mod's Windows viewer, CSLMapView.exe, and its language folders. You can ignore those.</p>

        <h2>Jump to the folder from a file picker</h2>
        <p>You don't have to click through all those folders. Copy the path above, open the file picker (in Skyline Map, click <b>+ Open</b>, then <b>Choose a .cslmap file</b>), then:</p>
        <ul>
          <li><b>macOS:</b> press <kbd>⌘</kbd><kbd>⇧</kbd><kbd>G</kbd>, paste with <kbd>⌘</kbd><kbd>V</kbd> and press <kbd>Return</kbd>.</li>
          <li><b>Windows:</b> press <kbd>Alt</kbd><kbd>D</kbd> to reach the address bar, paste with <kbd>Ctrl</kbd><kbd>V</kbd> and press <kbd>Enter</kbd>.</li>
          <li><b>Linux</b> (GTK file chooser): press <kbd>Ctrl</kbd><kbd>L</kbd>, paste and press <kbd>Enter</kbd>.</li>
        </ul>
        {fig('e-welcome', 'The Skyline Map start page: a search field, + Open, your cities and the gallery', 'On the start page, How to get your file shows the folder for your system, with a copy button.', '(min-width: 50rem) 560px, 100vw')}

        <h2>No file in the folder?</h2>
        <ul>
          <li><b>Check the mod is enabled</b> in Content Manager, then export again from the mod's options with a city loaded.</li>
          <li><b>Check the output folder setting</b> in the mod's settings.</li>
          <li><b>Look at the log.</b> The mod writes <code>CSLMapViewMod.log</code> in the <code>Cities_Skylines</code> folder, one level up, which usually says what went wrong.</li>
        </ul>
        <p>Once you have the file, <a href="/blog/cities-skylines-city-map">here is what to do with it</a>.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-transit-map',
title='Make a metro-style transit map of your Cities: Skylines city',
short='Make a metro-style transit map',
desc='Generate a schematic transit map of your Cities: Skylines metro, train, tram, ferry and bus lines automatically, in the style of the London and Seoul maps, from a CSLMapView export.',
updated=NEW,
answer='Export your city with the CSLMapView mod, open the file at skylinemap.app and click Transit map. The diagram is drawn from your lines in a few seconds, with your line names, colours and stations. It is free.',
lead='Real cities explain their transit with a diagram, not a street map. Skyline Map draws one for your Cities: Skylines network automatically, with your line names, colours and stations.',
shot='d-schem',
body=f'''
        <p>Drawing a transit diagram by hand takes hours, and it is out of date the next time you add a line. If you have a CSLMapView export, you can get one in a few seconds and come back for a new one whenever the network changes.</p>
        {fig('d-schem', 'An automatic schematic transit map of rail, metro and ferry lines', 'A diagram generated from one export: rail, metro and ferry lines.')}

        <h2>How to make one</h2>
        <ol>
          <li>Export your city with the CSLMapView mod (see <a href="/blog/cities-skylines-city-map">the full walkthrough</a>).</li>
          <li>Open the file at <a href="/">skylinemap.app</a>.</li>
          <li>Click the <b>Transit map</b> button at the top.</li>
        </ol>
        <p>The diagram opens over the map. Drag to pan and scroll or pinch to zoom.</p>

        <h2>What it keeps from your city</h2>
        <p>The layout is generated, but the content isn't made up. It comes from the network in your export:</p>
        <ul>
          <li><b>Station order</b> on every line, as the vehicles run it.</li>
          <li><b>Line names and colours</b> as you set them in game.</li>
          <li><b>Interchanges</b>, where lines share a station.</li>
          <li><b>Shared track</b>, drawn as parallel lines side by side instead of one line on top of another.</li>
          <li><b>Branches and loops</b>.</li>
          <li><b>Station names</b> you gave in game.</li>
        </ul>
        <p>Then the lines are straightened onto horizontal, vertical and 45° runs with even spacing between stations, the way the London and Seoul maps are drawn.</p>

        <h3>Stations that are one place on the ground</h3>
        <p>In the game, a metro station and the train station above it are separate buildings with separate stops. A good diagram shows them as one interchange. Skyline Map treats stops within 120 m of each other as one place, or within 260 m when their names match, like "Norisa Station" and "Norisa Ferry Pier". It draws them side by side with a walking-transfer link.</p>

        <h2>Using it</h2>
        <h3>Follow a line</h3>
        <p>Tap a line to highlight it and see its stops in order.</p>
        {fig('d-schem-line', 'One metro line highlighted on the schematic map with its stops listed', 'One line highlighted, with its stops.')}
        <h3>Plan from a station</h3>
        <p>Tap a station to see which lines call there, then use <b>From here</b> or <b>To here</b> to plan a journey without leaving the diagram.</p>
        {fig('d-schem-station', 'A station selected on the schematic map, with its lines and journey buttons', 'A station, its lines, and the journey buttons.')}
        <h3>See a route on the diagram</h3>
        <p>A transit route planned in Directions can be shown on the diagram as well, which makes transfers easy to follow.</p>
        {fig('d-schem-route', 'A planned journey highlighted on the schematic map', 'A journey drawn on the diagram.')}
        <h3>Filter by mode</h3>
        <p>Turn modes on and off: train, metro, monorail, tram, ferry, cable car and bus. Buses start switched off, because a city with hundreds of bus lines reads better without them, but you can turn them on. The diagram remembers your choice.</p>

        <h2>Tips for a cleaner diagram</h2>
        <ul>
          <li><b>Name your stations.</b> A station you didn't name shows no label, so a named network reads much better.</li>
          <li><b>Give lines distinct colours.</b> The diagram uses the colours from your game.</li>
          <li><b>Export again after changes.</b> The diagram is rebuilt from each file, so it never goes stale.</li>
        </ul>
        <p>Prefer the real geography? The normal map draws every line in its own colour too, with parallel lines offset so they don't hide each other, and a list of all lines with their stops.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-route-planner',
title='Driving, transit, walking and cycling directions in your Cities: Skylines city',
short='Directions in your city',
desc='Plan Google Maps-style driving, public transit, walking and cycling routes on your own Cities: Skylines road and transit network, from a CSLMapView export. How it works and what it can\'t know.',
lead='Once your city is a map, the next question is how to get around it. Skyline Map plans routes on your real road network and transit lines, the way Google Maps does for a real city.',
shot='d-drive',
body=f'''
        <h2>Getting directions</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a>.</li>
          <li>Click <b>Directions</b>, or right-click the map and choose <b>Directions from here</b> or <b>Directions to here</b>.</li>
          <li>Pick a start and an end. You can type a station, road or landmark, or click the map.</li>
          <li>Choose driving, transit, walking or cycling.</li>
        </ol>
        <p>You get alternatives where there are any, turn-by-turn steps, and pins you can drag to change the trip.</p>

        <h2>Driving</h2>
        {fig('d-drive', 'Driving directions from the airport to the city centre with three alternatives and their tolls', 'Three driving routes, each with its toll total.')}
        <p>Driving routes use the roads a car may drive on, follow their speed limits and add time at junctions: a little for going straight across, more for a left turn than a right, and most for a U-turn.</p>
        <h3>One-way streets</h3>
        <p>The export doesn't record one-way directions reliably. It marks one-way lanes, but leaves out a flag the game uses to flip a road segment's direction, so the raw data alone gets the direction right only 51–89% of the time, depending on the city. Skyline Map works the directions out from more evidence:</p>
        <ul>
          <li><b>Confirmed:</b> your buses and other vehicles drive that road that way, or junction rules lock it to such a road. These are never driven against. If no route respects them, Directions says there is no legal driving route instead of drawing a wrong one.</li>
          <li><b>Likely:</b> divided roads, where traffic keeps right. These are followed as a rule too. In the rare case where nothing else works, the route is marked with a warning at the spot where it breaks the rule.</li>
          <li><b>Uncertain:</b> only the raw value. A route can use these, but it pays a penalty.</li>
        </ul>
        <p>Checked against the routes your own transit lines take, the recovered directions come out 97–100% right on the cities we tested.</p>
        <h3>Where a trip starts</h3>
        <p>A trip starts and ends partway along the nearest road a car may use, not at the nearest junction, so the route goes round the block when it needs to. Trips don't begin in the middle of a motorway unless there is no other road nearby.</p>

        <h2>Public transit</h2>
        {fig('d-transit', 'Transit directions with two options, line pills, walking time and fares', 'Transit options with your line names, transfers, walking and fares.')}
        <p>Transit routes use your lines and stations by name. Ride times come from the speed limits of the track or road each line runs on, capped at realistic speeds for each kind of vehicle, with time for accelerating, braking and stopping at each station. Buses also lose time at junctions and in traffic.</p>
        <p>The export has no timetables, so waiting times are estimates and are labelled that way. If you set fares (see <a href="/blog/cities-skylines-tolls-and-fares">tolls and fares</a>), each option shows its price.</p>

        <h2>Walking and cycling</h2>
        {fig('d-walk', 'Walking directions along an embankment, drawn as a dotted line on the streets', 'Walking follows the real paths and pavements.')}
        <p>Walking routes follow pavements and footpaths, and stay off motorways, platforms and other places pedestrians can't go. They join the path network at the nearest point on a path, so the line doesn't cut straight across a block. If a place can only be reached by motorway, the route says so rather than drawing a path that doesn't exist.</p>
        <p>Cycling prefers bike lanes and ordinary roads, and pushes the bike along footpaths when it has to. Turn on the Cycling overlay to see the bike network.</p>

        <h2>What the export doesn't include</h2>
        <p>Some things the game knows aren't in a CSLMapView export, so no route can account for them:</p>
        <ul>
          <li>Traffic lights and turn bans, including Traffic Manager: President Edition (TM:PE) rules.</li>
          <li>Live traffic.</li>
          <li>Timetables, which is why transit waits are estimates.</li>
        </ul>
        <p>For a closer look at what is and isn't in the file, see <a href="/blog/whats-in-a-cslmapview-export">what a CSLMapView export contains</a>.</p>

        <h2>Everywhere at once</h2>
        <p>Directions plan one trip. To see every place reachable from a spot within a time limit, use a <a href="/blog/cities-skylines-travel-time-map">travel-time map</a>, which uses the same engine.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-travel-time-map',
title='How far can you get in 30 minutes? Travel-time maps for your Cities: Skylines city',
short='Travel-time maps',
desc='Shade everywhere you can reach from one spot in your Cities: Skylines city within 15 to 60 minutes, by car, transit, walking or bike. Find gaps in your transit network and plan the next line.',
lead='A travel-time map answers one question at a glance: from here, where can I get to in half an hour? Skyline Map draws one for any spot in your city, using your real roads and transit lines.',
shot='d-reach-drive',
body=f"""
        <p>Planners call these isochrone maps. They are one of the quickest ways to see whether a neighbourhood is well connected, and in Cities: Skylines they show which areas your metro actually serves and which ones only look close on the map.</p>
        {fig('d-reach-drive', 'Everywhere reachable by car within 30 minutes from a downtown station, covering most of the region', 'Thirty minutes by car from downtown: 42.8 km² of the region.')}

        <h2>Make one</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a> (see <a href="/blog/cities-skylines-city-map">the walkthrough</a> if you haven't yet).</li>
          <li>Right-click the spot you care about and choose <b>How far can I get from here?</b> On a phone, use <b>Tools</b> at the top: it starts from the middle of the screen.</li>
          <li>Pick <b>Driving</b>, <b>Transit</b>, <b>Walking</b> or <b>Cycling</b>, and a limit of 15, 30, 45 or 60 minutes.</li>
        </ol>
        <p>The map shades everything you can reach in four bands, darkest for the nearest quarter of the time, and the panel shows the reachable land area. Click anywhere else, or drag the pin, to try another start.</p>

        <h2>How the times are worked out</h2>
        <p>The times come from the same engine as <a href="/blog/cities-skylines-route-planner">Directions</a>, so the two always agree:</p>
        <ul>
          <li><b>Driving</b> follows the roads cars may use, obeys one-way streets and adds time at junctions and turns. A place only counts as reached by car near an ordinary road, because you can't stop on a motorway or a ramp.</li>
          <li><b>Transit</b> walks to a stop, waits the estimated average time for that mode, rides at speeds taken from the track or road, and can change lines. Waits are estimates, since the export has no timetables.</li>
          <li><b>Walking</b> and <b>cycling</b> use pavements, paths and bike lanes.</li>
        </ul>
        <p>From the network, the last stretch to a place is on foot, up to 300 m. Water is never shaded.</p>

        <h2>What it's good for</h2>
        <h3>Finding transit gaps</h3>
        <p>Start at a busy station and pick Transit. Shading that follows the lines in thin ribbons means people only benefit right next to the stops. A district that stays unshaded at 30 minutes, while it is close by car, is a good candidate for your next line or a feeder bus.</p>
        {fig('d-reach', 'Everywhere reachable by transit within 45 minutes, shaded in bands that follow the rail lines', 'Forty-five minutes by transit from the same area: reach follows the rail lines.')}
        <h3>Comparing modes</h3>
        <p>Switch between Driving and Transit from the same start. When the transit area is a small fraction of the car area, your citizens have a good reason to drive.</p>
        <h3>Checking a new connection</h3>
        <p>Build a new line or bridge in game, export again and compare the same start before and after. The reachable area is a simple number to track.</p>
"""),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-time-lapse',
title='Make a time-lapse of your Cities: Skylines city from old saves',
short='City time-lapse',
desc='Turn the CSLMapView exports you already have into a time-lapse of your Cities: Skylines city: drag a slider or press Play to watch roads, buildings and transit lines appear.',
lead='If you export your city now and then, you already have its history. Skyline Map lines those exports up so you can watch the city grow, one save at a time.',
shot='d-lapse-late',
body=f"""
        <figure class="frame">
          <img data-shot="d-lapse-early" data-sizes="(min-width: 50rem) 720px, 100vw" alt="East Sarrant in January 2026: streets end at the river" />
          <figcaption>January: the streets stop at the river.</figcaption>
        </figure>
        <figure class="frame">
          <img data-shot="d-lapse-late" data-sizes="(min-width: 50rem) 720px, 100vw" alt="East Sarrant in November 2026, with a new neighbourhood across the river and more roads" />
          <figcaption>November: a new neighbourhood across the river.</figcaption>
        </figure>

        <h2>From one save</h2>
        <p>If you have a save, you need nothing else. Open the save (<code>.crp</code>, or <code>.cok</code> for Cities: Skylines II) at <a href="/">skylinemap.app</a>, then open <b>Tools</b> at the top and choose <b>City time-lapse</b>. The game numbers roads and buildings as they are placed, so the map can show them in the order they were built.</p>
        <p>A save has no dates, though. For a time-lapse with dates, compare older exports of the city, as below.</p>

        <h2>Keep your exports</h2>
        <p>A time-lapse needs several exports of the same city. By default each CSLMapView export can overwrite the last one, so first make sure they are kept:</p>
        <ul>
          <li>Turn on <b>timestamps in file names</b> in the mod's settings. Each export then gets its own file, like <code>Sarrant-20261107-234707.cslmap</code>.</li>
          <li>Optionally turn on <b>export on save</b>, so a new file appears every time you save the game.</li>
        </ul>
        <p>They all land in the same folder (<a href="/blog/where-cslmapview-saves-files">here's where</a>). The more saves you have, and the more spread out they are, the smoother the time-lapse.</p>

        <h2>Make the time-lapse</h2>
        <ol>
          <li>Open your <b>newest</b> export at <a href="/">skylinemap.app</a>.</li>
          <li>Open <b>Tools</b> at the top and choose <b>City time-lapse</b>, then <b>Choose older exports</b>.</li>
          <li>In the file picker, select your older exports. Selecting the whole folder is fine: files from other cities, and exports newer than the open one, are skipped.</li>
          <li>Drag the slider, or press <b>Play</b>.</li>
        </ol>
        {fig('e-lapse', 'The time-lapse panel: an export date, a slider with Play, and the building count and road length at that date', 'Each step shows the export date, the number of buildings and the road length.', '(min-width: 50rem) 420px, 100vw')}
        <p>Reading is quick, because only the identities of roads, buildings and lines are read from the older files, not their shapes. Twenty-eight exports of a large city take a few seconds.</p>
        <p>To select many files at once: on a Mac, click the first file and Shift-click the last, or press <kbd>⌘</kbd><kbd>A</kbd>. On Windows, use <kbd>Ctrl</kbd> instead of <kbd>⌘</kbd>.</p>

        <h2>How it works, and its limits</h2>
        <p>The map you see is always your newest export. Each road, building and transit line in it is matched against the older files, and appears from the first export that already had it.</p>
        <p>Cities: Skylines reuses ids after something is demolished, so an id alone could credit a brand-new road to an old one that used the same slot. Skyline Map therefore matches a road by its id and the two junctions it connects, a building by its id and its asset, and a line by its id and type.</p>
        <p>Because only the newest export is drawn, anything you demolished along the way doesn't appear in earlier frames. If you rebuilt a whole district, the time-lapse shows the new version appearing, not the old one disappearing.</p>

        <h2>Ideas</h2>
        <ul>
          <li><b>Record it.</b> Zoom to a part of town that changed a lot, press Play and screen-record it. Short clips like that are popular on city-builder forums.</li>
          <li><b>Track your growth.</b> The building count and road length per export are a quick record of how fast the city grew.</li>
          <li><b>Combine with transit.</b> Leave the transit layer on and watch your network spread across the map.</li>
        </ul>
"""),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-city-records',
title='Find the records in your Cities: Skylines city',
short='City records and oddities',
desc='Find the longest bridge, deepest station, steepest street, busiest interchange and other records in your Cities: Skylines city, measured from your CSLMapView export.',
lead='Every city has its extremes: a bridge longer than the rest, a station deeper than the others, one house miles from anything. Skyline Map finds them in your export and shows each one on the map.',
shot='d-discover',
body=f"""
        <h2>Open City discoveries</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a>.</li>
          <li>Press <b>City discoveries</b> at the top.</li>
          <li>Pick a record. The map moves to it, draws it in gold and shows its number on a badge.</li>
        </ol>
        {fig('e-discover', 'The City discoveries panel: records grouped into transit, roads and bridges, land and water, buildings and oddities', 'Sarrant has 33 records, grouped by theme.', '(min-width: 50rem) 400px, 100vw')}
        <p>The arrows step through every record, <b>Play tour</b> moves on by itself every few seconds, and the shuffle button jumps to a random one. On a phone the panel shrinks to the record's card, so the map stays in view.</p>

        <h2>What it looks for</h2>
        <h3>Transit</h3>
        <ul>
          <li>The longest line of each kind: railway, metro, tram, monorail, bus, ferry and cable car.</li>
          <li>The busiest interchange, where the most lines stop.</li>
          <li>The longest run between two stations, and the two stations closest together.</li>
          <li>The deepest and the highest station, and the line with the biggest climb.</li>
          <li>The stretch of road or track the most lines share.</li>
        </ul>
        <h3>Roads and bridges</h3>
        <ul>
          <li>The longest bridge (and how much of it is over water), viaduct, road tunnel and rail tunnel.</li>
          <li>The longest named road, and the longest stretch that is dead straight.</li>
          <li>The steepest street, the highest road, and any road below sea level.</li>
          <li>The junction where the most roads meet, the widest road and the longest runway.</li>
        </ul>
        <h3>Land, water and buildings</h3>
        <ul>
          <li>The highest point on the map, the deepest water and how much of the map is water.</li>
          <li>The building with the biggest footprint and the one made of the most parts.</li>
          <li>The asset you built most often, the building highest above the sea and the loneliest one.</li>
        </ul>
        {fig('d-discover-copies', 'Every copy of the most-built factory asset highlighted in gold across an industrial area', 'The most-built asset: every copy lights up at once.')}
        <h3>Oddities</h3>
        <ul>
          <li>Level crossings, where a road meets a railway with no bridge or tunnel.</li>
          <li>Road islands: stretches of road with no road link to the rest of the city.</li>
          <li>Ghost stations: named and built, but no line stops there.</li>
          <li>The longest name you gave anything.</li>
        </ul>

        <h2>Measured, not guessed</h2>
        <p>Every number comes from your export: lengths from the road and track geometry, heights from the nodes and terrain, counts from the network. The export has no traffic, passenger numbers or building heights, so there are no records about those.</p>
        <p>A record only appears when your city has a clear one. A small town gets fewer records than a big city, and a city with no railway has no railway records.</p>
"""),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-road-closure',
title='What happens if a bridge closes? Test your Cities: Skylines network',
short='What if it closes?',
desc='Close a road, bridge, tunnel, railway or station in your Cities: Skylines city and see the detours, cut transit lines, cut-off roads and lost reach, before and after.',
lead='Some roads hold a whole city together and others barely matter. Close any piece of your network in Skyline Map and see what changes: the detour, the lines cut, the places cut off.',
shot='d-closure',
body=f"""
        <h2>Close something</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a>.</li>
          <li>Choose <b>What if it closes?</b> under <b>Tools</b> at the top, or press the button of the same name on any road, railway or station's info panel.</li>
          <li>Tap a road, bridge, tunnel, railway or station on the map.</li>
        </ol>
        <p>A tap on an ordinary road closes the stretch between the junctions at either end. A bridge or tunnel closes as a whole, with the other carriageway of a divided road. For a named road you can also close all of it at once.</p>

        <h2>What you see</h2>
        <h3>The verdict</h3>
        <p>One line sums it up: <b>No way around</b>, <b>Long detour</b>, <b>Noticeable detour</b>, <b>Barely matters</b> or <b>No trips affected</b>. It comes straight from the trip times below it, and it says when only one way of travelling is stuck, for example a bridge cars can drive round but people on foot can't.</p>
        <h3>Trips across it</h3>
        <p>Each direction a car may legally drive the closed stretch gets a row, plus a row on foot, with bars for the time before and after. Tap a row to see the old route and the detour on the map.</p>
        {fig('e-closure', 'The closure panel for a bridge: Long detour, driving each way 4 minutes before and 12 to 15 minutes after, and a bus line cut', 'Severin Sky Bridge closed: a long detour each way, and an express bus cut.', '(min-width: 50rem) 420px, 100vw')}
        <h3>Lines and stations</h3>
        <p>Transit lines that run over the closure are cut there. The parts on either side keep running, and the trips between the stations either side of the cut are timed again. Close a station and its lines run through without stopping; the panel shows the nearest station that is still open and how far it is to walk.</p>
        <h3>What can you reach in 30 minutes?</h3>
        <p>A pin starts on one side of the closure (or at the station). Choose driving, transit, walking or cycling and the map shades everywhere within 30 minutes: before, after, or the change, from no change to more than 15 minutes slower, or lost altogether. Drag the pin to start somewhere else.</p>
        {fig('d-closure-station', 'Sarrant Station closed: the places no longer reachable by transit within 30 minutes shaded purple across the west of the city', 'Close Sarrant Station and the 30-minute transit reach shrinks from 29.0 to 21.5 km².')}

        <h2>What it does and doesn't model</h2>
        <ul>
          <li><b>Routing:</b> the same routing as Directions, with the same one-way rules, turn costs, walking paths and transit waits.</li>
          <li><b>Cut off:</b> roads that can no longer be reached from the rest of the network, or left again, by car or on foot.</li>
          <li><b>No diversions:</b> lines over the closure are cut, not rerouted, because there's no way to know how you'd reroute them.</li>
          <li><b>No traffic:</b> the export has no traffic, passenger or cost figures, so nothing here estimates them. It shows how the network connects, not how busy it would get.</li>
        </ul>

        <h2>Ideas</h2>
        <ul>
          <li><b>Find your weak links.</b> Close each bridge to an island or across a river. A "No way around" is a place that needs a second crossing.</li>
          <li><b>Check a new line.</b> Close an old station and see whether the new line gives people somewhere close to go instead.</li>
          <li><b>Plan roadworks.</b> Before demolishing a road in game, close it here and look at the detour first.</li>
        </ul>
"""),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-tolls-and-fares',
title='Toll roads and transit fares for your Cities: Skylines city',
short='Toll roads and transit fares',
desc='Find the toll booths in your Cities: Skylines city, see which routes pay tolls, avoid them, and set your own toll fees, transit fares, transfer rules and currency.',
lead='Toll booths and ticket prices change how a city feels to get around. Skyline Map finds the toll booths in your export and lets you set the prices yourself, so routes show what a trip would cost.',
shot='d-toll',
body=f'''
        <h2>Toll booths on the map</h2>
        <p>Toll booths in your export get a marker on the map. Click one to see which road it sits on and which roads it connects.</p>
        {fig('d-toll', 'A toll booth selected on the map with its info panel', 'A toll booth and its panel.')}

        <h2>Which routes pay a toll</h2>
        <p>A driving route is marked "This route has tolls" only when it actually drives through a booth's gate, not just because it uses a highway somewhere near one. The steps include a toll step where the gate is passed.</p>
        <p>Turn on <b>Avoid tolls</b> in the driving options to route around the gates. If there is no way around, you still get the tolled route.</p>

        <h2>Setting the prices</h2>
        <p>CSLMapView doesn't export toll fees or ticket prices, so you set them yourself. Open <b>Tools</b> at the top and choose <b>Tolls, fares &amp; currency</b>.</p>
        <h3>Toll fees</h3>
        <p>Set one default fee for every booth in the city, then change it for any booth that should cost more or less. Driving routes then show the toll total, and each toll step shows its fee.</p>
        {fig('e-pricing-tolls', 'Toll editor: a city-wide default fee and every booth listed', 'A city default fee, and every booth listed.', '(min-width: 50rem) 520px, 100vw')}
        <h3>Transit fares</h3>
        <p>Set fares per mode (bus, metro, train and so on) or per line. Each fare is a base price plus optional distance surcharges, charged on the distance you actually ride.</p>
        <p>Then choose how transfers work:</p>
        <ul>
          <li><b>Pay every ride:</b> each boarding is a new fare.</li>
          <li><b>One ticket per journey:</b> one fare covers transfers.</li>
          <li><b>Distance-based:</b> the whole journey is priced on total distance, like Seoul's integrated fares.</li>
        </ul>
        <p>You can limit transfers with a time window and a maximum number of transfers.</p>
        {fig('d-pricing-fares', 'The fares editor next to the map, with transfer rules and fares per mode and per line', 'Fares per mode or per line, with transfer rules.')}
        <h3>Currency</h3>
        <p>Pick a currency or set your own symbol, where it goes and how many decimals to show. Every price in the app follows it.</p>

        <h2>Where your prices are kept</h2>
        <p>Prices are saved in your browser for each city, not in the map file. When you open a newer export of the same city, they are matched back to the same booths and lines by id, name and position, so they carry over. Prices that no longer match anything are kept, not thrown away.</p>
        <p>You can export your prices as a JSON file and import them on another computer or browser.</p>

        <h2>Where prices show up</h2>
        <ul>
          <li><b>Driving directions:</b> the toll total on each route, and the fee at each toll step.</li>
          <li><b>Transit directions:</b> the fare on each option, and a fare breakdown in the itinerary.</li>
          <li><b>Line panels:</b> the fare for that line.</li>
        </ul>
        <p>More on how routes are planned in <a href="/blog/cities-skylines-route-planner">directions in your city</a>.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='whats-in-a-cslmapview-export',
title='What a CSLMapView export contains, and what it doesn\'t',
short='What a CSLMapView export contains',
desc='A plain guide to the data in a Cities: Skylines CSLMapView .cslmap file: roads, lanes, buildings, transit, terrain and districts, plus what is missing and how Skyline Map fills the gaps.',
lead='A .cslmap file is a snapshot of your city written out by the CSLMapView mod. Knowing what is in it explains what a map made from it can show, and where it has to estimate.',
shot='d-building-asset',
body=f'''
        <p>A <code>.cslmap</code> file is XML, and <code>.cslmap.gz</code> is the same file compressed. Cities are big, so files of 10–20 MB uncompressed are normal for a developed map.</p>

        <h2>What's in it</h2>
        <h3>The road and path network</h3>
        <p>Every network segment is there: roads, highways, paths, rail and metro track, bridges and tunnels. Each one has its shape, its width, its network type, and the type's lanes with their direction, vehicle type and speed limit. Road names are included, plus any custom name you gave.</p>
        <p>Nodes (the points segments meet at) have positions and heights. They also carry an "on ground" flag, which tells a real bridge or tunnel apart from a road that only looks raised because the terrain under it is coarse.</p>
        <h3>Buildings</h3>
        <p>Every building has its position, footprint, type, and the name you gave it in game, if any. Larger assets made of several buildings, like a station with separate halls and platforms, a stadium's stands or a mall's wings, are linked together in a chain. Skyline Map follows that chain, so clicking any part selects the whole asset.</p>
        {fig('d-building-asset', 'A station made of 25 buildings, all highlighted as one asset', 'One station made of 25 buildings, selected as one asset.')}
        <h3>Transit</h3>
        <p>Each transit line has its name, type, colour and stops in order. Stations take the names you gave them.</p>
        <h3>Terrain, water and forests</h3>
        <p>The heightmap, the water surface and sea level, and a forest density grid. Hillshading, contours, 3D terrain, shorelines and woods all come from these.</p>
        <h3>Districts and parks</h3>
        <p>District and park names, each with one label point.</p>

        <h2>What isn't in it</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Missing</th><th>What Skyline Map does about it</th></tr></thead>
          <tbody>
            <tr><td>District shapes</td><td>Estimates each district's area from its label point and the transit stops that record their district. A selected district is drawn as a soft region that fades toward its neighbours, and its area is labelled as an estimate.</td></tr>
            <tr><td>Reliable one-way directions</td><td>Works them out from junctions, where your transit vehicles actually drive, and keep-right on divided roads. <a href="/blog/cities-skylines-route-planner">More on this</a>.</td></tr>
            <tr><td>Traffic lights, crossings, turn bans, TM:PE rules</td><td>Not used. Routes charge time for turns and crossroads in general instead.</td></tr>
            <tr><td>Timetables</td><td>Waits are estimated and labelled as estimates.</td></tr>
            <tr><td>Toll fees and ticket prices</td><td>You set them. <a href="/blog/cities-skylines-tolls-and-fares">See tolls and fares</a>.</td></tr>
            <tr><td>Building heights</td><td>Estimated from each building's zone and level for the 3D view.</td></tr>
          </tbody>
        </table></div>

        <h2>Why the names you give matter</h2>
        <p>The export includes the names you typed in game for stations and buildings. Those are what appear on the map, in search, on the transit diagram and in transit directions. A station you never named appears as an icon without a label, so naming the important ones makes every view clearer.</p>

        <h2>Export settings worth knowing</h2>
        <ul>
          <li><b>Compression</b> writes <code>.cslmap.gz</code>, which is much smaller and opens the same way.</li>
          <li><b>Timestamps in file names</b> keep every export instead of overwriting the last one.</li>
          <li><b>Export on save</b> writes a new file each time you save the game.</li>
          <li><b>Output folder</b> moves exports somewhere other than the default. See <a href="/blog/where-cslmapview-saves-files">where the files go</a>.</li>
        </ul>

        <h2>Is my city uploaded when I open it?</h2>
        <p>No. Skyline Map reads the file in your browser and builds the map on your computer. It is sent to a server only if you sign in and share the city.</p>
'''),
]
