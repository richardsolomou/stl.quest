---
'stl.quest': patch
---

Stop a STEP conversion whose mesh outgrows the memory it reserved, and report the model as too complex, so that a small file of a finely detailed part can no longer push the server past its asset memory budget.
