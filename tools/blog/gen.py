# -*- coding: utf-8 -*- (said outright: Python 3.9 misreads a long Korean line without it)
"""Writes blog/*.html, public/blog/feed.xml and public/sitemap.xml from tools/blog/posts.py. Run: python3 tools/blog/gen.py"""
import json, html, os, sys
from datetime import date, datetime, timezone
from email.utils import format_datetime
sys.path.insert(0, os.path.dirname(__file__))
from posts import POSTS, DATE, NEW

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..') + '/'
SITE = 'https://skylinemap.app'
MAN = json.load(open(ROOT + 'public/showcase/manifest.json'))
os.makedirs(ROOT + 'blog', exist_ok=True)
e = html.escape


def img_url(shot):
    return f"{SITE}/showcase/{shot}-{MAN[shot]['widths'][-1]}.webp"


# the words around a post, by its language
WORDS = {
    'en': dict(skip='Skip to content', blog='Blog', tour='Tour', open='Open your export', quick='Quick answer', updated='updated', cta='Open your city as a map.', locale='en_US',
               note='Free, in your browser. Your file is read on your computer. Nothing is uploaded unless you share your city.', more='More guides',
               others={'ko': '이 글을 한국어로 읽기', 'ru': 'Читать это руководство на русском'}),
    'ko': dict(skip='본문으로 건너뛰기', blog='블로그', tour='둘러보기', open='내 도시 열기', quick='짧은 답', updated='수정', cta='내 도시를 지도로 열어 보세요.', locale='ko_KR',
               note='브라우저에서 무료로 씁니다. 파일은 내 컴퓨터에서 읽고, 도시를 공유하지 않는 한 업로드하지 않습니다.', more='다른 가이드 (영어)',
               others={'en': 'Read this guide in English', 'ru': 'Читать это руководство на русском'}),
    'ru': dict(skip='Перейти к содержанию', blog='Блог', tour='Обзор', open='Открыть свой экспорт', quick='Короткий ответ', updated='обновлено', cta='Откройте свой город как карту.', locale='ru_RU',
               note='Бесплатно, прямо в браузере. Файл читается на вашем компьютере. Ничего не загружается, если вы сами не поделитесь городом.', more='Другие руководства (на английском)',
               others={'en': 'Read this guide in English', 'ko': '이 글을 한국어로 읽기'}),
}

RU_MONTHS = {1:'января',2:'февраля',3:'марта',4:'апреля',5:'мая',6:'июня',7:'июля',8:'августа',9:'сентября',10:'октября',11:'ноября',12:'декабря'}


def day(iso, lang):
    d = date.fromisoformat(iso)
    if lang == 'ko':
        return f'{d.year}년 {d.month}월 {d.day}일'
    if lang == 'ru':
        return f'{d.day} {RU_MONTHS[d.month]} {d.year} г.'
    return f'{d:%B} {d.day}, {d.year}'


def head(title, desc, url, image, ld, og_type='article', lang='en', langs=None):
    w = WORDS[lang]
    alternates = ''.join(f'\n  <link rel="alternate" hreflang="{l}" href="{u}" />' for l, u in (langs or {}).items())
    return f'''<!doctype html>
<html lang="{lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <title>{e(title)}</title>
  <meta name="description" content="{e(desc)}" />
  <link rel="canonical" href="{url}" />{alternates}
  <meta name="theme-color" content="#1a73e8" />
  <meta name="color-scheme" content="light" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
  <link rel="manifest" href="/manifest.webmanifest" />
  <link rel="alternate" type="application/rss+xml" title="Skyline Map blog" href="/blog/feed.xml" />
  <meta property="og:type" content="{og_type}" />
  <meta property="og:site_name" content="Skyline Map" />
  <meta property="og:title" content="{e(title)}" />
  <meta property="og:description" content="{e(desc)}" />
  <meta property="og:url" content="{url}" />
  <meta property="og:image" content="{image}" />
  <meta property="og:locale" content="{w['locale']}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="{e(title)}" />
  <meta name="twitter:description" content="{e(desc)}" />
  <meta name="twitter:image" content="{image}" />
  <script type="application/ld+json">{json.dumps(ld, ensure_ascii=False)}</script>
  <link rel="icon" type="image/svg+xml" href="/icon.svg" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Chivo+Mono:wght@500;700;800&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="/src/showcase/showcase.css" />
  <link rel="stylesheet" href="/src/blog/blog.css" />
  <script type="module" src="/src/consent.ts"></script>
</head>
<body>
  <a class="skip" href="#main">{w['skip']}</a>
  <header class="top blog-top">
    <div class="top-in">
      <a class="mark" href="/"><span class="mark-pin" aria-hidden="true"></span>Skyline Map</a>
      <nav aria-label="Site"><a href="/blog/"{' aria-current="page"' if url.endswith('/blog/') else ''}>{w['blog']}</a><a href="/showcase">{w['tour']}</a></nav>
      <a class="btn btn-primary btn-sm" href="/">{w['open']}</a>
    </div>
  </header>
'''


FOOT = '''  <footer class="foot">
    <div class="container foot-in">
      <a class="mark" href="/"><span class="mark-pin" aria-hidden="true"></span>Skyline Map</a>
      <p>A free map viewer for Cities: Skylines CSLMapView exports. Screenshots are the live app; place names in them are shown in English.</p>
      <nav aria-label="Footer"><a href="/">Open the app</a><a href="/blog/">Blog</a><a href="/showcase">Tour</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="https://github.com/hjun1052/skyline-map">GitHub</a></nav>
    </div>
  </footer>
</body>
</html>
'''

