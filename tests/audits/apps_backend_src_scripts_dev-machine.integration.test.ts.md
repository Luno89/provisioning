# Audit: apps/backend/src/scripts/dev-machine.integration.test.ts (2026-12-17)

## What failed
`apps/backend/src/scripts/dev-machine.integration.test.ts` failed twice in `tests/test-failures.json`:
- 2026-12-02 00:10 UTC: two tests expecting `dev-machine.ts` to auto-retry a failed setup (`asks root to set it up again from where it stopped...`, `asks again for a later failure of the same revision...`).
- 2026-12-17 18:22 UTC: `waits past an earlier revision's ready or failed setup until the installed revision's setup finishes` failed at line 187 (`expect(retrySaid).toEqual(...)`).

## Cause
1. **2026-12-02 failure**: `dev-machine.ts` previously attempted to automatically ask root to re-run failed Koala setup behind the user's back; `59452e284` removed that auto-retry so `npm run dev` stops with root's failure reason directly and updated the integration tests accordingly.
2. **2026-12-17 failure**: Not a flake or race — when `f7822bdd7` fixed `alreadySettled` in `apps/backend/src/instances/lib/instance-setup.ts` so root ignores replays of an already-`'up'` `(revision, run)` (stopping restarted pods from overwriting rolled-back failure states), line 181 of `dev-machine.integration.test.ts` reused the already-settled `(revision: 2, run: 'run-2')` to report a subsequent failure. Root rightly treated that second report with the same `(revision, run)` as a duplicate replay.

## Code Audit (`dev-machine.ts` & `dev-machine.integration.test.ts`)
- **Polling & timers**: `untilRootAnswers` and `untilKoalaReady` run sequential `for (;;)` loops awaiting `fetch` then `pause` (injected in tests, zero real timers). No overlapping intervals or unawaited callbacks.
- **Shared state**: `told` is local to `untilKoalaReady`; each test creates an isolated `testDatabase()` and binds an ephemeral loopback port `0`, closing servers and restoring `process.env.PATH` / temp dirs in `afterEach`.
- **Unawaited work**: All fetches, file writes, process spawns, and server lifecycles are awaited.

## Fix
- `59452e284`: Removed silent auto-retry from `dev-machine.ts` so failures surface root's reason cleanly.
- `a8891ec1e`: Updated `apps/backend/src/scripts/dev-machine.integration.test.ts:181` to report the later revision-2 failure under a distinct run id (`run-2b`) rather than reusing the already-settled `run-2`.
