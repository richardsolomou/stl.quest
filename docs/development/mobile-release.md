# Mobile release

The store sections below hold what App Store Connect and Play Console ask for before review. Check each one against the shipped app before every submission: a listing or privacy answer that outruns the app fails review, and one that understates it breaks store policy.

## Store listing

`mobile/store.config.json` is the source for the Apple listing (`eas metadata:push`) and the Google Play full description. It holds only an English (U.K.) listing, so create the App Store Connect app with English (U.K.) as its primary language; under the default, English (U.S.), the primary listing stays empty and the build can't be submitted. Enter in Play Console:

- App name `STL Quest`; category Productivity
- Short description: `Take 3D-print requests, plan the queue, quote jobs and track every copy.`
- Privacy policy `https://stl.quest/privacy`; account deletion `https://stl.quest/delete-account`; support `https://github.com/richardsolomou/stl.quest/issues`

Mention no price, plan, or storage allowance in either listing or in screenshots: the app sells nothing (see [Purchases](#purchases)). Describe only what the signed release build does; add notifications, sharing, or other native features to the listing when the build that ships them reaches the store. Take screenshots from the signed release build, on a demo workspace like the [review account](#review-access)'s, in both themes, including a 13-inch iPad set. Show no real email addresses, invitation links, storage credentials, or other people's models.

## Purchases

This section and the review notes describe a build that hides purchases in the native shell and deletes accounts in the app, with the subscription cancelled at once ([#603](https://github.com/richardsolomou/stl.quest/pull/603)). Don't submit until the release build ships both: before then, the app shows storage plan upgrades, and the answers below are false.

The hosted service sells storage plans through Stripe on the web. The app hides every plan upgrade, Stripe link, price, and purchase prompt whenever the shell reports a native `platform`, so neither store sees a purchase outside its own billing (Apple guidelines 3.1.1 and 3.1.3(b), Google Play's payments policy). A user who bought a plan on the web keeps its allowance in the app. Deleting an account in the app cancels its subscription at once, so a paying user can delete their account without leaving the app.

Answer "no" to in-app purchases and to digital goods sold outside the store in both consoles. Before each submission, open Account, Plan, storage, and workspace screens in the release build and confirm that no price or upgrade link shows.

## Privacy answers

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

## Review access

1. Create two production review accounts on `https://stl.quest`, each with a verified email and password and two-factor off. Keep their credentials only in App Store Connect and Play Console App access, never in the repository, a ticket, or a pull request.
2. In its workspace, add one resin and one filament printer from the catalogue, a few materials with prices, and five requests: two waiting in the queue, one printing, one ready with a quote, and one finished in the archive. Invite the second review account as a member with one request of its own, so the reviewer can see both roles.
3. Sign in with both just before each submission, and keep both accounts active until review and any appeal finish. If a reviewer deleted the second account, create it again and add its request before an appeal or a resubmission.
4. Review notes:
   - Sign in with the review credentials. The board opens on the demo workspace; open a request to see its copies, quote, and model preview.
   - The app is the hosted STL Quest web app in a native shell, signed in to `https://stl.quest`. List the native features the build ships, such as verified links and system-browser sign-in.
   - Delete the account under Account → Delete account. Deleting the review account ends the review; use the second account to try it.
   - The app sells nothing and shows no prices. Storage plans are sold only on the web, and the app neither links to nor mentions them.
   - No ads or chat. Workspaces are private to their members.