PUBLISHER = {"@type": "Organization", "name": "Skyline Map", "url": SITE + "/", "logo": {"@type": "ImageObject", "url": SITE + "/icon-512.png"}}


def card(p, tag='h2', sizes='(min-width: 50rem) 300px, 100vw'):
    lang = f' lang="{p["lang"]}"' if 'lang' in p else ''
    return f'''<li><a class="card" href="/blog/{p['slug']}"{lang}>
          <img data-shot="{p['shot']}" data-sizes="{sizes}" alt="" />
          <div class="card-body"><{tag}>{e(p['title'])}</{tag}><p>{e(p['desc'])}</p></div>
        </a></li>'''


def new_tab(h):
    # links in a post's text open in a new tab, so the reader keeps their place
    return h.replace(' rel="noopener"', '').replace('<a href="', '<a target="_blank" rel="noopener" href="')


for i, p in enumerate(POSTS):
    url = f"{SITE}/blog/{p['slug']}"
    lang = p.get('lang', 'en'); w = WORDS[lang]; first = p.get('date', DATE); last = p.get('updated', first)
    other_slugs = p.get('other')
    if isinstance(other_slugs, str):
        other_slugs = [other_slugs]
    others = [o for o in POSTS if o['slug'] in (other_slugs or [])]
    langs = {o.get('lang', 'en'): f"{SITE}/blog/{o['slug']}" for o in [p, *others]}
    if len(langs) > 1:
        langs['x-default'] = langs['en']
    else:
        langs = {}
    ld = [
        {"@context": "https://schema.org", "@type": "BlogPosting", "@id": url + "#post", "mainEntityOfPage": url, "headline": p['title'],
         "description": p['desc'], "image": img_url(p['shot']), "datePublished": first, "dateModified": last, "inLanguage": lang,
         "author": PUBLISHER, "publisher": PUBLISHER, "about": {"@type": "VideoGame", "name": "Cities: Skylines"},
         "isPartOf": {"@type": "Blog", "@id": SITE + "/blog/#blog", "name": "Skyline Map blog", "url": SITE + "/blog/"}},
        {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": "Skyline Map", "item": SITE + "/"},
            {"@type": "ListItem", "position": 2, "name": w['blog'], "item": SITE + "/blog/"},
            {"@type": "ListItem", "position": 3, "name": p['short'], "item": url}]},
    ]
    english = [q for q in POSTS if q.get('lang', 'en') == 'en' and q is not p and q not in others]
    related = [english[(i + k) % len(english)] for k in (0, 1)]
    other_links = ''.join(
        f' / <a href="/blog/{o["slug"]}" hreflang="{o.get("lang", "en")}" lang="{o.get("lang", "en")}">{w["others"][o.get("lang", "en")]}</a>'
        for o in others
    )
    page = head(p['title'], p['desc'], url, img_url(p['shot']), ld, lang=lang, langs=langs) + f'''
  <main id="main" class="container post">
    <article>
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/blog/">{w['blog']}</a> / {e(p['short'])}</nav>
      <h1>{e(p['title'])}</h1>
      <p class="lead">{e(p['lead'])}</p>
      <p class="meta"><time datetime="{first}">{day(first, lang)}</time>{f', {w["updated"]} <time datetime="{last}">{day(last, lang)}</time>' if last != first else ''}{other_links}</p>
      {f'<div class="answer"><h2>{w["quick"]}</h2><p>{e(p["answer"])}</p></div>' if 'answer' in p else ''}
      <div class="prose">{new_tab(p['body']).rstrip()}
      </div>
    </article>
    <aside class="cta" aria-labelledby="cta-h">
      <h2 id="cta-h">{w['cta']}</h2>
      <p>{w['note']}</p>
      <a class="btn btn-primary" href="/" target="_blank" rel="noopener">{w['open']}</a>
    </aside>
    <aside class="related" aria-labelledby="rel-h">
      <h2 id="rel-h">{w['more']}</h2>
      <ul class="related-list">
        {''.join(card(r, 'h3', '(min-width: 50rem) 360px, 100vw') for r in related)}
      </ul>
    </aside>
  </main>
''' + FOOT
    open(ROOT + f"blog/{p['slug']}.html", 'w').write(page)

# index
url = SITE + '/blog/'
title = 'Skyline Map blog: guides for Cities: Skylines maps'
desc = 'Guides to mapping your Cities: Skylines city: exporting it, opening .cslmap files, satellite and street view, transit maps, directions, time-lapses and sharing it with a link.'
ld = {"@context": "https://schema.org", "@type": "Blog", "@id": url + "#blog", "url": url, "name": "Skyline Map blog", "description": desc, "inLanguage": "en", "publisher": PUBLISHER,
      "blogPost": [{"@type": "BlogPosting", "headline": p['title'], "url": f"{SITE}/blog/{p['slug']}", "datePublished": p.get('date', DATE), "inLanguage": p.get('lang', 'en'), "image": img_url(p['shot'])} for p in POSTS]}
page = head(title, desc, url, SITE + '/og-image.jpg', ld, 'website') + f'''
  <main id="main" class="container post">
    <h1>Guides</h1>
    <p class="lead">How to turn a Cities: Skylines save into a real map, and how to get the most out of it.</p>
    <ul class="posts">
      {''.join(card(p) for p in POSTS)}
    </ul>
  </main>
''' + FOOT
open(ROOT + 'blog/index.html', 'w').write(page)

