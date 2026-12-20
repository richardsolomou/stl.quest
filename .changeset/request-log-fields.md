---
'stl.quest': patch
---

Keep each server log line's fields on that line, so that later lines in the same request no longer carry stale fields or another line's `request_id`.
