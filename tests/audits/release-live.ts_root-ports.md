# Audit: release-live.ts#root-ports (2026-12-17)

## What failed
`tests/release-live.ts#root-ports` failed on `2026-12-14T12:47Z` (`2c6ac4165`) and `2026-12-17T06:28Z` (`5ee9104f1`), both times with:
`root answers the instance on 22, 53, 443, 3001` against expected `[22, 53, 80, 443, 3001]`.

## The cause
Not flakiness: commit `42b5ef2d2` (2026-12-11, decision `root-exposure`) intentionally closed port 80 on root (`scripts/root-node/firewall.sh` drops HTTP and `Caddyfile` sets `auto_https disable_redirects`, since certificates come over DNS and TLS). `tests/release-live.ts:550` had not been updated and still expected port 80 to answer.

## The fix
`c050f8f88` updated `tests/release-live.ts#root-ports` to include `80` explicitly in the probed candidate ports and assert that root answers only on `[22, 53, 443, ROOT_PORT]`, proving port 80 is closed from the network as `root-exposure` requires.
