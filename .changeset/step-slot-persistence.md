---
'stl.quest': patch
---

Let a workspace's other models pass STEP models waiting for the conversion slot, free that slot as soon as a conversion ends, and answer a STEP quote that waits over 30 seconds for it as busy, so that a STEP backlog or a stuck thumbnail save can't hold up other work.
