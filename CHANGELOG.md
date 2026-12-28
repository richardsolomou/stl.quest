# Changelog

## 2.50.6

### Patch Changes

- 64841a5: Start STL Quest again in browsers a couple of years old, where pages showed but nothing could be pressed.

## 2.50.5

### Patch Changes

- 705f116: Send the hosted service's email through PostHog; self-hosted deployments keep sending through SMTP.

## 2.50.4

### Patch Changes

- 78a5ded: Finish deleting an account when a store order's model copy for one of its prints begins at the same moment, so that the copy no longer leaves the account half deleted.
- 4c80207: Keep a model attached to a store order's print when an interrupted copy of the linked model under the same file name stops late, so that the new model's file is never removed with the copy.
- 59e093c: Make a thumbnail or preview that a full storage allowance refused as soon as it fits, so that a small thumbnail no longer waits until the large preview fits too.

## 2.50.3

### Patch Changes

- 6d2bf08: Have the iPhone and iPad app fetch each download once instead of twice, starting with its next version.

## 2.50.2

### Patch Changes

- 7dc41e3: Keep the model a visitor chooses and the details they type on the public request form before the page finishes loading, so that a slow connection no longer loses them.
- 3453597: Tell the only super admin of the hosted service to make someone else a super admin before deleting their account, and name the approximate location analytics derive from an IP address in the privacy policy.
- 26607f3: Link a sign-in provider in the mobile app only to the account that asked for it, even if you switch accounts before the provider answers.
- 617d666: Leave a store order's model copy to the server still uploading it, however long the upload to WebDAV takes, so that recovery only takes over a copy whose server stopped and never deletes a file another server is writing.
- 7a515b0: Stop a download that stalls in the iPhone and iPad app after 30 seconds, say why a download failed, and download several files in turn instead of dropping every tap after the first.
- b386fe7: Wait until included storage has room before making a preview, thumbnail, or converted STL again that a full allowance refused, so that a STEP model is no longer converted over and over while the allowance stays full.
- b3f28e2: Send skipped copies back to Up next on the bridge's next try when moving them fails just as a print's sliced file arrives, so that a copy that never printed no longer reaches Ready.

## 2.50.1

### Patch Changes

- 53daac2: Update the bundled Caddy web server to a build that security advisory GO-2026-6824 no longer affects.

## 2.50.0

### Minor Changes

- 6e98180: Stop server telemetry as soon as it is turned off, keep email addresses and database values out of error reports, and name the affected account and workspace so that problems on your server can be traced and fixed.

## 2.49.2

### Patch Changes

- d8bafb9: Remove the thumbnail, preview, mesh or model files left behind when a model is replaced while its files are still being generated or another upload lands, so storage holds only files a print still uses.

## 2.49.1

### Patch Changes

- 3fb057c: Stop a model upload and a finishing thumbnail, preview or mesh of the same print from deadlocking each other on PostgreSQL, so neither write fails when they land together.
- c82e778: Read a dense 3MF at most twice when building its plate for a slicer, rather than up to four times, so that a plate of a dense 3MF opens about twice as fast.

## 2.49.0

### Minor Changes

- 7ddda35: Redesign the hosted landing page around three ways in, in a browser, on your own server, or on your phone, and offer the App Store app and the Android beta there and above a signed-in board in the browser, so that people find the phone app.

### Patch Changes

- 819d934: Bundle Caddy built with grpc-gateway v2.29.0 and chi v5.4.0, so that the container image clears the CRITICAL-severity advisory CVE-2026-37236 and the HIGH-severity advisory GHSA-rjr7-jggh-pgcp.

## 2.48.1

### Patch Changes

- 613ae0f: Compare a public quote preset with the geometry estimate only on the recorded prints both measured, so that a preset reaches the floor of 5 prints, and prices public quotes, only once that many prints compare the two.

## 2.48.0

### Minor Changes

- dfbf7c0: Price public request form quotes from the slicer worker's estimate of the visitor's model, once you turn on Slicer quotes and the public preset has measured as close as the geometry estimate on at least 5 recorded prints, so that visitors see a closer price; the form waits up to a minute for the worker, then prices from geometry and says which it used.

## 2.47.1

### Patch Changes

- 2fca277: Generate a model's mesh, thumbnail and dimensions only from the file the print still has, so that an upload that replaces it mid-pass never gets the old model's assets or estimate.

## 2.47.0

### Minor Changes

- a0ea44d: Show every stage as its own column side by side on a desktop board, so that empty stages keep their place and the whole workflow reads left to right without stages stacked under one another.

## 2.46.3

### Patch Changes

- d045900: Compare a quoting preset's estimate only with plates of the model it sliced that were recorded from this release on, and start a new model revision for every model a request gets, a copied or first one too, and slice a CAD model only from its own mesh, so that no plate is measured against another model's estimate, even across a rollback to an earlier release; each model is sliced once more after the upgrade.

## 2.46.2

### Patch Changes

- 74d8c24: Leave a recorded plate out of the estimate calibration and every estimate error once its print's model is replaced, so that a new model is never measured against what the old one printed.
- 4b41829: Measure the geometry estimate beside a quoting preset without the calibration its own plates fitted, so that its error reads as it would on new work rather than better than it is.

## 2.46.1

### Patch Changes

- 5ce7ce7: Add the optional slicer worker to `docker-compose.yml`, an Unraid template, and the TrueNAS notes, so that you can run it next to STL Quest with a read-only filesystem, no capabilities, and the memory and CPU it needs.

## 2.46.0

### Minor Changes

- b594fc4: Publish the optional slicer worker image, so that open requests get print time and filament estimates from a real slicer engine with your quoting presets, while the files you print stay in your own slicer.

### Patch Changes

- 236fb9c: Show a member whose stored workspace role this version does not know as a member who needs a role reset in the super admin workspace, account, and remove-member dialogs, so that their role badge is no longer empty.

## 2.45.0

### Minor Changes

- c51e883: Add a Slicer estimates settings section to see whether a slicer worker is connected and manage its quoting presets, and show each request's slicer estimate beside the geometry one, so that you can compare how close each lands on recorded plates.

## 2.44.5

### Patch Changes

- d34191d: Show a member whose stored workspace role this version does not know as a member who needs a role reset, so that the members screen shows the access the server gives them instead of listing them as an admin.
- 0fefcfe: Reserve a plate build's memory for the triangles and vertices its models hold, so that a dense 3MF, OBJ, or STL opened in a slicer waits for room or fails as too large instead of holding several times its reservation.

## 2.44.4

### Patch Changes

- 1f6ff07: Reserve a mesh's asset memory for the triangles it holds, counted before it is built, so that a 3MF, an OBJ, or an `.stl` in the preview format that packs many triangles into a small file waits for room or fails as too large instead of holding several times its reservation.

## 2.44.3

### Patch Changes

- 9196be9: Give requester access to a workspace member whose stored role is anything other than exactly `owner`, `admin` or `member`, such as a combined `admin,member` that a direct organization API call could write before v1.52.2 or a role with stray spaces, so that only owners and admins can administer a workspace; that member's API tokens now answer 401. If you ever called the organization API directly, check before upgrading that each workspace has a member stored as exactly `owner` or `admin`, then reset any combined role from the Members screen.

## 2.44.2

### Patch Changes

- da3cfdc: Refuse an API token whose stored access this release does not know or whose prefix does not match it, and keep a slicer worker token to the estimate endpoints inside the service, so that a worker token can never act as the admin who made it.

## 2.44.1

### Patch Changes

- d0d1d99: Measure a mesh pass's memory in its own worker, from what the worker holds once its garbage is collected, so that `asset_mesh_memory` no longer logs a peak of 0, and logs null for a pass that runs on the server's own thread.

## 2.44.0

### Minor Changes

- 4b1f8b9: Add quoting presets and a slicer worker API token, so that an optional slicer worker can estimate print time and filament for open requests.

### Patch Changes

- 3f43202: Count a model preview's simplification in the asset memory budget, and weld a mesh before simplifying it, so that a large model no longer holds more memory than it reserved while its preview is made.
- 23c75c1: Take in a Bambuddy sliced file for a workspace with no filament set up, recording the print's hours without grams, so that the bridge stops getting a server error and sending the file again for a day.

## 2.43.5

### Patch Changes

- da4d1ac: Stop a slicer's plate file and a Bambuddy sliced file waiting without end for room in the asset memory budget, and answer that the server is busy, so that they can be sent again instead of hanging or failing as a server error.

## 2.43.4

### Patch Changes

- e5e657a: Stop a STEP conversion whose mesh outgrows the memory it reserved, and report the model as too complex, so that a small file of a finely detailed part can no longer push the server past its asset memory budget.

## 2.43.3

### Patch Changes

- fd53406: Refuse a quote or request form upload that waits more than 30 seconds for asset memory with a "try again in a minute" answer, and cap what a large STEP model reserves at the converter's heap plus room for its mesh, so that a quote never hangs and one large STEP file no longer holds most of the memory budget.

## 2.43.2

### Patch Changes

- f771ed3: Keep each server log line's fields on that line, so that later lines in the same request no longer carry stale fields or another line's `request_id`.

## 2.43.1

### Patch Changes

- 0ca26b9: Let a workspace's other models pass STEP models waiting for the conversion slot, free that slot as soon as a conversion ends, and answer a STEP quote that waits over 30 seconds for it as busy, so that a STEP backlog or a stuck thumbnail save can't hold up other work.

## 2.43.0

### Minor Changes

- fc5d425: Sign in with a provider from the app again, proven by App Attest or Play Integrity and returned over https, so that no other app on the phone can start or collect your sign-in.

## 2.42.0

### Minor Changes

- b5b43fd: Let the hosted service check, with App Attest on iPhone and Play Integrity on Android, that a provider sign-in started in the mobile app comes from the real STL Quest app, return it over https instead of the `stlquest://native-auth` link any app could claim, and turn provider sign-in in the app off on upgrade so that a super admin turns it back on only once that check is configured.

### Patch Changes

