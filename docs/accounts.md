# Accounts and shared cities

Sign in with Google, a nickname, sign out, delete; sharing a city by a link; and likes and comments under it. Both are open since the deploy that put the lines under "Opening" in. Without those, the buttons are hidden, the server refuses every `/account/` and `/city/` request, and `/c/<id>` is the usual "not found" page.

## How signing in works

1. "Sign in", at the top right, opens a window at `/account/login`. The worker sets a ten-minute cookie with a random secret and redirects to Google with two hashes of it, `state` and `nonce`. The only scope is `openid`, so Google tells us no name, email address or picture. (`email` is asked for only when somebody switches mail on, see "Mail".)
2. Google posts a signed statement (an ID token) to `/account/return`. The worker checks `state` against the cookie, Google's signature (RS256, keys from `https://www.googleapis.com/oauth2/v3/certs`), the issuer, our client id, the times and `nonce`.
3. The worker starts a session: a random cookie (`__Host-session`, HttpOnly, 90 days) of which only the hash is stored. The window tells the map's page and closes, so an open city stays open.

In the desktop app Google refuses to show its page, so the app opens `/account/login?app=<hash>&port=<port>` in the browser: the hash of a secret it keeps, and the port it listens on, on its own computer (127.0.0.1) only. Both go into the login cookie. At the end the browser gets no session but a code, which it brings to `http://127.0.0.1:<port>/`; the app posts the code and its secret to `/account/app` and gets the session cookie. The code works once, for two minutes, and is nothing without the secret, so a sign-in link made by someone else gives them nothing. The app keeps the cookie in its own profile folder, unencrypted: the system's key store would ask the user again after each update of an app that isn't signed.

There is no client secret, so there is nothing to leak or rotate. The client id is public.

`GET /account/me` is asked when that button is pressed, once a minute at most; without a session cookie it is answered without a database request. In a browser where someone is signed in (`atlas:signed-in` in its storage) it is also asked when the page opens and when its tab is come back to after five minutes, for the number of new notifications. Requests that change something must come from our own pages (`Origin`). Requests are limited to 60 a minute per address.

## Agreeing to the terms

The terms are at `/terms`, made like the privacy page by `tools/blog/gen.py`. Whoever signs in for the first time chooses a nickname and ticks three boxes (at least 14 years old, the terms, the privacy page); a fourth, mails, is optional and says so. Nothing is ticked beforehand; "Select all" ticks them together. `POST /account/name` refuses a first nickname without `agrees: true`.

`account.terms` is the version somebody agreed to and `account.agreed` when. Until that is `TERMS` (`worker/account-core.ts`), `who` gives no nickname, and so the server refuses sharing, liking, voting and commenting. This is also how people from before the terms are asked: their nickname is kept, still shown with what they posted, and filled in for them. **When an important part of the terms changes, raise `TERMS`,** and everybody is asked again.

## What is kept

One SQLite-backed Durable Object (`Accounts`): Google's id for the person, the nickname, when the account was made, which terms were agreed to and when, and session hashes with their expiry. Deleting an account removes its rows right away (all but what the limits and a block need, see below); Cloudflare can restore the database to a point in the past 30 days. Nicknames are unique: letter case, spaces, punctuation, accents and look-alike letters (`looks` in `worker/account-core.ts`) don't count, and names that claim to be whoever runs the site or a city's mayor are refused the same way. Comments of `ADMIN` carry a "Site admin" badge.

