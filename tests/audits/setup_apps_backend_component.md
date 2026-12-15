# The backend component layer's setup failing twice

## What failed

- **2026-12-15 03:39:** at the end of several component files (`tests/tiers/live-hold.component.test.ts` and others), the layer's own mongod, whose dbpath was under the run's `mongo-component`, was still running after the file's last afterAll.
- **2026-12-15 06:35:** `tests/alignment/trace.component.test.ts`, plus `ends` and `flows`: "the repository's trace graph was not built for this run".

## Why

- **The mongod:** 59b81a4fb made the steps' wipe check a step after wiping it and set it up again if not done. `apps/backend/vitest.setup.ts` wipes the layer's Mongo in each file's afterAll through a step whose process object the file never started. So the check said "not started", and the set-up-again started a mongod as the file's own child.
- **The graphs:** ship had started rerunning only what a change reached. The rerun worked out which optional setups its files needed by reading only the workspace's `OPTIONAL_SETUPS` table. The repo graphs are in `COMPONENT_SETUPS`, so a partial rerun never built them.

## Fix

- **a8ac3a7b1:** a wipe never checks or sets up. It waits until what it took is gone, then runs only a step's own `restore`, and only Temporal has one.
- **e6ac43fd0:** a rerun reads every setup table a workspace exports (`providersIn` in `tests/coupling/setups.ts`), with a unit case for the component table.
- Both are in ship's passing run on 9c9f93ff0, where the component layer ran with `repo-graphs` and left nothing running.

## What is left

Nothing for these two faults. Since the gate change, a fault like either one is recorded against this setup key, not against every file it touched.
