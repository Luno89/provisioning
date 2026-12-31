# No polling, every state finishes, and the time budget fails a hang

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Phase 0, built, then changed by a later decision.** The hang limits below were built (`d621054d8`, 2026-12-09) and are gone: since
  `c2481e4e2` (2026-12-28) a run is called stuck from its own record of how long it takes, never from a fixed clock (register,
  `stuck-told-from-slow-by-its-own-record`; `tests/lib/stuck.ts`). The one lock for timed runs is in use (`tests/tiers/timed-lock.ts`).
- **Phase 1, built in part.** `waitUntil` is deleted (`72db3a9e8`), one prober is left for what cannot tell when it is ready
  (`3d8ee4d7a`), and lint refuses a new wait that asks again (`polling/no-polling`, `a8b7e0ee5`). 249 of the old ones are still allowed
  by the lint's shrinking lists: 195 in the backend, 17 in the machine agent, 9 in engine-core, 8 each in the frontend and
  agent-engine, 7 in environments, 3 in provision, 2 in cdktf-infra. `serviceStep` still asks again.
- **Phase 2, not built.** There is no kstatus watcher and no one judge: see `docs/plans/readiness-design.md`.
- **Phase 3, built for the most part.** An app's deploy, resize, settings change and removal and a project's build are saved as an ask
  and named on their record once started (`e9d3af5ec`), a Koala's install the same way (`2a174b34c`); work for a machine that is off
  waits where the person sees it (`d3d050cbe`); a machine that dies tells root when it is back (`72772770f`); the states nothing wrote
  are gone from the cluster's record. Three are left: "Set up again" joins a setup that is still running instead of ending it
  (`startDecision`, `apps/backend/src/infrastructure/lib/provisioning.ts`); a client's import stays `importing` when its release is
  discarded or rolled back before it went live, and an Odoo project's first release ending that way leaves its app `deploying`
  (`settleImport` and `tellUntold`, `apps/backend/src/releases/services/OdooReleaseService.ts`).

What follows is the plan as it was on 2026-12-09, its audit included.

## Context

On 2026-12-09 the owner stopped all work and asked for an audit:
- "no polling everything should be and event, states have to finish one way or another"
- "delete waitUntil, unless there's actually a reason to use it, or pass in an event"
- "we already made a rule to fail after 120s what did you do with that rule?"
- "why can't you write a test"

What prompted it: test runs hung for 3–4 hours, and every fault had the same shape. A wait polls, hand-writes its own "this will never come", gets it wrong, and the failure becomes a hang instead of a red test.

Rules already decided:
- `events-not-waits`, 2026-11-19: "so that its a socket like implementation vs a wait", plus "one visible prober" for what can't send events.
- `test-layers`, 2026-11-23: "Each layer has a time budget, and going over fails it": unit 1 s and 2 min, component 10 s and 5 min, container 60 s and 15 min.

Work stopped:
- **Test-worlds Task 5, round 3.** Its uncommitted edits in tw-k3s are kept as they are.
- **Readiness Plan 1.** Task 1 is done; Tasks 2–7 wait.
- **Task 16** is merged.

## What the audit found

### 1. The budget can't fail a hang

- **No timeouts at all.** Every vitest config sets `testTimeout: 0` and `hookTimeout: 0` (`tests/tiers/projects.ts:71-72,87`, the agent-engine and engine-core configs, run-ends, fixtures, and `afterAll(…, 0)` in the backend setups).
- **Judged only afterwards.** A test's time is judged only in `tests/tiers/timing-reporter.ts` `onTestRunEnd`, after the run ends, and only for tests that passed. A layer's time is judged in `tests/tiers/run-layer.ts:50`, after `spawnSync`, which has no timeout.
- **So nothing ever stops a hung test.**
- **Unit and integration only print.** `HELD` in `timings.ts` and `slow.ts` leaves them out, so unit ran 2.8 min against 2 min and passed. `test:integration` doesn't go through run-layer, so it has no layer budget at all.

### 2. Polling is everywhere