- 857716a: Keep a replaced model's measurements off its request when the replacement fails to convert, so that the request never shows the old part's size.

## 2.41.5

### Patch Changes

- 80a932d: Claim stalled store model copies when an instance starts, so a copy another instance is still making is not made twice.

## 2.41.4

### Patch Changes

- d5b2acf: Convert one STEP model at a time per server process, so that several workspaces converting STEP files at once can't run the server out of memory.

## 2.41.3

### Patch Changes

- f4730b4: Leave stalled store model copies waiting while a storage migration runs, so their requests still get their model once it ends.

## 2.41.2

### Patch Changes

- 8c6def7: Save an online store product's model link even when one of its waiting requests was deleted a moment before, instead of refusing the save.
- 8c6def7: Finish an online store model copy that a database error interrupted within about half an hour, so that its request is not locked until the next restart.
- 8c6def7: Spread an online store order's lines across printers as separate requests would be, so that one order no longer puts every line on the same printer.
- 8c6def7: Show the store order a request came from in its details, and say it is waiting for its product's model instead of calling it link only.

## 2.41.1

### Patch Changes

- 5b2eec1: Hold the printing, finishing, ready, and archived emails of a public-form request until its contact confirms their address or an admin corrects it, so an operator's moves never email an address nobody confirmed.

## 2.41.0

### Minor Changes

- 812c1f7: Accept STEP and STP models wherever models upload, so that a CAD part gets a thumbnail, an interactive preview, a volume estimate, and an STL that slicers and plates use, while its original stays downloadable.

## 2.40.0

### Minor Changes

- 3786208: Let visitors send a request through a workspace's public request form, with their model, contact, and the estimate they saw, so that people without an account can order a print and the request lands in the queue ready to price.

## 2.39.5

### Patch Changes

- 8262b95: Show only the server's reason when it refuses a save on purpose, and keep the "check your connection" hint for network or server faults, so that a refused print edit no longer suggests a connection problem.

## 2.39.4

### Patch Changes

- 1dcec35: Refuse an API model body that is still arriving after 4 minutes, so a slow upload frees its upload slot and its room in the temp folder for other uploads.
- dd1f6ef: Refuse a second connection to the same online store even when two people connect it at once, so that no store order is recorded twice.
- 7dba16d: Say how many online store products lose their model before an admin deletes a whole request, so that unlinking a product is never a surprise.
- 7dba16d: Address German readers as „Sie“ throughout the online store settings and messages, like the rest of the German interface.
- 7dba16d: Save an online store product that isn't printed even after its model has lost its file, and say the materials did not load instead of loading forever, so that the product dialog never gets stuck.
- 7dba16d: Always take a store's signed order deliveries, even after someone sends many unsigned ones to the same webhook URL, and fail a store order outright when one of its requests can't be made, so that no paid order is turned away or silently dropped.

## 2.39.3

### Patch Changes

- 0ba3a54: Turn off native social sign-in from the app by default so that another app on the same phone cannot take over a provider sign-in; a super admin can turn it back on under Admin → Integrations, and password sign-in in the app works as before.

## 2.39.2

### Patch Changes

- bfb5a4d: Show the refusal of a quantity change in the workspace's language, so that German and French workspaces no longer see it in English when copies have already started or moved during the edit.

## 2.39.1

### Patch Changes

- d3fe332: Refuse an API model upload the server's temp folder has no room for before the server reads any of it, and read, move, or price one request through the API without loading the whole board, so that large uploads cannot fill the temp disk and API calls stay fast as a workspace grows.

## 2.39.0

### Minor Changes

- db6c262: Add a Report page for owners and admins that shows requests received, copies finished, lead times, printer hours and failure rates, and the value of finished work against printing cost over a period, compared with the period before, so that you can see how the shop is doing and export each table as CSV.

### Patch Changes

- 13c5910: Clear a printer's pinned rate when an entry the field can't read is deleted, without leaving the range warning on the empty field, so that clearing a pin takes one step.
- db6c262: Refuse a quantity change when copies moved while it was saved, and delete a print together with its stage history entries, so that the production report never counts copies that weren't there.

## 2.38.0

### Minor Changes

- c53f851: Turn each line of a paid online-store order into a request for its buyer, with a copy of its product's model, its material and a link back to the order, so that store sales reach the queue without retyping them.

## 2.37.0

### Minor Changes

- 2783039: Connect an AI agent to your workspace through the MCP server at `/api/mcp` with an API token, so that it can list and read requests, create one from a link, move copies, and price a request.

### Patch Changes

- 2783039: Accept an API model of exactly the upload limit, and answer a model the server has no disk space for with `413 payload_too_large`, so that callers get the limit and error code the API guide documents.

## 2.36.0

### Minor Changes

- 75f8a23: Email requesters when their request is received, starts printing, starts finishing, is ready, or is archived, with each workspace choosing which of these it sends, so that the person a request is for, member or not, hears how it is going without asking and can stop the emails from a link.

## 2.35.1

### Patch Changes

- 465fbf6: Refuse an app sign-in answer posted with no sign of where it came from, so that a page in an older browser cannot sign its visitor in to someone else's account.
- 8c7600b: Match each answer about notifications from the app to the question it answers, so that a slow answer to an earlier try can no longer switch notifications off on the phone.

## 2.35.0

### Minor Changes

- ae92bb1: Connect a WooCommerce store under Settings → Online stores, so that its paid orders name their products alongside a Shopify store's.

## 2.34.0

### Minor Changes

- 2e6cc9c: List, read, and create requests, move their copies between stages, and price a model or a request through `/api/v1/`, with an OpenAPI document, so that your website, scripts, or an AI agent can work with your queue.

## 2.33.0

### Minor Changes

- c09939a: Show each filament printer's measured print rate in Settings → Pricing, with how many prints it came from, how close calibrated estimates land, and a pin to set the rate yourself, and say on each quote whether its print time came from the measured, pinned, or default rate.

## 2.32.0

### Minor Changes

- a9b99f6: Post signed webhooks to your own services when requests arrive, copies move or reach Ready, and plates finish or fail, set up in Settings → Webhooks with a test send, a 30-day delivery log, and resend, so that a shop, chat, or home-automation flow can react without polling.

## 2.31.0

### Minor Changes

- 71907c1: Give every request a private tracking link that shows how far its copies have got without signing in, and let admins enter a request for someone without an account, so that the person it is for can see how it is going without asking.
- 58a90ed: Offer Sign in with Apple once a super admin adds the deployment's Apple keys, in the browser and the STL Quest app, and end the Apple grant when the account is deleted, so that people can sign in with their Apple Account and leave without a lingering link.

## 2.30.0

### Minor Changes

- 25e556a: Time and weigh print estimates from your own recorded plates, so each printer's estimate follows how fast it really prints and filament estimates use the waste your slicer adds and the density of the chosen filament.

## 2.29.0

### Minor Changes

- 7290af9: Embed the public request form on your own website with the snippet from **Settings → Request form**, in your accent colour and under your workspace logo, so that customers get an estimate without leaving your site. Only the websites you list can show it in a frame.

## 2.28.0

### Minor Changes

- ed45f2c: Connect a Shopify store under Settings → Online stores so its paid orders list their products, and choose the model and material each product prints as.

## 2.27.0

### Minor Changes

- 0309edd: Choose the resin or filament a print is made in from its request, so its cost estimate prices that material and its board card shows the colour.

## 2.26.0

### Minor Changes

- 851fa99: Let requesters turn on notifications for their phone in the STL Quest app's notification settings, and open the right workspace when they tap a print-ready notification, so that they hear about finished prints without checking the board.

## 2.25.1

### Patch Changes

- 1a1c4de: Hide plan prices and upgrade links inside the STL Quest phone app, so that the app meets the app stores' rules for selling outside their own billing.

## 2.25.0

### Minor Changes

- 0502073: Open a public page at `/r/<workspace>` from **Settings → Request form** where anyone can upload a model and see an instant estimate from the workspace's pricing, with an optional minimum order and price rounding, so that customers know what a print costs before they ask. Uploaded models are measured on the server and deleted after two hours.

## 2.24.0

### Minor Changes

- 79cf0ae: Let signed-in users delete their own account from Account settings, cancelling any paid plan at once, and add a public account deletion page to the hosted service so that app store reviewers and users without the app can find how to delete an account.

## 2.23.0

### Minor Changes

- 82abe5c: Create and revoke workspace API tokens in Settings → API and read the workspace's printers and materials from `/api/v1/`, so that your website, scripts, or an AI agent can start integrating without a browser session.

## 2.22.0

### Minor Changes

- 68d8d54: Lay the wide board out as a workbench, with Up next above the Queue, printers in the centre, and Finishing above Ready, and let an idle printer offer the next print assigned to it from Up next or the Queue, so that what to print next is always in front of the printers.
- 5ca4c10: Serve the hosted service's Apple and Android app-link files once its app identity is configured, so that invite, password-reset and workspace links can open in the STL Quest app.

### Patch Changes

- 03061e3: Tag anonymous browser analytics with the platform the page runs on (`web`, or `ios` or `android` inside the coming mobile app), so that app and browser usage can be compared.
- 0ea129b: Record when copies move between stages or are deleted, so that the upcoming production report can show lead times from the day you upgrade.

## 2.21.1

### Patch Changes

- 090d598: Bundle Caddy and Centrifugo built with Go 1.26.12 and patched x/net, so that the container image clears the HIGH-severity advisories CVE-2026-97044, CVE-2026-97047, CVE-2026-97048, CVE-2026-97049, and CVE-2026-97053.

## 2.21.0

### Minor Changes

- 8749a37: Fail only the copies whose objects were skipped on a Bambuddy print and send them back to Up next, so that the rest of the plate completes and the skipped copies get printed again. Behind a reverse proxy that lets only the bridge's paths through, also allow `/api/bambuddy/skipped`.

## 2.20.0

### Minor Changes

- 4e5b85b: Charge prints from Bambuddy's built-in spools to the filament of the same colour and material, and run the bridge with Bambuddy alone, so that a print's grams land on the right colour without Spoolman.

