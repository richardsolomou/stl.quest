---
'stl.quest': patch
---

Reserve a mesh's asset memory for the triangles it holds, counted before it is built, so that a 3MF, an OBJ, or an `.stl` in the preview format that packs many triangles into a small file waits for room or fails as too large instead of holding several times its reservation.