# RSS feed (public/, copied as-is)
items = ''.join(f'''
    <item><title>{e(p['title'])}</title><link>{SITE}/blog/{p['slug']}</link><guid>{SITE}/blog/{p['slug']}</guid><pubDate>{format_datetime(datetime.fromisoformat(p.get('date', DATE) + 'T00:00:00+00:00').astimezone(timezone.utc), usegmt=True)}</pubDate><description>{e(p['desc'])}</description></item>''' for p in POSTS)
os.makedirs(ROOT + 'public/blog', exist_ok=True)
open(ROOT + 'public/blog/feed.xml', 'w').write(f'''<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Skyline Map blog</title><link>{SITE}/blog/</link><description>{e(desc)}</description><language>en</language>{items}
  </channel>
</rss>
''')

# sitemap
urls = [(SITE + '/', NEW, ['og-image.jpg']), (SITE + '/showcase', NEW, ['showcase/d-hero-2400.webp', 'showcase/d-follow-2400.webp', 'showcase/d-3d-buildings-2400.webp', 'showcase/d-schem-2400.webp', 'showcase/d-transit-2400.webp', 'showcase/d-terrain-3d-2400.webp']),
        (SITE + '/gallery', NEW, []), (SITE + '/blog/', NEW, [])] + [(f"{SITE}/blog/{p['slug']}", p.get('updated', p.get('date', DATE)), [img_url(p['shot'])[len(SITE) + 1:]]) for p in POSTS]
body = ''.join(f'''
  <url>
    <loc>{u}</loc>
    <lastmod>{day_}</lastmod>{''.join(f"{chr(10)}    <image:image><image:loc>{SITE}/{im}</image:loc></image:image>" for im in ims)}
  </url>''' for u, day_, ims in urls)
open(ROOT + 'public/sitemap.xml', 'w').write(f'''<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">{body}
</urlset>
''')
print('ok', len(POSTS))