Room to grow: with 200,000 accounts and 400,000 sessions every query uses an index and takes under 0.1 ms, and an account takes about 0.7 KB, so the object's 10 GB hold some 15 million. The first limit is the object's 1,000 requests a second (Cloudflare's soft limit); visitors without a session never reach it.

## Shared cities

"Share", above the map at the right, packs the open city in the browser (`src/skycity.ts`), uploads it and gives a link, `/c/<id>`. Whoever opens it needs no account. The id has 60 random bits, and a city is in the gallery from the start unless its owner unticks that (see "The gallery").

- **The file.** A .cslmap is 20 MB of XML; packed it is about 2 MB, over half of it terrain. Positions are kept to the centimetre, everything else exactly (widths and speeds to four decimals). A .vellummap or .cmm is packed the same way, from what the app reads out of it, so nothing else in those files goes along. What the save adds goes along as a .skysave, made for the packed map. If ticked, 64 pictures of the whole city from above go along too (`whole` in `street/satellite.ts`: 512 pixels for 2.4 km each, one time of day, about 4 MB), so that visitors without the game have a satellite map; they are only shown when each is a WebP of 512 by 512. Models are never uploaded. `unpackMap` refuses a file that doesn't add up, or says what the game can't make (a road of 20,000 km in a few bytes would fill the memory of whoever opens it, thousands of roads on one spot, or lines with tens of thousands of stops, would keep their browser busy for minutes).
- **Updating it.** A card of one's own cities whose map was exported after the city was shared last (`updated`) has "Update" on its picture (`updateBtn` in `src/main.ts`). Pressing it opens that map and its save, looks at what the link has now (`compare` in `src/share-ui.ts` downloads it), makes the same things anew, satellite pictures too, and uploads them: the link, likes and comments stay. When something on the link can't be made here, because the save or the game's models are missing, nothing is sent: the dialog says what would be lost and asks for the file or the folder. A page can't look into the Steam folder by itself, so a new export is only noticed once the folder is dropped again or the map is opened.
- **Where it is.** Files are in R2 (`file/<rev>`, `picture/<rev>`), the list of cities in the `Accounts` object. A `rev` names one uploaded file; every one is either a city's or in the `trash` table, which an alarm empties. A new upload starts in the trash (due in an hour) and leaves it when it is complete, so nothing broken stays behind. A file that a newer one replaced goes ten minutes later, for those who are just opening it.
- **Limits** (`CITY` in `worker/city-core.ts`): 12 MB a file, 20 cities (three of them with the link only) and 10 uploads a day per person, 20 uploads a day from one internet address, 200 a day and 100 GB in all. Uploads are counted by Google's id, so deleting the account and signing in again gives no new ones; that id and the address, scrambled with a key (`signedClient`, HMAC with `RELAY_SECRET`, so a copy of the database isn't enough to work addresses out), are kept for a day. Files, pictures and the other requests are limited to 60 a minute per address each (an IPv6 /64), and 600 per IPv6 /48.
- **Strangers' files.** They are served as downloads with `nosniff` and a `sandbox` policy, never as a page, and browsers get them only for the map's own page (`Sec-Fetch-Site`), so other sites can't use this as a place to host files or pictures. The page of a link gets a Content-Security-Policy that runs the site's own scripts only; Google Analytics isn't loaded there. Names are escaped where they are drawn.
- **The gallery** (`src/gallery.ts`) is a part of the start page, "Gallery", twelve cities and then "Show more", hidden while it is empty; a page of its own, `/gallery`; and a list in the panel on the right of a shared city's map, from which another city opens in place. That happens only in a page the server sent as `/c/<id>` or `/gallery` (`GUARDED` in `src/main.ts`): those come with a Content-Security-Policy that keeps an upload from running scripts, and without Google Analytics. From the plain start page a card is an ordinary link. A city is in it (`city.listed` is 1) unless its owner unticked "Show it in the gallery" when sharing it, or later in "Your cities"; then (0) only people with the link find it. An account can have three of those (`CITY.perAccountLinks`): they take storage, and hardly anybody would notice and report a bad one. Those shared before 26 December 2026, when there was no choice, count too. `city.shown` is when a city first came to the gallery; taking it out and putting it back doesn't change it, so that is no way to the top. Nobody looks at a city before it shows: with few people sharing, making them wait costs more than a bad city now and then. Instead a city leaves the gallery once it was reported from three internet addresses (`CITY.hideAt`; `listed` is -2, counted in `doubt`), and whoever runs the site decides: "Dismiss" puts it back, and reports don't hide it again (`fine`) unless its owner changes the name or the file; "Keep out of the gallery" takes it out for good, its owner can't put it back (`listed` is -1). Its link works all the while. The first page is kept in Cloudflare's cache for a minute, so that visits to the start page don't all ask the one database; a change shows within that minute. First comes the city where something happened last (`CityStore.MOVED`): it came to the gallery, got a newer file, or somebody else than its mayor commented. What a mayor writes under their own city doesn't count, so nobody gets to the top by talking to themselves. "Newest" (`/gallery?new`) sorts by when a city first came to the gallery, and so does a mayor's page. A card shows the latest comment that isn't its mayor's, unless there is a poll. The population and the number of buildings are what the browser said and aren't checked.
- **Searching, and a mayor's page.** Both are the gallery, narrowed (`Find`): `/gallery?q=<words>` finds cities by their name or their mayor's, every word, in any script and letter case; `/gallery?by=<nickname>` shows one mayor's cities, how many there are, their likes and their population, which is left out while one of the cities doesn't tell its own. Only cities in the gallery count there, so somebody without one has no page, and a page says nothing that the cards don't. It is `noindex`, and its address changes with the nickname. There are no pictures of people: a letter in a colour made from the nickname stands for them (`face`), so nobody uploads one and no other service is asked. A search reads the names of all listed cities, fine for thousands of them; it isn't cached, only the first page of the whole gallery is.
- **Cities you like** are the gallery narrowed once more: `/gallery?liked`, from the menu of your account, and the last four of them on the start page. There is no "save" beside "Like": two buttons that nearly mean the same would take likes away from the cities. `GET /city/liked` answers only for the session that asks and is never cached; a city that is out of the gallery stays in the list, as its link works too.
- **Badges** (`src/badges.ts`) stand beside a mayor's name and a city's figures; a press says what each means. A city's come from its own figures: 100,000 people, 10,000 buildings. A mayor's are kept in `account`: `early`, their number among the first 100 people to share a city (it stays when the cities go; that of a deleted account goes to the next one, until all 100 are given, and then to nobody), and `helper`, for somebody who helped to build the site. Whoever's id is in `ADMIN` gives that one, with the button on the mayor's page; it isn't worked out, because nicknames here aren't tied to GitHub accounts. None are for how much somebody writes or how often they come.
- **Reports.** Three addresses take a city out of the gallery until `ADMIN` has looked, one more for every five likes, fifteen at most. Anyone can report a city or a comment, ten times a day from one internet address, 500 in all (`told`, kept for a day). The answer is the same whether the thing is there or not. The first ten and the newest ten reports of each are kept, the city reported last is on top. The report is in the menu, in the corner of a shared city's map and under each city of the gallery. How many reports wait is shown behind "Your cities" in the menu of your account; nothing else tells you, so look now and then. Whoever's account id is in the `ADMIN` variable sees them under "Your cities" and can take cities down, or block the person: that deletes all their cities and keeps Google's id for them in `blocked`, so a new account doesn't help. To lift a block, delete the row there. The id: Cloudflare dashboard, the Worker, Durable Objects, `Accounts`, Data Studio, `SELECT id FROM account WHERE name = '…'`.

