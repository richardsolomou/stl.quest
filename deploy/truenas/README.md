# TrueNAS catalog package

TrueNAS 24.10 and later can install [STL Quest from the official Apps catalog](https://apps.truenas.com/catalog/stlquest_community/). In TrueNAS, open **Apps**, search for **STL Quest**, and select **Install**. Configure app data on a local dataset and choose the dataset or directory that contains print files. Open the web UI immediately after deployment; the first account created becomes the super admin.

This directory contains the source package mirrored to `ix-dev/community/stlquest/` in the [truenas/apps](https://github.com/truenas/apps) catalog repository.

## Maintaining the catalog package

To prepare a submission:

1. Search the TrueNAS Apps issues and pull requests, then open the required App Request issue.
2. Copy `stlquest/` to `ix-dev/community/stlquest/` in a fork of truenas/apps.
3. Leave `lib_version_hash` empty. Set `lib_version` to the latest library newer than v1. The TrueNAS tools fill in the hash and copy the library into the package.
4. Test every file under `templates/test_values/` with the TrueNAS CI runner. Then run its metadata, port, and full catalog validators.
5. Attach `public/favicon.svg` in the PR; a maintainer uploads it to the TrueNAS CDN and returns the `icon:` URL.
6. Use Node 24 and run `corepack enable`, which uses the pnpm version pinned in `package.json`. For application releases, `pnpm version-packages` keeps `app_version` and the container image tag in sync. When preparing a catalog submission, update `date_added` and the catalog package version.

Re-check the compose template's library calls (health check, storage, and port helpers) against the selected catalog library version before submitting.

## Custom App fallback

If the Apps catalog is unavailable or the system does not list STL Quest, create a Custom App with these settings:

- Image: `ghcr.io/richardsolomou/stl.quest:latest`
- Container port: `3000` over TCP
- User and group: any non-root IDs with write access to both mounted paths
- App data mount: `/data` on a local TrueNAS dataset
- Print files mount: `/prints` on a separate dataset or directory
- Health check: `wget -q --spider http://127.0.0.1:3000/api/health`

Keep `/data` on a local filesystem because it contains the SQLite database. Open the web UI immediately after deployment; the first account created becomes the super admin.

## Slicer worker

The optional [slicer worker](../../slicer-worker/README.md) estimates print time and filament with OrcaSlicer. It runs as its own app and only connects out to STL Quest, so it needs no port or storage. Create a Slicer worker token under **Settings → API** in STL Quest, then open **Apps → Discover Apps → Custom App → Install via YAML** and paste:

```yaml
services:
  stlquest-slicer-worker:
    image: ghcr.io/richardsolomou/stl.quest-slicer-worker:latest
    restart: unless-stopped
    read_only: true
    tmpfs:
      - /tmp
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    mem_limit: 3g
    cpus: 2
    environment:
      STLQUEST_URL: http://192.168.1.10:30455
      STLQUEST_ALLOW_HTTP: 'true'
      STLQUEST_TOKEN: stlq_slicer_replace_me
```

Replace `STLQUEST_URL` with STL Quest's address on your network, with its base path if it has one, and `STLQUEST_TOKEN` with the token. Leave out `STLQUEST_ALLOW_HTTP` when the address uses HTTPS.
