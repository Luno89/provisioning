# Faster layers: where the work stands (2026-12-31)

Branch `feat/layers-faster`, cut from `main` at 8e2463561. It builds the items of `docs/plans/layer-times-audit.md` that need no
further decision. Not merged, not pushed. `npm run typecheck` passes on the code as committed.

**Every time below was taken on the computer the work started on (16 threads, 62 GB). None compares with a time taken on another
computer.** "Files" is from the first file queued to the last one ended, without the layer's setup and teardown. All four runs
passed every file, without coverage, with nothing counted as changed or failed lately. Pressure is `/proc/pressure/io`, avg60, at
the start and the end of the run.

| run | commit | files | whole run | load average (max) | io some / full, start | io some / full, end |
|---|---|---|---|---|---|---|
| backend integration, 8 workers, before | 8e2463561 | 565 s | 637 s | 12.4 (18.9) | 0.08 / 0.05 | 0.87 / 0.24 |
| backend integration, 8 workers, longest first | bd77bef0f | 489 s | 639 s | 14.4 (24.1) | 0.06 / 0.01 | 0.24 / 0.18 |
| local-agent integration, before | bd77bef0f | 172 s | 176 s | 12.9 (17.8) | 0.14 / 0.10 | 0.00 / 0.00 |
| local-agent integration, idle polls of 5 s | bd77bef0f with item 2 uncommitted | 78 s | 81 s | 2.9 (3.5) | 0.08 / 0.08 | 0.20 / 0.14 |

## 1. Longest first: built and measured (bd77bef0f)

- What failed lately and what the change reaches start first, soonest answer first, as before. The rest start longest first, and a
  file with no recorded time before them. `tests/tiers/soonest-first.ts` is now `layer-order.ts`; the order is `inOrder` in
  `run-order.ts`.
- Watched failing first: `tests/tiers/run-order.test.ts` and `tests/tiers/at-once.component.test.ts`. Both pass, as do typecheck and
  the copies audit.
- **76 s less in the files (565 to 489), below the audit's 91-97 s.** The whole run took no less (637 and 639 s): its start includes a
  wait for the timed-run lock, held by a ship's unit layer. That ship ran during the second run, whose files took 86 s more in sum.
- One run each way. The audit's 43 s for container and 13-24 s for component were not measured.
- The owner's yes is on main: `a-layer-starts-its-slow-files-first` (d2d5901d7). Add no other entry.

## 2. Local-agent's idle poll: built, measured in part (506a70009)

- `ownTemporal` and `temporalProcess` take settings of the server. Only `device-worker` and `device-worker-follow` ask for one:
  `matching.longPollExpirationInterval` of 5 s. It reaches only the Temporal a test starts for itself.
- It hides nothing these files assert, by reading them and `token-front.ts`: a token is checked as a poll starts, the token still ends
  while a poll is open, and no case says how long a poll lasts.
- Watched failing first: the case in `packages/environments/src/temporal/temporal.test.ts`. It passes, as does typecheck.
- **94 s less in the files (172 to 78); the audit said about 140 of 175.** The load was also much lower in the second run. By case:
  53.0 to 5.7 s, 51.6 to 5.2 s, 51.3 to 5.8 s, and 114.3 to 68.6 s.
- Open: that last case, "starts a fresh worker with a fresh token", still sets the layer's length. What it waits on for the other 60 s
  or so was not looked into.
- Not run on this change: `npm run test:copies`, `npm run test:reached`.

## 3. Container files waiting for their namespaces: started, nothing uses it yet (c659241e4)

- Built: `goingOf` in `apps/backend/src/infrastructure/testing/namespaces-going.ts`, with its unit test. From a listing of the
  cluster it says what is still going, and what can never go: a namespace held by a finalizer the cluster does not clear itself, once
  no pod of the test files is left. Its test was written first but not seen failing before the code existed.
- No saving and no container run yet, before or after.
- The design it was written for, none of it built:
  - `wipedOn` in `test-namespaces.ts`, and so `removeAll`, a private cluster's `stop` and the wipe in `vitest.k3s-check.ts`, only ask
    k3s to remove, and return.
  - The teardown in `vitest.k3s-setup.ts` waits once until `goingOf` says nothing is going, and ends with why on `never` or when k3s
    itself ended. Then it makes the checks it makes today for namespaces and volumes left, and removes k3s whatever happened.
  - `test-namespaces.container.test.ts` and `private-cluster.container.test.ts` expect a namespace gone right after the call. They
    need the same wait, called by name; they must not lose the assertion.
  - Names are already unique per file and per set (`FILE_MARK` with random parts).
- A namespace held only by a finalizer the cluster does clear, or by a failing API discovery, is waited for with why, as today.

## 4. Not started

- **Private clusters only for the files that need them** (audit 10). `vitest.private-clusters-setup.ts` globs every file of the layer.
  Vitest keeps the asked-for files in `vitest.filenamePattern`, which is internal and in no published type. Item 3's change would
  already make their removal cheap.
- **The environments package's k3s test in three files** (audit 3). `dependencyContract` holds two `describe`s that could each be a
  file, with k3s's own cases as the third.
- **The checks suite's longest checks first** (audit 12). `longestFirst` in `tests/lib/timings.ts` is there to use, with
  `usualOfRun(process.env)('check', name)`. The suite itself is live, so it was not to be run here.

## 5. Why root's cluster stack went from about 2 to about 10 minutes: very likely found, and already fixed on main

- Stack start to the exporters step: 127-143 s in the five rehearsals of 12-28 and 12-29, 631 and 543 s in the two of 12-30.
- The kernel log of the 09:44 root on 12-30 shows two long gaps, one after each of the two `cdktf deploy` commands' pods had started:
  299 s and 268 s, where a root of 12-29 took 41 s and 49 s.
- de70f7530 describes that fault: when HashiCorp's service answered 502, a cdktf command stayed alive until the far end closed the
  connection, minutes later. It was committed at 16:11 UTC on 12-30, after both slow rehearsals (09:44 and 12:11 UTC), and is in main.
- An inference: no log of the slow roots shows the call itself, and no release rehearsal has run since. The next one's time settles it.
- The slow runs print a line that came with root's watch (12-29), so root was probably bootstrapped from the candidate's scripts, not
  from v2026.12.18 as the audit says.

## Before trusting any saving on the other computer

1. Recorded times live in `.git/koala-gates/timings.jsonl`, which git does not carry. With no record every file counts as unknown and
   starts by name, so longest first saves nothing until each layer has run once and been recorded there.
2. Measure backend integration both ways there, on a quiet computer, with the same record and no ship going.
3. Measure local-agent's integration layer both ways at a similar load.
4. Run container once before finishing item 3, and once after.
5. Run `npm run test:reached` and `npm run test:copies` once on the finished branch. Neither has run on it as it stands.

## Decisions needed

None found so far.
