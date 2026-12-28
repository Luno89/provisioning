# Audit: collaborators-live.ts, sees-the-project (2026-12-19 09:32 and 17:28 UTC)

## What failed
- 09:32: `403 GET /api/identity/instance` on a collaborator's page.
- 17:28: a collaborator was judged to be offered the owner's tabs.

## Why
- 09:32, the product's: the page asks that route to learn whether it is on a Koala, before it knows who the person is, and the collaborator guard refused it.
- 17:28, the suite's: it counted every tab on the page, so the channel panel's own tab failed it whenever the panel had drawn first.

## Fix
- 63245979f: the guard lets that one read through; it says only that the server is a Koala.
- cf16e8bae: the suite reads the project's own tab bar, once the owner's message shows.
