---
'stl.quest': patch
---

Measure a mesh pass's memory in its own worker, from what the worker holds once its garbage is collected, so that `asset_mesh_memory` no longer logs a peak of 0, and logs null for a pass that runs on the server's own thread.
