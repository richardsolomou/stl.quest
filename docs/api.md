# API

STL Quest has a token-authenticated HTTP API for one workspace, so your website, a script, a home-automation flow, or an AI agent can work with it without a browser session. Every endpoint lives under `/api/v1/` and speaks JSON, and an [MCP server](#mcp) offers the same operations to AI agents as tools.

## Tokens

1. Open **Settings → API** as a workspace owner or admin and select **New token**.
2. Name it after what will use it, and choose its access:
   - **Read only** can call every `GET` endpoint and ask for quotes, which change nothing.
   - **Read and write** can also create requests and move their copies.
   - **Slicer worker** can only call the [slicer estimate endpoints](#slicer-estimates), and nothing else can. Those endpoints let it download the model of any open request it claims, so give it to a slicer worker alone and keep it as secret as a write token.
3. Copy the token. It starts with `stlq_api_`, or `stlq_slicer_` for a slicer worker, and is shown once; STL Quest keeps only a hash of it.

Send the token as a Bearer token on every request:

```sh
curl -H "Authorization: Bearer stlq_api_…" https://stl.quest/api/v1/printers
```

On a self-hosted install, use the address you open STL Quest at, including any `BASE_PATH`. **Settings → API** shows the API URL filled in.

A token belongs to one workspace. A read or write token acts as the admin who created it; a slicer worker token acts only as a slicer worker, though it stops with its creator's access too. Revoking it, making that person a member, or removing them from the workspace deletes it at once. **Settings → API** lists each token with who created it and when it was last used. **Revoke** stops a token at once. A workspace holds at most 20 tokens.

## Limits

Each token can make 120 requests a minute. A request past the limit gets `429` with a `Retry-After` header that gives the seconds until the next minute starts. Each replica of a distributed install counts its own requests.

A model sent through the API can be up to 1024 MB, and a JSON body up to 64 KB. A workspace takes up to 2 models at once through the API, and an install up to 4. A model past that gets `429` without a `Retry-After` header; send it again shortly. The server converts one STEP model at a time, so a STEP model in a quote that waits more than 30 seconds for its turn to convert also gets `429` without a `Retry-After` header; send it again in a minute. A body that stops arriving for 30 seconds, or is still arriving after 4 minutes, gets `400`; a model that takes longer to send needs a faster connection or the web upload. Before it reads a model, the server checks it has room for the whole body, so a body it has no room for gets `413` before the server reads any of it. A body sent without `Content-Length` takes what room there is and gets `413` if it outgrows it.

## Errors

Every error has the same shape. Branch on `code`, which is stable; `message` is for people and can change.

```json
{ "error": { "code": "unauthorized", "message": "send a valid STL Quest API token as a Bearer token" } }
```

| Status | `code`                   | Meaning                                                                                                                                                                                           |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400    | `invalid_request`        | The request is malformed or a field is invalid.                                                                                                                                                   |
| 401    | `unauthorized`           | The token is missing, unknown, or revoked, or its creator is no longer an admin.                                                                                                                  |
| 403    | `forbidden`              | A read-only token called an endpoint that changes things, or a slicer worker token and any other endpoint met.                                                                                    |
| 404    | `not_found`              | The endpoint, or what it names, does not exist in the token's workspace.                                                                                                                          |
| 405    | `method_not_allowed`     | The endpoint does not take that method; the `Allow` header lists the ones it does.                                                                                                                |
| 409    | `conflict`               | The request cannot be done as things stand: a quote before pricing is saved, a move of more copies than a stage holds, or a slicer estimate for a claim that is finished, ran out, or went stale. |
| 413    | `payload_too_large`      | The model is larger than the API takes or than the server has disk space for, or a JSON body is over 64 KB.                                                                                       |
| 415    | `unsupported_media_type` | The body is not JSON or multipart/form-data, or the model is not STL, 3MF, OBJ, or STEP.                                                                                                          |
| 422    | `unprocessable`          | STL Quest could not read the model, or the print has no estimate to price.                                                                                                                        |
| 429    | `rate_limited`           | The token made too many requests this minute, too many models arrived at once, or a STEP model waited too long to convert.                                                                        |
| 500    | `internal`               | Something went wrong in STL Quest. The response's `x-request-id` header names it.                                                                                                                 |
| 503    | `unavailable`            | Model storage is not ready, or a storage move has paused new models.                                                                                                                              |

## OpenAPI

`GET /api/v1/openapi.json` answers with an OpenAPI 3.1 document that describes every endpoint, its fields, and its errors. It needs no token, so a client generator or an agent can read it first.

## Endpoints

Lists answer as `{ "data": [...] }`. Endpoints that take a body take JSON, and the two that take a model take multipart/form-data with the model in a `file` part and the other fields as JSON in a second part.

The board's stages, in order, are `todo` (Queue), `up_next` (Up next), `in_progress` (Printing), `post_processing` (Finishing), and `done` (Ready).

### `GET /api/v1/requests`

The workspace's requests, newest first, `limit` at a time (50 unless you ask, up to 100). Pass `offset` to skip that many; `total` counts every match. `stage` keeps only requests with at least one copy in that stage, and `archived=true` lists archived requests instead of the others.

```sh
curl -H "Authorization: Bearer stlq_api_…" "https://stl.quest/api/v1/requests?stage=todo&limit=20"
```

```json
{
  "data": [
    {
      "id": "6f0c…",
      "number": 42,
      "tag": "SQ-42",
      "name": "Bracket",
      "quantity": 3,
      "sourceUrl": "https://example.com/models/bracket",
      "hasModel": true,
      "printType": "filament",
      "printer": { "id": "mk4", "name": "Prusa MK4" },
      "material": { "id": "black" },
      "requester": { "kind": "contact", "name": "Ada", "email": "ada@example.com" },
      "stages": { "todo": 2, "up_next": 0, "in_progress": 1, "post_processing": 0, "done": 0 },
      "estimate": { "material": 18.4, "materialUnit": "g", "printMinutes": 95 },
      "archivedAt": null,
      "createdAt": "2026-12-19T10:00:00.000Z",
      "updatedAt": "2026-12-19T11:30:00.000Z"
    }
  ],
  "total": 1
}
```

A request leaves out `notes`, `sourceUrl`, and `printType` when it has none. `material` is `null` when the request uses the first material of its print type. `estimate` is one copy's material and print time, the admin's adjustments included, and is `null` until STL Quest has measured the model. A member requester shows as `{ "kind": "member", "id": "…", "name": "…" }`. `stages` counts the copies in every stage and `tag` is the name the request goes by outside STL Quest, as in a webhook's request; `archivedAt` is `null` while the request is on the board.

### `GET /api/v1/requests/{id}`

One request, in the same shape as the list.

### `POST /api/v1/requests`

Creates a request in the queue and answers `201` with it and a `Location` header. `requester` says who the print is for: a member as `{ "kind": "member", "id": "<user ID>" }`, or someone without an account as `{ "kind": "contact", "name": "…", "email": "…" }`. `materialId` is optional and must be a material of the print type from `GET /api/v1/materials`.

Send a link as JSON:

```sh
curl -X POST https://stl.quest/api/v1/requests \
  -H "Authorization: Bearer stlq_api_…" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "Bracket",
    "quantity": 3,
    "printType": "filament",
    "materialId": "black",
    "sourceUrl": "https://example.com/models/bracket",
    "requester": { "kind": "contact", "name": "Ada", "email": "ada@example.com" }
  }'
```

Or send the model with its fields in a `request` part, where `sourceUrl` is optional. STL Quest measures the model after it answers, so `estimate` fills in a moment later.

```sh
curl -X POST https://stl.quest/api/v1/requests \
  -H "Authorization: Bearer stlq_api_…" \
  -F "file=@bracket.stl" \
  -F 'request={"name":"Bracket","quantity":3,"printType":"filament","requester":{"kind":"member","id":"<user ID>"}};type=application/json'
```

### `POST /api/v1/requests/{id}/copies:move`

Moves `count` of the request's copies from one stage to another, as dragging them on the board does, and answers with the request. It refuses, changing nothing, when `from` holds fewer copies than `count`.

```sh
curl -X POST https://stl.quest/api/v1/requests/6f0c…/copies:move \
  -H "Authorization: Bearer stlq_api_…" \
  -H "Content-Type: application/json" \
  -d '{ "from": "todo", "to": "in_progress", "count": 1 }'
```

### `POST /api/v1/quotes`

Prices a print with the workspace's pricing, without creating anything. It answers `409` until **Settings → Pricing** is saved. `cost` is what a print costs to make and `price` is the suggested price, both in `currency`, for one copy (`perCopy`) and for every copy (`total`).

Price an existing request, with its printer, material, quantity, and estimate, as JSON. A request without an estimate answers `422`.

```sh
curl -X POST https://stl.quest/api/v1/quotes \
  -H "Authorization: Bearer stlq_api_…" \
  -H "Content-Type: application/json" \
  -d '{ "requestId": "6f0c…" }'
```

Or price a model with a `quote` part naming the `printType`, and optionally `materialId` and `quantity` (1 unless you ask). The model is measured and then discarded. It is estimated and priced as a new request with it would be now, on the printer such a request would be given, so creating the request straight after gives it the same quote. New requests are spread across printers by their workload, so a quote taken after the board changes can name another printer. `printer` names the printer a quote is priced on, or is `null` when there is none.

```sh
curl -X POST https://stl.quest/api/v1/quotes \
  -H "Authorization: Bearer stlq_api_…" \
  -F "file=@bracket.stl" \
  -F 'quote={"printType":"filament","quantity":3};type=application/json'
```

```json
{
  "currency": "EUR",
  "printType": "filament",
  "quantity": 3,
  "printer": { "id": "mk4" },
  "material": { "id": "black" },
  "estimate": { "material": 18.4, "materialUnit": "g", "printMinutes": 95 },
  "perCopy": { "cost": 1.2, "price": 4.5 },
  "total": { "cost": 3.6, "price": 13.5 }
}
```

### `GET /api/v1/printers`

The workspace's printers in use, in the order **Settings → Printers** lists them. `buildVolume` is present when the printer's size is known.

```json
{
  "data": [
    { "id": "mk4", "name": "Prusa MK4", "printType": "filament", "buildVolume": { "widthMm": 250, "depthMm": 210, "heightMm": 220 } }
  ]
}
```

### `GET /api/v1/materials`

The workspace's filaments and then its resins in use, each in the order **Settings → Consumables** lists them, so the first of a kind is the one a quote uses when none is chosen.

```json
{
  "data": [
    { "id": "black", "kind": "filament", "name": "PLA Black", "colour": { "name": "Black", "hex": "#000000" } },
    { "id": "grey", "kind": "resin", "name": "Standard Grey" }
  ]
}
```

## Slicer estimates

An optional slicer worker estimates print time and material with a real slicer engine and the quoting presets an operator approved. It only estimates: it never makes the files you print, which stay in your own slicer, and it never talks to printers. It connects out with a **Slicer worker** token and asks for work; STL Quest never calls it. The token can download the model of every open request the worker claims, which can be any open request in the workspace that it can estimate, so run the worker where you would keep those files. It can read and change nothing else, even though it was made by an admin.

A request is estimated when it is not archived, does not print in resin, has an STL or OBJ model (a STEP model is estimated from the STL STL Quest made from it; 3MF is not estimated), and has a quoting preset: the first active one bound to its printer, else the first active one bound to no printer. Its estimate goes stale, and the request is claimed again, when its model changes, it moves to a printer with another preset, or its preset's profiles change.

With **Slicer quotes** on (Settings → Slicer estimates), the worker also estimates a visitor's STL or OBJ upload to the public request form, so the form can price it from the slicer's figures. The token can then download those uploads as well, for as long as the form waits on each. A visitor's upload is claimed ahead of any request, with the public quote preset (the first active one bound to no printer), and its claim's lease ends when the form stops waiting, 60 seconds after the upload was measured. A claim of an upload has an ID starting `guest-`; it reads and answers like any other claim.

### `POST /api/v1/estimate-jobs`

Claims the newest request without a current estimate and answers `201` with the claim, or `204` when nothing needs estimating. A claim holds its request for 10 minutes (`leaseExpiresAt`); a request whose claims run out 3 times in a row is given up until its model or preset changes.

```json
{
  "id": "6f1c…",
  "attempt": 1,
  "leaseExpiresAt": "2026-12-20T10:10:00.000Z",
  "model": { "format": "stl", "url": "/api/v1/estimate-jobs/6f1c…/model" },
  "preset": {
    "id": "a1-pla",
    "name": "A1 0.4 PLA",
    "engine": "orcaslicer",
    "digest": "9b2e…",
    "profiles": { "machine": { "inherits": "…" }, "process": { "…": "…" }, "filament": { "…": "…" } }
  }
}
```

The profiles are as the operator exported them: resolve an `inherits` against the engine's own profiles.

### `GET /api/v1/estimate-jobs/{id}/model`

The claimed model, while the claim's lease holds.

### `POST /api/v1/estimate-jobs/{id}/result`

Stores the engine's estimate for one copy: `{ "seconds": 2430, "grams": 24.9, "engineVersion": "2.5.4", "presetDigest": "9b2e…" }`, with the digest the claim returned. Answers `404` when a newer claim replaced this one, and `409` when the claim is finished or its lease ran out, or when the request was archived or would now be estimated with another model or preset. The next claim then takes the request again with what it has now.

### `POST /api/v1/estimate-jobs/{id}/failure`

Stores why the worker could not estimate: `{ "code": "timeout", "detail": "…" }`, where `code` is `unsupported_model`, `invalid_preset`, `timeout`, `out_of_memory`, or `engine_error`. It answers `404` and `409` as a result does. A failure is final until the request's model or preset changes.

## MCP

STL Quest is also a [Model Context Protocol](https://modelcontextprotocol.io) server at `/api/mcp`, so an AI agent can work with the queue through tools rather than HTTP calls. It speaks streamable HTTP and takes the same tokens, with the same rate limit, as the REST endpoints. Each tool runs the same operation as its endpoint and answers with the same JSON, so a tool's result has the shape this guide shows for the endpoint.

| Tool             | Does what                                         | Endpoint                                 |
| ---------------- | ------------------------------------------------- | ---------------------------------------- |
| `list_requests`  | Lists requests, with the same filters and paging. | `GET /api/v1/requests`                   |
| `get_request`    | Reads one request.                                | `GET /api/v1/requests/{id}`              |
| `create_request` | Creates a request from a link.                    | `POST /api/v1/requests` with JSON        |
| `move_copies`    | Moves copies between stages.                      | `POST /api/v1/requests/{id}/copies:move` |
| `quote_request`  | Prices a request.                                 | `POST /api/v1/quotes` with a `requestId` |
| `list_printers`  | Lists printers.                                   | `GET /api/v1/printers`                   |
| `list_materials` | Lists materials.                                  | `GET /api/v1/materials`                  |

A read-only token is offered only the tools that change nothing, so an agent you give one cannot create or move anything. Tools take JSON, so models are not sent through MCP: create a request from a model, or price one, through the REST endpoints. A tool that fails answers with a tool error whose text is the API's error shape, such as `{ "error": { "code": "not_found", "message": "…" } }`. Arguments that do not match a tool's input schema, and a tool the token is not offered, also answer with a tool error, but its text is the MCP library's plain message, such as `MCP error -32602: Tool create_request not found`, rather than JSON.

The server keeps no session between calls, so it answers `405` to `GET` and `DELETE` and every message is a `POST`. Each `POST` carries one JSON-RPC message of up to 64 KB, so the rate limit counts every tool call; a batch of messages gets `400`.

### Connect an agent

Use the address you open STL Quest at, followed by `/api/mcp`, and send the token as a Bearer token. Most agent clients take a URL and headers for a remote server.

In Claude Code:

```sh
claude mcp add --transport http stl-quest https://stl.quest/api/mcp --header "Authorization: Bearer stlq_api_…"
```

In clients configured with an `mcp.json` file, such as Cursor:

```json
{
  "mcpServers": {
    "stl-quest": {
      "url": "https://stl.quest/api/mcp",
      "headers": { "Authorization": "Bearer stlq_api_…" }
    }
  }
}
```

In VS Code, in `.vscode/mcp.json`:

```json
{
  "servers": {
    "stl-quest": {
      "type": "http",
      "url": "https://stl.quest/api/mcp",
      "headers": { "Authorization": "Bearer stlq_api_…" }
    }
  }
}
```

Keep the token out of files you commit: most clients can read it from an environment variable or ask for it when they start.
