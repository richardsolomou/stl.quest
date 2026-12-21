# STL Quest

[STL Quest](https://github.com/richardsolomou/stl.quest) is a private 3D-print request and production queue for resin and filament printers.

OIDC sign-in creates accounts by default when self-signup is open. Manage account creation in the OIDC setup dialog. To override that setting and block new OIDC accounts, add `AUTH_OIDC_ALLOW_SIGNUP` with value `false` under **Additional Environment Variables** and restart the app. Existing linked accounts can still sign in.

To enable password-reset and email-verification links, set `BETTER_AUTH_URL` to the public URL under **Additional Environment Variables** and configure SMTP.

To estimate print time and filament with OrcaSlicer, run the optional slicer worker as its own app; see [the slicer worker notes](https://github.com/richardsolomou/stl.quest/blob/main/deploy/truenas/README.md#slicer-worker).
