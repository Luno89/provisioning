# Audit: flows.component.test.ts (2026-12-19 03:06 UTC; as an integration test 2026-11-22 03:24 UTC)

## What failed
- 2026-11-22: failed with frontend-routes and ends.
- 2026-12-19: the flow maps exited 1, with 23 endings that met their flow nowhere.

## Why
Both the graph's, and both when the code changed how it writes a route or a call: root's sign-in moved under `/oidc/interaction/:uid`, and d4232a171 moved every
call to `apiPath`, a tagged template the call finder did not read.

## Fix
- 60ce45c9c: the graph follows a mounted router back to its factory, with a parameter in its mount path.
- ff8852855: one template reader serves every kind of call, `apiPath` and `nestedPath` included. Fixture calls written with `apiPath` were seen unread first.
