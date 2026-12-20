---
'stl.quest': minor
---

Let the hosted service check, with App Attest on iPhone and Play Integrity on Android, that a provider sign-in started in the mobile app comes from the real STL Quest app, return it over https instead of the `stlquest://native-auth` link any app could claim, and allow a super admin to turn provider sign-in in the app on only while that check is configured.
