---
'stl.quest': patch
---

Refuse a quote or request form upload that waits more than 30 seconds for asset memory with a "try again in a minute" answer, and reserve at most the converter's heap plus the file for a STEP model over 32 MB, so that a quote never hangs and one large STEP file no longer holds most of the memory budget.
