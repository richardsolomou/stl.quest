---
'stl.quest': patch
---

Always take a store's signed order deliveries, even after someone sends many unsigned ones to the same webhook URL, and fail a store order outright when one of its requests can't be made, so that no paid order is turned away or silently dropped.