## 2.19.0

### Minor Changes

- 27ad18f: Split a plate's printer time across its prints by each object's print time estimated from the sliced file's G-code, with purge time going to the prints that use each filament, instead of by weight, so that a tall, thin print is charged for the hours it held the printer.

## 2.18.0

### Minor Changes

- cb4e656: Restock resin and filament from pasted Formlabs and Elegoo order emails, so that their orders fill your stock and prices the way Bambu Lab orders already do.

## 2.17.2

### Patch Changes

- f04c128: Know the colour code of 30 more Bambu Lab filament colours, such as Glow, Sparkle, and TPU 75A, so that translated order emails for them restock the right filament instead of coming up unmatched.

## 2.17.1

### Patch Changes

- b15838c: Pick up a model's estimate and preview again within ten minutes when an earlier pass skipped it, so that a print no longer stays on "working out the estimate" until the server restarts.

## 2.17.0

### Minor Changes

- 860b208: Split a Bambuddy print's measured grams and hours across its plate's prints by the objects in its sliced file, which the connector bridge fetches from Bambuddy's archive, and charge a failed print's objects only up to where it stopped, so that short objects that finished and tall ones cut part way are each charged what they used.

## 2.16.0

### Minor Changes

- dca8e23: Enter a plate's typed totals one row per filament, so that a multi-colour plate charges each filament's grams to its prints, and see what each filament gave each print once it's recorded.

### Patch Changes

- 2372d75: Match a filament typed into Spoolman by its name when several library filaments share its brand, material, and colour, so that "PLA Basic Black" counts towards Bambu Lab PLA Basic rather than needing a link by hand.
- 2372d75: Keep PLA+ apart from PLA when matching Spoolman filaments to library filaments, and send a printed tray that reports plain PLA to a PLA+ filament only when the library has no PLA, so that PLA+ spools never count towards a PLA filament.

## 2.15.2

### Patch Changes

- d6e9fbe: Keep what you type into the sign-in, sign-up, invite, and password reset forms while the page is still loading, so that signing in on a slow connection works the first time.

## 2.15.1

### Patch Changes

- a075b94: Show each slicer's, Spoolman's, and Bambuddy's own logo in the slicer pickers, on the open and download buttons for prints and plates, and on their settings pages, so that you can tell at a glance which app is about to open.
- 21d64c5: Log each spool the Spoolman bridge adds or Spoolman refuses, and what it sends for each Bambuddy print, so that its log shows what it did.

## 2.15.0

### Minor Changes

- 0c6a7a6: Add spools to Spoolman from a pasted order and charge each Bambuddy print's grams to the spools it used, through the Spoolman bridge, so that Spoolman-managed filament can be restocked from STL Quest and multi-colour prints cost what they really used.

## 2.14.0

### Minor Changes

- 7146d2d: Open a whole plate in its printer's slicer, or download it as one 3MF, so that every copy on the plate arrives as its own object named with its request's SQ tag and a sliced plate file maps its objects back to their prints by that tag.

## 2.13.0

### Minor Changes

- f49d7df: Give stores their own currency, usual order, and website so that costs and quotes convert their prices and spread their shipping, prices keep their value when an item changes store or a store changes currency, What you need suggests what else to add to ship free, and catalogue products are bought from and linked to the store selling them.

## 2.12.0

### Minor Changes

- 2e5b7d5: Price failures from each printer's own share of failed runs once Bambuddy has reported 20 of its finished or failed plate runs, split a reported print's grams across the filaments in each AMS tray it measured, match sliced objects to their requests by `SQ-<n>` tag, and split a failed plate's waste by what its slicer file measured for each print, so that quotes and per-request costs follow what the printers actually did.

## 2.11.1

### Patch Changes

- 7d23d36: Build invite links, notification email links, and the return from connecting cloud storage from the public address, and secure the invite sign-in cookie, so that they keep https behind a TLS proxy.
- 610d302: Match Bambu Lab order emails from the German, French, and other EU stores by each colour's code, so that translated colour names such as "Jade-Weiß" restock the right filament instead of coming up unmatched.

## 2.11.0

### Minor Changes

- ad8ff1d: Start a plate from selected prints so they move through Printing and Finishing together on one printer, and read finished, failed, and cancelled prints from Bambuddy's webhook so that plate runs record real hours, grams, and failures instead of estimates.

### Patch Changes

- 3ac0f83: Suggest Bambu Lab desiccants for AMS units and lubricants for Bambu Lab printers at the top of the supply picker, so that they no longer sit unseen at the bottom of the list.

## 2.10.0

### Minor Changes

- 70b902e: Add a Board setting to turn off automatic printer assignment, so new prints wait on their print type until you pick a printer, and an Assign printer action for selected prints, so you can put many on one printer at once. The selection bar keeps Move, Assign printer, and Archive in reach and moves the rest into More, and a card's right-click menu offers the same actions in the same order.

## 2.9.0

### Minor Changes

- 78886ea: Restock from a pasted Bambu Lab order confirmation email under Consumables → What you need, so that what arrived is matched to your filaments and added to stock, with new catalogue colours and prices taken from the order when you choose, without typing each one in.
- 721ab49: Record the stores you buy consumables from, with their shipping cost and free-shipping threshold, so What you need lists what to buy by store, ranked by days of supply left, with each order's way to free shipping.

### Patch Changes

- 99ba23b: Accept a slicer download link only with its exact signature, so that a link altered in its last character is always refused.

## 2.8.1

### Patch Changes

- 05254f9: Stop automatic assignment from moving prints that are already made onto another printer, and detach past prints it had moved, so a newly added printer no longer shows hours it never ran.

## 2.8.0

### Minor Changes

- 1eebad7: Show manufacturer product photos for catalogue wear parts and supplies, so the consumables list and pickers are easier to scan.
- 08e7a90: Read filament stock from Spoolman under Settings → Spoolman, through a small bridge next to Spoolman or any tool that sends its spools to STL Quest with a write-only token, so that linked filaments show what their spools have left and what to buy without counting stock twice.

## 2.7.0

### Minor Changes

- a043667: Choose a slicer for each printer, with an optional override per material when usage tracking is on, and open a print straight in OrcaSlicer or download it for any other slicer under a name tagged with its request number, such as `SQ-142 Plasma.3mf`, so that a print reaches the right slicer in one click and its objects can be traced back to the request.

## 2.6.0

### Minor Changes

- 398a423: Show how many print hours each printer has run against its lifespan, list wear parts that are nearly worn or due in What you need and on the printer list, and record when printers and equipment were bought so that you can see how far through its life each machine is and how old it is.
- e47d1b9: Show manufacturer product photos for catalogue resins and a spool in each filament's colour, so the consumables list and pickers are easier to scan.

## 2.5.0

### Minor Changes

- c71414b: Pick wear parts for the Bambu Lab H2, P2S, X2D, and A2L, the HeyGears Reflex family, and Formlabs flex platforms from the catalogue, including hotends, filters, belts, wipers, cutters, PTFE tubes, screen protectors, and ACF films, add supplies such as wash fluids, gloves, glue, and lubricant from a new supply catalogue that lists what your equipment's maker names first, and choose a catalogue part for one of your printer models from the page's Add wear part, so that fewer parts and supplies have to be entered by hand.

## 2.4.1

### Patch Changes

- 38798c2: Send a settings page's data with the page itself, so that opening the general, printers, equipment, members, email, or storage settings directly shows them straight away instead of a loading message.

## 2.4.0

### Minor Changes

- dfdca3a: Count the workspace's own wash and cure stations in quotes and request estimates when none is picked, so that a resin quote uses the stations you set up instead of a typical one.
- 33d79da: Delete archived printers, equipment, and consumables for good from their Archived section, after a confirmation that says what still uses them, so the library only keeps what you might use again while spend and usage keep the deleted item's name and cost.
- fc92118: Add several colours of a catalogue filament in one go with a shared price, give a filament's price to its other colours, group colours of one product in the Consumables list, and enter the amount on hand while adding a filament, resin, or supply, so that stocking a whole filament range takes one dialog instead of one per colour.
- 53f1af5: Add and edit a printer's wear parts from its own Maintenance section, show what to include in purchase prices and lifespans, label wear-part prices as per part, show sub-cent wear rates instead of €0.00, and say when consumables have no stock recorded rather than that nothing is needed.

### Patch Changes

- 0288daf: Add wear parts for the Form Studio 1, Bambu Lab X2D, P2S and H2 series, and Reflex RS Turbo, list Bambu Lab's marble, gradient, dual-colour silk and translucent filaments as their own products with PLA Basic and PETG Basic named as Bambu Lab sells them, and correct the Form Studio Wash+Cure's power, the X2D's and P2S's printing power, and PAS10's density, so that costs match the hardware and materials you pick.

## 2.3.1

### Patch Changes

- 0f782c7: Fit large Spend totals inside their cards on narrow screens, and only mention charges on Spend once a print has one recorded, so that the page stays readable and quiet for workspaces that do not record charges.

## 2.3.0

### Minor Changes

- 516ed8d: Set how much supports and waste add to material estimates, including a fixed amount per resin part, and the filament infill and wall count your slicer uses, in Pricing settings, so that estimates match how you print; resin estimates now allow 60% plus 1 mL per part instead of 15%, and filament estimates allow 25% on a two-wall shell with 15% infill.
- 516ed8d: Put selected prints on a plate and record what the slicer says the plate used, from a Bambu Studio or OrcaSlicer file or from typed totals, and record what each print was charged, so that Spend shows each print's measured material, time, cost, and profit.
- 516ed8d: Offer to fill in Spend from prints finished before usage tracking was on, estimating each from its print estimate and tagging it as estimated, so that spend starts with your real history without changing stock or part wear.

## 2.2.0

### Minor Changes

- d656c0b: Fetch covers for MakerWorld models with many print profiles and for large Printables pictures, and let anyone who can edit a print saved from a link paste, drop, or choose its cover image, so that prints from Thingiverse, Cults3D, MyMiniFactory, and other sites no longer show only a link placeholder.

