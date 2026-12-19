# Mobile release

`mobile.yml` builds signed iOS and Android binaries and uploads them to TestFlight and Google Play testing tracks. It never submits a build for public review. `mobile-validation.yml` builds both apps unsigned on every PR that changes a mobile input, the list in `scripts/mobileDelivery.ts`.

`mobile/toolchain.json` is the version policy: the iOS and Android runner images, Expo SDK and Fastlane. A test fails when a workflow, the Gemfile or `mobile/package.json` pins another version. EAS CLI and its local build plugin are exact `mobile/package.json` devDependencies, so delivery installs nothing outside `pnpm-lock.yaml`.

## One-time store setup

Until these exist, `mobile.yml` delivers nothing: its first job names each missing item in the run summary and every platform without its setup skips.

1. Create the iOS app `quest.stl` in App Store Connect and the Android app `quest.stl` in Google Play Console with Play App Signing.
2. From `mobile/`, run `pnpm exec eas init` and commit the `extra.eas.projectId` it writes to `mobile/app.json`, the one source of the app's identity.
3. From `mobile/`, create the managed signing credentials with `pnpm exec eas credentials`: an iOS distribution certificate and App Store profile, and an Android upload keystore. Delivery builds with `--freeze-credentials`, so it only reuses them.
4. Create an App Store Connect team API key with App Manager access, and a Google Cloud service account invited to Play Console with release access to the testing tracks.
5. Add the GitHub Actions secrets: `EXPO_TOKEN` (an Expo robot token for the project), `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_BASE64` (the `.p8` file, base64-encoded) and `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`. Never commit a credential.
6. Google Play accepts API uploads only after an app's first bundle. Upload the first one by hand in Play Console.

## Delivery

Dispatch `mobile.yml` from Actions. From a branch it builds canaries; from `main` it builds canary and stable binaries. iOS builds go to TestFlight, Android canaries to Play's internal track and Android stable builds to closed testing, from which Play Console promotes them.

The store version is `mobile/package.json`'s, which Expo reads when `mobile/app.json` names none. Before an iOS build, delivery asks App Store Connect for the app's versions and stops when this one is at or below a version Apple has approved, since Apple refuses those uploads ("previously approved version", "train version is closed"). Raise it with a `@stl.quest/mobile` changeset.
