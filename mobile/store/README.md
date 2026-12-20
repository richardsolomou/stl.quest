# Store listing graphics

Every graphic the App Store and Google Play listings need, plus social images. The mobile app is a WebView shell around the hosted web app, so the screenshots are captures of the real web app at phone and tablet sizes. They use the fictional Northside Print Works demo workspace from `scripts/seedPowerUser.ts`: made-up printers, materials, requester names and `example.com` addresses, with no real or personal data.

One script makes all of them. Playwright drives the running app to capture each screen, then renders HTML and CSS pages that add the caption and frame (`templates.ts`). The fonts and colours come from `docs/landing/DESIGN.md`: Oswald and IBM Plex on thermal ink, with stage colours as accents. Nothing is edited by hand.

## What is here

| Path                                  | Size        | For                                    |
| ------------------------------------- | ----------- | -------------------------------------- |
| `screenshots/ios-iphone-6.9/*.png`    | 1320 × 2868 | App Store, iPhone 6.9" display         |
| `screenshots/ios-ipad-13/*.png`       | 2064 × 2752 | App Store, iPad 13" display            |
| `screenshots/android-phone/*.png`     | 1080 × 1920 | Google Play, phone (9:16)              |
| `screenshots/android-tablet-7/*.png`  | 1920 × 1200 | Google Play, 7" tablet (16:10)         |
| `screenshots/android-tablet-10/*.png` | 2560 × 1600 | Google Play, 10" tablet (16:10)        |
| `play/feature-graphic.png`            | 1024 × 500  | Google Play feature graphic            |
| `play/icon-512.png`                   | 512 × 512   | Google Play icon, 32-bit PNG           |
| `social/og-1200x630.png`              | 1200 × 630  | Open Graph card for links to a listing |
| `social/square-1080.png`              | 1080 × 1080 | Square social post                     |

Every screenshot, the feature graphic and the social images are opaque RGB PNGs, since both stores reject alpha in screenshots. The Play icon is drawn from `../assets/icon.png` and written as RGBA, as Play asks for a 32-bit PNG. The 1024 App Store icon, `../assets/icon.png`, is already opaque with square corners and stays as it is. The web app keeps its own Open Graph image, `public/social-card.png`.

Each device gets the same six screens, in listing order. Captions come from the listing copy in `../store.config.json`:

1. **Plan the queue**: the Up next zone in firing order.
2. **Take print requests**: the queue on phones, and the Add a print dialog on tablets, where the queue shares the board.
3. **Match jobs to printers**: the Start printing menu with idle and busy printers.
4. **Quote from real costs**: a print's sheet with its estimate, estimated cost and actual cost.
5. **Track every copy**: printers and what each is printing.
6. **Your fleet in one place**: the Printers settings page.

Tablets use landscape 16:10 rather than 9:16. In portrait, a tablet is too narrow for the three-column board, and the app would show one column with the next one cut off.

## Regenerate

Use a fresh, disposable dev database. The first account on an install becomes its super admin, and a hosted workspace owner never sees the Server settings, so create a throwaway first account before seeding:

```sh
rm -rf data-dev prints-dev   # only if they hold nothing you need
just dev                     # in another terminal; leave it running
curl -X POST http://localhost:3000/api/auth/sign-up/email \
  -H 'Content-Type: application/json' -H 'Origin: http://localhost:3000' \
  -d '{"email":"admin@example.com","password":"store-admin-password","name":"Server Admin"}'
just seed-power
```

Wait a minute for the server to finish the model thumbnails, then capture and composite everything:

```sh
node mobile/store/render.ts
```

The script signs in as `power@stl.quest` with the seed's preview password, and skips the onboarding quests the way a person would, so the quest launcher stays hidden. It writes captures and the rendered HTML to the ignored `.capture/store/`, writes the finished graphics here, and checks each one's pixel size and alpha channel. It also writes `.capture/store/contact-sheet.png` for review. Never commit that file; attach it to the pull request.

To change only captions or layout, composite again from the last capture without the app running:

```sh
node mobile/store/render.ts --compose-only
```

`BASE`, `DEMO_EMAIL` and `DEMO_PASSWORD` point the capture at another instance or account. Before publishing, check that every image shows only demo data.

## Changing them

- Devices, scenes, captions and colours are in `listing.ts`. A scene's `capture` drives the page into the state the screenshot shows.
- The frame, feature graphic, social layouts and contact sheet are in `templates.ts`.
- `png.ts` reads PNG sizes and adds the alpha channel for the Play icon.
- After an app change, run the script and look at every image: a selector that no longer matches fails the run, but a layout change does not.