# privacy page (/privacy): what analytics collects, in plain words
# the accounts section appears when accounts are opened to everyone (docs/accounts.md)
ACCOUNTS_OPEN = True
ACCOUNTS_EN = '''
      <h2>If you make an account</h2>
      <p>You need an account only to put something of yours online: a city, its photos, a like, a vote or a comment. You sign in with Google, and we ask Google for nothing but proof that it is you: we don't get your name, email address or picture. (Only if you ask for mails, Google also tells us the address you choose for them, see below.)</p>
      <ul>
        <li><b>What we keep:</b> an ID number that Google gives us for you, the nickname you choose, when the account was made, which version of the <a href="/terms">terms</a> you agreed to and when, when you last looked at your notifications, and your badges, if you have any (one of the first to share a city, or helped to build this site). For each browser you are signed in on, a scrambled copy of its cookie and when it runs out. Everyone can see the nickname, and the badges of whoever has a city in the gallery.</li>
        <li><b>Cookies:</b> <code>__Host-session</code> keeps you signed in for up to 90 days, and <code>__Host-login</code> lasts up to ten minutes while you sign in. Neither is used for anything else. Your browser's own storage also holds a note that you are signed in, so that the page asks for new notifications only then.</li>
        <li><b>Against abuse:</b> for a day after you share, write, like or vote, the ID number and a form of your internet address scrambled with a key that isn't kept with it, so that the daily limits hold even if the account is deleted in between. If we have to block someone, we keep their ID number for as long as the block lasts.</li>
        <li><b>Where:</b> in Cloudflare's database. We don't sell it or share it with anyone else.</li>
        <li><b>Deleting it:</b> the letter at the top right, "Your account", "Delete account". Your account, every city you shared, your likes, votes and comments are deleted right away. Cloudflare's backups of the database are kept for up to 30 days.</li>
        <li><b>Age:</b> accounts are for people of at least 14 years. We don't knowingly keep data of anyone younger: tell us, and we delete the account.</li>
      </ul>

      <h2>If you share a city</h2>
      <p>Only when you press "Share" is the open city uploaded to Cloudflare's storage: the map (roads, buildings, lines, terrain, trees and fences, the names in it, the order things were built in, and when it was exported), a picture of the map as you see it, the name you give it and, if you leave that ticked, what the save adds (traffic, passengers, land value, city figures, and when it was saved). If you tick it, pictures of the whole city from above go along, taken in your browser with your game's models; the models themselves are never uploaded. If you added your game folder, or this browser kept your game's models, the outline from above and the height of the city's building types that our own list doesn't have go along too. We may add those of Workshop buildings to that list, without saying whose city they came from, so that other cities' maps show them; there they stay when you delete yours. Your nickname is shown with it, and we also keep the number of buildings and, if the save goes along, the population.</p>
      <p>A shared city is public: everyone can open it, and its name, picture and figures and your nickname are shown on the start page and in the gallery right away. The gallery can be searched by the names of cities and mayors, and has a page for each nickname with its cities there, their likes and their population added up. To take it off, delete it. Cities shared before 26 December 2026 stay open only to people with the link, until their owner shows them on the start page. We ask search engines to leave the city's page out. Google Analytics never runs on the page of a shared city or on the gallery's own page. When you delete a city, or your account, the link stops working and the files are erased from storage within minutes.</p>
      <p>Anyone can report a shared city or a comment. We keep the text of the report until it is dealt with, and not who sent it; so that nobody floods us with reports, we remember for a day that one came from a scrambled form of your internet address. A city that several people reported leaves the gallery until we have looked at it. To count them, we keep that a report of this city came from that scrambled address, apart from the text, until there are enough or we have looked. We take down what breaks the law or someone's rights.</p>

      <h2 id="photos">If you add photos to your city</h2>
      <p>You can add screenshots from the game to a city you shared. Your browser makes each one smaller and turns it into a new file first, so that nothing else in yours goes along, such as when or where it was made. Before a photo appears, an AI model checks that it is a picture of a game city and nothing lewd or cruel. For that the photo alone goes to <a href="https://openrouter.ai/privacy" rel="noopener">OpenRouter</a>, which passes it on to TypeSafe, whose model it is; we don't say whose it is, and we ask for it to be handled without being kept. A photo that is refused is not kept by us either. The others are in Cloudflare's storage, and like the city itself everyone can see them, with the text and the place on the map you give them. One of them can stand for the city in the gallery and in previews of its link. For a day we count that you sent one, as for other things you post.</p>
      <p>Everyone can report a photo, and what we keep for that is the same as for a city. A photo that several people reported is hidden until we have looked at it. You can delete each one at any time; they also go with the city and with your account, and the files are erased within minutes.</p>

      <h2>If you like, vote or comment</h2>
      <p>Everyone who can open the city sees your comment, the places and lines on the map you put in it, your nickname and the date. Of a like, on a city or a comment, they see only the number, but we keep whose it is and when it was given, so that everyone has one and you hear of new ones. A like on a comment from whoever shared the city is shown as theirs. Whoever shared a city can ask everyone a question there. Of the answers people see only how many each one has: whoever shared the city at once, the others once they have voted. We keep which answer is yours, so that you have one vote and can change it. You can take back a like and delete a comment at any time; whoever shared the city, and we, can delete comments too. The replies to a comment go with it. We tell you on the site about comments and likes on your cities, replies and likes to your comments, and newer maps of cities you like; by a notification from your browser or by mail only if you ask for it. Comments, likes and votes also go when the city is deleted, votes also with their poll.</p>

      <h2 id="mail">If you ask for mails</h2>
      <p>They are off until you switch them on under "Your account" or tick them when you join. You can join without them. Google then asks you which address to give us. We keep that address, your language, when the last mail went out and a secret for the link that stops them. Once a day at most, and only when there is something you haven't seen, Cloudflare sends you a mail that says how many new comments, likes and votes there are, and how many cities you like have a newer map, not what the comments say or who wrote them. The mail has no tracking; it loads our logo from this site. The link at its end, the same button on the site, or deleting your account stops the mails and deletes the address right away. Cloudflare keeps a log of sent mails for a while.</p>

      <h2 id="push">If you switch notifications on in your browser</h2>
      <p>They are off until you switch them on, for each browser, and your browser asks you first. Your browser then gives us an address of the service its maker runs for this (Google for Chrome, Mozilla for Firefox, Apple for Safari, Microsoft for Edge). We keep that address and your language with this browser's sign-in, and when we last told you something. When somebody comments on your city or replies to you, and once a day if there is anything else, we send an empty message to that address. So the service learns that there is something new for this browser, but not what. Your browser then asks our server, and shows it. Switching them off, signing out or deleting your account deletes the address right away; so does a browser that can't be reached any more. While one of your browsers gets notifications, we send you no mails.</p>
''' if ACCOUNTS_OPEN else ''
ACCOUNTS_KO = '''
        <p>계정은 도시, 사진, 좋아요, 투표, 댓글처럼 내 것을 온라인에 올릴 때만 필요합니다. Google 계정으로 로그인하지만 이름, 이메일, 사진은 받지 않으며, Google이 알려 주는 고유 번호와 직접 정한 닉네임, 만든 시각, 동의한 <a href="/terms#ko">이용약관</a>의 버전과 동의한 시각, 알림을 마지막으로 본 시각, 받은 뱃지(처음 도시를 공유한 사람, 사이트를 함께 만든 사람), 로그인한 브라우저마다 쿠키를 알아볼 수 없게 바꾼 값과 만료 시각만 저장합니다. 닉네임은 누구나 볼 수 있습니다. 로그인 유지용 쿠키는 최대 90일, 로그인하는 동안 쓰는 쿠키는 최대 10분 갑니다. 로그인했을 때만 새 알림을 확인하도록, 로그인했다는 표시를 브라우저 저장소에도 둡니다. 메뉴에서 계정을 삭제하면 공유한 도시, 좋아요, 투표, 댓글과 함께 바로 지워지고, 데이터베이스 백업에서는 최대 30일 안에 사라집니다. 남용을 막기 위해, 공유하거나 댓글을 쓰거나 좋아요와 투표를 누른 뒤 하루 동안은 고유 번호와, 따로 둔 열쇠로 알아볼 수 없게 바꾼 인터넷 주소를 보관하며 이 사이 계정을 삭제해도 남습니다. 차단한 사람의 고유 번호는 차단이 풀릴 때까지 보관합니다.</p>
        <p>"공유"를 누르면 열려 있는 도시(도로, 건물, 노선, 지형, 나무와 울타리, 그 안의 이름, 지어진 순서), 지금 보이는 지도 사진, 도시 이름, 선택했다면 세이브에서 읽은 정보(저장한 시각 포함)와 위에서 찍은 도시 사진이 Cloudflare 저장소에 올라가고 닉네임이 함께 표시됩니다. 게임 폴더를 추가했거나 이 브라우저에 게임 모델이 남아 있다면, 저희 목록에 없는 건물 종류의 위에서 본 외곽선과 높이도 함께 올라갑니다. 그중 창작마당 건물은 어느 도시에서 왔는지 밝히지 않고 저희 목록에 더해 다른 도시의 지도에도 쓸 수 있으며, 도시를 삭제해도 목록에는 남습니다. 건물 수와, 세이브를 함께 올렸다면 인구도 저장합니다. 공유한 도시는 공개됩니다. 누구나 열 수 있고, 시작 화면과 갤러리에 바로 도시 이름, 사진, 수치, 닉네임이 나옵니다. 내리려면 도시를 삭제하면 됩니다. 2026년 12월 26일 전에 공유한 도시는 주인이 시작 화면에 올리기 전까지 링크가 있는 사람만 볼 수 있습니다. 도시 페이지는 검색에 나오지 않게 해 두었으며, 공유된 도시와 갤러리 페이지에서는 Google 애널리틱스를 쓰지 않습니다. 도시를 삭제하면 링크가 바로 닫히고 파일은 몇 분 안에 지워집니다.</p>
        <p>신고 내용은 처리할 때까지만 보관하며 누가 보냈는지는 저장하지 않습니다. 신고 도배를 막기 위해, 알아볼 수 없게 바꾼 인터넷 주소에서 신고가 왔다는 것만 하루 동안 기억합니다. 여러 사람이 신고한 도시는 운영자가 확인할 때까지 갤러리에서 빠집니다. 몇 명인지 세기 위해, 알아볼 수 없게 바꾼 그 주소에서 이 도시를 신고했다는 것을 신고 내용과 따로, 충분히 모이거나 운영자가 확인할 때까지 보관합니다.</p>
        <p>공유한 도시에는 게임 스크린샷을 올릴 수 있습니다. 사진은 먼저 브라우저에서 작게 줄여 새 파일로 만들므로, 원본에 들어 있던 찍은 시각이나 위치 같은 다른 정보는 올라가지 않습니다. 사진이 보이기 전에 AI 모델이 게임 속 도시 사진인지, 음란하거나 잔인하지 않은지 확인합니다. 이를 위해 사진만 <a href="https://openrouter.ai/privacy" rel="noopener">OpenRouter</a>를 거쳐 모델을 만든 TypeSafe로 보내며, 누구의 사진인지는 알리지 않고 사진을 보관하지 않는 방식으로 처리하도록 요청합니다. 거절된 사진은 저희도 저장하지 않습니다. 나머지는 Cloudflare 저장소에 두며, 도시와 마찬가지로 함께 적은 글, 지도 위의 위치와 함께 누구에게나 보입니다. 그중 하나를 갤러리와 링크 미리보기의 대표 사진으로 쓸 수 있습니다. 다른 것을 올릴 때처럼 사진을 보냈다는 것을 하루 동안 셉니다. 사진도 누구나 신고할 수 있고 보관하는 것은 도시 신고와 같으며, 여러 사람이 신고한 사진은 운영자가 확인할 때까지 숨겨집니다. 사진은 언제든 지울 수 있고, 도시나 계정을 삭제하면 함께 지워지며, 파일은 몇 분 안에 지워집니다.</p>
        <p>댓글을 쓰면 그 도시를 열 수 있는 누구에게나 댓글과 그 안에 넣은 지도 위의 장소, 닉네임, 날짜가 보입니다. 좋아요는 개수만 보이지만, 한 사람이 한 번만 누르고 새 좋아요를 알려 줄 수 있도록 누구의 것인지와 누른 시각을 저장합니다. 도시를 공유한 사람이 댓글에 누른 좋아요는 그 사람 것으로 보입니다. 도시를 공유한 사람은 그 도시에서 투표를 열 수 있습니다. 투표는 선택지마다 몇 명인지만 보이며(공유한 사람에게는 바로, 다른 사람에게는 투표한 뒤에), 한 사람이 한 표씩 내고 바꿀 수 있도록 누가 무엇을 골랐는지 저장합니다. 투표는 도시나 투표, 계정이 삭제되면 함께 지워집니다. 좋아요는 언제든 취소하고 댓글은 언제든 지울 수 있으며, 도시를 공유한 사람과 운영자도 댓글을 지울 수 있습니다. 댓글을 지우면 답글도 함께 지워집니다. 내 도시에 달린 댓글과 좋아요, 내 댓글에 달린 답글과 좋아요, 좋아요한 도시의 업데이트는 사이트 안에서 알려 주며, 브라우저 알림과 이메일은 직접 켠 사람에게만 보냅니다. 도시를 삭제하면 좋아요와 댓글도 함께 지워집니다.</p>
        <p>계정은 만 14세 이상만 만들 수 있습니다. 만 14세 미만의 정보는 알고서는 보관하지 않으며, 알려 주시면 계정을 삭제합니다.</p>
        <p>메일 알림은 "내 계정"에서 켜거나 가입할 때 직접 선택해야 켜집니다. 선택하지 않아도 가입할 수 있습니다. 그러면 Google이 어떤 주소를 알려 줄지 묻고, 저희는 그 주소와 언어, 마지막으로 보낸 시각, 메일을 끄는 링크에 쓰는 비밀 값만 저장합니다. 아직 보지 않은 새 소식이 있을 때만 하루에 한 번까지, 새 댓글과 좋아요, 투표가 몇 개인지, 좋아요한 도시가 몇 곳 업데이트됐는지만 적어 Cloudflare를 통해 보냅니다. 댓글 내용이나 누가 썼는지는 넣지 않습니다. 메일에 추적 장치는 없고, 로고 그림만 이 사이트에서 불러옵니다. 메일 끝의 링크나 사이트의 버튼으로 끄거나 계정을 삭제하면 주소가 바로 지워집니다. 보낸 메일의 기록은 Cloudflare에 한동안 남습니다.</p>
        <p>브라우저 알림은 브라우저마다 직접 켜야 하고, 켤 때 브라우저가 한 번 더 묻습니다. 켜면 브라우저가 알림 전달 서비스(Chrome은 Google, Firefox는 Mozilla, Safari는 Apple, Edge는 Microsoft)의 주소를 저희에게 알려 줍니다. 저희는 그 주소와 언어를 이 브라우저의 로그인 정보와 함께 저장하고, 마지막으로 알린 시각도 저장합니다. 내 도시에 댓글이 달리거나 내 댓글에 답글이 달리면 바로, 다른 소식은 하루에 한 번 그 주소로 빈 신호를 보냅니다. 그래서 전달 서비스는 새 소식이 있다는 것만 알고 내용은 모릅니다. 내용은 브라우저가 저희 서버에서 직접 가져와 보여 줍니다. 알림을 끄거나 로그아웃하거나 계정을 삭제하면 주소가 바로 지워지고, 더는 닿지 않는 브라우저의 주소도 지웁니다. 알림을 받는 브라우저가 있는 동안에는 메일을 보내지 않습니다.</p>''' if ACCOUNTS_OPEN else ''