## 2.1.0

### Minor Changes

- 6d66219: Set pricing as a markup on cost instead of a margin on price, and show quote breakdowns whose lines add up to the cost to make and the suggested price, so that every number on a quote can be checked by hand; saved margins convert to the markup that keeps the same prices.

## 2.0.2

### Patch Changes

- 1d04075: Show bigger model thumbnails on every board card and widen the queue and the Finishing and Ready shelves, so that prints are easier to recognise at a glance.

## 2.0.1

### Patch Changes

- 2ac65a4: Give the board's Finishing and Ready shelves half the right column each, let a lone printer's station fill the centre column, and show each Up next ticket's thumbnail, so that shelves no longer flicker a scrollbar on and off, a one-printer board has no empty half, and every print on the pass shows what it is.

## 2.0.0

### Major Changes

- 0c18cea: Back up your data before upgrading, because version 2 moves calculator costing onto printers and consumables and stores printers, equipment, and consumables in their own tables in a one-way upgrade that only that backup can undo; quotes now itemise printer wear and supplies instead of adding the old flat hourly and per-plate charges, and a print still assigned to a printer that was removed loses that assignment.

### Minor Changes

- 0c18cea: Redesign the hosted landing and legal pages in the app's new look, with real screenshots in light and dark, a copy-tracking demo, and sections on catalogues, quotes, usage tracking, and hosted plans.
- 0c18cea: Redesign the board as an expo pass, with the queue as a backlog, up-next tickets on a rail, printing grouped by printer, finishing and ready shelves, stage tabs on phones, a selection bar for bulk actions and price estimates, and a Start button that asks which printer, so that you can see what to print next and start it in one click.
- 0c18cea: Price quotes from the printer, material, and equipment a job uses, with business rates in Settings → Pricing, measured printing power, and a typical printer wear until a printer has its purchase price, and move material prices and custom printer costs from the old calculator onto your consumables and printers when you upgrade; quotes no longer add the old flat hourly and per-plate charges, so upgraded quotes may come out lower.
- 0c18cea: Regroup settings by task into pages that save as you edit, and add printers, equipment, resins, filaments with their colours, and wear parts for each printer model from searchable catalogues, so that you only fill in prices and what you own.
- 0c18cea: Add optional usage and stock tracking in General settings that asks what each print used as it moves into printing or finishing, then keeps stock and reorder levels, wear-part maintenance, each print's actual cost, and spend per currency, so that you know what to buy and what jobs really cost.

### Patch Changes

- 0c18cea: Shorten the onboarding quest, open dialogs full screen on phones, and load printer and material catalogues only when they are needed, so that the app is quicker to learn and lighter on small devices.

## 1.52.2

### Patch Changes

- 36a6eee: Require a configured public URL for account emails, protect workspace credentials and membership, and limit upload and model processing resources.

## 1.52.1

### Patch Changes

- 228950d: Free a failed upload's slot right away and explain when a file was moved or changed mid-upload, so that one failed file no longer blocks the rest with a misleading "too many uploads in progress" error.

## 1.52.0

### Minor Changes

- 6944ef0: Serve STL Quest under a subpath of another site by setting `BASE_PATH`, such as `/stlquest`, so that a reverse proxy can route to it by path instead of by hostname.

## 1.51.0

### Minor Changes

- 38b8225: Add Formlabs resin presets and the missing Phrozen printers, and suggest the closest printers when a search has no exact match so that more fleets find their exact machines and materials.
- 38b8225: Keep the resins, filaments, and wear parts you buy in a consumables library, give each printer its own costs, and see what a print would cost on each printer so that operators can pick the cheapest machine for a job.

## 1.50.1

### Patch Changes

- 84876c8: Use Formlabs printer, wash, and cure power ratings in the price calculator and serve smaller printer pictures so that Formlabs cost estimates match the hardware and the printer picker loads faster.

## 1.50.0

### Minor Changes

- 6db84d5: Add Formlabs resin printers and the latest community printer models to the printer presets so that more fleets can pick their exact machines with pictures.
- 7f75acc: Bring workspace, account, server, and about settings into one Settings hub with a grouped menu, and replace the side rail with a bottom navigation bar on phones so every page gets the full screen width.

## 1.49.1

### Patch Changes

- 20dc4e1: Preserve verification status and sign-in state when confirming email changes.

## 1.49.0

### Minor Changes

- 705b193: Allow super admins to add existing users without invitation links from workspace details or member settings, and remove members from workspace details.

## 1.48.0

### Minor Changes

- d52361a: Allow new accounts to be created on OIDC sign-in, configurable in the OIDC setup dialog or with `AUTH_OIDC_ALLOW_SIGNUP`, so that people can join through single sign-on without a separate sign-up step.

### Patch Changes

- d52361a: Show loading, success, and actionable failure feedback with error codes when testing sign-in providers.
- d52361a: Show a generic message when SSO sign-in or account creation fails so that users can retry with a short error code and no provider descriptions.

## 1.47.3

### Patch Changes

- e0a2f3f: Show an error on the sign-in screen when the browser cannot reach the server, so that the sign-in buttons do not stay disabled until a page reload.

## 1.47.2

### Patch Changes

- 32f0b99: Reject a corrupt binary STL in the 3D viewer before it reads the triangle count, so that a bad file shows "can't display this model" and does not try to reserve gigabytes of memory.

## 1.47.1

### Patch Changes

- fdf7210: Refresh the board while a print still works out its estimate, so that the estimate and thumbnail appear even when a proxy blocks live updates.
- c8629d2: Keep the last known update notice after a failed release check and retry failed checks sooner, so that a GitHub rate limit or outage does not hide the notice for 12 hours.
- 9ffb455: Bundle Caddy and Centrifugo built with patched x/net and klauspost/compress, so that the container image clears the HIGH-severity advisories CVE-2026-78661 and GO-2026-6865.

## 1.47.0

### Minor Changes

- e5f01da: Show STL Quest in French and German as well as English, following each person's browser or the language they choose under Account, so that requesters who don't read English can submit and follow their prints.

## 1.46.1

### Patch Changes

- e3eb00e: Patch the browser-translation guard once per page instead of on every navigation, so that long sessions stop stacking wrappers around DOM methods.

## 1.46.0

### Minor Changes

- a002cff: Add a light theme, chosen under Account > Appearance or matched to the system setting, so that STL Quest fits in alongside other light-mode apps.

## 1.45.5

### Patch Changes

- 5ca959f: Show MakerWorld covers larger than 5 MB on the board and in the print dialog, so that a link-only print no longer shows a broken placeholder.

## 1.45.4

### Patch Changes

- 75a49a2: Close the connection to a hosted workspace's mail server when it runs past the 20-second limit, so that a slow server cannot keep connections open after the send has failed.

## 1.45.3

### Patch Changes

- 2d3e1b3: Report a hosted workspace's storage or mail server host that does not exist with the same error as one on a private network, so that the error no longer reveals which internal hostnames exist.

## 1.45.2

### Patch Changes

- 7b2d632: Close idle connections to a hosted workspace's S3 or WebDAV storage after five seconds, so that a storage server that never hangs up cannot keep connections open on the hosted service.

## 1.45.1

### Patch Changes

- c7766dc: Leave the workspace logo off emails whose custom template does not show it, so that recipients no longer see it as a stray attachment.
- c7766dc: Limit custom email templates to 50 placeholders so that one template cannot make every email it sends grow without bound.
- c7766dc: List at most 50 requests in a print-ready email and count the rest, so that a large batch reaching Ready still sends a readable email of bounded size.
- c7766dc: Cut account names to 100 characters whenever an account is created or renamed, including through sign-in providers and direct API calls, and when a print-ready email uses one, so that no name can make an email arbitrarily large.

## 1.45.0

### Minor Changes

- 04baf5a: Let workspaces that send through their own mail server write their own subject and HTML for invitations and print-ready emails, with placeholders for the requester's name, the ready prints, the link, and the logo, so that emails match the shop's own design.
- dead628: Let each workspace send its invitations and print-ready emails through its own mail server from the Email settings, so that print shops on the hosted service can send from their own domain.

### Patch Changes

- c576301: Refuse S3 and WebDAV storage endpoints on private network addresses on the hosted service, so that a workspace cannot use storage settings to reach internal services.
- dead628: Keep a saved SMTP password only when the host and username are unchanged, so that pointing the mail settings at another server cannot send it the stored password.

## 1.44.0

### Minor Changes

- 444f7e8: Send invitations and print-ready emails in a branded layout with an optional workspace logo, sender name, and reply-to address, set from the new Email settings tab, so that emails from a print shop look like they come from it.

## 1.43.1

### Patch Changes

- f1bd3bd: Keep the app working when the browser translates the page, so that a button whose label changes no longer replaces the page with "Something went wrong".

## 1.43.0

### Minor Changes

- 54ac5ee: Choose a display currency for the print calculator, so that quotes and request cost estimates show your local currency instead of euros.

### Patch Changes

- 8467fea: Ship the bundled Caddy rebuilt with go-jose 4.1.6, so that the container picks up the fix for a high-severity JWK-parsing vulnerability.

## 1.42.0

### Minor Changes

- cba74f5: Show signed-out visitors to the hosted service the STL Quest landing page at `/`, with sign-in at `/sign-in`, so that one address serves both the product page and the app; self-hosted installs keep their sign-in and setup screen at `/`.

## 1.41.1

### Patch Changes

- 512fe07: Ask search engines not to index STL Quest pages and describe the app in link previews, so that private queues stay out of search results and shared invitation links unfurl with a summary.

## 1.41.0

### Minor Changes

- 9209c9d: Add an option to download one file per copy from board cards and selections so that the archive drops straight into a slicer.

## 1.40.20

### Patch Changes

- 344053e: Keep single sign-on restricted to the configured provider if startup discovery fails.

## 1.40.19

### Patch Changes

- 2c1cd53: Open print details at the top in a compact two-column layout with actions always in reach, and show My requests as board-style cards so they match the rest of the board.

## 1.40.18

### Patch Changes

