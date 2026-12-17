# Audit: release-live.ts#pull-fails (2026-12-17)

## What failed
`tests/release-live.ts#pull-fails` failed twice on 2026-12-17:
- 16:34 UTC on `8679c1dc1` (`tests/.vm-logs/release-live-2026-12-17T15-53-55-654Z/run.log`)
- 18:07 UTC on `f2d080364` (`tests/.vm-logs/release-live-2026-12-17T17-19-44-696Z/run.log`)

Both times, picking the unpullable image `nothing-*` failed with `ErrImagePull`, rolled back to the candidate release, and reported `failed "The upgrade to nothing-... failed, so it was rolled back to ..."` to root — and immediately afterward root received `ready "Running <candidate>"`, failing `root did not hear installing then failed`.

## Cause
A real product race between a restarted instance backend and root's `InstanceService.reportSetup`:
1. With under 3.0 GB unclaimed memory on the instance VM, `self-upgrade.ts` chose stop-first upgrade (`upgrade.sideBySide=false`), scaling the candidate's revision-3 `backend` down to 0 before attempting revision 4 (`nothing-*`). When revision 4 failed to pull, `helm rollback` restored revision 3's manifest (`KOALA_RELEASE_REVISION=3`) and started a fresh `backend` pod.
2. Both `self-upgrade.ts` (`followRelease`) and the fresh revision-3 `backend` pod (`Provisioning.start()` → `koalaRolloutWaitFor`) waited on the same Deployment rollout. Right after `self-upgrade.ts` reported `status: 'failed'` to root, `Provisioning.start()` finished waiting and called `tellRoot(current)` on revision 3's already-completed (`state: 'up'`) setup record because `toldRoot` is in-memory only.
3. Because `before` in `progressSince(undefined, record)` is `undefined` after a process restart, `progressSince` emits all 11 individual piece `done` events first (each mapping to `heard.state === 'running'`) followed by the final `set-up: done` event (`heard.state === 'up'`).
4. The first fix (`f2d080364`) checked `before.state === heard.state` in `alreadySettled`, which only caught `up` after `up`. The first replayed piece `done` event (`running`) bypassed `alreadySettled`, rewound `instance.setup.state` from `'up'` back to `'running'`, and let the 12th event (`set-up: done`) overwrite root's `failed` upgrade status with `ready "Running <candidate>"`.

## Fix
- Updated `alreadySettled(before, heard)` in `apps/backend/src/instances/lib/instance-setup.ts` so once a `(revision, run)` is `'up'`, any replay for that same `(revision, run)` — including replayed piece `done` lines (`'running'`) and `set-up: done` (`'up'`) — is ignored idempotently (`200 OK`, no mutation of `instance.setup`, `status`, or `detail`, no `serviceChanged`/`routesChanged`). Likewise, once `'failed'`, replayed `'running'`/`'failed'` lines for the same `(revision, run)` are ignored while a new run or revision proceeds normally.
- Preserved at-least-once delivery from `Provisioning.start()`: if root never heard `'up'` before a restart (`before` is `undefined` or `'running'`), the redelivery still settles root to `'ready'`.
- Reproduced red → green in `apps/backend/src/instances/services/InstanceService.test.ts` (replaying piece `done` followed by `set-up: done` after both an in-flight upgrade and a rolled-back upgrade failure) and `apps/backend/src/instances/lib/instance-setup.test.ts`.