url = SITE + '/privacy'
title = 'Privacy: what Skyline Map collects'
desc = 'What Skyline Map collects when you allow analytics cookies, what it never collects, and how to change your choice.'
ld = {"@context": "https://schema.org", "@type": "WebPage", "url": url, "name": title, "description": desc, "inLanguage": ["en", "ko"], "publisher": PUBLISHER}
page = head(title, desc, url, SITE + '/og-image.jpg', ld, 'website') + '''
  <main id="main" class="container post">
    <h1>Privacy</h1>
    <p class="lead">Skyline Map counts visits with Google Analytics, but only if you say yes. Here is exactly what that means.</p>
    <div class="prose">
      <h2>Your map files stay on your computer</h2>
      <p>When you open a <code>.cslmap</code> file, it is read and drawn inside your browser. ''' + ('It leaves your computer only if you sign in and press Share, or send it to your phone (see below for both); otherwise nothing' if ACCOUNTS_OPEN else 'Unless you send it to your phone (see below), nothing') + ''' about your city (names, roads, routes you plan) is sent anywhere, with or without analytics.</p>
      <p><b>Send to phone:</b> the map goes through our relay at Cloudflare to the phone that scans the code. It is encrypted on your computer and only the phone has the key, so we can't read it, and the relay doesn't store it. So that nobody uses up the relay, it counts until the end of the day (UTC) how often each internet address started a transfer. It stores a value worked out from the address with a secret key, not the address.</p>
      <p>The same goes for the game folder you can drop for street view and satellite pictures: the models are read from it inside your browser, and no file or file name is sent anywhere. The models your city needs, and the satellite pictures made from them, are kept in your browser's own storage so that you don't have to choose the folder again; the start screen has a button that removes them.</p>
      <p><b>On the real map:</b> only when you open this under Tools does your browser load a map of the real world from <a href="https://openfreemap.org/privacy/" rel="noopener">OpenFreeMap</a>. As with any site, it then gets your internet address, and it can tell which part of the world you look at. Nothing of your city is sent to it.</p>

      <h2>If you click "Sure"</h2>
      <p>Google Analytics loads and sets two cookies, <code>_ga</code> and <code>_ga_123XJYCYYP</code>, which last up to two years. They let us tell new visitors from returning ones. With them, we see:</p>
      <ul>
        <li><b>Visits:</b> which pages are viewed, how long people stay, and whether they come back.</li>
        <li><b>How people find the site:</b> for example Google search, Reddit, or a direct link.</li>
        <li><b>Rough context:</b> country and city (worked out from your IP address, which Google Analytics doesn't store), device type, browser, operating system, screen size and language.</li>
        <li><b>A few page interactions:</b> scrolling to the bottom of a page, clicks on links to other sites, and file downloads.</li>
      </ul>
      <p>We don't see who you are, and we don't track what you do inside a map after it loads: panning, searching, directions and settings send nothing.</p>
      <p>Google processes this data under its own terms. See <a href="https://policies.google.com/technologies/partner-sites" rel="noopener">how Google uses information from sites that use its services</a>.</p>

      <h2>If you click "No thanks"</h2>
      <p>Google Analytics never loads and no analytics cookies are set. Everything on the site works the same.</p>

      <h2>Page counts by Cloudflare</h2>
      <p>The site is delivered by Cloudflare, which also counts page views and measures how fast pages load, whatever you chose above. Its small script sets no cookies and stores nothing in your browser. It shows us totals only: which pages were opened, from which site and country, and with what kind of device, browser and operating system. See <a href="https://www.cloudflare.com/web-analytics/" rel="noopener">Cloudflare Web Analytics</a>.</p>
''' + ACCOUNTS_EN + '''
      <h2>Other things kept in your browser</h2>
      <p>The last thirty cities you opened from a file are kept in your browser's own storage, each with a small picture of the map and the last twelve also with the save you loaded, so that they open again with one click. When you open your Steam folder on the start page, the newest export of each city in it is kept there too, up to thirty. The start page shows them all under "Your cities", where you can remove each of them.</p>
      <p>Your language, map options, the prices you set for tolls and fares, which link you made for which city, whether you closed the introduction, and your cookie choice are saved in your browser's own storage so they are there next time. They stay on your device and are never sent to us.</p>

      <h2>Change your choice</h2>
      <p>You can change your mind at any time. Declining after accepting turns analytics off and deletes its cookies.</p>
      <p><button type="button" class="btn btn-primary" data-consent>Change cookie choice</button></p>

      <h2 id="contact">Questions</h2>
      <p>Ask in <a href="https://github.com/hjun1052/skyline-map/issues" rel="noopener">an issue on GitHub</a>. Everyone can read it, so leave out anything private; your nickname is enough for us to find your account.</p>

      <h2 lang="ko" id="ko">한국어 요약</h2>
      <div lang="ko" class="prose">
        <p>''' + ('지도 파일은 브라우저 안에서만 읽힙니다. 로그인한 뒤 "공유"를 누르거나 휴대폰으로 보낼 때만 컴퓨터 밖으로 나갑니다.' if ACCOUNTS_OPEN else '지도 파일은 브라우저 안에서만 읽히며, 휴대폰으로 보낼 때만 컴퓨터 밖으로 나갑니다.') + '''</p>
        <p>휴대폰으로 보내기: 지도는 Cloudflare에 있는 저희 중계 서버를 거쳐 코드를 찍은 휴대폰으로 갑니다. 컴퓨터에서 암호화되고 열쇠는 그 휴대폰에만 있어 저희는 내용을 볼 수 없으며, 중계 서버는 지도를 저장하지 않습니다. 중계 서버를 지나치게 쓰는 것을 막기 위해 인터넷 주소마다 전송을 몇 번 시작했는지 그날(UTC)까지만 셉니다. 주소 자체가 아니라 비밀 열쇠로 주소에서 계산한 값만 저장합니다.</p>
        <p>진짜 지도에 올려 보기: 도구에서 이 기능을 열 때만 브라우저가 <a href="https://openfreemap.org/privacy/" rel="noopener">OpenFreeMap</a>에서 실제 세계 지도를 불러옵니다. 다른 사이트에 접속할 때처럼 인터넷 주소가 전달되고, 세계의 어느 곳을 보는지 알 수 있습니다. 도시에 대한 정보는 보내지 않습니다.</p>
        <p>"좋아요"를 누르면 Google 애널리틱스가 쿠키(<code>_ga</code>, <code>_ga_123XJYCYYP</code>, 최대 2년)를 사용해 방문 페이지와 머문 시간, 재방문 여부, 유입 경로(검색, 링크 등), 대략적인 지역(IP로 추정하며 IP는 저장하지 않음), 기기·브라우저·언어, 페이지 끝까지 스크롤, 외부 링크 클릭을 수집합니다. 지도를 연 뒤 앱 안에서 하는 일은 수집하지 않습니다.</p>
        <p>"아니요"를 누르면 애널리틱스를 불러오지 않으며 쿠키도 만들지 않습니다. 선택은 위 버튼이나 앱 메뉴의 "쿠키 설정"에서 언제든 바꿀 수 있습니다.</p>
        <p>사이트를 전송하는 Cloudflare는 위 선택과 관계없이 페이지 조회 수와 로딩 속도를 셉니다. 쿠키를 쓰지 않고 브라우저에 아무것도 저장하지 않으며, 저희는 페이지, 유입 사이트, 국가, 기기·브라우저·운영체제별 합계만 봅니다.</p>''' + ACCOUNTS_KO + '''
        <p>궁금한 점은 <a href="https://github.com/hjun1052/skyline-map/issues" rel="noopener">GitHub 이슈</a>로 물어봐 주세요. 누구나 볼 수 있는 곳이니 개인정보는 적지 마세요. 닉네임만 알려 주셔도 계정을 찾을 수 있습니다.</p>
      </div>
    </div>
  </main>
''' + FOOT
open(ROOT + 'privacy.html', 'w').write(page)

