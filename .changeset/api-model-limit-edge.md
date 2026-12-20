---
'stl.quest': patch
---

Accept an API model of exactly the upload limit, and answer a model the server has no disk space for with `413 payload_too_large`, so that callers get the limit and error code the API guide documents.
