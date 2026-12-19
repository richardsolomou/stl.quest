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

## The native bridge

The shell names itself in its web view's user agent as `STLQuestNative/<version> (<platform>; <capabilities>)`. `src/contracts/nativeBridge.ts` defines the token, and `src/client/nativeBridge.ts` reads it. The web checks one capability at a time and never a version, so it keeps working in an ordinary browser and in an older app that lacks a capability. A feature that needs the shell adds its capability and message types to the contract, and the shell announces the capability in `mobile/src/shell.ts`.

- Store policy, such as hiding purchases and purchase links in the app, asks `isNativeShell()`, which reads only the platform. Never key it on `supportsNative()`, which an older shell or a missing message channel turns false.
- Capability names are fixed at build time and the same for every user. posthog-js drops every event from a user agent that contains a substring of its bot list, such as `bot` or `prerender`. The token builder refuses the commonest, and `src/contracts/nativeBridge.test.ts` checks every shipped name against the installed SDK's list.
- The first capability also adds an `onMessage` handler to the web view. Until then the page has no `window.ReactNativeWebView`, so `supportsNative()` is false.

## Push notifications

The `push` capability lets the page ask the shell for this phone's Expo push token. The page asks only after someone turns on **Notify this phone** in the account's notification settings, the one path that shows the system prompt; afterwards each visit binds the phone to the signed-in session again without a prompt, because signing out forgets the device. A tapped notification opens its app-relative destination inside the web view, once, and the page switches to the workspace it names when the server agrees the person may still see it.

The shell has no token until the owner's Expo project ID is in `app.json` as `expo.extra.eas.projectId`, and the server sends nothing without `EXPO_PUSH_ACCESS_TOKEN` (see [Deployment](../deployment.md)). Without the project ID, the switch says the app cannot show notifications yet.

Telemetry reads the platform into the anonymous `app_platform` property (see [Telemetry](../telemetry.md)).
