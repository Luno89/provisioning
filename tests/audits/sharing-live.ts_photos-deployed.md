# Audit: sharing-live.ts, photos-deployed (2026-12-28 01:22 and 01:38 UTC)

## What failed
- 01:22: `A bad HTTP response code (401) was received when fetching the script`: Immich's service worker did not register.
- 01:38: Immich's WebSocket failed its handshake with 502.

## Why
Both the product's.
- 01:22: browsers fetch a module service worker without cookies, so the edge saw nobody signed in.
- 01:38: Caddy's `forward_auth` passed the request's `Upgrade` and `Connection` headers on to Koala's sign-in check. No app behind Koala's sign-in could open
  a live connection, not only Immich.

## Fix
- 7c271169f: a built-in app's sign-in spec can name its one module script, and the edge lets an exact GET of that file through without sign-in.
- c33be87d0: the sign-in check is asked without those two headers. Tested against a real Caddy in `EdgeAuthCaddy.integration.test.ts`.
