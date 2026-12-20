---
'stl.quest': patch
---

Give requester access to a workspace member whose stored role is anything other than exactly `owner`, `admin` or `member`, such as a combined `admin,member` that a direct organization API call could write before v1.52.2 or a role with stray spaces, so that only owners and admins can administer a workspace; that member's API tokens now answer 401. If you ever called the organization API directly, check before upgrading that each workspace has a member stored as exactly `owner` or `admin`, then reset any combined role from the Members screen.
