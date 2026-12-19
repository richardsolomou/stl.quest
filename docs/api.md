# API

STL Quest has a token-authenticated HTTP API for one workspace, so your website, a script, a home-automation flow, or an AI agent can work with it without a browser session. Every endpoint lives under `/api/v1/` and speaks JSON.

## Tokens

1. Open **Settings → API** as a workspace owner or admin and select **New token**.
2. Name it after what will use it, and choose its access:
   - **Read only** can call every `GET` endpoint.
   - **Read and write** can also call the endpoints that change things.
3. Copy the token. It starts with `stlq_api_` and is shown once; STL Quest keeps only a hash of it.

Send the token as a Bearer token on every request:

```sh
curl -H "Authorization: Bearer stlq_api_…" https://stl.quest/api/v1/printers
```

On a self-hosted install, use the address you open STL Quest at, including any `BASE_PATH`. **Settings → API** shows the API URL filled in.

A token belongs to one workspace and acts as the admin who created it. It stops working when it is revoked, or when that person is no longer an owner or admin of the workspace, and it is deleted when they leave it. **Settings → API** lists each token with who created it and when it was last used. **Revoke** stops a token at once. A workspace holds at most 20 tokens.

## Limits

Each token can make 120 requests a minute. A request past the limit gets `429` with a `Retry-After` header that gives the seconds until the next minute starts. Each replica of a distributed install counts its own requests.

## Errors

Every error has the same shape. Branch on `code`, which is stable; `message` is for people and can change.

```json
{ "error": { "code": "unauthorized", "message": "send a valid STL Quest API token as a Bearer token" } }
```

| Status | `code`                   | Meaning                                                                            |
| ------ | ------------------------ | ---------------------------------------------------------------------------------- |
| 400    | `invalid_request`        | The request is malformed or a field is invalid.                                    |
| 401    | `unauthorized`           | The token is missing, unknown, or revoked, or its creator is no longer an admin.   |
| 403    | `forbidden`              | A read-only token called an endpoint that changes things.                          |
| 404    | `not_found`              | The endpoint, or what it names, does not exist in the token's workspace.           |
| 405    | `method_not_allowed`     | The endpoint does not take that method; the `Allow` header lists the ones it does. |
| 409    | `conflict`               | The change conflicts with the workspace's current state.                           |
| 413    | `payload_too_large`      | The body is over the endpoint's size limit.                                        |
| 415    | `unsupported_media_type` | The body is not in a format the endpoint accepts.                                  |
| 429    | `rate_limited`           | The token made too many requests this minute.                                      |
| 500    | `internal`               | Something went wrong in STL Quest. The response's `x-request-id` header names it.  |

## Endpoints

Lists answer as `{ "data": [...] }`.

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
