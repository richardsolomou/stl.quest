# STL Quest — Agent Guide

Read [CONTRIBUTING.md](CONTRIBUTING.md) first: it defines the layout (`src/core` isomorphic domain → `src/adapters`/`src/db` → `src/server`/`src/client`/`src/routes`), database rules, and release-note policy. This file adds the operational detail that isn't obvious from reading it.

## Commands

- `just check` — the full local gate: every step of `check:ci` in `package.json`, then unit tests. The build runs **before** typecheck because it generates `src/routeTree.gen.ts`; on a fresh clone, typecheck fails until you build.
- Dev server: `just dev` starts Vite and the realtime service together, then stops realtime when Vite exits. Use `just realtime` only to debug that service separately.
- Unit tests: `just test`. Vitest runs with `fileParallelism: false` because of the `globalThis.__stlquest` app singleton and shared SQLite state — don't assume isolation across test files.
- E2E: `just e2e` builds and tests the production server; `just e2e-run` reruns the current build, and `just e2e-trace` records a local trace (see the `extending-e2e` skill). Install Chromium once with `just e2e-install`; set `PLAYWRIGHT_DEV_SERVER=1` only when debugging against Vite.
- When optimizing E2E runtime, measure the default local command separately from CI and improve both paths.
- Lint/format is oxlint + oxfmt (`just lint`, `just format`), not ESLint/Prettier. Warnings are denied in CI.
- Toolchain: Node 24.x only (`engines` pins `>=24 <25`), pnpm through Corepack at the `packageManager` version, and just 1.59.0.

## Load-bearing rules