- **About 95 product sites, about 40 of which can hang.** Two causes:
  1. `LIVE_ACTIVITY` (`apps/backend/src/platform/lib/activity-liveness.ts:5`) heartbeats a loop that waits for ever.
  2. `assessWorkload` (`packages/provision/src/workload-health.ts:102`) never calls Pending or Unschedulable, a probe that never passes, "no pods" or ProgressDeadlineExceeded final. Every Kubernetes wait inherits that.
- **About 200 test sites can hang.**
  - Three helpers have no end at all: `three-roles.ts:97 until` (40 sites, and it swallows Hopeless), `wiring-world.ts:118 until` (61 sites), and `InstancePresence.integration.test.ts:19` (31 sites).
  - Many `waitUntil` calls have no `ended`.
  - Raw sleep loops.
  - About 20 `kubectl wait --timeout=720h` in tw-k3s, which Task 5 already replaced.
- **Every dependency start polls** through `serviceStep` (`packages/provision/src/service.ts:51`). A process that stays alive but never answers hangs: Mongo, Temporal, k3s, MinIO, mail, and root's k3s stuck `activating`.
- **Event-driven code already exists and is little used:**
  - `until()` in `packages/engine-core/src/until.ts`;
  - `informers()` (list and watch) in `packages/provision/src/informer.ts` and `rolledOut()` in `packages/provision/src/rolled-out.ts`;
  - `untilFileSays` (fs.watch) in `tests/lib/watch-file.ts`;
  - compose `endedForGood` in `packages/provision/src/compose.ts:96`.

### 3. Product states that never finish (about 20 paths)

- **A record saved before its workflow starts.** It has `temporalWorkflowId: ''` and nothing follows it. This happens in app deploy, resize and sync-config (AppDeploy.ts:195, TemporalBridge.ts:701,755,854), in the Koala install's `asked` (InstanceService.ts:135 → KoalaInstalls.ts:93), and when removal marks every app `destroying` up front. It breaks CLAUDE.md's rule that "a record names its workflow only once the workflow has started".
- **A Kubernetes state is never final.** That leaves `deploying`, a provision piece's `working`, and `installing` waiting for ever.
- **An offline machine.** Work on the device queue waits with nothing shown.
- **The machine side dies without telling root.** This covers the agent install, the join after its code is used, and self-upgrade.
- **Follow loops that die.** `TemporalBridge.follow` drops a follower when its settle throws. `OdooReleaseService.watch` throws outside a try.
- **States left behind by other paths:**
  - Odoo's first release ending discarded leaves the app `deploying`;
  - `clientImport` stays `importing`;
  - a module update in the backend process is lost on restart;
  - a stuck provision run blocks "set up again".
- **About five Kubernetes "final" rules, each on its own terms.** `assessWorkload`, `rollout.ts`, `setupWaits`, `cluster-jobs` and `podVerdict`/`servingOf` disagree on crash loops, failed Jobs and image pulls, and none treats Pending as final. `waitUntil` treats 404 and 409 as temporary, against `statusFailure`.

## Approach

### Phase 0: a hang fails within its limit

This comes before any wait is fixed. As built (merged into test-worlds 2026-12-09), after the owner's decisions that day:

- **Hang limits fail live**, naming what they stopped: a test or hook at 10 s in unit, 60 s in component and contract, 300 s in dependency, container and integration; a layer's global setup at 600 s, naming the step it was in; a layer at twice its LAYER_BUDGET.
- **Speed budgets are reported, never failed, until each layer has a baseline** (owner: "maybe we should losen them untill we have baselines"). Unit's are measured in its plain run, since coverage instrumentation slows tests unevenly.
- **One machine-wide lock for timed runs.** A run waiting for it names who holds it. A layer's time is measured only under the lock.
- **The coverage gather runs every layer of every workspace**, reports each, and names each failing test or file.
- **Inner test runs get an environment of their own**, and a world started inside another live world makes a run of its own.
- **Red first:** fixtures that never end fail at their hang limit; slow fixtures pass and are reported.

### Phase 1: one way to wait

