# STL Quest slicer worker

Estimates print time and filament for STL Quest's open requests with a real slicer engine, OrcaSlicer 2.5.4, and the quoting presets an operator approved. It asks STL Quest for work with a **Slicer worker** token, downloads the claimed model, slices it in a scratch folder, and posts back only the estimated seconds and grams, or why it could not. The endpoints it calls are in [docs/api.md](../docs/api.md#slicer-estimates).

It only estimates. The toolpaths it slices are deleted with the scratch folder after every estimate, nothing it makes is ever printed, and it never talks to a printer: you still prepare print files in your own slicer. It only connects out, to STL Quest.

The image is published as `ghcr.io/richardsolomou/stl.quest-slicer-worker` for amd64 and arm64 by `.github/workflows/slicer-worker.yml`, which first checks each architecture's image against fixture models with `contract.ts`.

## Running it

```sh
docker run -d --name stlquest-slicer-worker --restart unless-stopped \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --memory 3g --cpus 2 \
  -e STLQUEST_URL=https://prints.example.com -e STLQUEST_TOKEN=stlq_slicer_… \
  ghcr.io/richardsolomou/stl.quest-slicer-worker:latest
```

| Variable                | Default  | What it does                                                                                                                                               |
| ----------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STLQUEST_URL`          | required | STL Quest's address, with its base path if it has one. It must use HTTPS unless it is `localhost` or `STLQUEST_ALLOW_HTTP=true`.                           |
| `STLQUEST_TOKEN`        | required | A Slicer worker token from **Settings → API**. It starts with `stlq_slicer_`.                                                                              |
| `STLQUEST_ALLOW_HTTP`   | `false`  | Allows plain HTTP to STL Quest on a network you trust.                                                                                                     |
| `POLL_SECONDS`          | `30`     | How long to wait before asking again when there is nothing to estimate.                                                                                    |
| `SLICE_TIMEOUT_SECONDS` | `300`    | The time limit for one slice. At most 540. The download and slice also end a minute before STL Quest's 10-minute claim does, so the outcome posts in time. |
| `SLICE_MEMORY_MB`       | `2048`   | The memory cap for one slice. Give the container more than this, so the worker reports a model that needs more instead of being killed with it.            |
| `MODEL_MAX_MB`          | `512`    | The largest model it downloads.                                                                                                                            |

## What its token can do

A Slicer worker token claims the next open request that needs an estimate, downloads that request's model, and posts its estimate or failure. Over time it can download the model of every open, unarchived request in the workspace that a quoting preset applies to. While **Slicer quotes** is on, it can also download each STL or OBJ model a visitor uploads to the public request form, for the minute the form waits on its estimate. Slicer quotes need a worker image pulled after STL Quest gained them: an older one reports each visitor's upload as out of time, so the form prices it from geometry. It cannot read or change requests, files, or settings through any other endpoint, and no other token can post estimates. Keep it as you would a password, and revoke it under **Settings → API** if it leaks.

## Presets

A preset's machine, process, and filament profiles are what the operator exported from the engine. A profile that inherits from one of the engine's own presets, such as `Bambu Lab A1 0.4 nozzle`, is resolved against the presets of the same engine version that ship in the image, then overlaid with the operator's settings. A profile that names a preset this version does not have is reported as an invalid preset.

Before the engine sees a profile, the worker drops the settings that would run a program, load a plugin, read a file, or reach a printer or host, whatever the export holds: `post_process`, `slicing_pipeline_plugin`, `plugins`, `bed_custom_model`, `bed_custom_texture`, the `print_host` and `printhost_*` settings, `host_type`, `printer_agent`, and `physical_printer_preset`. None of them changes an estimate. The image also leaves out the engine's embedded Python standard library, so no pipeline plugin can start. The engine starts in a fresh scratch folder with none of the worker's environment.

Whoever bumps `ORCA_VERSION` must check the new engine's settings against this list, and add any new setting that runs a program, loads a plugin, reads a file, or reaches a host.

## Trust boundary

The engine is the only part of the worker that reads untrusted input: the models and the operator's profiles. It runs as the worker's own user, in the same container, filesystem and network namespace, under the slice's time limit and memory cap. Its clean environment keeps the token out of its arguments and variables, but it is no stronger isolation: an engine bug that let a model run code could read the worker's process, and with it the token, and reach whatever the container can reach. Run the worker with the flags in the command at the top of this page, on a network that reaches only STL Quest, and treat its token as one that can download the workspace's open request models.

A model is sliced as uploaded, on one plate, with the engine's own placement. A model larger than the printer's bed, or one the engine cannot read, is reported as an unsupported model; a slice past the time limit or the memory cap is reported as such. STL Quest keeps a failure until the request's model or preset changes.

## Development

`worker.ts` and `engine.ts` have no dependencies; Node 24 runs them directly. `pnpm test` runs their unit tests with a stand-in engine. `docker build -t slicer-worker slicer-worker && docker run --rm --network none slicer-worker node contract.ts` slices the fixture models with the real engine. What the image carries, and its licences and source, are in [NOTICE.md](NOTICE.md).
