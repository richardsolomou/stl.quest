---
'stl.quest': patch
---

Measure a mesh pass's memory from what its thread holds once garbage is collected, so that `asset_mesh_memory` no longer logs a peak of 0 and logs an impossible reading as null.