- 23a3741: Explain uploads that a proxy or firewall blocks and stop reporting expected upload rejections as errors, so that people know to ask their server admin to allow upload traffic.
- dce8a66: Ship the bundled Caddy and Centrifugo rebuilt with Go 1.26.10 and patched compression code, so that the container no longer carries known high-severity vulnerabilities.

## 1.40.17

### Patch Changes

- 8dc171b: Stop reporting the bare "Script error." that browser-injected scripts raise, so taps in Firefox for iOS and pages with browser extensions no longer open error-tracking issues that carry no detail.

## 1.40.16

### Patch Changes

- 4fe32a9: Update upload storage and XML metadata parsing dependencies.

## 1.40.15

### Patch Changes

- 1a1bf4e: Finish recovering an interrupted upload when local storage already holds the identical published file, so that one stuck upload no longer keeps workspace storage unavailable.

## 1.40.14

### Patch Changes

- 8971473: Update application dependencies and keep printer search results readable on narrow screens.

## 1.40.13

### Patch Changes

- aba79c6: Download models whose file names contain non-Latin characters, so that those downloads no longer fail with a server error.
- aba79c6: Log why a print's source image could not be loaded, so that failing cover images can be diagnosed.
- aba79c6: Record unexpected upload failures in the server logs without sending their raw detail to the browser, so that failed uploads can be diagnosed.
- aba79c6: Reject request paths with malformed percent-encoding with a 400, so that a single bad request can no longer crash the server.
- aba79c6: Free upload slots held by cancelled uploads and by uploads that stopped making progress, so that a few failed uploads no longer block new uploads for a day.

## 1.40.12

### Patch Changes

- 281881a: Stop reloading the page and showing "STL Quest couldn’t finish loading" when a script that is not part of STL Quest, such as one from a browser extension, fails to load, so that sign-up and invite pages no longer reload or keep a false error notice.

## 1.40.11

### Patch Changes

- d89ebef: Stream large batch downloads one model at a time and release storage connections when a download is cancelled, so that downloading a whole queue no longer hangs and thumbnails keep loading.

## 1.40.10

### Patch Changes

- 7de9947: Send the public https callback URL to OAuth and OpenID Connect providers behind a TLS-terminating reverse proxy, so that sign-in works without `BETTER_AUTH_URL`.
- 7de9947: Update bundled Caddy and Centrifugo binaries to fix denial-of-service vulnerabilities.

## 1.40.9

### Patch Changes

- ca9a99b: Keep analytics initialized across sign-in, sign-out, and workspace changes so that normal navigation does not produce duplicate initialization warnings.

## 1.40.8

### Patch Changes

- 41ad67c: Skip the startup asset layout cleanup for empty workspaces that have no storage folder yet, so that the server stops logging a warning for each of them on every restart.

## 1.40.7

### Patch Changes

- 0d54235: Label a model's thumbnail placeholder with its actual format (STL, 3MF, or OBJ) so that 3MF and OBJ prints no longer read as STL before their thumbnail is ready.

## 1.40.6

### Patch Changes

- 0d94d0b: Tell browser tabs left open across an update to refresh when they call something the update removed, so that the change is not silently dropped.

## 1.40.5

### Patch Changes

- 6ad9c7c: Reject the second of two simultaneous moves or deletes of the same board card on PostgreSQL, so that its copies are never duplicated or left out of step with its tags.

## 1.40.4

### Patch Changes

- d7a884a: Move only a multi-tag card's own copies and tags, and let a Ctrl/Cmd-click deselect a card its tag selected, so that other cards keep their tags and selections count each card once.

## 1.40.3

### Patch Changes

- 69d688d: Delete only a multi-tag card's own copies and tags, and allow deleting several cards of the same print in one selection, so that other cards keep their tags.

## 1.40.2

### Patch Changes

- 7148b05: Keep workspace names within 80 characters, shortening personal workspace names taken from long account names, so owners can always type the name to delete a workspace.

## 1.40.1

### Patch Changes

- 7dfc8f8: Delete only the copies on the card you delete from the board, so that deleting an untagged card keeps the tags on that print's tagged copies, and deleting a tagged card leaves the tag on copies in other stages.

## 1.40.0

### Minor Changes

- a4a9e96: Let super admins delete any workspace from **Super Admin → Workspaces** after typing its name, so that abandoned or unwanted workspaces can be removed without deleting their owners; members using it are moved to another workspace, and deleting a workspace on included storage now returns its usage to the owner's allowance.

## 1.39.4

### Patch Changes

- 2364a70: Show each tag in the tag picker as on all, some, or none of the selected copies, count only the copies on the selected untagged card, and reject tag moves that would nest two tags inside each other, so that untagging a selection leaves unselected copies tagged and concurrent moves never create a tag loop.

## 1.39.3

### Patch Changes

- abda252: Fit the Printers, Members, and super-admin Users and Workspaces tables at every screen width so that phones show printers as labelled cards, tablets and laptops no longer scroll tables sideways, and the owner's row no longer opens an empty actions menu.

## 1.39.2

### Patch Changes

- 2ad03d3: Keep included storage usage exact when a workspace's storage moves to another owner while files are being uploaded or removed, so that the new owner is not charged for space they no longer use.

## 1.39.1

### Patch Changes

- 52256ef: Hand a co-owned workspace's included storage to a remaining owner when the account that claimed it is deleted, so that the workspace keeps accepting uploads.
- acbf40e: Read large ASCII STL models with a fraction of the memory and accept ASCII STL files with non-English solid names, so that these uploads get thumbnails, estimates, and printer fit instead of failing.
- f69f857: Fit the Members and super-admin Users and Workspaces tables on narrow phone screens so that the search box stays usable and every row's actions stay within reach without scrolling sideways.
- 19199e9: Reject OpenID Connect issuers whose discovery document names a different issuer, so that sign-in only trusts tokens from the configured identity provider; an existing provider with a mismatched issuer stops offering sign-in until its issuer is set to the `issuer` its discovery document publishes.
- 1df9f3f: Reload once when part of the app fails to download during page load, and offer a refresh if it keeps failing or a later download fails, so that a deploy or a flaky connection no longer leaves a page that never responds.
- 97de600: Retry storage that was unavailable at startup, and thumbnails and estimates that failed during a long storage outage, once storage is healthy again, so that affected workspaces and prints recover without restarting STL Quest.
- 8ddbb47: Add or remove tags on only the selected copies of a print, and reject a tag name that a tag with the same parent already uses in any letter case, so that tagging part of a stack leaves the other copies unchanged and every tag path stays distinct.

## 1.39.0

### Minor Changes

- b4a6ea2: Show when each member was last active in the workspace on the Members settings page so that owners and admins can spot inactive members before removing them.

## 1.38.0

### Minor Changes

- 3db7fd7: Archive Ready prints automatically after a chosen number of days so that finished work leaves the board without manual cleanup.

## 1.37.0

### Minor Changes

- 94b076c: Email requesters when copies of their prints reach Ready, so that they know to collect them without watching the board, and let each member turn these emails off from their account settings.

## 1.36.2

### Patch Changes

- 2a61f2d: Retry model thumbnails and estimates after a brief storage failure so that prints no longer stay on "working out the estimate" or a placeholder until the server restarts.

## 1.36.1

### Patch Changes

- ed12934: Read large OBJ models with a fraction of the memory and stop showing "Checking printer fit" for models that can't be read, so that big OBJ uploads get thumbnails, estimates, and printer fit instead of failing.

## 1.36.0

### Minor Changes

- 036ffb6: Add or remove tags on selected prints across several stages at once, so that a selection spanning the board is tagged in one step.

## 1.35.0

### Minor Changes

- 8337803: Show admins an estimated cost on request details from the saved calculator setup, with a link that opens the calculator prefilled so that quoting a request no longer means retyping its estimate.

## 1.34.0

### Minor Changes

- 4d58c5b: Open My requests from the board to see every one of your prints in one list, with the stage each copy is in, where queued prints sit in your queue, and the estimated print time per copy.

## 1.33.0

### Minor Changes

- 514ec38: Delete user accounts from Super Admin → Users, so that operators can remove an account together with its requests and the workspaces where it is the only member.

## 1.32.0

### Minor Changes

- 615470b: Add OpenID Connect sign-in so that self-hosted teams can use their own identity provider, such as Authentik or Keycloak.

## 1.31.0

### Minor Changes

- 065855b: Let super admins turn off self-signup so that only invited people and accounts created by an admin can join an internet-facing instance.

## 1.30.1

### Patch Changes

- 8f505e9: Keep realtime connections authenticated through the shared runtime.

## 1.30.0

### Minor Changes

- bfd585e: Upload and preview OBJ models alongside STL and 3MF files.

## 1.29.0

### Minor Changes

- 37116ea: Set request visibility per member from Members, so a workspace can scope individual requesters to their own prints without switching the whole board to private.

### Patch Changes

- 0b04657: Discard duplicate browser reports for server-function failures so that unrelated server errors no longer share one client-side issue.
- 1236113: Stop expected storage folder and destination validation messages from being reported as application errors, so telemetry no longer records a fault when the settings screen has already explained the problem.
- 731e528: Show unavailable workspace storage and its recovery guidance in Diagnostics so administrators can fix persistent failures.

## 1.28.4

### Patch Changes

- 46ba2a2: Bound realtime retries and drain pending notifications within the shutdown deadline.
  Cancel uploads while resumable-upload discovery is still running.
  Add browser and server observability with RPC traces, metrics, service identity, and deployment source maps.

## 1.28.3

### Patch Changes

- 6e6ba78: Keep existing sign-ins working after the Better Auth patch upgrade.

## 1.28.2

### Patch Changes

- 9e140af: Show the viewer's terminal "can't display this model" state for a corrupt or non-STL file, instead of a retry button that can never load the same bytes.

## 1.28.1

### Patch Changes

- 479482e: Update authentication, storage, and container dependencies so that known vulnerabilities in the published image and installed packages are resolved.

## 1.28.0

### Minor Changes

