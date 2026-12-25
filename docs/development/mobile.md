# Mobile app

The iOS and Android apps in `mobile/` are an Expo shell around one web view of the hosted service at `https://stl.quest`. The web application does the work; the shell adds what a browser tab cannot.

## Running the shell

The shell is a pnpm workspace package, so `just install` installs it. Generate the native projects, then build and run them with Xcode or Android Studio installed:

```sh
pnpm --dir mobile exec expo prebuild --clean --no-install
pnpm --dir mobile ios
pnpm --dir mobile android
```

The native `ios/` and `android/` folders are generated and ignored. To point a development build at a local server, set `EXPO_PUBLIC_APP_URL` to its address, such as `http://10.0.2.2:3000/` from the Android emulator. The value is the one origin and base path the shell keeps in the app; every other address opens outside it.

The shell's own tests run with the rest of the unit tests (`just test`), and `pnpm typecheck` checks it.

## Links, files and Back

- A verified link to a page of the app, claimed in `src/contracts/appLinks.ts`, opens it in the shell. The link that launches the app opens the web view at it; one tapped while the app runs waits until the current page is ready, so it survives a trip to the background. Links to other sites, `mailto:`, `tel:` and the slicer schemes in `src/core/slicers.ts` open in other apps. The shell copies the slicer list into `mobile/src/navigation.ts`, and a test keeps them in step.
- File inputs work through each platform's picker. iOS offers the camera there, so `app.json` explains it.
- A download on Android goes to the system's download manager. On iOS the shell downloads the file with the web view's session and opens the share sheet, so it can be saved to Files or opened in another app. Only the app's own files are downloaded this way, one after another, since iOS refuses a second share sheet. A download that began and then brings no data for 30 seconds is stopped, so it never holds up the next. A failed one says why, and the page counts it (`src/contracts/nativeDownloads.ts`).
- Android Back goes back through the web view's history, and leaves the app from its first page and from the error screen. The iOS back swipe is always on.
- On iOS the page asks the shell for a file over the bridge (`download`), so the server sends it once. A file an older page opens instead reaches the shell only after the web view asked for it, and the server sends it twice.
- Android 9 and older ask for storage permission on the first download, since saving to the Downloads folder needs it there. `app.config.ts` declares it for those versions only.

## The native bridge

The shell names itself in its web view's user agent as `STLQuestNative/<version> (<platform>; <capabilities>)`. `src/contracts/nativeBridge.ts` defines the token, and `src/client/nativeBridge.ts` reads it. The web checks one capability at a time and never a version, so it keeps working in an ordinary browser and in an older app that lacks a capability. A feature that needs the shell adds its capability and message types to the contract, and the shell announces the capability in `mobile/src/shell.ts`.

- Store policy, such as hiding purchases and purchase links in the app, keys on the platform alone. The session server function reads it from the request's user agent with `nativePlatformFromUserAgent`, so server-rendered pages hide purchases too: the app gets `nativeApp: true` and `billing.available: false`, and every purchase surface follows `billing.available`. Client code that needs the check outside the session asks `isNativeShell()`. Never key store policy on `supportsNative()`, which an older shell or a missing message channel turns false.
- Capability names are fixed for the life of the app's process and the same for every user; one may depend on what the device supports, as `verified-auth-session` does. posthog-js drops every event from a user agent that contains a substring of its bot list, such as `bot` or `prerender`. The token builder refuses the commonest, and `src/contracts/nativeBridge.test.ts` checks every shipped name against the installed SDK's list.
- The first capability also adds an `onMessage` handler to the web view. Until then the page has no `window.ReactNativeWebView`, so `supportsNative()` is false.

## Provider sign-in

Providers refuse an embedded web view, so the `verified-auth-session` capability hands a provider's sign-in to the system browser. Only the real STL Quest app may start one, and only the real app gets the answer back:

