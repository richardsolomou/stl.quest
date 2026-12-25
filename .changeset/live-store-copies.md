---
'stl.quest': patch
---

Leave a store order's model copy to the server still uploading it, however long the upload to WebDAV takes, so that recovery only takes over a copy whose server stopped and never deletes a file another server is writing.
