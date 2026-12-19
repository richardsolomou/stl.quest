# Contributing to STL Quest

Thanks for helping with STL Quest. We aim to keep the codebase small and easy to understand. Before starting a substantial change, check for an existing issue. Open an issue first if the scope or product direction needs discussion. Coding-agent instructions live in [AGENTS.md](AGENTS.md).

## Development setup

Install Node 24.x and just 1.59.0, then run the following, which enables Corepack so pnpm matches the `packageManager` field in `package.json`:

```sh
just install
```

`just install` also points `core.hooksPath` at `.githooks`, so `git commit` runs `pnpm format:check` locally before every commit.

Start the application and its realtime service with `just dev`.

Open `http://localhost:3000`. The first account created becomes the super admin.

Shared tool configuration and dependency maintenance are documented in the [RAS documentation](https://github.com/richardsolomou/ras-stack/blob/main/docs/README.md).

## Checks

Run the complete local check suite with:

```sh
just check
just e2e
```

`just check` runs every step of `check:ci` in `package.json`, then the unit tests. The build comes before type checking because it generates `src/routeTree.gen.ts`.

`just e2e` builds the production server and runs the end-to-end tests. Install Chromium once with `just e2e-install`. For faster reruns against an existing build, use `just e2e-run`. Set `PLAYWRIGHT_DEV_SERVER=1` only when debugging against Vite.

Run `just e2e-screenshots` when you need the manual inspection screenshots under `test-results/`, or `just e2e-trace` when debugging with a Playwright trace; regular local runs skip both.

A maintainer can give a pull request a disposable, seeded preview on the team's Dokploy server by adding the `preview` label. See [Pull request previews](docs/development/pr-previews.md) for lifecycle, access, and server setup.

The storage contract tests run against a real S3 endpoint when `MINIO_TEST_URL`, `MINIO_TEST_ACCESS_KEY`, and `MINIO_TEST_SECRET_KEY` are set; they skip otherwise. CI runs this contract weekly and on manual workflow dispatch against the pinned MinIO image.

Test the online backup command with disposable data by running `DATA_DIR=/tmp/stlquest-test just backup --output /tmp/stlquest-backup.sqlite`. `just check` checks the command-line help.

See the [catalogs guide](catalogs/README.md) before changing printer, resin, electricity, or equipment data.

React Compiler lint rules are disabled because the application does not enable React Compiler. The regular hooks rules remain enabled.

## Release notes

Run `pnpm changeset` in pull requests that change the released application. Choose the appropriate patch, minor, or major bump and write a concise user-visible summary. Changes that only affect documentation, tests, refactoring, or release tooling do not need a changeset unless they affect application behavior.

When changesets reach `main`, CI updates `package.json`, `deploy/truenas/stlquest/app.yaml`, and `CHANGELOG.md`; creates the matching Git tag and GitHub Release; and publishes the multi-architecture container as `latest`, the release tag, and an immutable `sha-…` tag. The published image is the exact digest that the image-based E2E suites and container scan tested. STL Quest is not published to npm or another package registry.

## Development guides

- [Running STL Quest locally](docs/development/running-locally.md)
- [End-to-end testing](docs/development/e2e-testing.md)
- [Database changes](docs/development/database-changes.md)
- [Server functions](docs/development/server-functions.md)
- [Adding a setting](docs/development/settings.md)
- [Changing deployment configuration](docs/development/deployment-configuration.md)
- [Pull request previews](docs/development/pr-previews.md)
- [Mobile app](docs/development/mobile.md)
- [Mobile release](docs/development/mobile-release.md)

## Layout

- `src/core` — isomorphic domain code: types, the request service, workflow, asset keys, access roles, and pure mesh code (`mesh/`: STL codec, software rasterizer) shared by server and browser. No IO, no framework imports.
- `src/adapters` — implementations of external core boundaries: local/S3 asset stores, authentication configuration, outbound email, upload staging, event bus, and telemetry.
- `src/db` — Drizzle repository, SQLite and PostgreSQL schemas, database connection, backups, and migration lifecycle. Generated migrations live under `drizzle/` and `drizzle-postgres/`.
- `src/server` — application setup (`app.ts`), Better Auth configuration, server functions, HTTP guards, and model processing (`assets/`: optimized previews, compressed meshes, PNG encoding, the generation queue, and the worker thread that `pnpm build` bundles next to the server).
- `src/client` — React components, hooks, and client utilities.
- `src/routes` — TanStack Start file routes; keep them thin.
- `mobile` — the Expo shell of the iOS and Android apps; see [Mobile app](docs/development/mobile.md).
- `src/client/landing` — the hosted service's public landing and legal pages, routed only when `STLQUEST_HOSTED=true`. They reuse the application's components and `src/core` facts; see [docs/landing/PRODUCT.md](docs/landing/PRODUCT.md).

## Conventions

- Keep STL Quest focused on self-hosted request intake and queue management. Payments, shipping, slicing, printer control, and general-purpose automation belong outside the core application.
- Database changes use generated Drizzle migrations; never edit a migration that may already have been applied.
- Product configuration belongs in **Settings** and the `settings` table. Environment variables are reserved for filesystem paths, operational controls, recovery, and read-only managed-deployment overrides.
- Server-side state changes publish a typed `AppEvent` (see `src/core/types.ts`); additions are fine, renames are breaking.
- New functionality comes with tests. Test behavior through the public surface (service methods, HTTP routes), not implementation details.

## Translations

Interface text lives in `src/core/i18n/`. English in `en/` is the source, and each other language mirrors it file by file with every catalog typed `typeof` its English counterpart, so a missing or extra message fails the type check. Components read messages with `useI18n()`, and server responses and emails use `serverMessages()` or the recipient's stored language. To add a language, copy `fr/` to a folder named after its language code, translate every message, add the code and its own name to `LOCALES` and `LOCALE_NAMES` in `src/core/i18n/locales.ts`, and register the folder in `src/core/i18n/index.ts`.

## Shared infrastructure

Realtime delivery uses three retries, eight concurrent channels, and at most 1,024 pending channels. Publications coalesce by workspace; terminal failures are logged and later mutations can publish again. Delivery is best-effort, not a durable outbox. Application shutdown drains pending publications after stopping workspace workers.

The release job calls the shared Changesets workflow. Before it runs, `release-plan` applies the same `version-packages` step to build the candidate image from the release commit's tree; `publish-image` checks that the release tree matches, records the tested image and tree as the release's `candidate-image.txt` asset, and retags the tested digest. `version-packages` still synchronizes TrueNAS metadata. Every `main` or manual run without pending changesets runs `publish-image` with `verified-<commit>` as its only tag, so the publish path is exercised without a release.

If `publish-image` fails after the GitHub Release exists, rerun the failed job; every step is idempotent. If the run can no longer be rerun, start the `Build and push image` workflow on `main` with `republish_tag` set to the release tag. It reads the release's `candidate-image.txt`, repeats the tree check, and retags and deploys that digest without rebuilding; tick `republish_dry_run` to tag it only as `verified-<commit>` first. A rerun or republish moves `latest` and deploys only when the tag is the latest GitHub Release.
