# Accounts

Sign in with Google, a nickname, sign out, delete. This is the base for sharing a city; there is nothing to do with an account yet, so **accounts are switched off in production**: the menu entry is hidden and the server refuses every `/account/` request.

## How signing in works

1. The menu opens a window at `/account/login`. The worker sets a ten-minute cookie with a random secret and redirects to Google with two hashes of it, `state` and `nonce`. The only scope is `openid`, so Google tells us no name, email address or picture.
2. Google posts a signed statement (an ID token) to `/account/return`. The worker checks `state` against the cookie, Google's signature (RS256, keys from `https://www.googleapis.com/oauth2/v3/certs`), the issuer, our client id, the times and `nonce`.
3. The worker starts a session: a random cookie (`__Host-session`, HttpOnly, 90 days) of which only the hash is stored. The window tells the map's page and closes, so an open city stays open.

There is no client secret, so there is nothing to leak or rotate. The client id is public.

`GET /account/me` is asked once, when the menu is first opened; without a session cookie it is answered without a database request. Requests that change something must come from our own pages (`Origin`). Requests are limited to 60 a minute per address.

## What is kept

One SQLite-backed Durable Object (`Accounts`): Google's id for the person, the nickname, when the account was made, and session hashes with their expiry. Deleting an account removes its rows right away; Cloudflare can restore the database to a point in the past 30 days. Nicknames are unique (letter case, spaces and punctuation don't count).

Room to grow: with 200,000 accounts and 400,000 sessions every query uses an index and takes under 0.1 ms, and an account takes about 0.7 KB, so the object's 10 GB hold some 15 million. The first limit is the object's 1,000 requests a second (Cloudflare's soft limit); visitors without a session never reach it.

| File | What it does |
|---|---|
| `worker/account-core.ts` | checks, nicknames, the store; no Cloudflare parts |
| `worker/account.ts` | the `/account/` requests and the Durable Object |
| `src/account.ts` | the dialog, loaded when the menu is first opened |
| `tools/account-check.ts` | `npm run check:account` |

## Opening accounts to everyone

All of these together (`check:account` fails when only some are done):

- `wrangler.relay.jsonc`: put the `vars` line with `GOOGLE_CLIENT_ID` in
- `.github/workflows/deploy.yml`: `VITE_ACCOUNTS: '1'` next to `VITE_SEND_TO_PHONE`; `package.json`: `VITE_ACCOUNTS=1` in `deploy`
- `tools/blog/gen.py`: `ACCOUNTS_OPEN = True`, then `python3 tools/blog/gen.py`

And in the Google Cloud project (`skyline-map-518802`, Google Auth Platform, Audience): **Publish app**. Until then it is in testing.

## Deploying and rolling back

The `v2` migration adds a Durable Object class. Cloudflare refuses to roll back to a version from before such a change, even with accounts switched off: to undo something, deploy a new version with the change taken out.

## Before cities, likes or a gallery build on this

- **Never serve an uploaded file as a page of this address.** Requests that change an account are trusted when they come from our own pages, so an uploaded HTML or SVG file shown here could act for whoever opens it. Serve uploads with a fixed harmless `Content-Type`, `nosniff` and `Content-Disposition: attachment`, or from another host.
- `AccountStore.remove` has to delete everything that belongs to the account, also in other storage.
- Link things to the account's `id`, never to the nickname: a deleted account's nickname is free again at once. Once nicknames are public, keep released ones back for a while.
- Banning needs a record that outlives the account, or deleting it and signing in again undoes the ban. The privacy page has to say so.
- `CREATE TABLE IF NOT EXISTS` doesn't change a table that exists: the first new column needs an `ALTER TABLE`.
- If the one object gets busy, let the signed session cookie carry the account id, or split sessions over several objects by their hash.

## Trying it locally

`npm run check:account` needs no server. With a stand-in for Google (the check plays Google on port 8795):

```bash
npx wrangler dev -c wrangler.relay.jsonc --port 8797 --local-upstream localhost:8797 --upstream-protocol http --var GOOGLE_CLIENT_ID:test-client.apps.googleusercontent.com --var GOOGLE_KEYS:http://127.0.0.1:8795/
```

```bash
ACCOUNT_URL=http://localhost:8797 npm run check:account
```

`--local-upstream` matters: without it `wrangler dev` presents itself as skylinemap.app, and Google's answer goes to the real site. For the real Google, use port 8787 (the address registered for the project's "local testing" client), that client's id, and a build with `VITE_ACCOUNTS=1`.
