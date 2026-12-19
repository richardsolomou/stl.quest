# Webhooks

STL Quest can post an event to your own service when something happens in a workspace: a request arrives, copies move or reach Ready, a plate finishes or fails. Use it to update a shop, post to a chat, add a row to a spreadsheet, or start a home-automation flow, without polling.

Every delivery is a signed `POST` with a JSON body. Delivery is at least once: a receiver can get the same delivery more than once, so dedupe on its `id`.

## Add an endpoint

1. Open **Settings → Webhooks** as a workspace owner or admin and select **Add endpoint**.
2. Enter the URL to post to and choose the events it gets.
3. Copy the **signing secret**. It is shown once, and STL Quest stores it encrypted. Your service uses it to check every delivery.

**Send test event** posts a `webhook.test` event to that endpoint alone. The endpoint's **deliveries** list the last 30 days, newest first, with each delivery's status, response code, duration, and attempts. **Resend** sends a failed delivery again with a full run of attempts, and moves it to the top of the list.

A workspace can have up to 10 endpoints. An endpoint's URL can't be changed, so its secret only ever goes to the receiver it was made for. To post somewhere else, add another endpoint and delete the old one.

On [stl.quest](https://stl.quest), the URL must be a public address: private, loopback, and link-local addresses are refused when you save it and again on every connection. A self-hosted install can post to its own network, such as `http://192.168.1.20:8123/api/webhook/…`.

## Request

```http
POST /your/path HTTP/1.1
Content-Type: application/json
User-Agent: STLQuest-Webhooks/1
STLQuest-Event-Id: 2f6c1e0a-6a8e-4f53-a3a1-7c0d1b9e2f41
STLQuest-Event-Type: copies.ready
STLQuest-Signature: t=1766140800,v1=5d41402abc4b2a76b9719d911017c592…

{"id":"2f6c1e0a-6a8e-4f53-a3a1-7c0d1b9e2f41","type":"copies.ready","created_at":"2026-12-19T10:40:00.000Z","data":{…}}
```

| Field        | Meaning                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------- |
| `id`         | The event's ID. A retry, a resend, and a redelivery after a crash all keep it. Dedupe on it. |
| `type`       | One of the event types below.                                                                |
| `created_at` | When the change happened, in ISO 8601 UTC.                                                   |
| `data`       | The event's payload.                                                                         |

Answer with any `2xx` status within 10 seconds. STL Quest doesn't follow redirects, so a `3xx` answer counts as a failure.

## Verify the signature

`STLQuest-Signature` holds a Unix timestamp `t` and a signature `v1`: the hex HMAC-SHA256 of `<t>.<raw body>`, keyed by the signing secret. Compute it over the raw request body, before any JSON parsing, and compare it in constant time. Reject a timestamp more than five minutes old to stop replays.

```js
import crypto from 'node:crypto'

/** True when `rawBody` was signed with `secret` in the last five minutes. */
export function verifyStlQuestSignature(secret, header, rawBody, now = Date.now()) {
  const parts = Object.fromEntries(header.split(',').map((part) => part.split('=')))
  const timestamp = Number(parts.t)
  if (!Number.isFinite(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return false
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest()
  const given = Buffer.from(parts.v1 ?? '', 'hex')
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}
```

## Events

| Type               | When                                                                                                       |
| ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `request.created`  | A request is added, uploaded or saved as a link.                                                           |
| `request.updated`  | A request's details, printer, model file, or copy count change, or it is restored from the archive.        |
| `request.archived` | A request is archived, by hand or automatically.                                                           |
| `request.deleted`  | A request is deleted.                                                                                      |
| `copies.moved`     | Copies of a request move from one stage to another.                                                        |
| `copies.ready`     | Copies reach Ready. A `copies.moved` event is sent for the same move.                                      |
| `plate.finished`   | A plate's copies leave Printing for a later stage.                                                         |
| `plate.failed`     | A plate's copies at or past Printing go back before it, as when a print failed or was cancelled.           |
| `webhook.test`     | **Send test event** was selected. Only the endpoint it was sent from gets it, whatever events it asks for. |

Stages are `todo` (Queue), `up_next` (Up next), `in_progress` (Printing), `post_processing` (Finishing), and `done` (Ready). New event types and new fields may be added; existing ones are not renamed or removed.

### Request

`request.created`, `request.updated`, and `request.archived` carry the request as it stands after the change:

```json
{
  "request": {
    "id": "6a1d…",
    "number": 142,
    "tag": "SQ-142",
    "name": "Plasma",
    "quantity": 3,
    "stages": { "todo": 1, "up_next": 0, "in_progress": 0, "post_processing": 0, "done": 2 },
    "notes": "Matte black if possible",
    "source_url": "https://models.example.com/plasma",
    "print_type": "filament",
    "printer_id": "bambu-x1c",
    "requester": { "id": "u_93f…", "name": "Maya" },
    "created_at": "2026-12-18T09:12:00.000Z",
    "updated_at": "2026-12-19T10:40:00.000Z",
    "archived_at": null
  }
}
```

`requester.id` is `null` when someone without an account asked for the print; `requester.name` is then the contact's name. `request.deleted` carries only `request.id`, `number`, `tag`, and `name`. Payloads never carry storage paths, file names, or credentials.

### Copies

```json
{
  "request": { "id": "6a1d…", "number": 142, "tag": "SQ-142", "…": "…" },
  "from": { "id": "post_processing", "name": "Finishing" },
  "to": { "id": "done", "name": "Ready" },
  "count": 2
}
```

`copies.ready` has the same fields without `to`.

### Plates

```json
{
  "plate": { "id": "9b2e…", "number": 7, "printer_id": "bambu-x1c" },
  "from": { "id": "in_progress", "name": "Printing" },
  "to": { "id": "post_processing", "name": "Finishing" },
  "copies": [{ "request_id": "6a1d…", "count": 2 }]
}
```

### Test event

```json
{ "endpoint_id": "c41f…" }
```

## Retries and switch-off

A network error, no response within 10 seconds, a `5xx`, or a `429` is retried, 8 attempts in all over about a day: 1 minute, 5 minutes, 30 minutes, 2 hours, 5 hours, 8 hours, and 8 hours after each failed attempt. Any other answer fails the delivery at once.

An endpoint whose every attempt has failed for three days in a row is switched off, and the workspace's owners and admins get an email. Its deliveries wait, and are sent once an admin switches it back on. Switching an endpoint off by hand works the same way.

STL Quest writes each event in the same database transaction as the change it describes, so a restart loses none. Two replicas never send one delivery at the same time. If a receiver accepts a delivery but STL Quest stops before recording that, the delivery is sent again with the same `id`.

Deliveries are kept for 30 days after they were made or last resent, then deleted with any event no delivery needs.