- 4c30313: Add a private resin and FDM print calculator with sourced resin, country electricity, printer, and accessory presets plus saved pricing defaults.

### Patch Changes

- 2871b6b: Separate anonymous telemetry by app version, deployment type, and workspace so that queue health reports compare related activity.

## 1.27.1

### Patch Changes

- db51357: Reserve the accent colour for the button that adds prints, so the upload dialog's mode toggle no longer competes with the action that submits it.
- db51357: Mark the workspace danger zone in red rather than the same blueprint frame every other settings section uses, so a destructive area is not styled like an ordinary one.
- db51357: Draw requester chips and tag dots from a fixed palette tuned to the interface, so a generated colour can no longer collide with a stage dot or the blueprint linework it has to be told apart from.
- db51357: Show initials in the requester's own colour instead of a Gravatar identicon when someone has no Gravatar, so a board of members reads as one interface rather than a row of unrelated generated images.
- db51357: Fade the settings tabs when they scroll off a narrow screen, so Storage no longer looks missing.
- db51357: Keep a print's full name readable on a phone by shrinking its thumbnail, dropping the requester avatar, and wrapping its estimate instead of truncating the name.

## 1.27.0

### Minor Changes

- 9b889ab: Add link-only print requests with cover previews from MakerWorld, Printables, MyMiniFactory, Cults3D and Thingiverse, readable request details, and notes on board cards so that prints found on the web are easier to queue and review.
- 9b889ab: Drop a model file onto an open print to stage it on that card, instead of opening the add dialog and creating a second print.
- 9b889ab: Replace the model file on a print from its edit form, so a tweaked STL or 3MF takes the place of the original without losing the card's queue position, tags, notes, or history.
- 9b889ab: Attach a model file to a print saved from a link so that the request becomes printable without losing its queue position, tags, notes, or history.

### Patch Changes

- 9b889ab: Repaint a print's thumbnail, viewer, and download link after its model is replaced, instead of serving the browser's year-old cached copy of the file that was swapped out.
- 9b889ab: Store link preview covers in workspace storage on first view so that boards stop refetching them from the source site on every cold load.

## 1.26.4

### Patch Changes

- f4a8f0c: Keep newly assigned tags visible after concurrent board moves settle.

## 1.26.3

### Patch Changes

- 1c8d2ab: Revoke active sessions after password resets and isolate analytics identities.

## 1.26.2

### Patch Changes

- dcb883d: Harden social sign-in configuration while preserving encrypted OAuth token storage.

## 1.26.1

### Patch Changes

- 4b1a7de: Fix the board's long-press context menu on Android Chrome, where the browser's native drag gesture was winning the race and picking up the card instead.

## 1.26.0

### Minor Changes

- bce52d5: Add search, filtering, and sorting to the archive page, and virtualize its list so large archives stay fast to scroll, so finding an old print no longer means scrolling through everything.

## 1.25.1

### Patch Changes

- 8e5c0e0: Fix archiving a large selection failing with a validation error, and vertically center the archive page's loading state to match the board.

## 1.25.0

### Minor Changes

- 579b80b: Add print archiving: right-click a print on the board and choose Archive to move it out of sight without losing its stage, files, or history, then restore it from the new Archive view in the sidebar.

## 1.24.5

### Patch Changes

- e556956: Send PostHog analytics through `/t` instead of `/ingest`, so ad-blocker lists that block that literal path segment no longer silence telemetry.

## 1.24.4

### Patch Changes

- fbf4605: Show a clear terminal message instead of a retry that cannot work when the viewer cannot read a 3MF or STL file, and keep the real parse failure so unsupported 3MF features are diagnosable.

## 1.24.3

### Patch Changes

- 88d7503: Name the timed-out request in cloud storage timeout errors so storage failures are easier to diagnose.

## 1.24.2

### Patch Changes

- cf2bcdc: Backfill missing print-estimate geometry and report its progress in diagnostics.

## 1.24.1

### Patch Changes

- dd7ea87: Rebuild bundled runtime binaries with a patched Go toolchain and scan production containers before release.

## 1.24.0

### Minor Changes

- ce11de0: Estimate print time and material from uploaded model geometry, with editable values when the approximation needs adjustment.

## 1.23.1

### Patch Changes

- e1ac4ec: Capture browser interaction analytics (clicks, form submissions) with element text and attribute values masked, so no request or workspace content is sent, and stop capturing browser console errors as exceptions.

## 1.23.0

### Minor Changes

- e35eb79: Add deployment-wide user, workspace, and hosted plan and storage usage views so that super admins can assess product value and investigate account health without changing data.
- cd91eec: Accept 3MF model uploads, optionally split multi-item builds into independent requests, and generate previews for them.

### Patch Changes

- a7525af: Run board card menu actions reliably when prints are selected, so downloading STLs no longer silently does nothing.
- 2108717: Honor the `PORT` environment variable for the container web interface.
- 071f905: Fail cleanly on truncated or corrupt STL uploads so asset generation records a controlled failure instead of a server error.
- 5c7766f: Publish and deploy release images by immutable digest.
- 1d1f723: Keep the storage connect and test-connection buttons clickable while a connection is in progress, so a repeat click retries instead of doing nothing.

## 1.22.2

### Patch Changes

- 7f6e135: Move every selected print when dragging a column selection.

## 1.22.1

### Patch Changes

- 16e46a7: Select every visible print in a board column by clicking its header.
- 7a3090a: Apply board context-menu actions to the whole selection when permitted.

## 1.22.0

### Minor Changes

- cf47965: Archive and restore printers with print history using automatically saved settings without reassigning existing work.
  Keep batch move dialogs responsive while earlier moves finish in the background.

### Patch Changes

- 8494a49: Show the delete action on queued print menus for the person who requested them.

## 1.21.5

### Patch Changes

- c5727ac: Use shared PostHog defaults and keep account identity synchronized automatically.

## 1.21.4

### Patch Changes

- 2db6c72: Start distributed deployments when the application data volume is read-only.

## 1.21.3

### Patch Changes

- a455195: Patch bundled realtime and proxy binaries so container releases pass security scanning.

## 1.21.2

### Patch Changes

- 3061c1e: Deliver live updates and board presence consistently through the bundled realtime service.

## 1.21.1

### Patch Changes

- 117891a: Move bulk-selected cards between board columns immediately while the server saves the change.

## 1.21.0

### Minor Changes

- 55c4b0a: Select every matching copy by clicking a print card's tag, or drag the tag to move them to another stage.

### Patch Changes

- 85308a5: Keep copies with different tags separate on the board and show only matching copies when filtering by tag.

## 1.20.8

### Patch Changes

- 2bbcc43: Keep unchanged copies still when dropping a request in another board column.
- 38baf4e: Return to the tag list after creating a tag and close the tag manager after saving an edit.
- 28fbeef: Use slim, theme-matched scrollbars on boards and dialogs so that the interface looks consistent across operating systems.

## 1.20.7

### Patch Changes

- 00efe0c: Close the card dialog after moving queued copies so that the updated board is immediately visible.
- 3713ac8: Refresh the board immediately after changes so that moves, deletions, repeats, and tag updates appear without reloading.

## 1.20.6

### Patch Changes

- bd32956: Print every selected request again when using the context menu.

## 1.20.5

### Patch Changes

- 8f0b9cb: Keep split copies in other stages unselected so that bulk tag actions remain available.

## 1.20.4

### Patch Changes

- 41f346d: Fix copy buttons throwing and doing nothing on self-hosted installs served over plain HTTP by feature-detecting the Clipboard API and falling back to a legacy copy path.

## 1.20.3

### Patch Changes

- 08709b9: Improve tag placement and editing so that card tags avoid the scrollbar, dialog headings render fully, and the tag input stays focused between entries.

## 1.20.2

### Patch Changes

- ceefeae: Tell viewers whose browser can't display WebGL that 3D preview needs WebGL, instead of showing a retryable "couldn't load this model" that can never succeed.

## 1.20.1

### Patch Changes

- 03aa519: Move every selected copy during drag and drop unless Alt or Option is held to choose quantities.

## 1.20.0

### Minor Changes

- 9a969a6: Add hierarchical tags that stay attached to prints as they move through the board.

### Patch Changes

- aa2e126: Move card tag indicators outside the corner and show only each tag name in its tooltip.

## 1.19.0

### Minor Changes

- c23b227: Complete an interactive STL Quest across the app to learn workflows, earn XP, and celebrate your progress.

## 1.18.0

### Minor Changes

- a6f9f2c: Create a new print request from any existing card with Print again so that previous progress remains unchanged.

## 1.17.0

### Minor Changes

- 3aaf12e: Tell rate-limited and errored sign-ins apart from wrong passwords so that a stuck user is told to wait or points at their administrator instead of being repeatedly told their password is incorrect, and record anonymous sign-in-failure and password-reset-request telemetry.

## 1.16.0

### Minor Changes

- d19bf12: Select cards across multiple board columns so that you can download, move, or delete them together.

## 1.15.2

### Patch Changes

- 0029897: Allow selecting and moving multiple prints within a print group.

## 1.15.1

### Patch Changes

- e9029f4: Move all copies when dragging a stack between board stages or group boundaries, or hold Alt or Option to choose how many to move.

## 1.15.0

### Minor Changes

- 4b9d474: Move a chosen number of queued copies from print details, and download one or many selected STLs from the board menu.

## 1.14.9

### Patch Changes

- 93ad4aa: Close print deletion confirmations immediately while the deletion completes in the background.

## 1.14.8

### Patch Changes

- 69e67d7: Return a handled 409 when an admin lowers a request's quantity below the copies already in progress, so the reason shows in the editor instead of surfacing as a server error and filing duplicate error-tracking issues.

## 1.14.7

### Patch Changes

- dd2bf47: Report workflow telemetry per completed operation so that queue, upload, download, printer, and storage usage is measured accurately.

## 1.14.6

### Patch Changes

- 4af8a6d: Allow an owner to create multiple workspaces with the same display name.
- a96769c: Clarify that included model storage comes from the account plan and is shared across all workspaces.
- d4fef1b: Open the board after creating or switching workspaces so that each workspace starts from a consistent view.

