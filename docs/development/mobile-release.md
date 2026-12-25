# Mobile release

`mobile.yml` builds signed iOS and Android binaries and uploads them to TestFlight and Google Play testing tracks. It never submits a build for public review. `mobile-validation.yml` builds both apps unsigned on every PR that changes a mobile input, the list in `scripts/mobileDelivery.ts`.

`mobile/toolchain.json` is the version policy: the iOS and Android runner images, Expo SDK, EAS CLI and Fastlane. A test fails when a workflow, the Gemfile, `mobile/package.json` or this guide pins another version.

## One-time store setup

Until these exist, `mobile.yml` delivers nothing: its first job names each missing item in the run summary and every platform without its setup skips.

1. Create the iOS app `quest.stl` in App Store Connect and the Android app `quest.stl` in Google Play Console with Play App Signing.
2. From `mobile/`, run `pnpm dlx eas-cli@23.2.0 init` and commit the `extra.eas.projectId` it writes to `mobile/app.json`. The bundle ID and package come from `src/contracts/appLinks.ts`, which `mobile/app.config.ts` applies; delivery reads them from Expo's resolved config.
3. From `mobile/`, create the managed signing credentials with `pnpm dlx eas-cli@23.2.0 credentials`: an iOS distribution certificate and App Store profile, and an Android upload keystore. Delivery builds with `--freeze-credentials`, so it only reuses them. The profile must carry every entitlement `mobile/app.config.ts` declares: turn on App Attest and Associated Domains for the `quest.stl` App ID in the Apple Developer portal first, and make the profile again after turning on a capability later, or the iOS build fails to sign.
4. Create an App Store Connect team API key with App Manager access, and a Google Cloud service account invited to Play Console with release access to the testing tracks.
5. In EAS, keep the `preview` (canary) and `production` (stable) environments: their `EXPO_PUBLIC_*` variables ship in each OTA update.
6. Add the GitHub Actions secrets: `EXPO_TOKEN` (an Expo robot token for the project), `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_BASE64` (the `.p8` file, base64-encoded) and `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`. Store that JSON on one line (`jq -c . <key file> | gh secret set GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`), since GitHub masks every line of a secret, even a lone brace, wherever it appears in logs and job outputs. Never commit a credential.
7. Google Play accepts API uploads only after an app's first bundle. Upload the first one by hand in Play Console. Until the app passes its first review, Play accepts only draft releases on the closed track, so delivery leaves the stable build there as a draft: choose the track's countries and testers, then send it for review from Publishing overview.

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

## Store submission

The sections below hold what App Store Connect and Play Console ask for before review. Check each one against the shipped app before every submission: a listing or privacy answer that outruns the app fails review, and one that understates it breaks store policy.

### Store listing

`mobile/store.config.json` is the source for the Apple listing (`eas metadata:push`) and the Google Play full description. It holds only an English (U.K.) listing, so create the App Store Connect app with English (U.K.) as its primary language; under the default, English (U.S.), the primary listing stays empty and the build can't be submitted. Enter in Play Console:

- App name `STL Quest`; category Productivity
- Short description: `Take 3D-print requests, plan the queue, quote jobs and track every copy.`
- Privacy policy `https://stl.quest/privacy`; account deletion `https://stl.quest/delete-account`; support `https://github.com/richardsolomou/stl.quest/issues`

Mention no price, plan, or storage allowance in either listing or in screenshots: the app sells nothing (see [Purchases](#purchases)). Describe only what the signed release build does; add notifications, sharing, or other native features to the listing when the build that ships them reaches the store. Take screenshots from the signed release build, on a demo workspace like the [review account](#review-access)'s, in both themes, including a 13-inch iPad set. Show no real email addresses, invitation links, storage credentials, or other people's models.

### Purchases

This section and the review notes describe a build that hides purchases in the native shell and deletes accounts in the app, with the subscription cancelled at once ([#603](https://github.com/richardsolomou/stl.quest/pull/603)). Don't submit until the release build ships both: before then, the app shows storage plan upgrades, and the answers below are false.

The hosted service sells storage plans through Stripe on the web. The app hides every plan upgrade, Stripe link, price, and purchase prompt whenever the shell reports a native `platform`, so neither store sees a purchase outside its own billing (Apple guidelines 3.1.1 and 3.1.3(b), Google Play's payments policy). A user who bought a plan on the web keeps its allowance in the app. Deleting an account in the app cancels its subscription at once, so a paying user can delete their account without leaving the app.

Answer "no" to in-app purchases and to digital goods sold outside the store in both consoles. Before each submission, open Account, Plan, storage, and workspace screens in the release build and confirm that no price or upgrade link shows.

### Privacy answers

Apple, all linked to the user and not used for tracking:

| Data                                | Purpose                                           |
| ----------------------------------- | ------------------------------------------------- |
| Name and email address              | App functionality                                 |
| User ID                             | App functionality and analytics                   |
| Photos or videos                    | App functionality (optional profile picture)      |
| Other user content                  | App functionality (print requests, models, notes) |
| Purchase history                    | App functionality (web plan status)               |
| Product interaction                 | Analytics                                         |
| Coarse location                     | Analytics (from the IP address of each event)     |
| Crash, performance, and diagnostics | App functionality and analytics                   |

Add Device ID (push token, app functionality) when push notifications ship.

Google Play Data safety: name, email address, user IDs, photos (optional profile picture), files and docs (model files), other user-generated content (requests, notes, links), purchase history, approximate location (from the IP address of each analytics event), device or other IDs (the random analytics ID PostHog keeps in the browser), app interactions, crash logs, and diagnostics. Profile pictures are optional; account, workspace, and request data are required. Data is encrypted in transit, users can delete it, and it is not sold or used for advertising. PostHog (analytics and error monitoring), Stripe (web plan status), the hosting provider, email delivery, and storage a workspace connects are service providers. The app creates accounts; the web deletion resource is `https://stl.quest/delete-account`. Add the push token to device or other IDs when push notifications ship.

Keep these answers in step with the [privacy policy](https://stl.quest/privacy) and [docs/telemetry.md](../telemetry.md). A new telemetry property, sign-in provider, or SDK in the shell is a change to them.

Content rating: Everyone / 4+. No ads, chat, gambling, purchases, or public content: requests, models, and member lists are visible only to members of the private workspace they belong to.

### Review access

1. Create two production review accounts on `https://stl.quest`, each with a verified email and password and two-factor off. Keep their credentials only in App Store Connect and Play Console App access, never in the repository, a ticket, or a pull request.
2. In the first account's workspace, add one resin and one filament printer from the catalogue, a few materials with prices, and five requests: two waiting in the queue, one printing, one ready with a quote, and one finished in the archive. Invite the second review account as a member with one request of its own, so the reviewer can see both roles.
3. Sign in with both just before each submission, and keep both accounts active until review and any appeal finish. If a reviewer deleted the second account, create it again, invite it to the first account's workspace, and add its request before an appeal or a resubmission.
4. Review notes:
   - Sign in with the review credentials. The board opens on the demo workspace; open a request to see its copies, quote, and model preview.
   - The app is the hosted STL Quest web app in a native shell, signed in to `https://stl.quest`. List the native features the build ships, such as verified links and system-browser sign-in.
   - Delete the account under Account → Delete account. Deleting the review account ends the review; use the second account to try it.
   - The app sells nothing and shows no prices. Storage plans are sold only on the web, and the app neither links to nor mentions them.
   - No ads or chat. Workspaces are private to their members.
