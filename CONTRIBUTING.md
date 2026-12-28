# Contributing to Skyline Map

Thanks for helping. This guide covers how to report problems, propose changes and get a pull request merged.

## Before you start

- **Bugs:** open an issue with the bug report form. If a specific city triggers it, say so; attach the `.cslmap` export only if you're happy for it to be public.
- **Features and larger changes:** open an issue first so we can agree on the approach before you write code. Small fixes (typos, obvious bugs) can go straight to a pull request.
- **Security problems:** don't open a public issue. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 20.19+ or 22.12+.

```bash
git clone https://github.com/<you>/skyline-map.git
cd skyline-map
npm ci
npm run dev
```

Click **Try a sample city** on the start screen to load a test city. To use your own exports, drop a `.cslmap` file on the page or set `CSLMAP_DIR` to your CSLMapView folder.

## Make a change

1. Fork the repository and create a branch from `main` (for example `fix-ferry-labels`).
2. Keep each pull request to one change. Unrelated fixes go in separate pull requests.
3. Follow the existing style: TypeScript, no new runtime dependencies unless discussed first, and short comments that explain why rather than what.
4. **New text in the app:** every new UI string goes through `t()` and needs an entry in each `src/i18n-*.ts`; `npm run check:i18n` lists what's missing. For languages you don't speak, add your best attempt and say so in the pull request.
5. **Data you didn't make:** never commit game saves (`.crp`, `.cok`), other people's exports or anything personal. Only the sample city in `public/samples/` is shipped.
6. If your change affects behaviour described in `docs/`, update the doc in the same pull request.

## Translations

- **Improve a language:** the texts are in `src/i18n-ko.ts` (Korean), `src/i18n-ru.ts` (Russian) and `src/i18n-zh.ts` (Simplified Chinese), each as `"English": "translation"`. Change only the right side, and keep the parts in `{braces}` as they are. Small corrections can be made with GitHub's own editor.
- **Add a language:** open an issue first, so that two people don't start on the same one. There are about 1,470 texts. Then:
  1. Add it to `Lang` and `LANGS` in `src/lang.ts`.
  2. Copy one of the `src/i18n-*.ts` files, translate it, and add it to `DICTS` in `src/i18n.ts`.
  3. Translate the cookie question in `src/consent.ts` and the mail in `worker/mail.ts`.
  4. Run `npm run build` and `npm run check:i18n`; they name whatever is still missing.

## Cities: Skylines II

Opening `.cok` saves is experimental, and the game changes its saves a little with each version. You can help in two ways.

**With a save, no code needed.** Open your city on [skylinemap.app](https://skylinemap.app). If it doesn't open, press **Tell us** in the message; if it opens but looks wrong, use the [form](https://github.com/hjun1052/skyline-map/issues/new?template=cs2_save.yml). Saves from versions newer than February 2026 help most: none has been tested.

**With code.** The reader is `src/cs2save.ts`; [docs/research/cs2-save.md](docs/research/cs2-save.md) explains the format, what is read and how sure each part is.

- Check the reader on your own save: `npm run check:cs2 -- path/to/city.cok`. It tests whether things in the city agree with each other, such as roads with the ground and bus lines with one-way streets.
- When a new version changes something, keep the older layouts working, and add the new one to the made-up save in `tools/cs2-check.ts`.
- Still missing: population, traffic, land value and other city data; cargo lines.
- Use your own findings. Don't copy code from the game, or from projects whose licence doesn't allow it.

## Run the checks

Run these before you open a pull request. CI runs the same ones and must pass before anything can merge.

```bash
npm run build        # type check + production build
npm run check        # self-checks
npm run check:i18n   # translations complete
npm run check:data   # data checks on the sample city (about a minute)
```

If you changed routing, transit, tolls, districts, closures or the transit map, also run the matching `npm run check:<name>` on a few of your own exports if you have them. If you changed save-file reading (`src/sim/`), run `npm run check:sim` locally if you have saves; CI can't, so say in the pull request whether you did.

For UI changes, check the result in the browser in English and one other language, on a desktop window and a phone-sized one, and add before/after screenshots to the pull request.

## Open the pull request

- Fill in the pull request template: what changed, why, and how you tested it.
- Link the issue it fixes (`Fixes #123`).
- Keep the title short and descriptive; it becomes the commit message when merged.

## How review works

- Every pull request needs CI to pass and an approval from a maintainer (listed in [`.github/CODEOWNERS`](.github/CODEOWNERS)).
- New pushes after an approval need a fresh approval, and all review conversations must be resolved before merging.
- Pull requests are squash-merged into `main`, so the history stays one commit per change.
- For pull requests from forks, a maintainer has to approve before CI runs. That's a GitHub safety setting, not a judgement on your code.
- A merge to `main` doesn't go live straight away: the deploy to skylinemap.app waits for a maintainer to approve it.

## Code of conduct

Be respectful and constructive. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the project's [AGPL-3.0 license](LICENSE).
