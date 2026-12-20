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
- A download on Android goes to the system's download manager. On iOS the shell downloads the file with the web view's session and opens the share sheet, so it can be saved to Files or opened in another app. Only the app's own files are downloaded this way, one at a time: a tap while one downloads does nothing.
- Android Back goes back through the web view's history, and leaves the app from its first page and from the error screen. The iOS back swipe is always on.

## The native bridge

The shell names itself in its web view's user agent as `STLQuestNative/<version> (<platform>; <capabilities>)`. `src/contracts/nativeBridge.ts` defines the token, and `src/client/nativeBridge.ts` reads it. The web checks one capability at a time and never a version, so it keeps working in an ordinary browser and in an older app that lacks a capability. A feature that needs the shell adds its capability and message types to the contract, and the shell announces the capability in `mobile/src/shell.ts`.

- Store policy, such as hiding purchases and purchase links in the app, keys on the platform alone. The session server function reads it from the request's user agent with `nativePlatformFromUserAgent`, so server-rendered pages hide purchases too: the app gets `nativeApp: true` and `billing.available: false`, and every purchase surface follows `billing.available`. Client code that needs the check outside the session asks `isNativeShell()`. Never key store policy on `supportsNative()`, which an older shell or a missing message channel turns false.
- Capability names are fixed at build time and the same for every user. posthog-js drops every event from a user agent that contains a substring of its bot list, such as `bot` or `prerender`. The token builder refuses the commonest, and `src/contracts/nativeBridge.test.ts` checks every shipped name against the installed SDK's list.
- The first capability also adds an `onMessage` handler to the web view. Until then the page has no `window.ReactNativeWebView`, so `supportsNative()` is false.

## Provider sign-in

The `auth-session` capability hands a provider's sign-in to the system browser, which returns its answer through `stlquest://native-auth`. Any installed app can claim that scheme and start a sign-in with a verifier of its own, so the server keeps native social sign-in off until a super admin turns on **Provider sign-in in the mobile app** under Admin → Integrations. While it is off, `/native-auth-token/start`, the provider callback, `exchange` and `consume` all refuse, and the server leaves providers out of the sign-in and account pages it serves to a request whose user agent names the app's platform, so shells of every version show password sign-in only, and on a deployment that turned password sign-in off, a note to ask the administrator. It stays off until the app can prove to the server that it is STL Quest.

## Push notifications

The `push` capability lets the page ask the shell for this phone's Expo push token. The page asks only after someone turns on **Notify this phone** in the account's notification settings, the one path that shows the system prompt; afterwards each visit binds the phone to the signed-in session again without a prompt, because signing out forgets the device. A tapped notification opens its app-relative destination inside the web view, once, and the page switches to the workspace it names when the server agrees the person may still see it.

The shell has no token until the owner's Expo project ID is in `app.json` as `expo.extra.eas.projectId`, and the server sends nothing without `EXPO_PUSH_ACCESS_TOKEN` (see [Deployment](../deployment.md)). Without the project ID, the switch says the app cannot show notifications yet.

Telemetry reads the platform into the anonymous `app_platform` property (see [Telemetry](../telemetry.md)).

## Releases

[Mobile release](mobile-release.md) covers store setup and delivery.
