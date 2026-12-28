"""The guides added on 26 December 2026, English first; posts.py puts them in front of its own."""
NEW = '2026-12-26'
WORKSHOP = 'https://steamcommunity.com/sharedfiles/filedetails/?id=845665815'


def posts(fig):
    return [
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-satellite-view', date=NEW,
title='See your Cities: Skylines city as a satellite map',
short='Satellite view of your city',
desc='Turn your Cities: Skylines city into a Google Maps-style satellite map, with road names and transit lines on top. What you need, how to do it, and how long it takes.',
lead='The game has no satellite view, and stitching aerial screenshots takes an evening. Skyline Map photographs your whole city from above for you, and puts the names, places and transit lines on top.',
answer='Open your CSLMapView export at skylinemap.app, add the save it was made from, and choose Satellite under Layers. The first time, drop your Steam folder on the page: the pictures are drawn on your own computer with the models of your own game. It is free.',
shot='d-satellite',
body=f'''
        {fig('d-satellite', 'Satellite map of a Cities: Skylines city: a stadium, tower blocks, a metro line and a river, with place names on top', 'Satellite pictures close up. Buildings, trees and vehicles are the ones in the save.')}

        <h2>What you need</h2>
        <ul>
          <li><b>A map export</b> of your city from the CSLMapView mod. If you don't have one yet, <a href="/blog/cities-skylines-city-map">this guide</a> takes five minutes.</li>
          <li><b>The save</b> (<code>.crp</code>) that the export was made from. It says where every building, tree and vehicle stands.</li>
          <li><b>Cities: Skylines installed on the same computer.</b> The buildings are drawn with the models and textures of your game and your Workshop items.</li>
        </ul>

        <h2>How to turn it on</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a>.</li>
          <li>Click <b>City data</b> and add your save. Saves are in <code>%LOCALAPPDATA%\\Colossal Order\\Cities_Skylines\\Saves</code> on Windows and in <code>~/Library/Application Support/Colossal Order/Cities_Skylines/Saves</code> on a Mac.</li>
          <li>Click <b>Layers</b> at the bottom left and choose <b>Satellite</b>.</li>
          <li>The first time, the page asks for your game. In Steam, right-click Cities: Skylines, choose <b>Manage</b>, then <b>Browse local files</b>, go up three folders and drop the <code>steamapps</code> folder you see there on the page. On a Mac you can drop <code>~/Library/Application Support</code> instead, which holds the game, your exports and your saves.</li>
        </ol>
        <p>What your city needs of the game is then kept in your browser, so you don't have to drop the folder every time. For a city full of Workshop items that is about 1.3 GB, and you can remove it on the start page.</p>

        <h2>How long it takes</h2>
        <p>What is on your screen comes first: a street takes seconds. The whole map takes about a minute and a half on a recent Mac. The pictures are kept in your browser for each save, so the next visit shows them at once.</p>
        {fig('d-satellite-city', 'Satellite map of a whole Cities: Skylines city with rivers, mountains, metro lines and station names', 'The whole city, with transit lines and stations on top.')}

        <h2>What the pictures show</h2>
        <ul>
          <li><b>Buildings, roads, trees and props</b> with their own models, Workshop items included.</li>
          <li><b>Vehicles</b> where they were at the moment you saved.</li>
          <li><b>The ground</b> follows your map: farmland shows as fields, sand as beaches, ore hills as thin stony soil, and the snow of a winter map as snow.</li>
          <li><b>The light</b> of any hour. Move the slider at the bottom for long shadows in the evening.</li>
        </ul>
        <p>The ground is coloured to look like an aerial photograph, so it won't match the colours in the game exactly, and custom map themes from the Workshop aren't read. A model whose Workshop item you no longer have can't be drawn; the page lists those.</p>

        <h2>Buildings in 3D on top</h2>
        <p>Click <b>3D</b> at the right edge and choose <b>Real models</b>. The map tilts, and the buildings and trees of your game stand on the satellite picture. To go down to the ground, there is a <a href="/blog/cities-skylines-street-view">street view</a> too.</p>

        <h2>Common questions</h2>
        <h3>Can I show the satellite map to people who don't have the game?</h3>
        <p>Yes. When you <a href="/blog/share-cities-skylines-city">share your city</a>, tick the satellite pictures. Visitors then see them without the game or an account.</p>
        <h3>Are my game files uploaded?</h3>
        <p>No. Your browser reads them on your computer. Neither the models nor your save folder are sent anywhere.</p>
        <h3>Does it work with Cities: Skylines II?</h3>
        <p>No, only with the first game.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-street-view', date=NEW,
title='Street view for your own Cities: Skylines city',
short='Street view of your city',
desc='Stand on any street of your Cities: Skylines city and look around, Google Street View style, in your browser and with the buildings, roads and trees of your own game.',
lead='You laid out every one of those streets from a few hundred metres up. Street view puts you on the pavement: click a road on the map, look around, and walk on to the next corner.',
answer='Open your CSLMapView export at skylinemap.app, add the save it was made from, click the person button at the right edge and then a street. The first time, drop your Steam folder on the page so that your browser can read the models of your own game.',
shot='d-street-view',
body=f'''
        {fig('d-street-view', 'Street view in a Cities: Skylines city: a road between office buildings, street lamps, a hedge, and a small map in the corner', 'On a street downtown. The arrows lead along the road, the small map shows where you are.')}

        <h2>What you need</h2>
        <ul>
          <li>A <b>map export</b> from the CSLMapView mod (<a href="/blog/cities-skylines-city-map">how to make one</a>).</li>
          <li>The <b>save</b> (<code>.crp</code>) it was made from.</li>
          <li><b>Cities: Skylines on the same computer</b>, with the Workshop items your city uses.</li>
        </ul>

        <h2>How to get onto the street</h2>
        <ol>
          <li>Open the export at <a href="/">skylinemap.app</a> and add the save under <b>City data</b>.</li>
          <li>Click the person button at the right edge of the map.</li>
          <li>The first time, drop Steam's <code>steamapps</code> folder on the page. To find it, right-click the game in Steam, choose <b>Manage</b>, then <b>Browse local files</b>, and go up three folders. On a Mac, <code>~/Library/Application Support</code> works too and has your saves in it.</li>
          <li>Click a street.</li>
        </ol>

        <h2>Moving around</h2>
        <ul>
          <li><b>Drag</b> to look around.</li>
          <li><b>Click an arrow or the road ahead</b>, or press the arrow keys, to move along the street.</li>
          <li><b>Click a street on the small map</b> to go there.</li>
          <li><b>Move the slider</b> at the bottom to change the time of day.</li>
        </ul>

        <h2>What you see, and what you don't</h2>
        <p>Buildings, roads, trees and props stand where they stood when you saved, trees and props on your lots included. They are drawn with the game's own models, with daylight, shadows and reflections added.</p>
        <p>There are no people or vehicles on the street yet. If your city uses a Workshop item you no longer have, it is missing from the scene and named in a list at the top right.</p>
        <p>This is a picture of a save and not the running game, so nothing moves and nothing you do changes your city.</p>

        <h2>Common questions</h2>
        <h3>Do I need a mod in the game for this?</h3>
        <p>Only the one that exports the map. Street view itself runs in the browser, with the game closed.</p>
        <h3>Isn't there a first-person mod already?</h3>
        <p>Yes, there are camera mods that walk through the running game with its people and traffic. This one works without starting the game, and is tied to a map with names, search and directions.</p>
        <h3>Are my game files uploaded?</h3>
        <p>No. They are read by your browser, on your computer.</p>
        <h3>What about the view from above?</h3>
        <p>The same models make a <a href="/blog/cities-skylines-satellite-view">satellite map of the whole city</a>.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='share-cities-skylines-city', date=NEW,
title='Share your Cities: Skylines city as a map anyone can open',
short='Share your city with a link',
desc='Send your Cities: Skylines city to friends as an interactive map. One link, opened in any browser, without the game, a mod or an account. Free.',
lead='A screenshot shows one corner of your city. A link shows all of it: people can pan around, search for stations, plan a trip on your metro and leave a comment.',
answer='Open your CSLMapView export at skylinemap.app, press Share above the map and sign in with Google. You get a link that opens your city as an interactive map in any browser. Whoever opens it needs neither the game nor an account.',
shot='d-city',
body=f'''
        <h2>How to share a city</h2>
        <ol>
          <li>Open your export at <a href="/">skylinemap.app</a> (<a href="/blog/cities-skylines-city-map">how to make one</a>).</li>
          <li>Press <b>Share</b> at the top right of the map.</li>
          <li>Sign in with Google and pick a nickname. That is the name people see, so it needn't be your real one.</li>
          <li>Give the city its name, choose what goes along, and upload it. Then copy the link.</li>
        </ol>
        {fig('d-city', 'A whole Cities: Skylines city as an interactive map with roads, water, terrain and transit lines', 'What the person with the link gets: the map itself, not a picture of it.')}

        <h2>What people can do with it</h2>
        <ul>
          <li>Pan, zoom and tilt the map, and search for places and stations.</li>
          <li>Plan trips by car, transit, bike and on foot, and open the transit diagram.</li>
          <li>See traffic and city figures, if you added your save.</li>
          <li>See the <a href="/blog/cities-skylines-satellite-view">satellite map</a>, if you ticked it. They don't need the game for that.</li>
          <li>Like it and comment on it, if you allow comments. A station or road clicked while writing gets a numbered pin on the map.</li>
        </ul>

        <h2>Who can see it</h2>
        <p class="note">A shared city is public. It appears with your nickname in the <a href="/gallery">gallery</a> right away. You can delete it at any time, and the link stops working then.</p>
        <p>Only what you share is uploaded: the map, what your save adds to it if you added one, and the satellite pictures if you ticked them. The models of your game never are. A city you only open and don't share stays on your computer.</p>

        <h2>Keeping it up to date</h2>
        <p>When the city has grown, export it again, open the new file, press <b>Share</b> and choose to update the city you shared before. The link stays the same.</p>

        <h2>Other ways to share</h2>
        <ul>
          <li><b>A picture:</b> <b>Export view as PNG</b> in the menu saves what is on your screen.</li>
          <li><b>The save itself:</b> uploading it to the Steam Workshop lets other players load your city in the game. They need the game and your Workshop items for that.</li>
          <li><b>Your phone:</b> <b>Send to phone</b> in the menu moves the open map to your own phone with a QR code, without publishing it.</li>
        </ul>

        <h2>Common questions</h2>
        <h3>Does it cost anything?</h3>
        <p>No. You can have 20 cities shared at a time.</p>
        <h3>Can people download my save?</h3>
        <p>Your save file isn't uploaded. If you added one, a small extract goes along with what the map shows, such as traffic and city figures. It can't be loaded in the game.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='open-cslmap-file', date=NEW,
title='How to open a .cslmap file: the viewers compared',
short='How to open a .cslmap file',
desc='Four programs that open the .cslmap files of the CSLMapView mod for Cities: Skylines, on Windows, Mac, Linux and in the browser: what each one shows, exports and needs.',
lead='The CSLMapView mod writes your city to a .cslmap file, and its own viewer runs on Windows only. Here is what else opens that file, and which one fits what you want to do.',
answer='On Windows, open it with CSLMapView.exe, which comes with the mod. On a Mac, on Linux or without installing anything, drop it on skylinemap.app, which shows an interactive map in the browser. For a plain SVG image from any computer, use the CSL web viewer at felixcloutier.com/cslweb.',
shot='d-hero-night',
body=f'''
        <h2>At a glance</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Viewer</th><th>Runs on</th><th>Opens</th><th>Good for</th><th>Saves as</th></tr></thead>
          <tbody>
            <tr><td><b><a href="{WORKSHOP}">CSLMapView.exe</a></b>, with the mod, by gansaku</td><td>64-bit Windows with .NET Framework 4.5.2</td><td><code>.cslmap</code>, <code>.cslmap.gz</code></td><td>Map images in several styles, a transit route map, a heightmap, batch jobs from the command line</td><td>PNG, JPEG, BMP, SVG</td></tr>
            <tr><td><b><a href="https://github.com/ziyu1in/CS1MapView">CS1MapView</a></b>, an unofficial continuation</td><td>Windows</td><td><code>.cslmap</code>, <code>.cslmap.gz</code></td><td>Fine control over transit lines, stations and tracks</td><td>See the project</td></tr>
            <tr><td><b><a href="/">Skyline Map</a></b> (this site)</td><td>Any current browser: Windows, Mac, Linux, phones</td><td><code>.cslmap</code>, <code>.cslmap.gz</code>, and the exports of CSLModernMap and Vellum Bridge</td><td>An interactive map: search, directions, transit diagram, 3D, satellite and street view, sharing by link</td><td>PNG</td></tr>
            <tr><td><b><a href="https://www.felixcloutier.com/cslweb/">CSL web viewer</a></b> by Félix Cloutier</td><td>Any browser</td><td><code>.cslmap</code>, not compressed</td><td>A quick, simple map image</td><td>PNG up to 4096 × 4096, SVG</td></tr>
          </tbody>
        </table></div>
        <p>We make Skyline Map, so read this table with that in mind. The other rows come from the projects' own pages, read on 26 December 2026.</p>

        <h2>Which one to use</h2>
        <h3>You want a poster or something to edit</h3>
        <p>Use a viewer that saves SVG: CSLMapView.exe on Windows, or the CSL web viewer elsewhere. An SVG can be scaled to any size and changed in Illustrator or Inkscape. Skyline Map only saves PNG.</p>
        <h3>You want to explore the city</h3>
        <p>Use Skyline Map. You can click things, search, <a href="/blog/cities-skylines-route-planner">plan trips</a>, and see <a href="/blog/cities-skylines-travel-time-map">how far you get in 30 minutes</a>.</p>
        <h3>You are on a Mac or on Linux</h3>
        <p>Use one of the two browser viewers. The mod's page says that CSLMapView.exe can't run there. The mod itself does work in the game, so the <code>.cslmap</code> file is there: see <a href="/blog/where-cslmapview-saves-files">where it is saved</a>.</p>
        {fig('d-hero-night', 'A Cities: Skylines city in the Night style of Skyline Map, with metro and rail lines', 'The same kind of file in Skyline Map, in the Night style.')}
        <h3>You want to show it to somebody</h3>
        <p>Send an image from any of them, or <a href="/blog/share-cities-skylines-city">share the city as a link</a> from Skyline Map.</p>

        <h2>What is in a .cslmap file?</h2>
        <p>It is XML text with the roads, buildings, transit lines, terrain and names of your city, 10 to 20 MB for a big one. <code>.cslmap.gz</code> is the same, compressed. <a href="/blog/whats-in-a-cslmapview-export">More about what it contains</a>.</p>

        <h2>Common questions</h2>
        <h3>The file doesn't open</h3>
        <p>If the name ends in <code>.gz</code>, the viewer may not read compressed files: unpack it first, or turn off compression in the mod's settings.</p>
        <h3>Is there a viewer for Cities: Skylines II?</h3>
        <p>Not for this format. gansaku has a separate program for the second game, <a href="https://github.com/gansaku/CS2MapView">CS2MapView</a>, for Windows, with its own export mod. Skyline Map opens the second game's saves (<code>.cok</code>) as an experiment.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-city-map-ko', date=NEW, lang='ko', other=['cities-skylines-city-map', 'cities-skylines-city-map-ru'],
title='시티즈: 스카이라인 도시를 지도로 보는 방법',
short='내 도시를 지도로 보기',
desc='시티즈: 스카이라인에서 만든 도시를 구글 지도처럼 보는 방법. CSLMapView 모드로 내보낸 파일을 브라우저에서 열면 길 찾기, 노선도, 위성 지도까지 무료로 볼 수 있습니다.',
lead='게임 화면으로는 도시를 한 번에 한 구석씩만 볼 수 있습니다. 모드 하나와 브라우저만 있으면 도로, 건물, 노선이 다 나오는 진짜 지도로 볼 수 있습니다.',
answer='CSLMapView 모드에서 "내보내기(Export)"를 누르고, 생긴 .cslmap 파일을 skylinemap.app에 끌어다 놓으면 됩니다. 무료이고 윈도우, 맥, 리눅스에서 다 됩니다. 도시를 공유하지 않는 한 파일은 업로드되지 않습니다.',
shot='d-korean',
body=f'''
        {fig('d-korean', '한국어로 연 스카이라인 지도: 시티즈 스카이라인 도시의 도로, 지하철 노선, 역 이름', '한국어 화면. 게임에서 붙인 이름이 그대로 나옵니다.')}

        <h2>준비물</h2>
        <ul>
          <li><b>시티즈: 스카이라인 1편.</b> 2편은 지원하지 않습니다.</li>
          <li><b>CSLMapView 모드.</b> <a href="{WORKSHOP}">스팀 창작마당</a>에서 구독합니다.</li>
          <li><b>요즘 브라우저.</b> 크롬, 엣지, 파이어폭스, 사파리 중 아무거나 됩니다.</li>
        </ul>

        <h2>1. 게임에서 내보내기</h2>
        <ol>
          <li>창작마당에서 CSLMapView를 구독하고, 게임의 콘텐츠 매니저에서 켭니다.</li>
          <li>도시를 불러옵니다.</li>
          <li>모드 옵션을 열고 <b>내보내기(Export)</b>를 누릅니다.</li>
        </ol>
        <p>모드 설정에서 저장할 때마다 내보내도록 켜 두면 늘 최신 파일이 생깁니다.</p>

        <h2>2. 파일 찾기</h2>
        <p>파일은 게임 설치 폴더 안의 <code>CSLMapView</code> 폴더에 있습니다.</p>
        <ul>
          <li>윈도우: <code>C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cities_Skylines\\CSLMapView</code></li>
          <li>맥: <code>~/Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
          <li>리눅스: <code>~/.local/share/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
        </ul>
        <p>게임을 다른 드라이브에 깔았다면 스팀 라이브러리에서 게임을 오른쪽 클릭하고 <b>관리</b>, <b>로컬 파일 보기</b>를 누르면 설치 폴더가 열립니다.</p>

        <h2>3. 지도로 열기</h2>
        <p><a href="/">skylinemap.app</a>에 파일을 끌어다 놓습니다. 큰 도시는 몇 초 걸립니다. 화면은 브라우저 언어에 맞춰 한국어로 나옵니다.</p>

        <h2>지도로 할 수 있는 것</h2>
        <ul>
          <li><b>길 찾기:</b> 자동차, 대중교통, 자전거, 도보 경로를 도시의 실제 도로와 노선으로 찾습니다.</li>
          <li><b>노선도:</b> 지하철, 철도, 트램, 페리, 버스 노선을 지하철 노선도처럼 자동으로 그립니다.</li>
          <li><b>도달 범위:</b> 한 지점에서 15~60분 안에 갈 수 있는 곳을 보여 줍니다.</li>
          <li><b>타임랩스:</b> 예전에 내보낸 파일로 도시가 자란 과정을 봅니다.</li>
          <li><b>교통량과 도시 통계:</b> 세이브 파일(<code>.crp</code>)을 더하면 교통량, 노선 이용객, 땅값, 이동 중인 시민까지 볼 수 있습니다.</li>
          <li><b>위성 지도와 스트리트 뷰:</b> 내 컴퓨터에 있는 게임의 모델로 그립니다. 게임이 설치된 컴퓨터에서 됩니다.</li>
          <li><b>공유:</b> 링크를 보내면 게임도 계정도 없는 사람이 브라우저로 내 도시를 봅니다.</li>
        </ul>
        {fig('d-satellite', '시티즈: 스카이라인 도시의 위성 지도. 경기장, 고층 건물, 지하철 노선, 강이 보인다', '위성 지도. 세이브에 있는 건물, 나무, 차량을 그대로 그립니다.')}

        <h2>자주 묻는 질문</h2>
        <h3>맥에서도 되나요?</h3>
        <p>됩니다. CSLMapView에 들어 있는 뷰어(CSLMapView.exe)는 윈도우에서만 돌아가지만, 내보낸 파일은 맥 브라우저에서도 열립니다.</p>
        <h3>파일이 업로드되나요?</h3>
        <p>아니요. 브라우저가 내 컴퓨터에서 읽습니다. 로그인해서 직접 공유한 도시만 업로드됩니다.</p>
        <h3>시티즈: 스카이라인 2도 되나요?</h3>
        <p>실험 기능으로 됩니다. 모드 없이 게임의 <code>Saves</code> 폴더에 있는 세이브(<code>.cok</code> 파일)를 열면 됩니다. 위성 지도, 스트리트 뷰, 교통량 데이터는 1편에서만 됩니다.</p>
        <h3>돈을 내야 하나요?</h3>
        <p>아니요. 무료이고 <a href="https://github.com/hjun1052/skyline-map">소스 코드도 공개</a>되어 있습니다.</p>
'''),
# ------------------------------------------------------------------------------------------------
dict(
slug='cities-skylines-city-map-ru', date=NEW, lang='ru', other=['cities-skylines-city-map', 'cities-skylines-city-map-ko'],
title='Как превратить город из Cities: Skylines в интерактивную карту',
short='Превратите свой город в интерактивную карту',
desc='Как посмотреть свой город из Cities: Skylines на карте в стиле Google Maps. Экспортируйте город модом CSLMapView и откройте файл в браузере: маршруты, схема транспорта, спутниковый вид — бесплатно.',
lead='В игре город видно только с одного ракурса за раз. С одним модом и браузером можно увидеть его целиком на настоящей карте: дороги, здания и линии транспорта.',
answer='Нажмите Export в моде CSLMapView, затем перетащите получившийся файл .cslmap на skylinemap.app. Вы получите интерактивную карту с поиском, маршрутами и схемой транспорта — бесплатно, на Windows, Mac и Linux. Файл никуда не загружается, если вы сами не поделитесь городом.',
shot='d-hero',
body=f'''
        {fig('d-hero', 'Карта города из Cities: Skylines в Skyline Map: дороги, линии метро, названия мест', 'Ваш город как карта. Названия из игры сохраняются.')}

        <h2>Что понадобится</h2>
        <ul>
          <li><b>Cities: Skylines</b> (первая часть, не Cities: Skylines II).</li>
          <li><b>Мод CSLMapView.</b> Подпишитесь на него в <a href="{WORKSHOP}">Мастерской Steam</a>.</li>
          <li><b>Современный браузер:</b> Chrome, Edge, Firefox или Safari.</li>
        </ul>

        <h2>1. Экспортируйте город в игре</h2>
        <ol>
          <li>Подпишитесь на CSLMapView в Мастерской и включите его в Менеджере контента.</li>
          <li>Загрузите свой город.</li>
          <li>Откройте настройки мода и нажмите <b>Export</b>.</li>
        </ol>
        <p>В настройках мода можно включить экспорт при каждом сохранении — тогда свежий файл всегда будет готов.</p>

        <h2>2. Найдите файл</h2>
        <p>Файл сохраняется в папку <code>CSLMapView</code> внутри папки с игрой.</p>
        <ul>
          <li>Windows: <code>C:\\Program Files (x86)\\Steam\\steamapps\\common\\Cities_Skylines\\CSLMapView</code></li>
          <li>macOS: <code>~/Library/Application Support/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
          <li>Linux: <code>~/.local/share/Steam/steamapps/common/Cities_Skylines/CSLMapView</code></li>
        </ul>
        <p>Если игра установлена на другом диске, в Steam нажмите правой кнопкой по игре, выберите <b>Управление</b>, затем <b>Просмотреть локальные файлы</b> — откроется папка установки.</p>

        <h2>3. Откройте как карту</h2>
        <p>Перетащите файл на <a href="/">skylinemap.app</a>. Для большого города это займёт несколько секунд. Интерфейс автоматически откроется на русском, если язык браузера русский.</p>

        <h2>Что можно делать с картой</h2>
        <ul>
          <li><b>Маршруты:</b> прокладывайте пути на машине, общественном транспорте, велосипеде и пешком по реальной сети дорог и линий вашего города.</li>
          <li><b>Схема транспорта:</b> метро, поезда, трамваи, паромы и автобусы автоматически рисуются в виде схемы, как в настоящем метро.</li>
          <li><b>Зона доступности:</b> посмотрите, куда можно добраться из точки за 15–60 минут.</li>
          <li><b>Таймлапс:</b> посмотрите, как рос город, по старым экспортам.</li>
          <li><b>Трафик и статистика:</b> добавьте файл сохранения (<code>.crp</code>), чтобы увидеть пробки, пассажиропоток, цену земли и даже жителей в пути.</li>
          <li><b>Спутниковый вид и вид с улицы:</b> рисуются моделями вашей игры на вашем компьютере.</li>
          <li><b>Поделиться:</b> отправьте ссылку — город откроется в браузере у человека без игры и без аккаунта.</li>
        </ul>
        {fig('d-satellite', 'Спутниковый вид города из Cities: Skylines: стадион, высотки, линия метро и река', 'Спутниковый вид. Здания, деревья и машины — как в сохранении.')}

        <h2>Частые вопросы</h2>
        <h3>Это работает на Mac?</h3>
        <p>Да. Встроенный просмотрщик CSLMapView (CSLMapView.exe) работает только на Windows, но сам файл экспорта можно открыть в браузере на Mac.</p>
        <h3>Файл куда-то загружается?</h3>
        <p>Нет. Браузер читает его на вашем компьютере. Загружаются только те города, которыми вы сами поделились.</p>
        <h3>А Cities: Skylines II поддерживается?</h3>
        <p>Да, экспериментально и без модов: откройте сохранение — файл <code>.cok</code> из папки <code>Saves</code> игры. Вид со спутника, просмотр улиц и данные о трафике работают только с первой игрой.</p>
        <h3>Это бесплатно?</h3>
        <p>Да. Это бесплатно, а <a href="https://github.com/hjun1052/skyline-map">исходный код открыт</a>.</p>
'''),
]
