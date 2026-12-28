# Audit: frontend-routes.integration.test.ts (2026-11-22 03:24 and 2026-12-19 03:23 UTC)

## What failed
- 2026-11-22: the browser's sign-in calls were read as `/api:*/login`, which no backend serves.
- 2026-12-19: 164 calls found where more than 300 are expected.

## Why
Both the call finder's, never a route missing from a backend. It lost root's sign-in when that moved under `/oidc/interaction/:uid`, and every call that d4232a171 wrote
with `apiPath`.

## Fix
- 60ce45c9c: the browser posts to the interaction through a client of its own, and the resume path is read from its type.
- ff8852855: the call finder reads `apiPath` templates; 365 calls after it.
