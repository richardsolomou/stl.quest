---
'stl.quest': minor
---

Let the hosted service check, with App Attest on iPhone and Play Integrity on Android, that a provider sign-in started in the mobile app comes from the real STL Quest app, return it over https instead of the `stlquest://native-auth` link any app could claim, and turn provider sign-in in the app off on upgrade so that a super admin turns it back on only once that check is configured.
