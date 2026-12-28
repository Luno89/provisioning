# Audit: collaborators-live.ts, removed (2026-12-19 17:01, 2026-12-27 21:18 and 2026-12-28 00:47 UTC)

## What failed
- 2026-12-19: a removed person met a bare 403 page.
- 2026-12-27: removing them said "Network Error", and People still listed them.
- 2026-12-28: their page asked for the project's app twice and was refused.

## Why
- 2026-12-19, the product's: the Koala's sign-in callback answered someone it does not let in with nothing but a status.
- 2026-12-27: which request the browser lost was not kept, so the cause is not established.
- 2026-12-28, the product's: opening a project's app is the owner's, and a collaborator's page asked for it anyway.

## Fix
- 93115ca04: they land on root's "Projects you're on", told that Koala did not let them in.
- 5d220737b: a refusal on a page now names the requests the browser lost, so a second time would say.
- ec229d86a: opening a project's app is offered to the owner alone. `collaborators-live` passed on 2026-12-28 00:55 UTC, this step included.
