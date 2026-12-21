---
'stl.quest': patch
---

Reserve a plate build's memory for the triangles and vertices its models hold, so that a dense 3MF, OBJ, or STL opened in a slicer waits for room or fails as too large instead of holding several times its reservation.