- **Delete `waitUntil`** (`packages/provision/src/wait-until.ts`), and with it `tests/lib/until.ts`, three-roles `until`, wiring-world `until`/`untilWhile`, InstancePresence's loop, `untilPolling`, and every raw sleep loop.
- **What's left:**
  - **`until(source)`** from engine-core: each wait passes in the event it waits on. The sources:
    - Kubernetes list and watch (`informers`/`rolledOut`);
    - a child process exiting or printing a line;
    - socket and emitter events;
    - a Mongo change stream;
    - a Temporal result or signal (`handle.result()`);
    - fs.watch (`untilFileSays`);
    - `docker events`;
    - the systemd journal.
  - **One visible prober**, only for what can't push: public DNS, a remote SSH port, the OVH, DNS and GitHub APIs, and HTTP health where the thing offers no ready line. It is shown in progress, and each use must name the final state that ends it.
- **A lint rule** refuses `setTimeout` or `sleep` in a loop, `setInterval` used for waiting, and any import of the deleted helpers. The prober is the one allowed home.
- **Every caller moves, as one change list per area.**
  - **Product callers** follow the audit's groups: Kubernetes watch, process, Temporal, socket, docker/file, prober.
  - **Test callers** go to the event their fake or real thing already emits. The wiring fakes, presence sockets and Mailpit get a push.
  - **Shell scripts** use `kubectl get --watch` or `kubectl wait`, `docker events`, `journalctl -f`, `inotifywait` and `tail --pid`.

### Phase 2: one judge of final vs temporary (readiness Plan 1, re-ordered)

- **The judge** is the pinned kstatus watcher plus Koala's judge (readiness Plan 1, Tasks 3–7). It replaces all five Kubernetes rules.
- **Truly final:**
  - an image that doesn't exist or isn't authorized;
  - Unschedulable;
  - ProgressDeadlineExceeded;
  - a missing workload;
  - a failed Job;
  - a refused CRD;
  - a failed unit;
  - a crash judged by learned behaviour.
- **Dependency starts (`serviceStep`)** end on the judge plus the process's own events, so a process that is alive but never answers is judged, not waited on.
- **`waitUntil`'s 404/409 rule** goes along with it. `statusFailure` is the one HTTP rule.

### Phase 3: every product state finishes

- **Start the workflow before writing its id.** Start it first, with a deterministic id, then write the record with that id. A failed start writes `failed` with why. This covers app deploy, resize, sync-config, pipeline, Koala install, and project and account removal (each app is marked only as its destroy starts).
- **Followers can't die quietly.** `TemporalBridge.follow` and `OdooReleaseService.watch` keep following after a throw and say why on the record.
- **An offline machine is a state the person sees**, driven by the machine's own disconnect event ("waits for <machine> to come online"). Removing the machine ends the work as failed.
- **The machine side reports its own death.** A crash or reboot of the agent install, the join or self-upgrade is reported by the agent's next connect, and root marks the state failed.
- **States left behind:** fix Odoo's first-release `deploying`, `clientImport`, and the module update's state across a restart. Let "set up again" end a stuck run. Remove the declared states nothing writes.

### Order and agents

- **Order:** Phase 0 first, on the test-worlds branch. Then Task 5 resumes, its round 3 done under the new rules. Then Phase 1's waits that need no judge (processes, sockets, files, Temporal results, the test helpers) beside Phase 2 (readiness Plan 1); Phase 1's Kubernetes waits move with the judge. Phase 3 comes last.
- **Agents:** at most 3, each run under a Monitor. A run that goes past its budget now fails by itself.

## Verification

- **Phase 0:**
  - a fixture test, hook, global setup or layer that never ends fails at its hang limit, naming it;
  - a slow fixture passes and is reported over its speed budget;
  - a second timed run waits on the lock and names the holder;
  - the gather runs and reports every layer of every workspace.
- **Phase 1:**
  - lint refuses a new sleep loop and any import of the deleted helpers;
  - a search finds `waitUntil` nowhere;
  - each moved wait has a red-first test of the failure it must end on: a pod that can't be scheduled, a missing workload, a process alive but never ready, a socket that never connects. Each ends within its budget.
- **Phase 2:** readiness Plan 1's own proofs on a real k3s, plus the recorded fixtures.
- **Phase 3:** for each path, a test that kills the process between saving and starting, or kills the machine side, and shows the state ending `failed` with why. The tiers pass, then one VM run.
