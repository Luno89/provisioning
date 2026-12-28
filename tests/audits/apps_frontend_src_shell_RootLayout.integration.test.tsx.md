# Audit: RootLayout.integration.test.tsx (2026-12-04 16:08 and 2026-12-27 17:17 UTC)

## What failed
- 2026-12-04: "its project's release goes live": the wait said the change could never be shown, since the page held what the backend holds and did not show it.
- 2026-12-27: a re-apply of an app's settings and a disk resize were refused with 400, and the steps after them found no workflow.

## Why
Both the test's.
- 2026-12-04: the page test's wait compared the page with the backend as soon as a query settled, before React had rendered the answer, so an update on its way to
  the screen could be called one that never comes. This is read from the wait's code of that day; the failure was not made to happen again.
- 2026-12-27: the test's world was behind Koala. It re-applied settings by changing a disk's size, which is now a resize of its own; the app it resized had no such
  disk; and its fake machine did not know the way Koala now lists namespaces.

## Fix
- 05107800b: the wait lets the page render, looks, and only then compares.
- d9f3eb1a3: the test re-applies a changed image tag, resizes a disk its app has, and its fake machine answers the listing Koala makes.
