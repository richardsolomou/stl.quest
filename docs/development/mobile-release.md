# Mobile release

`mobile.yml` builds signed iOS and Android binaries and uploads them to TestFlight and Google Play testing tracks. It never submits a build for public review. `mobile-validation.yml` builds both apps unsigned on every PR that changes a mobile input, the list in `scripts/mobileDelivery.ts`.

`mobile/toolchain.json` is the version policy: the iOS and Android runner images, Expo SDK, EAS CLI and Fastlane. A test fails when a workflow, the Gemfile, `mobile/package.json` or this guide pins another version.

## One-time store setup

Until these exist, `mobile.yml` delivers nothing: its first job names each missing item in the run summary and every platform without its setup skips.

1. Create the iOS app `quest.stl` in App Store Connect and the Android app `quest.stl` in Google Play Console with Play App Signing.
2. From `mobile/`, run `pnpm dlx eas-cli@23.2.0 init` and commit the `extra.eas.projectId` it writes to `mobile/app.json`, the one source of the app's identity.
3. From `mobile/`, create the managed signing credentials with `pnpm dlx eas-cli@23.2.0 credentials`: an iOS distribution certificate and App Store profile, and an Android upload keystore. Delivery builds with `--freeze-credentials`, so it only reuses them.
4. Create an App Store Connect team API key with App Manager access, and a Google Cloud service account invited to Play Console with release access to the testing tracks.
5. In EAS, keep the `preview` (canary) and `production` (stable) environments: their `EXPO_PUBLIC_*` variables ship in each OTA update.
6. Add the GitHub Actions secrets: `EXPO_TOKEN` (an Expo robot token for the project), `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_BASE64` (the `.p8` file, base64-encoded) and `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`. Never commit a credential.
7. Google Play accepts API uploads only after an app's first bundle. Upload the first one by hand in Play Console.

## Delivery

Dispatch `mobile.yml` from Actions. From a branch it builds canaries; from `main` it builds canary and stable binaries. iOS builds go to TestFlight, Android canaries to Play's internal track and Android stable builds to closed testing, from which Play Console promotes them.

Each release whose mobile inputs differ from what a channel that is set up last received dispatches a `main` delivery of the release commit (the `mobile-delivery` job in `docker.yml`). Dispatch by hand for anything else, such as a changed `EXPO_PUBLIC_*` variable in an EAS environment.

A `main` delivery builds only what changed since the channel's last one. Each platform and channel keeps two receipts, GitHub deployments in the `mobile-<platform>-<channel>-binary` and `mobile-<platform>-<channel>-update` environments, holding the revision, native runtime, store version and input fingerprint they delivered.

- **Binary:** built when the native runtime or the store version differs from the binary receipt, or when `force_build` is set. The runtime is Expo's native fingerprint (`runtimeVersion: { policy: 'fingerprint' }`), which also covers `eas.json` and the bridge contract in `src/contracts/nativeBridge.ts`, so an OTA update can never advertise a capability its installed binary lacks.
- **OTA update:** published to the channel through EAS Update when the shipped mobile inputs (not the delivery tooling) or the `EXPO_PUBLIC_*` variables of the channel's EAS environment changed within the same runtime. It is recorded in the step straight after EAS accepts it, so a retry after a later failure never publishes it twice. A stable update reaches installed stable apps on their next launch, like a web release; only binaries wait for a store promotion.
- **Archive check:** before upload, delivery reads the built IPA or AAB and stops when its application ID, store version, update runtime, update channel or Android target SDK differs from the plan. PR validation runs the same check on its unsigned builds.
- **Stale runs:** a run for a revision older than a receipt delivers nothing, so a queued run cannot roll a channel back, and a revision whose history lacks a delivered revision fails. The `revision` input delivers an earlier `main` commit; a `main` delivery refuses a commit outside `main` history.

Branch canaries always build, publish no update and leave no receipt, so after one the canary tracks hold the branch binary until a `main` delivery with `force_build` set replaces it. PR validation builds a platform only when its native runtime differs from the base branch's or the delivery tooling changed.

The store version is `mobile/package.json`'s, which Expo reads when `mobile/app.json` names none. Before an iOS build, delivery asks App Store Connect for the app's versions and stops when this one is at or below a version Apple has approved, since Apple refuses those uploads ("previously approved version", "train version is closed"). Raise it with a `@stl.quest/mobile` changeset.

## Recovery

- **A failed delivery:** run `mobile.yml` again from `main` with the same `revision` and `force_build` off. The receipts carry what already landed, so a run that uploaded its binary and then failed only publishes the update, and a recorded update is never published twice. The failed job's `<platform>-<channel>-diagnostics` artifact holds the EAS, Xcode and Gradle logs for 7 days.
- **A release that dispatched nothing:** the `mobile-delivery` job's log names each platform that is not set up and what it lacks, or says every channel that is set up already has the release's mobile inputs. Once a platform is set up, dispatch `mobile.yml` from `main`.
- **"does not contain delivered revision":** the revision's history lacks a commit a channel already received, such as a commit from a rewritten branch. Deliver a `main` commit that contains it.
- **A queued run that did nothing:** a newer delivery already reached the channel, so the older run skipped instead of rolling it back. Nothing to do.
- **"iOS X cannot ship":** App Store Connect already approved that version or a later one. Add a `@stl.quest/mobile` changeset that raises the version, merge it, and let its release deliver.
- **"Built <platform> <field> is …; the delivery plan expects …":** the built IPA or AAB names another application ID, version, runtime, channel or target SDK than the plan. Fix the config the message names; nothing was uploaded.
- **A bad OTA update:** from `mobile/`, run `pnpm dlx eas-cli@23.2.0 update:republish --group <last good group> --destination-channel <channel>` to serve the last good update again, or `pnpm dlx eas-cli@23.2.0 update:roll-back-to-embedded --channel <channel> --runtime-version <runtime>` to send installs back to their binary's own bundle. Then fix forward on `main`: the next delivery publishes over it.
- **A bad binary:** stop its rollout in Play Console, or expire the build in TestFlight, then deliver a fixed version. Store versions only move forward, so a rollback is always a new build.
- **Starting over on a channel:** dispatch the newest `main` commit with `force_build` set, which builds and records a new binary and update whatever the receipts hold. An older revision still delivers nothing, and deliveries wait in line, so none replaces another.
