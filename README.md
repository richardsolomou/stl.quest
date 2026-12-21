<div align="center">
  <img src="public/favicon.svg" width="80" alt="STL Quest logo" />

# STL Quest

**A private 3D-print request and production queue for resin and filament printers.**

[stl.quest](https://stl.quest)

[![Latest release](https://img.shields.io/github/v/release/richardsolomou/stl.quest)](https://github.com/richardsolomou/stl.quest/releases) [![Build](https://img.shields.io/github/actions/workflow/status/richardsolomou/stl.quest/docker.yml?branch=main)](https://github.com/richardsolomou/stl.quest/actions/workflows/docker.yml) [![License](https://img.shields.io/github/license/richardsolomou/stl.quest)](LICENSE)

Collect STL requests in one place, decide what to print next, match jobs to compatible printers, and track every copy from **Queue → Up next → Printing → Finishing → Ready**.

<img src="https://stl.quest/product-tour.gif" alt="STL Quest request board showing print jobs moving through production stages" width="1200" />
</div>

## Who is it for? 👋

STL Quest replaces scattered spreadsheets and chat threads with one shared queue. It is designed for:

- **Hobbyists** printing for friends who want a simple way to track requests, quantities, and progress.
- **Print farms and small businesses** juggling more printers, more customers, and a growing backlog.

## How it works ✨

1. **Requesters upload models or save source links** with quantity, notes, and a preferred print type. Links to MakerWorld and Printables get their cover automatically, and any linked print can take a pasted or uploaded cover image.
2. **You choose the queue order** — balance work between requesters, print the oldest request first, or pick whatever fits.
3. **STL Quest auto-assigns a compatible printer**, or an operator picks one manually.
4. **Your slicer handles the build** — orientation, arrangement, and supports. A print opens straight in OrcaSlicer, or downloads for any other slicer, named with its request tag such as `SQ-142 Plasma.3mf`. A plate opens the same way as one 3MF holding every copy, each named with its request tag.
5. **Each copy is tracked** through printing, finishing, and collection.

Along the way:

- Private workspaces with invites, social login, OpenID Connect single sign-on, and two-factor authentication.
- Interactive STL, 3MF, OBJ, and STEP previews, thumbnails, filtering, and drag-and-drop board controls. OBJ geometry is supported without companion MTL or texture files. STEP and STP models are converted to an STL for slicers and plates, and stay downloadable as uploaded.
- Mixed resin and filament fleets with dimension-aware auto-assignment.
- Local, S3-compatible, Dropbox, Google Drive, OneDrive, or Box storage, with guided migration.
- Filament stock read from [Spoolman](docs/spoolman.md) through a small bridge that only connects out, on hosted and self-hosted installs alike. The bridge also adds spools restocked from pasted orders to Spoolman, and reads which spools each Bambuddy print used, Spoolman's or Bambuddy's own; with Bambuddy alone, it runs without Spoolman.
- Plate runs that move through Printing and Finishing as one, with real hours, grams, and failures read from [Bambuddy](docs/bambuddy.md)'s print webhook.
- Optional print time and filament estimates from a [slicer worker](slicer-worker/README.md) that runs OrcaSlicer with the presets you approve, in its own container that only connects out. It only estimates: you still slice what you print in your own slicer.
- Signed [webhooks](docs/webhooks.md) that tell your own services when requests arrive, copies move or reach Ready, and plates finish or fail, retried for a day when a receiver is down.
- Fair ordering, manual requester priorities, and withdrawal controls.
- Automatic migrations, backups, health checks, and optional print-ready email notifications that carry your workspace logo and can go out through your own mail server.
- Built-in realtime updates and board presence with no additional service to install.

## Self-hosted or managed 🔒

Run STL Quest for one group on your own server, or host separate workspaces for several groups. Each workspace has its own board, printers, members, and storage. Users can join more than one workspace by invitation or be added directly by a super admin.

Super admins can add an existing account from **Super Admin → Workspaces → open a workspace → Add user**, or from **Settings → Members → Add user** (`/settings/users`) for the current workspace. Search by name or email and choose **Member** or **Admin**; access starts immediately without an invitation link. To create an account first, use **Super Admin → Users → Add user**.

To remove a member, open the workspace under **Super Admin → Workspaces** and select **Remove member**, then confirm. Their account and existing print requests are kept, and their request-visibility override is cleared. Workspace owners and your own membership cannot be removed through this action.

With self-hosting, you control the app, database, files, and history. Hosted accounts include storage hosted by STL Quest and shared across three owned workspaces, with optional paid plans for larger libraries, while other workspaces connect their own remote storage. See the [storage guide](docs/storage.md) for the full policy.

STL Quest does not slice models or control printers, and it does not include a public gallery or marketplace.

Anonymous telemetry is on by default, never includes model files or request content such as names and notes, and can be disabled anytime — see the [telemetry page](docs/telemetry.md) for exactly what's sent.

## Run it 🚀

```sh
docker run -d --name stlquest \
  --user "$(id -u):$(id -g)" \
  --read-only --tmpfs /tmp:size=256m,mode=1777 \
  -p 30455:3000 \
  -v /path/to/appdata:/data \
  -v /path/to/prints:/prints \
  ghcr.io/richardsolomou/stl.quest:latest
```

Open `http://localhost:30455`. The first account created becomes the super admin. Anyone who can reach the server can then create an account. To disable public account creation, turn off **Allow self-signup** under **Super Admin → Users**.

> Local SQLite is the default and `/data` should stay on a local filesystem. Set `DATABASE_URL` to use PostgreSQL instead.

### Other installs

- **Docker Compose:** configure `docker-compose.yml` and `.env.example`, then run `docker compose up -d`.
- **TrueNAS SCALE / HexOS:** [![Install STL Quest from the TrueNAS Apps catalog](https://img.shields.io/badge/TrueNAS-Install_STL_Quest-0095D5?logo=truenas&logoColor=white)](https://apps.truenas.com/catalog/stlquest_community/)
- **Unraid:** [![Install STL Quest from Unraid Community Apps](https://img.shields.io/badge/Unraid-Install_STL_Quest-F15A2C?logo=unraid&logoColor=white)](https://ca.unraid.net/apps?q=STL-Quest)

See the [deployment guide](docs/deployment.md#platform-app-stores) for platform-specific installation notes and manual alternatives.

## Configuration ⚙️

Use **Workspace Settings** to manage printers, members, board behavior, and storage. Use **Super Admin** to manage user accounts, sign-in methods, email delivery, telemetry, and diagnostics.

OIDC sign-in creates new accounts by default when self-signup is open. Change **Allow account creation on sign-in** in the OIDC setup dialog, or set `AUTH_OIDC_ALLOW_SIGNUP=false` to restrict OIDC to existing accounts. Invited people and the first account on a new install can still sign up through OIDC.

Set `BETTER_AUTH_URL` to the public URL and configure SMTP to enable password-reset and email-verification links. See the [deployment guide](docs/deployment.md) for environment variables, reverse proxy setup, health checks, backups, and upgrades.

## Storage and backups 💾

Store models in a local folder, a WebDAV folder, S3-compatible storage, or a connected cloud account. **Settings → Storage** can migrate existing files when you switch providers. See the [storage guide](docs/storage.md) for supported services and setup instructions.

Back up `/data` and your model store together before upgrading — see the [deployment guide](docs/deployment.md) for backups, encryption keys, and restores.

Your slicer remains the source of truth for orientation, arrangement, supports, infill, and material use.

## Development 🛠️

Requires Node 24.x and the pnpm version in `package.json`'s `packageManager` field. Setup, checks, and release guidance live in [CONTRIBUTING.md](CONTRIBUTING.md); see [SECURITY.md](SECURITY.md) for vulnerability reports and [GitHub Issues](https://github.com/richardsolomou/stl.quest/issues) for planned work.

The UI components and their used Tailwind state variants live in `src/components/ui/` and `src/ui-variants.css`. The application does not need the shadcn generator CLI at install or build time.

## License

[GNU Affero General Public License v3.0](LICENSE)