# terms of use (/terms). When an important part changes, raise TERMS in worker/account-core.ts too: everybody is asked again
url = SITE + '/terms'
title = 'Terms of use of Skyline Map'
desc = 'The rules for an account on Skyline Map: who can have one, what stays yours, what not to post, and what we may take down.'
ld = {"@context": "https://schema.org", "@type": "WebPage", "url": url, "name": title, "description": desc, "inLanguage": ["en", "ko"], "publisher": PUBLISHER}
page = head(title, desc, url, SITE + '/og-image.jpg', ld, 'website') + '''
  <main id="main" class="container post">
    <h1>Terms of use</h1>
    <p class="lead">You agree to these when you make an account. Looking at maps and opening your own files needs no account. <a href="#ko" lang="ko" hreflang="ko">한국어</a></p>
    <p class="meta">In force since <time datetime="2026-12-27">December 27, 2026</time></p>
    <div class="prose">
      <h2>What this is</h2>
      <p>Skyline Map is a free, open source project that shows Cities: Skylines cities as maps. It isn't made or approved by Paradox Interactive or Colossal Order.</p>

      <h2>Your account</h2>
      <ul>
        <li>You are at least 14 years old. Where the law of your country asks for a parent's permission at a higher age, you have it.</li>
        <li>You sign in with Google and choose a nickname. Don't pretend to be somebody else. What is done with your account counts as done by you.</li>
        <li>You can delete your account at any time, with everything you put here.</li>
      </ul>

      <h2>What you put here stays yours</h2>
      <p>This is about your cities, photos, comments, polls and nickname. You let us store them, show them to everyone who visits, and make what that needs, such as small pictures and packed files. We ask for nothing more, and it ends when you delete them; backups last up to 30 days longer. Only put here what you have the right to share.</p>

      <h2>What not to do</h2>
      <ul>
        <li>Post what is against the law, hateful or sexual, or what threatens or harasses somebody.</li>
        <li>Post somebody's private information, or something that belongs to somebody else without their permission.</li>
        <li>Advertise, post the same thing again and again, or make likes, votes or figures up.</li>
        <li>Attack the site, get around its limits, or upload files made to break it.</li>
      </ul>

      <h2>What we can do</h2>
      <p>We can take down a city, a photo or a comment that breaks these rules, and block whoever posted it. Everyone can report one with the "Report" button. If you think we got it wrong, <a href="https://github.com/hjun1052/skyline-map/issues" rel="noopener">tell us on GitHub</a>, and we look again.</p>

      <h2>No guarantee</h2>
      <p>The site is free and comes as it is. It can be wrong, be down or lose something, and it can change or end one day, so keep your own save and map files. As far as the law allows, we aren't liable for damage from using it. This doesn't limit rights the law gives you, nor our liability for what we do on purpose or by gross negligence.</p>

      <h2>Changes</h2>
      <p>When these terms change, the date at the top changes. If an important part changes, we ask you to agree again before you post anything more.</p>

      <p>What we keep about you is on the <a href="/privacy">privacy page</a>.</p>

      <div lang="ko" id="ko">
        <h2>이용약관</h2>
        <p>계정을 만들 때 동의하는 규칙입니다. 지도를 구경하거나 내 파일을 여는 데는 계정이 필요 없습니다. 2026년 12월 27일부터 적용됩니다.</p>

        <h2>이 사이트는</h2>
        <p>Skyline Map은 시티즈: 스카이라인의 도시를 지도로 보여 주는 무료 오픈 소스 프로젝트입니다. Paradox Interactive나 Colossal Order가 만들거나 승인한 것이 아닙니다.</p>

        <h2>계정</h2>
        <ul>
          <li>만 14세 이상이어야 합니다. 사는 나라의 법이 더 높은 나이까지 부모의 동의를 요구한다면 그 동의도 받아야 합니다.</li>
          <li>Google로 로그인하고 닉네임을 정합니다. 다른 사람인 척하지 마세요. 내 계정으로 한 일은 내가 한 일로 봅니다.</li>
          <li>계정은 언제든 삭제할 수 있고, 여기에 올린 것도 함께 지워집니다.</li>
        </ul>

        <h2>올린 것은 올린 사람의 것입니다</h2>
        <p>도시, 사진, 댓글, 투표, 닉네임 이야기입니다. 저희가 이것을 저장하고, 방문하는 모든 사람에게 보여 주고, 그러는 데 필요한 작은 사진이나 압축 파일을 만들 수 있게 허락해 주시는 것입니다. 그 이상은 요구하지 않으며, 삭제하면 허락도 끝납니다. 백업은 최대 30일 더 남습니다. 공유할 권리가 있는 것만 올려 주세요.</p>

        <h2>하지 말아야 할 것</h2>
        <ul>
          <li>법을 어기는 것, 혐오나 성적인 것, 남을 위협하거나 괴롭히는 것을 올리기</li>
          <li>남의 개인정보나, 허락받지 않은 남의 것을 올리기</li>
          <li>광고하거나 같은 것을 거듭 올리기, 좋아요나 투표, 수치를 꾸며 내기</li>
          <li>사이트를 공격하거나 제한을 피해 가기, 사이트를 망가뜨리려고 만든 파일을 올리기</li>
        </ul>

        <h2>저희가 할 수 있는 것</h2>
        <p>규칙을 어긴 도시나 사진, 댓글을 내리고, 올린 사람을 차단할 수 있습니다. "신고" 버튼으로 누구나 신고할 수 있습니다. 잘못된 조치라고 생각하면 <a href="https://github.com/hjun1052/skyline-map/issues" rel="noopener">GitHub으로 알려 주세요</a>. 다시 보겠습니다.</p>

        <h2>보장하지 않는 것</h2>
        <p>무료 사이트이며 있는 그대로 제공합니다. 틀리거나 멈추거나 무언가를 잃어버릴 수 있고, 언젠가 바뀌거나 끝날 수 있으니 세이브와 지도 파일은 따로 보관해 주세요. 법이 허용하는 범위에서, 사이트를 쓰다가 생긴 손해는 책임지지 않습니다. 법이 보장하는 권리와, 저희의 고의나 중대한 과실에 대한 책임은 그대로입니다.</p>

        <h2>약관이 바뀌면</h2>
        <p>위의 날짜를 바꿉니다. 중요한 내용이 바뀌면, 새로 무언가를 올리기 전에 다시 동의를 받습니다.</p>

        <p>어떤 정보를 보관하는지는 <a href="/privacy">개인정보 안내</a>에 있습니다.</p>
      </div>
    </div>
  </main>
''' + FOOT
open(ROOT + 'terms.html', 'w').write(page)
