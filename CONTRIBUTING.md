# Contributing

Recstead is a browser microphone recorder. Contributions should preserve cancellation, final-data delivery and ownership of acquired resources. Every release check is automated; a change is ready when the checks below pass.

## Work locally

Use Node.js 22.22.2 or newer in the 22.x line, 24.15 or newer in the 24.x line, or 26 and newer, and the committed lockfile:

```sh
npm ci
npm run check
npm run demo
```

The demo command prints the address to open. Test recording with non-sensitive media. The message example sends media to its local endpoint; the note example saves it in browser storage only after Save.

`check` packs the library. To try that build in another application, install the file from there:

```sh
npm install ../recstead/.artifacts/recstead-1.0.0.tgz
```

For changes to examples, recording lifetimes, uploads or storage, also run:

```sh
npx playwright install chromium firefox webkit
npm run test:browser
npm run check:consumers
```

`test:browser` installs the candidate tarball in a temporary consumer and runs the application workflows in every engine that launches on your machine. An engine that cannot launch is reported as unavailable, not as passing. `npm run test:browser:container` runs the three Linux engines in Playwright's container image and needs Docker. `check:consumers` compiles a type-only project with the oldest and newest supported TypeScript and exercises a Next.js production build. That build includes the README's React example and the site's transcription recipe, as written.

`tests/browser/workflows.txt` lists the title of every browser workflow. Add a new or renamed one there too. A complete run fails if a workflow on the list did not run, or if one ran that is not on it, so none can disappear unnoticed.

Browser reports and generated-audio traces stay under ignored `.artifacts/`. Do not collect traces from personal recordings.

`npm run check:all` combines the repository, browser and consumer checks. `npm run release:prepare` also requires a passing native-recording result for Chromium, Firefox and WebKit, and for Google Chrome, each for the exact tarball in `.artifacts/`.

`npm run lint` includes promise handling checks for the examples and browser tests. `npm run typecheck` checks library, tooling, examples and workflow tests. TypeScript 7 builds the declarations and runs the type checks; it is installed under the name `typescript-7`. The `typescript` package stays at 6 because typescript-eslint needs its JavaScript API, which TypeScript 7 does not have. Remove it when typescript-eslint works with TypeScript 7 alone.

npm blocks dependency install scripts by default. The `allowScripts` field records that the esbuild and fsevents scripts stay off; both packages work without them.

## Make a change

Read the [API contract](docs/api.md) and [architecture](docs/architecture.md) before changing command outcomes. For a bug, add a regression that demonstrates the failure before the fix. Cover the relevant delayed event or cleanup path, including tracks granted after cancellation when acquisition is involved.

The public exports and declarations are recorded in `tests/snapshots/api.txt`. A change to them fails `npm test`. If the change is deliberate, run `RECSTEAD_UPDATE_API=1 npm test`, commit the new snapshot and describe the change in the changelog. Incompatible changes need a new major version after 1.0.0.

Keep the core independent of React. Imports and controller construction must not request microphone access or create browser resources. Preserve the React entry's client directive and treat React as an external peer.

Update the public docs and changelog when behavior changes. `npm run check` compares the docs with the packed tarball:

- A TypeScript block that imports Recstead is compiled on its own, as a reader would copy it. Any other block is a fragment; names it uses from the surrounding application are declared in `tests/fixtures/docs/context.d.ts`.
- A value added to a public list, such as an error code, needs a definition in `docs/api.md`.
- A version written as code, such as in an install command, must be the one in `package.json`. The first changelog section has that version too.

Changes affecting native capture, codecs or cleanup also need the [browser checks](docs/testing.md) in every engine.

## Components

`registry/` holds the components that people install with shadcn, and `registry.json` lists them. shadcn reads both from the `main` branch, so a change there reaches new installations as soon as it is pushed.

The files become part of someone else's project. Keep them short, in shadcn's code style, and free of other dependencies than `recstead` and shadcn's own parts. Two need another package: `transcribe-in-browser` for its speech model, and `transcribe-route-ai-sdk` the AI SDK. The preview gets the first one from a CDN, in the version that `registry.json` names. The adapter for assistant-ui only uses its types. They may use only what the published version of the package has.

```sh
npm run build
npm --prefix site ci
npm --prefix site run components
```

This opens voice input in a page that updates while you edit, and the recorder with `?component=voice-recorder` in the address. The same page is the preview on the site, and the one that `npm run check:site` tests in each engine. `npm run check:registry` installs the components into a new application with the real command, builds the code blocks from their pages, and applies the lint rules of Next.js, which are stricter than ours. Run it before a change to a component is pushed. A component that uses another one lists that file as its own, so that each can be installed alone.

## Documentation site

The [site](https://trigger-xyz.github.io/recstead/) is built from `site/` with VitePress. Its guides include the files in `docs/`, so edit them there. This serves it while you write:

```sh
npm --prefix site ci
npm run site
```

`npm run check:site` builds the site, checks every internal link and tests it in each engine. The problem pages hold tables of what each engine does; the test reads the tables from the page and measures the engine. After a Playwright update, correct a page that no longer matches. `npm run compare` measures the other recorder packages for the comparison page, and `npm run compare:webm` those that repair WebM. Both need npm's registry, so run them by hand when one of the packages has a new version. They take Google Chrome, or the engine that you name: `npm run compare -- firefox`. To test the site in one engine only, add `-- --project=chromium` to its check, or run `npm run test:browser:container -- --site` for the Linux engines.

Every push to `main` publishes the site after these checks pass.

## Release

A maintainer starts the [release workflow](https://github.com/trigger-xyz/recstead/blob/main/.github/workflows/release.yml) from `main` with the version in `package.json` and the commit to publish:

```sh
gh workflow run release.yml --ref main -f commit="$(git rev-parse HEAD)" -f version="$(node -p 'require("./package.json").version')"
```

If `main` is at another commit by then, the workflow stops before it does anything. Otherwise it runs every check, publishes the checked tarball to npm as `next` with provenance, checks the published package, moves `latest`, and creates the tag and the GitHub release with the notes from the changelog. A prerelease moves `latest` only while no stable version exists. There is no npm token: npm trusts the workflow file by its name.

If a run fails, run its failed jobs again, with `gh run rerun <number> --failed`. Each step does only what is missing, and stops if the version, the tag or the file that is already public differs from the checked one, or was built from another commit. The steps are in `scripts/lib/release.mjs`.

After a release, the first change of the next cycle bumps `package.json` and starts that version's changelog section.

## Reviewable reports and patches

Explain the concrete failure, the changed behavior and the verification performed. Include a minimal reproduction where possible. Avoid unrelated dependency updates and generated build output in the same patch.

Use generated or explicitly consented test media. Do not commit credentials, personal recordings, private logs or application data. Report a vulnerability privately, as the [security policy](https://github.com/trigger-xyz/recstead/security/policy) describes, not in a public issue.

## License

By submitting a contribution, you agree that it can be distributed under the repository's [MIT license](LICENSE). Preserve license notices for any material you introduce.