## 1.14.5

### Patch Changes

- 43af646: Keep a workspace bootable when its storage recovery lease cannot be acquired, degrading to the storage-not-ready state and retrying later instead of failing the whole workspace runtime.

## 1.14.4

### Patch Changes

- a55c98b: Hide disabled password, Google, and Discord methods from authentication forms immediately after their settings change.

## 1.14.3

### Patch Changes

- bc14b57: Stop reporting the STL viewer's in-flight model download as an error when it is aborted by navigating away, reloading, or closing the request modal, so that a benign browser-initiated abort no longer pollutes error tracking.

## 1.14.2

### Patch Changes

- f8c0c76: Keep included storage available while upgrading workspaces with more than 100 stored entries.

## 1.14.1

### Patch Changes

- ce3e4f6: Delete a request whose cloud storage file has already been removed instead of failing the board action, so that a file that vanishes mid-delete no longer surfaces an error.

## 1.14.0

### Minor Changes

- 5f4801a: Create and migrate cloud workspace folders automatically, placing generated asset folders beside models so that storage is easier to browse.

## 1.13.2

### Patch Changes

- 638677a: Disable a configured cloud storage provider without removing its credentials so that unavailable integrations can be taken out of service safely.

## 1.13.1

### Patch Changes

- dd398b5: Return to the selected cloud storage provider after connecting an account so that you can finish choosing its folder.

## 1.13.0

### Minor Changes

- cc09b09: Connect Box storage so that workspaces can keep models in their Box account.

## 1.12.0

### Minor Changes

- 3ae312e: Show what your plan is actually doing on the account page: when it renews or ends, and how the shared storage allowance is split across your workspaces.

### Patch Changes

- 98ad692: Clarify OAuth setup, show public HTTPS callback URLs behind proxies, require social providers to be retested after credential changes, and derive local-folder availability from the deployment mode.

## 1.11.4

### Patch Changes

- c63f0fe: Stop reporting an over-quota storage migration as an application error, so an expected "you're over your storage quota" failure no longer opens a new error-tracking issue each time.

## 1.11.3

### Patch Changes

- e99de3a: Skip payment method collection when a coupon makes checkout free.

## 1.11.2

### Patch Changes

- 6cbd373: Recover from a stalled model load in the request viewer, so a slow file read shows a retryable error instead of leaving the modal stuck on "loading model…".

## 1.11.1

### Patch Changes

- 36bd39d: Accept promotion codes at checkout, so a discount code you've been given can actually be entered before you pay.

## 1.11.0

### Minor Changes

- 2c8ca52: Offer a plan upgrade from the storage indicator and from uploads that run out of room, and link the plan from the account menu, so hitting a storage limit no longer means hunting for where to fix it.

## 1.10.1

### Patch Changes

- 012391a: Allow Stripe Checkout to create pending subscriptions without supplying timestamps.

## 1.10.0

### Minor Changes

- e3dfcc0: Add hosted Supporter and Pro storage plans with Stripe Managed Payments so accounts can keep uploading as their libraries grow.

## 1.9.4

### Patch Changes

- 6688b83: Keep deleted copies off the board when live updates skip an intermediate move state.

## 1.9.3

### Patch Changes

- 358aa12: Tell operators that a storage migration onto managed hosted storage failed because it would exceed the storage quota, so that they know to free up space or raise the quota and retry.

## 1.9.2

### Patch Changes

- 4cca887: Refresh storage across every app instance immediately after workspace storage changes.

## 1.9.1

### Patch Changes

- 77794c9: Show the actual storage failure when a migration cannot copy a file.

## 1.9.0

### Minor Changes

- b943008: Show account dates, recent activity, and workspace counts in a configurable admin users table.

## 1.8.0

### Minor Changes

- 190ef8b: Offer hosted accounts 1 GB of included storage shared across three owned workspaces so that users can start uploading without configuring a provider.

## 1.7.3

### Patch Changes

- c959ed6: Show a loading indicator while each model thumbnail is waiting for storage.

## 1.7.2

### Patch Changes

- 548e6a6: Keep remote models, previews, and thumbnails loading when storage connections are slow or briefly unavailable.

## 1.7.1

### Patch Changes

- 5df7730: Stop creating anonymous app volumes so that distributed deployments can run without `/data` or `/prints` mounts.

## 1.7.0

### Minor Changes

- ce6bd8b: Add a PostgreSQL, Redis-compatible, and S3-backed distributed mode for multi-replica cloud deployments.

## 1.6.4

### Patch Changes

- 98bf1df: Keep deployments healthy when workspace storage is unavailable so that an offline remote server cannot block an upgrade.
- 18b502d: Let super admins control whether workspaces can use local folder storage.

## 1.6.3

### Patch Changes

- e8a588b: Prevent WebDAV trash cleanup timeouts and expected database migration notices during startup.

## 1.6.2

### Patch Changes

- e4bae65: Improve storage migrations with partial WebDAV transfers, actionable limit errors, and clear paused-upload guidance.
- e4bae65: Standardize the default self-hosted web interface port on 30455 across Docker, TrueNAS, and Unraid.

## 1.6.1

### Patch Changes

- de8b63b: Show sign-in methods and two-factor authentication as the same kind of row used everywhere else in settings, each with a badge stating its real state.
- de8b63b: Spell out what deleting prints, changing your password, removing a member, and turning off two-factor authentication actually do, so the consequence is visible before you confirm rather than after.
- de8b63b: Say what went wrong when creating a workspace, deleting a print group, or opening a server folder that cannot be read, each of which used to fail with no explanation at all.
- de8b63b: Report a failed setting, upload, or board action in the view that caused it, naming what to check before the server's own wording, instead of a toast that disappears before it can be read.

## 1.6.0

### Minor Changes

- 39f5bb6: Connect your own Dropbox, Google Drive, or OneDrive account to a workspace, so that models land in storage the workspace owner controls instead of a single account shared across the deployment. A super admin registers each provider's app once, from Integrations or from storage setup itself, and only providers they have set up are offered. Any connection already in use moves to the workspace using it.
- 39f5bb6: Go back to the storage step from the printer step during setup and switch provider, or keep the location already saved, so that a storage choice made early is not final.
- 39f5bb6: Choose storage from a guided picker that recommends this server's folder as a one-click option and says what every other provider needs before you commit to it, so that first-run setup finishes before it starts feeling like work.

### Patch Changes

- 39f5bb6: Group each storage form into labelled sections with the hints and examples every field was missing, and show the exact destination the settings add up to, so that connecting storage takes less guesswork.
- 39f5bb6: Read every deployment integration as one list of rows with its current state, and set each one up through a dialog that shows the steps, the addresses to copy, and any failure in place.
- 39f5bb6: Set up every workspace through the same two steps named after that workspace, instead of a new account landing on "step 3 of 4" of a sequence that counted screens it had already passed.
- 39f5bb6: Decide what happens to files already in a storage location through one dialog that names the consequence of each choice and asks you to acknowledge a deletion, so that switching storage no longer hides the irreversible option behind a second prompt.
- 39f5bb6: Present the printer setup step like the storage step, opening with the preset catalogue, marking models already in your list, and reporting a failed save in place.
- 39f5bb6: Remember that printer setup was skipped, so reloading the board no longer drops you back into the printer step.
- 39f5bb6: Report storage problems in the form itself, leading with what to check for that provider and keeping the server's own message as a detail line.

## 1.5.7

### Patch Changes

- de9774a: Allow navigating away during storage migrations and automatically retry transient storage failures.

## 1.5.6

### Patch Changes

- 586012e: Retry transient gateway errors from WebDAV and other non-S3 storage backends during a migration, so a temporary 502 no longer aborts the whole run.

## 1.5.5

### Patch Changes

- 22ec856: Persist completed storage migrations, test destinations before switching, and review whether to keep or replace all contents in the selected folder.

## 1.5.4

### Patch Changes

- 2371a91: Let workspaces with unavailable storage load into recovery guidance and report route failures to Error Tracking.

## 1.5.3

### Patch Changes

- aed4454: Improve anonymous production diagnostics while preventing filenames and filesystem paths from appearing in server logs.
- 441319d: Report unexpected server errors and replace empty failure details with recovery guidance.

## 1.5.2

### Patch Changes

- 025abd7: Delete and move print cards cleanly when the model file is already missing from storage, instead of surfacing a raw server error in the browser.

## 1.5.1

### Patch Changes

- 89559a3: Report workspace membership and print group changes in anonymous telemetry so that product health monitoring covers more administrative workflows.

## 1.5.0

### Minor Changes

- 5a572ce: Record privacy-protected sessions so that usability problems can be diagnosed without exposing requester identities.

### Patch Changes

- eaa5b96: Remove deleted requests from the queue immediately so that slow storage cleanup does not block the interface.

## 1.4.1

### Patch Changes

- 8ecba24: Use one consistent tagline across the app and deployment listings.

## 1.4.0

### Minor Changes

- 229b1e8: Choose PostgreSQL at deployment time so that hosted installations can use a scalable database service.

## 1.3.1

### Patch Changes

- 017ffa0: Move every selected request when dragging the selection into a print group.

## 1.3.0

### Minor Changes

- 77d12f1: Give print groups persistent colors and collapsible contents so that busy boards are easier to scan.

### Patch Changes

- 8ec476d: Render every STL model in the same visible grey regardless of embedded facet colors or invalid normals.

## 1.2.0

### Minor Changes

- cfd58d6: Group prepared prints so that an entire plate can move through production together.

## 1.1.22

### Patch Changes

- 09b96f2: Select, move, or delete card copies from context menus on any device without affecting copies in other stages.

## 1.1.21

### Patch Changes

- c84b252: Show requester avatars and live board presence to everyone when request visibility is shared.

## 1.1.20

### Patch Changes

- 2b87f30: Show each requester’s avatar on queue cards instead of repeating their name.

## 1.1.19

### Patch Changes

- dcf3156: Make repeated request deletions complete quietly so that fast duplicate clicks do not show an error.

