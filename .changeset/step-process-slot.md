---
'stl.quest': patch
---

Convert one STEP model at a time per server process, so that several workspaces converting STEP files at once can't run the server out of memory.