- **Server functions** (`src/server/fns.ts`): wrap reads in `rpc()` and mutations in `mutationRpc()` (or the narrower `workspaceMutation()`) — thrown `Response` objects otherwise reach the client as a _successful_ result, and mutations need the origin check before any state access. `mutationRpc` enforces the strict origin check; the `csrf` request middleware in `src/server/middleware.ts` adds TanStack's check to every server function. See the `adding-server-functions` skill.
- **Authorization lives in server functions**, not routes. Route `beforeLoad`/`useEffect` redirects are UX only.
- **Printers, equipment, and consumables are tables, never settings**: each is keyed by `(workspace_id, id)`, ordered by `position` (the first material of a kind is a quote's default), and archived before they can be deleted. Change them one item at a time through `STLQuestService` (`createInventoryItem`, `updateInventoryItem`, `setInventoryItemArchived`), which runs under `Repository.changeInventory`'s workspace lock; never write a whole list. `deleteInventoryItem` removes an archived item under the same lock and unlinks every reference first (composite FKs from `requests`, `plates`, and `usage_events`, plus equipment supplies), so a new table or JSON field that names an inventory item must extend `Repository.deleteInventoryItem` and `InventoryReferences` in `src/core/inventoryDeletion.ts`.
- **Workspace isolation is absolute**: every tenant table carries `workspace_id` with a composite FK to its parent; every `DrizzleRepository` (`src/db/repository.ts`) method filters via the scoped repository (`scoped(workspaceId)`). New tenant tables and queries must follow suit — there is no bypass path.
- **Client queries**: `queryOptions` factories live in `src/client/queries.ts`, never inline. Workspace-scoped query keys must include `workspaceSlug` or data leaks across workspace switches. Invalidation is blanket via the workspace realtime channel — no bespoke invalidation needed.
- **`AppEvent`** (`src/core/types.ts`) is a closed union treated as a public API: additions are fine, renames/removals are breaking. Server-side state changes publish one, and mutations go through `STLQuestService`, not the repository.
- **Settings, not env vars**: product configuration goes in the `settings` (workspace) or `deployment_settings` (global) tables. Env vars are reserved for filesystem paths, operational controls, recovery, and managed-deployment overrides. See the `adding-a-setting` skill.
- **Telemetry stays useful and anonymous**: when adding or changing a meaningful workflow, consider whether a success event would answer a concrete product-health question. Capture only the minimum useful properties after success, prefer server-side capture in `STLQuestService`, and update `docs/telemetry.md` plus tests. Random internal IDs, roles, categorical state, counts, and automatic in-app navigation URLs are allowed; never send names, emails, user-provided content, filenames, user-provided URLs, storage endpoints, credentials, or secrets. Do not add events merely for coverage.
- **CSP sources live in `src/server/contentSecurityPolicy.ts`**, which `src/server/middleware.ts` turns into the header on every response Start renders. Any new external image/script/connect source (OAuth avatar CDNs, telemetry hosts) requires editing it — easy to miss.
- **`AssetStore` has a behavioral contract**: `src/adapters/storeContract.test.ts` runs the same suite against the local and S3 stores (S3 gated on `MINIO_TEST_*` env vars) — semantic changes must extend it so both stay equivalent. Crash recovery replays the operation journal (`STLQuestService.resumeOperation`); a new operation kind must extend that state machine and its recovery tests.
- **Asset migrations are permanent**: stored-model or provider-folder changes use a new numbered file in `src/server/assetMigrations/` and append it to the registry. Never edit, reorder, rename, or remove a released asset migration; skipped releases must run every missing migration in order.
- **Data migrations are permanent too**: one-way changes to stored rows or settings JSON use a new numbered file in `src/db/dataMigrations/`, appended to the registry with `after` naming the schema migration it runs straight after (name both dialects' migrations alike with `--name`). Each runs once per deployment, in its own transaction, before anything reads the data, so it declares the tables it touches itself rather than importing the live schema or repository. Never edit, reorder, rename, or remove a released data migration; skipped releases run every missing one in order.
- **The asset worker is bundled separately**: `pnpm build` runs `src/server/assets/worker.ts` through its own esbuild pass (not the Vite/Nitro bundle) to `assets-worker.mjs`. New imports there must survive standalone bundling; tests run the queue inline (`process.env.VITEST`), so worker-only breakage won't show in unit tests.
- **Test-mode branches live in production code** on purpose: `NODE_ENV === 'test'` auto-creates a test workspace in the repository, `VITEST` disables worker threads. Don't remove them as dead code, and keep them in mind when touching those paths.
- **`src/core` stays isomorphic** — no IO, no framework imports. The shared Oxlint domain preset enforces import boundaries; framework configuration lives outside core.
- **`requests.model_revision` is raised only by a DB trigger** (`requests_model_revision`, see `docs/development/database-changes.md`); a `requests` rebuild must recreate it. Never write the column or `file_name` outside an attach or model copy.
- Validate URLs by parsed hostname (`new URL(...).hostname` with boundary checks), never substring `includes()` — CodeQL runs on every PR and flags this.

## Design and refactoring

- Put each business rule in its lowest isomorphic layer. Limits, normalization, validation, asset-key construction, and state transitions belong in `src/core`; React, schemas, services, repositories, and adapters consume them rather than restating them.
- Keep route files and page/pane components as coordinators. Extract a section when it owns a cohesive workflow or state boundary and can expose a small domain-shaped interface. Do not split a file merely because it is long or replace local code with a large prop contract.
- Extract pure derivation before extracting rendered components. Models, payload builders, reconciliation, indexing, and validation are cheaper to test and reuse than framework-aware abstractions.
- Share lifecycle mechanics across sibling adapters only when the semantics match. Keep provider-specific authentication, retryability, error wording, and recovery behavior explicit; use a base default with overrides when differences are intentional.
- Prefer one narrow helper at the existing architectural boundary over parallel helpers in client, server, and worker code. If code is shared across runtimes, place it in `src/core` and verify every bundle that imports it, including the standalone asset worker.
- Preserve security and tenancy in the abstraction. Shared repository helpers must remain transaction-aware and workspace-scoped; shared server wrappers must retain authorization and mutation-origin checks.
- Reject cosmetic abstractions. A refactor should remove duplicated policy, reduce the files needed for a common change, isolate a cohesive responsibility, or make behavior directly testable. Moving lines or inventing a generic component without one of those outcomes is not an improvement.
- When adding a new provider, request field, settings workflow, or account action, search the existing registries, domain policies, form models, query utilities, and adapter bases first. Extend the established source of truth instead of adding another conditional or literal.
- Refactors are incremental: keep behavior unchanged, add focused regression coverage at the extracted boundary, and visually inspect affected rendered states. Avoid repo-wide cleanup batches that mix unrelated behavior changes.
- Inspect open searchable pickers with long labels at desktop and narrow widths.
- Settings forms autosave through `useAutosave`/`useAutosavedDraft` (`src/client/useAutosave.tsx`), which report to the page header status; keep an explicit Save only for the confirmation exceptions in DESIGN.md (Autosave), and disable it when state matches storage.
- Put a list page's primary add action in the page header and a long section's named add in its heading, never only at the bottom of a list (DESIGN.md, Settings Spec Sheet).

## Co-change patterns

- Schema change → `changing-the-database` skill (generate migrations, never edit applied ones).
- Anything an operator configures (env vars, volumes, ports, upload formats) → `shipping-deploy-config` skill (README, `.env.example`, docker-compose, TrueNAS, Unraid all move together).
- TrueNAS and Unraid are self-hosted packages. Never expose hosted-service-only configuration in either installer.
- Features add e2e coverage, in an isolated spec unless they need state the journey built (`extending-e2e` skill), and add colocated `*.test.ts`; bug fixes carry a regression test in the same PR.

## Changesets and releases

- Run `pnpm changeset` for any change to released application behavior: one imperative, user-visible sentence (it becomes the CHANGELOG verbatim, often with a "so that" clause), `minor` for new capability, `patch` for fixes. Skip for docs/tests/refactors/tooling only.
- Merging a changeset to `main` releases immediately: version bump, tag, GitHub Release, and container publish (`latest`, `vX.Y.Z`, `sha-…`). There is no release PR, so don't merge a changeset you're not ready to ship.
- `deploy/truenas/stlquest/app.yaml`'s version is synced by `scripts/syncReleaseVersion.ts` during release — never bump it by hand.

## Pull requests

- Titles are conventional commits with product-surface scopes (not directories): `planner`, `board`, `queue`, `auth`, `storage`, `admin`, `viewer`, `upload`, `workspaces`, `router`, `csp`, `ci`, `deps`.
- The body follows `.github/pull_request_template.md`: Risk is graded (`Low.`/`Medium.`/`High.`) with an explicit rollback path; Verification lists only commands actually run, with result counts (e.g. `just check` (297 passed, 4 skipped)); inapplicable checklist items are ticked with `(N/A, reason)`.
- `main` has no required checks. Merge on green "Build and push image" and CodeQL runs. Previews are opt-in: adding the `preview` label builds and deploys one (the workflow takes the label off again, so re-adding it deploys the newest commit), and a fork's preview also waits for approval in the `pr-preview` environment. Never wait on preview runs before merging.
- Never commit PR screenshots into the repo (a `docs/pr/` folder had to be cleaned up once); attach them to the PR instead.

## Landing page

- The hosted service's public pages are app routes: `/` for signed-out visitors, `/home`, `/terms`, `/privacy`, `/delete-account` (the deletion page app stores link to), plus `/sitemap.xml`, `/robots.txt`, and `/llms.txt`. They exist only when `STLQUEST_HOSTED=true`; a self-hosted install keeps its sign-in and setup screen at `/`, redirects `/home`, and returns 404 for the rest. `src/client/landing/site.ts` decides (`showsLanding`) and lists the pages.
- Every other page carries `noindex` through the root `robots` meta tag, and `/api/**` responses through `X-Robots-Tag`; landing routes override the meta tag through `landingHead`.
- Product facts on the landing page and in `llms.txt` come from `src/core` (workflow, plans, storage providers, model formats). When a feature changes something the page only states in prose, update `src/client/landing/` in the same PR. Read `docs/landing/PRODUCT.md` and `docs/landing/DESIGN.md` before changing it.

## Product boundary

Self-hosted request intake and queue management only. Payments, shipping, slicing, printer control, marketplaces, and general-purpose automation stay out of the core application.

## Recipes

This application is built from RAS recipes. `ras-recipes.json` records each recipe it took, the version and commit it came from, where the recipe's files live here, and every intentional difference from the recipe. Add, update, or check recipes with the `ras-recipes` skill in [ras-stack](https://github.com/richardsolomou/ras-stack/tree/main/skills/ras-recipes), and record each new intentional difference in that recipe's `notes`.