## Photos

Whoever shared a city can put up to ten screenshots from the game on it (`src/photos.ts`). They stand at the top of the panel beside its map, and those with a place also on the map; a press on a picture takes the map there, a press on its pin shows the picture.

- **What is kept** (`worker/photo-core.ts`, in the `Accounts` object): `photo` (city, `rev`, size, text, place, whether it is the city's picture). The file is in R2 as `photo/<rev>`, with the same rules as a city's: a new one starts in the trash and leaves it when it is complete. They come along with the first page of the comments (`GET /city/talk/<id>`).
- **Before it is uploaded** the browser draws it anew as a JPEG of 1,568 pixels at most, about 300 KB, so nothing else in the file goes along. The server takes only a JPEG of 280 to 1,568 pixels on each side and one megabyte.
- **The check** (`worker/look.ts`). Before anything is kept, the picture goes to `typesafe/jev-1.16` through OpenRouter's Decisions API, on the route that keeps nothing (`zdr`), with the question what it shows and whether it is lewd or cruel. It is refused when the probability of a game city is below 0.1, or of something bad 0.1 or more. No answer lets nothing through. Tried on 2026-12-27 with 52 pictures from the game and 196 others: none of the 52 was refused, and 166 of the 196 were. What it lets through is mostly photographs of real cities, which hurt nobody. It costs about $0.00007 a picture, so the 500 a day in all are at most some 4 cents.
- **The key.** `OPENROUTER_KEY` is a Worker secret: `npx wrangler secret put OPENROUTER_KEY -c wrangler.relay.jsonc`. Make one only for this at [openrouter.ai/keys](https://openrouter.ai/keys), with a small credit limit. Without it `POST /city/snap` answers `off` and nobody is offered to add photos; those that are there stay. When the credit is used up, people are told to try again later, and the log says `photo check 402` or `403`.
- **The city's picture.** One photo can stand for the city instead of its map: on its card, and in the preview of its link.
- **Limits** (`PHOTO`): ten for a city, 40 a day per person, 80 from one internet address, 500 in all, also counting those that were refused or deleted (`snapped`, kept for a day).
- **Reports** are as for cities. Reported from two addresses (`PHOTO.hideAt`), a photo is hidden from everybody but its mayor until `ADMIN` has looked at it; "Dismiss" shows it again, and then reports don't hide it unless its text or its place changes.

## Likes and comments

They stand under a shared city in the panel beside its map (`src/talk.ts`, polls also `src/poll.ts`). Whoever can open the city reads them; both need an account with a nickname.

- **What is kept** (`worker/talk-core.ts`, in the `Accounts` object): `liked` (city, account), `comment` (city, account, text, places, whether it is a note, time) and `comment_report`. They belong to the account's id, so a comment shows the nickname of today. They go with the city and with the account. Account ids are never sent to a browser.
- **Limits.** 50 comments a day for one account and 100 from one address; 100 likes and votes, and 300 from one address (`pressed`, kept for a day). Taking a like back is free. Given again it keeps its first time (`unliked`), so that it is no news twice.
- **Text** is plain: 500 characters, line breaks, no links to click; characters that turn the text around it, show nothing or pile up are taken out (`visible`, also for the names of cities), and after 30 lines the rest goes on in the last one. It is escaped where it is drawn, and the page's Content-Security-Policy stands behind that.
- **Places.** While someone writes, a click on a station, road, building or line puts `📍` and its name at the caret (on a phone, and as the visible way on a computer: "Add a place", which also takes bare ground, as "Pin"). Beside the text the server keeps up to ten places: the name and where it is, in the game's metres. Only those the text still names are kept, and they are drawn as buttons that take the map there. They are positions, not links to a building or road, so a newer map of the city doesn't break them. While the panel is open they stand on the map with a number, the same as in the text; a press on one goes to the comments about it. Only those of the comments loaded so far are there, and places less than 30 m apart share a number.
- **Lines.** "Draw a line" (`src/sketch.ts`) lets a comment show an idea: a click for every corner, up to 30, then "Done". A line is one of the ten places, "Drawn line", with its corners as `line`, so it needs no table or request of its own and goes with the comment. Its pin stands at the corner in the middle; a press on the name shows all of the line, a press on the line leads to its comment.
- **Homes.** "Move in" lets a comment say in which building its writer would like to live. It is one of the ten places with `home: true`, at most one in a comment, so it needs no table of its own; in a note the mark is dropped. The map shows the writer's face there, from zoom 14.5 on (`#map.far`). Each person has one home in a city: that of their newest comment with one (`homes` in the answer, up to 300, whatever page of comments is loaded). A move leaves the older comment as it is, and deleting the newer one brings its home back. Those in the same building share a pin. It is a position, as every place: a newer map without the building leaves it where it was.
- **From the map.** In a shared city the panel of a place has "Comment", and that of a building also "Move in" (`commentOn` in `src/main.ts`). Both put the place after what is already written. Whoever has to sign in first finds it there afterwards, unless the page was loaded anew. Neither is there with the comments switched off, except for the mayor's notes.
- **Notes** (`comment.note`) are comments with a place that whoever shared the city puts on its map ("Put it on the map as my note"): up to 30 for a city, above the comments, their pins filled. They aren't counted as comments, and they stay, and can be written, with the comments switched off.
- **Replies** (`comment.parent`) stand under a comment, the oldest first; a reply to a reply stands under the same comment and begins with `@` and the name. Up to 50 for a comment, and they come with it in one answer. They count as comments, and go when it goes. None under notes.
- **Names in colour.** An `@` before the name of whoever shared the city, or of somebody whose comments are loaded, is coloured; any other `@` is plain text. It is only shown, nothing is stored for it. It and the name above a comment open that person's page (`/gallery?by=`), which says so when they have no city in the gallery; its back button leads to the city and the comment one came from. In the field, names and places are shaded by a copy of the text that lies under it (`shade`), as a text field can't colour its own.
- **Likes on comments** (`comment_liked`: comment, account): one for each person, on notes and replies too. One from whoever shared the city is also shown as theirs (`loved`, worked out when read), but not on their own comments.
- **Places written by hand** after a `📍`, not by a click, are looked up by name when "Post" is pressed (`byHand` in `src/places.ts`). With several of the same name the writer chooses; one that isn't found is asked about once.
- **Polls** (`poll`, one for a city; `vote`: city, account, option, time): whoever shared the city asks one question with two to four answers, each with a place on the map if it has one (letters on the pins). The gallery's card shows the question. Voting needs an account with a nickname; one vote for each person, which can be changed but not taken back. How it stands is sent only to those who voted, and to whoever asks, who has no vote. A vote says which poll it is for (`id`, the time it was put there), so it can't end up in the next one. Taken away, a poll and its votes are gone; it can't be edited, as people have voted for what it said. Making one counts as a comment for the limits, and it stays with the comments switched off. For a bad one people report the city; `ADMIN` can delete the poll alone.
- **Notifications** ("Notifications" in the menu of your account over the map, a bell on the start page, the number on both): comments on your cities, answers in a conversation after you said something in it, likes, how many voted in your polls (a changed vote is no news), and cities you like that got a newer file since you liked them (each city once, with the time of its last update; none that is hidden after reports). `TALK.news` of them, the newest first. They aren't stored: `TalkStore.news` finds them among the comments and likes each time, so what is deleted or taken back is gone from there too. Kept for it are only the time of each like (`at`, 0 for those from before) and when you last opened the list (`account.seen`). Likes come as a number, without who; only the mayor's is told apart, as under the comment. One about a comment opens `/c/<id>?comment=<n>`, and the panel goes to it.
- **Limits** (`TALK`): 50 comments a day per person, 100 from one internet address, 2,000 in all, counted by Google's id as for uploads (`said`, kept for a day). Requests share the 60 a minute per address.
- **Who deletes:** whoever wrote it, whoever shared the city, and `ADMIN`. The owner can switch comments off ("Your cities", "People can comment on it"): then nobody sees any, and they come back when switched on.
- **Nothing is looked at before it shows.** Reported comments are under "Your cities" with the reported cities and count in the number behind your nickname. "Block" there does the same as for a city: everything of that person goes.

| File | What it does |
|---|---|
| `worker/city-core.ts` | the list, limits, names; no Cloudflare parts |
| `worker/talk-core.ts` | likes and comments; no Cloudflare parts |
| `worker/photo-core.ts` | photos: the list, limits, reports; no Cloudflare parts |
| `worker/look.ts` | whether a photo is one of a game city |
| `worker/city.ts` | the `/city/` requests and the `/c/<id>` page |
| `src/skycity.ts` | the packed file |
| `src/share-ui.ts` | the dialogs: share, your cities, notifications, report |
| `src/talk.ts` | likes and comments in the panel |
| `src/photos.ts` | photos in the panel, and adding them |
| `src/badges.ts` | the badges |
| `tools/city-check.ts` | `npm run check:city` |
| `tools/server-check.ts` | `npm run check:server`: every write, the alarm and the daily mail in Cloudflare's own runtime. A new POST request under `/city/` has to be added, or it fails |

## Mail

A mail about new comments, replies, likes and votes, and newer maps of cities they like, for those who ask for it (a switch, offered after sharing a city, in the notifications and under "Your account").

- **Switching it on** goes through Google again, with the scope `openid email` (`/account/login?mail=<language>`), so that the address is known to be theirs without a mail to confirm it. It may be of another Google account than the one they sign in with: the login cookie carries the hash of the session that asked, and the address goes to that account. Nobody is signed in by it. The desktop app doesn't offer it, as the browser that opens there has no session.
- **What goes out.** Once a day (`triggers` in `wrangler.relay.jsonc`, 09:00 UTC) `scheduled` in `worker/index.ts` asks the `Accounts` object who has something new since they last looked at the notifications or got a mail (`TalkStore.since`), those who have waited longest first. Nothing new, no mail. It is worked out and claimed for one person at a time, right before their mail goes out, so what happens meanwhile (somebody switches it off, a new comment, a second run) is right. It says how many, never what or from whom: other people's words sent under our name would be a way to send spam. The reader's own city is named if it is all about that one; somebody else's never is.
- **Stopping it:** the link in every mail (`/account/stop?t=<secret>`; opening it shows a button, as mail programs open links by themselves), the button mail programs show for `List-Unsubscribe`, or the site. The link in an old mail goes on working, also after mail was stopped and asked for again. The address is deleted, also with the account, and when Cloudflare says that it bounced or was called spam (`E_RECIPIENT_SUPPRESSED`).
- **Setting it up,** once: Cloudflare dashboard, Compute, Email Service, Email Sending, "Onboard Domain", `skylinemap.app` (it adds the DNS records). The account needs the Workers Paid plan to write to anybody. Until the domain is ready nothing goes out, and the log says `mail E_SENDER_DOMAIN_…`. Google's scope `email` isn't a sensitive one, so it needs no review; if the consent screen lists scopes (Google Auth Platform, Data Access), add it there.
- **Limits and cost.** 95 mails a day (`MAIL.perDay`), so that a month stays within the 3,000 that are part of the plan; more cost $0.35 a thousand (read on 2026-12-27). Whoever comes after that gets theirs the next day. A new Cloudflare account has a smaller limit a day at first; when it is reached, the rest wait too.
- **Switching it off for everybody:** take the `send_email` and `triggers` lines out, and the part "If you ask for mails" in `tools/blog/gen.py` (`check:account` fails when only some are out).

To see one locally, start the server as under "Trying it locally" and open `/cdn-cgi/handler/scheduled`: `wrangler dev` writes the mail to a file and sends nothing.

## Notifications from the browser

Web Push, for those who switch it on in a browser (the notifications, "Your account", after sharing a city, and offered once after a comment or a reply).

- **What rings:** a comment on your city or an answer in your conversation, at once, but not within ten minutes of the last one (`PUSH.gap`); and with the daily run everything else that is new: likes, votes, newer maps of cities you like, and comments that came too soon after another. If no browser of theirs can be reached, it counts as not told, and the next run tries again. Whoever gets these gets no mail (`AccountStore.waiting`).
- **What is sent** is empty. The browser wakes `public/sw.js`, which asks `GET /account/note` with its own session and shows the answer. So Google, Mozilla, Apple or Microsoft learn that there is something, not what, and we need no encryption of our own. `sw.js` does nothing else: no page or file goes through it.
- **What is kept:** the browser's address (`push.endpoint`), its language and its session. The row goes with the session (signing out, an expired one, deleting the account), when it is switched off, and when the service says the address is gone (404, 410). Signing in again brings it back by itself, as the browser still has its permission. Only addresses of the known services are taken (`endpoint` in `worker/push.ts`): the page sends them, and the server must not be made to write anywhere else.
- **iPhone and iPad** can do this only for a site on the Home Screen; Safari there shows a line that says so. The desktop app offers none.
- **Setting it up,** once: a key of our own, as the Worker secret `VAPID_KEY`. Without it nobody is offered any, and the addresses that are kept are forgotten. This makes one and stores it without showing it:

```bash
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(k=>crypto.subtle.exportKey('jwk',k.privateKey)).then(k=>console.log(JSON.stringify(k)))" | npx wrangler secret put VAPID_KEY -c wrangler.relay.jsonc
```

Keep it: with another key everybody would have to switch theirs on again.
- **Cost:** the services take no money. For us it is one request to the database for each notification that arrives.

## Accounts, file by file

| File | What it does |
|---|---|
| `worker/account-core.ts` | checks, nicknames, the store; no Cloudflare parts |
| `worker/mail.ts` | the daily mail and the page that stops it |
| `worker/push.ts`, `public/sw.js` | notifications from the browser: sending them, and showing them |
| `worker/account.ts` | the `/account/` requests and the Durable Object |
| `src/account.ts` | the dialog, loaded when it is first opened, or at the start where someone is signed in |
| `tools/account-check.ts` | `npm run check:account` |

## Opening

The files need an R2 bucket called `skyline-map-cities`, without public access. It exists since 2026-12-25, in western Europe (a bucket's place can't be changed). A deploy whose bucket doesn't exist fails. Should the deploy be refused for the token, give the token "Workers R2 Storage: Edit".

These belong together (`check:account` fails when only some are in):

- `wrangler.relay.jsonc`: the `vars` line with `GOOGLE_CLIENT_ID` and the `r2_buckets` line
- `.github/workflows/deploy.yml`: `VITE_ACCOUNTS: '1'` next to `VITE_SEND_TO_PHONE`; `package.json`: `VITE_ACCOUNTS=1` in `deploy`
- `tools/blog/gen.py`: `ACCOUNTS_OPEN = True`, then `python3 tools/blog/gen.py`

### When something breaks

When the server fails at a request under `/city/` or `/account/`, at checking a photo or at the clean-up, whoever runs the site gets a mail with the place and the error (`worker/alert.ts`), not more than about one an hour however often it fails. The address is a Worker secret, set once: `npx wrangler secret put ALERT_MAIL -c wrangler.relay.jsonc`; without it no such mail is sent. It doesn't notice when the Worker doesn't run at all, or when mail itself is down.

When somebody floods the site: `wrangler secret put WRITES_OFF -c wrangler.relay.jsonc` with any value stops uploads, photos, comments, likes, votes and new names at once; looking, reporting and deleting go on (`wrangler secret delete WRITES_OFF …` opens it again). In front of the Worker stands one rate limiting rule of the domain (Cloudflare dashboard, Security rules; the free plan has one): more than 200 requests in ten seconds from one address to `/`, `/gallery`, `/c/`, `/city/`, `/account/` or `/relay/` are refused for ten seconds.

To close it again in a hurry, comment the `r2_buckets` line out and deploy: the server then refuses sharing and links, and the files stay where they are. To close it properly, take all of them back, and the texts that say a city is uploaded only when it is shared.

`ADMIN` in `vars` is the account id of whoever runs the site, made at their first sign-in. Deleting that account and signing in again gives a new id, which has to go there (see "Reports"); until then nobody sees the reports.

The Google Cloud project (`skyline-map-518802`, Google Auth Platform, Audience) is in production since 2026-12-25, so anyone with a Google account can sign in. Giving it a logo, or asking for more than `openid` and `email`, would need Google's review.

### What it can cost

R2 prices from [Cloudflare's page](https://developers.cloudflare.com/r2/pricing/), read on 2026-12-25: 10 GB, 1 million writes and 10 million reads a month are free for all buckets of the account together, downloads always. Beyond that $0.015 per GB and month, $0.0185 from 2027 (accounts that switched R2 on before 2027 keep the old price until 15 March 2027). 10 GB hold about 1,600 cities of 6 MB. The limit of 100 GB in all is about $1.70 a month. Requests are the other part: the limits are per address, so many addresses together could still run them up ($0.30 a million, and $0.36 for a million files). Cloudflare's own protection stands in front, and a billing notification in the dashboard tells you. The account's $5 Workers Paid plan covers the rest at this size.

## Deploying and rolling back

The `v2` migration adds a Durable Object class. Cloudflare refuses to roll back to a version from before such a change, even with accounts switched off: to undo something, deploy a new version with the change taken out.

## Before more builds on this

- **Never serve an uploaded file as a page of this address.** Requests that change an account are trusted when they come from our own pages, so an uploaded HTML or SVG file shown here could act for whoever opens it.
- `Accounts.remove` has to delete everything that belongs to the account, also in other storage.
- Link things to the account's `id`, never to the nickname: a deleted account's nickname is free again at once. Someone else can take it, but gets none of its cities.
- `CREATE TABLE IF NOT EXISTS` doesn't change a table that exists: a new column also needs an `ALTER TABLE`, as for the gallery in `CityStore`.
- If the one object gets busy, let the signed session cookie carry the account id, or split sessions over several objects by their hash.

## Trying it locally

`npm run check:account` needs no server. With a stand-in for Google (the check plays Google on port 8795):

```bash
npx wrangler dev -c wrangler.relay.jsonc --port 8797 --local-upstream localhost:8797 --upstream-protocol http --var GOOGLE_CLIENT_ID:test-client.apps.googleusercontent.com --var GOOGLE_KEYS:http://127.0.0.1:8795/
```

```bash
ACCOUNT_URL=http://localhost:8797 npm run check:account
```

`--local-upstream` matters: without it `wrangler dev` presents itself as skylinemap.app, and Google's answer goes to the real site. To try sharing too, put the `r2_buckets` line in first: `wrangler dev` keeps the files on this computer. For the real Google, use port 8787 (the address registered for the project's "local testing" client), that client's id, and a build with `VITE_ACCOUNTS=1`.