1. The shell asks `/native-auth-token/nonce` for a single-use nonce. On iOS it attests an App Attest key once per install with `/native-auth-token/key`.
2. It posts `/native-auth-token/start` with its request, the nonce and the PKCE challenge of a verifier it keeps to itself, proven by an App Attest assertion on iOS or a Play Integrity token on Android over exactly that start (`nativeAuthStartClientData` in `src/contracts/nativeAuth.ts`). The server spends the nonce before it checks the proof, and gives the shell the provider's address with an attempt id and token.
3. The provider's callback stores the sign-in for the attempt and sends the browser to `https://<host>/native-auth/return?attempt=<id>&code=<code>`, with a single-use completion code. The iOS 17.4+ authentication session takes that https callback only for the app the `webcredentials` association names, and an Android Auth Tab only for the app whose Digital Asset Links verify; the shell refuses to fall back to a Custom Tab or a custom scheme, and offers password sign-in on a device that has neither. If the real app sent its provider address to someone else's browser, that browser gets the code, so the app cannot collect their sign-in.
4. The shell collects with `exchange` and spends with `consume`, sending the attempt id, its token, the completion code and the verifier.

Linking a provider from the account page first asks `/native-auth-token/link` for an intent, the server's record of the account that asked, and names it in the request's `next`. Every shell passes `next` on and proves it unchanged, so shells installed before intents carry one too. The start spends the intent, and `exchange` attaches the provider only while the web view is still signed in as that account. A page loaded before intents names none: its link is refused, and the refusal lands the web view on a fresh page, where linking works again.

The shell's half lives in `mobile/src/verifiedAuth.ts`, and `src/server/nativeAuthToken.test.ts` runs it against the real server, so a change to either side's start, proof or return fails there. The shell announces `verified-auth-session` only on iOS 17.4 or later with App Attest, which the simulator lacks, and on Android when the default browser supports Auth Tab (`mobile/modules/stlquest-auth-tab`, a local Expo module that Expo autolinks). It keeps its App Attest key ID in SecureStore and replaces it once when the server or App Attest no longer accepts it. It stores the answer the return carried for the three minutes the server keeps it, so a shell the system stops before the web view collects it collects it on its next launch; it drops one stored without the marker file it keeps in its own container, since iOS keeps the Keychain when the app is deleted and a reinstall must not collect the last install's sign-in; a sign-in still open in the browser when the system stops the app is dropped, and the person taps the provider again.

The server binds a platform only on the hosted service, once the owner configures it (see `STLQUEST_HOSTED_APP_ATTEST_ENVIRONMENT` and `STLQUEST_HOSTED_PLAY_INTEGRITY_*` in [Deployment](../deployment.md)). A super admin can turn on **Provider sign-in in the mobile app** under Admin → Integrations only while a platform is bound; upgrading turns off the switch earlier releases kept, and this one is stored under its own key, so a replica on an older release never reads it. Until then, and while it is off, every step refuses, and the server leaves providers out of the sign-in and account pages it serves to the app, so shells of every version show password sign-in only, and on a deployment that turned password sign-in off, a note to ask the administrator. The `stlquest://native-auth` callback any installed app could claim is gone.

## Push notifications

The `push` capability lets the page ask the shell for this phone's Expo push token. The page asks only after someone turns on **Notify this phone** in the account's notification settings, the one path that shows the system prompt; afterwards each visit binds the phone to the signed-in session again without a prompt, because signing out forgets the device. A tapped notification opens its app-relative destination inside the web view, once, and the page switches to the workspace it names when the server agrees the person may still see it.

The shell has no token until the owner's Expo project ID is in `app.json` as `expo.extra.eas.projectId`, and the server sends nothing without `EXPO_PUSH_ACCESS_TOKEN` (see [Deployment](../deployment.md)). Without the project ID, the switch says the app cannot show notifications yet.

Telemetry reads the platform into the anonymous `app_platform` property (see [Telemetry](../telemetry.md)).

## Releases

[Mobile release](mobile-release.md) covers store setup and delivery.