## 1.1.18

### Patch Changes

- 40492ae: Keep uploaded models at stable paths so that board moves remain fast and reliable across every storage provider.

## 1.1.17

### Patch Changes

- 277c9d5: Move files reliably through proxied WebDAV servers so that TrueNAS storage works behind Cloudflare Tunnel without custom proxy rules.

## 1.1.16

### Patch Changes

- 9fce1fc: Allow printers to be added during onboarding from non-secure local network addresses.

## 1.1.15

### Patch Changes

- 3b943a8: Allow moving a request between columns when it already has copies in the destination.

## 1.1.14

### Patch Changes

- 4178f9d: Keep replacement sessions active when impersonating users over HTTPS.
- 67750b6: Keep authentication cookies secure and user impersonation active on HTTPS deployments.

## 1.1.13

### Patch Changes

- 1890e94: Prevent production builds from serving pages without the application stylesheet.

## 1.1.12

### Patch Changes

- 04750f6: Load the application stylesheet reliably after deployments so that refreshed pages do not briefly appear unstyled.

## 1.1.11

### Patch Changes

- 5827c72: Create a personal workspace only when a user signs in without any existing workspace memberships.
- 0b5463b: Blur email addresses until clicked so that private details stay hidden during screen sharing.

## 1.1.10

### Patch Changes

- ede3915: Keep authenticated saves working through HTTPS proxies and display mutation failures so that actions never fail silently.

## 1.1.9

### Patch Changes

- 6d54b47: Allow hosted deployments to start without explicitly configuring an authentication URL.

## 1.1.8

### Patch Changes

- b038f33: Keep signed-in sessions active behind HTTPS proxies so that authentication completes successfully.

## 1.1.7

### Patch Changes

- 0a03c63: Fix two-factor and social sign-in requests behind HTTPS reverse proxies.
- ed9fc4a: Capture account security, board visibility, and storage administration activity in anonymous product analytics.

## 1.1.6

### Patch Changes

- cc0f2b9: Capture unexpected server errors and structured logs in PostHog so that production failures can be diagnosed.

## 1.1.5

### Patch Changes

- c0018f1: Allow sign-in over direct HTTP connections used by local TrueNAS and other self-hosted installations.

## 1.1.4

### Patch Changes

- c75a3ef: Run Unraid installations as the standard Unraid user so that mounted app data and print folders are writable.

## 1.1.3

### Patch Changes

- 04804f3: Fix TrueNAS and Unraid deployments so that they pull the renamed STL Quest container image.

## 1.1.2

### Patch Changes

- beec819: Improve update notifications, GitHub links, and Cloudflare Tunnel guidance for a less disruptive administration and storage setup experience.

## 1.1.1

### Patch Changes

- 21d8711: Preserve access to existing print files after upgrading to workspace storage.
- 25dfd50: Move upgraded installations into workspace-isolated storage automatically on startup.

## 1.1.0

### Minor Changes

- 71812cc: Show workspace admins who is actively viewing the board with live avatar indicators and name tooltips.
- f464a3f: Manage your profile, email address, and linked sign-in methods from the account page so that you can choose how you access STL Quest.

## 1.0.1

### Patch Changes

- 1913490: Simplify startup and configuration handling around STL Quest storage, settings, and previews.

## 1.0.0

### Major Changes

- 15b5fcf: Rename the product to STL Quest, make stl.quest its canonical home, migrate existing database, workspace, local assets, and lease files, and adopt the AGPLv3 license.

## 0.31.0

### Minor Changes

- e959853: Let users explore PrintHub before completing storage and printer setup, while keeping uploads disabled until storage is ready.

## 0.30.1

### Patch Changes

- d614c1f: Refresh the browser favicon after PrintHub upgrades so that updated branding appears without clearing the browser cache.

## 0.30.0

### Minor Changes

- fb2d9bd: Redesign the app around a shop-floor visual identity — request cards render as job tickets, board columns as stations, so the queue reads like a print farm's paper trail instead of a generic kanban board.

## 0.29.1

### Patch Changes

- a83ac29: Show the most recently finished prints first in Ready, using requester priority only when completion times match.

## 0.29.0

### Minor Changes

- a1bd384: Select multiple board requests to move their instances atomically or delete them together.

## 0.28.1

### Patch Changes

- 27d294f: Preserve requester priority when moving prints between production stages so that drop position never changes queue order.
- f5904b9: Generate preview assets for model files up to 1 GiB and prioritize smaller queued models so that they receive thumbnails and dimensions sooner.

## 0.28.0

### Minor Changes

- 2581399: Notify everyone when PrintHub needs a browser refresh and alert super admins when a newer release is available.

## 0.27.3

### Patch Changes

- 22fcb05: Harden account bootstrap, workspace isolation, cloud storage recovery, and asset generation while adding keyboard board controls and retryable loading errors.
- 9b3edb7: Limit hosted local storage to super admin workspaces, separate Admin and Super admin roles, and add remote WebDAV folders for storage on user-owned hardware.

## 0.27.2

### Patch Changes

- aa76449: Keep board sorting and filters within the available screen space and remove ambiguous large and small order sorting choices.

## 0.27.1

### Patch Changes

- bbfe014: Restore role-aware requester priority and round-robin queue sorting so that workspace owners can choose how requesters share the queue.

## 0.27.0

### Minor Changes

- b06b75a: Add a visually distinct Up next production stage so that upcoming prints can be prepared while another job is printing.

## 0.26.1

### Patch Changes

- fc9ab56: Keep modal buttons stable when scrollbars appear on Windows.

## 0.26.0

### Minor Changes

- f654710: Add missing resin printers from Open Resin Alliance definitions so that the catalog includes newer models with transparent artwork.

## 0.25.1

### Patch Changes

- 9a52144: Show human-readable labels for selected requesters and configuration options instead of their stored values.

## 0.25.0

### Minor Changes

- 351a2cb: Focus PrintHub on fair queue ordering and capacity-aware printer assignment that only selects printers whose build volume can fit the model, so that slicers remain responsible for build preparation.

## 0.24.0

### Minor Changes

- 786b515: Add a synchronized catalog of predefined resin and filament printers with searchable build dimensions and available model images.

## 0.23.3

### Patch Changes

- ab802b8: Restore model previews on build plates after compressed preview generation.

## 0.23.2

### Patch Changes

- 8e902c6: Allow compressed model previews to load under the production security policy.

## 0.23.1

### Patch Changes

- da95319: Preserve more model detail in compressed previews without increasing their size.

## 0.23.0

### Minor Changes

- 6a178af: Choose between editable DragonFruit VOXL scenes and 3MF plate exports from one export menu.

## 0.22.0

### Minor Changes

- fb0caa6: Add bulk actions to plan or delete selected queued models.

### Patch Changes

- 2c8f2a9: Expand the build plate planner across the available screen and taller viewports, align board gutters, keep plate height independent from the contents sidebar, and simplify board loading states.

## 0.21.5

### Patch Changes

- a7bcb34: Improve build plate utilization across every planning strategy, guarantee maximum utilization selects the fewest generated layout, and tighten resin footprints using their minimum-area in-plane orientation.

## 0.21.4

### Patch Changes

- 15e6e42: Preload active workspace session data during server rendering so route navigation does not suspend.

## 0.21.3

### Patch Changes

- 6d9d2a4: Give each requester an independent priority list and let admins choose weighted balanced, user-priority, oldest-first, utilization, or tallest-first plate planning.

## 0.21.2

### Patch Changes

- 4b8501e: Choose the available print material automatically when adding prints.

## 0.21.1

### Patch Changes

- 84e8144: Show account creation errors returned by the authentication API and reduce the minimum password length to eight characters.

## 0.21.0

### Minor Changes

- cc97ee8: Add isolated workspaces with per-workspace members, boards, planners, settings, storage, invitations, and session-backed switching that preserves the current URL.

## 0.20.0

### Minor Changes

- 28062bb: Add OAuth-connected Dropbox, Google Drive, and OneDrive storage with guided setup, encrypted refresh tokens, resumable uploads, and background migration support.

## 0.19.1

### Patch Changes

- f98fe00: Keep board cards in their original position when they are dropped on invalid blank space in the same column.

## 0.19.0

### Minor Changes

- 7ead084: Let administrators migrate files between local and S3-compatible storage with guided setup, resumable progress, verification, and cancellation.

## 0.18.0

### Minor Changes

- d4529b7: Add optional authenticator-based two-factor authentication with recovery codes and trusted devices.
- d4529b7: Allocate print copies across compatible printers and show each printer's planned plates without exposing printer targeting to requesters.
- d4529b7: Make printer assignment the source of truth for resin and filament requests, with compatible printer pools, technology-specific material estimates, mixed-fleet planning, and safer printer changes.
- d4529b7: Add guided onboarding, resin-focused production stages, printer assignment, planner filters, automatic model orientation, and clearer self-hosted positioning.
- d4529b7: Let administrators impersonate users for one hour with a persistent control to exit the impersonated session.

### Patch Changes

- d4529b7: Move request ownership and database migrations to Drizzle so profile changes and duplicate names cannot break authorization.

## [0.17.0](https://github.com/richardsolomou/stl.quest/compare/v0.16.0...v0.17.0) (2026-07-13)

### Features

- **planner:** detect pre-supported models ([#15](https://github.com/richardsolomou/stl.quest/issues/15)) ([876867b](https://github.com/richardsolomou/stl.quest/commit/876867b5ac025d540c194020944d73bda73324ac))
- **planner:** export build plates as 3MF ([#17](https://github.com/richardsolomou/stl.quest/issues/17)) ([380a46e](https://github.com/richardsolomou/stl.quest/commit/380a46ec54a53eeec4b860187e8d57db7e9c60fa))

### Bug Fixes

- **ci:** ignore generated changelog formatting ([#18](https://github.com/richardsolomou/stl.quest/issues/18)) ([a3f7592](https://github.com/richardsolomou/stl.quest/commit/a3f7592c0d6d99510a62970025b63a31a3c54474))
