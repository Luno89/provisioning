I've audited the long-running states in `apps/backend/src`, `apps/local-agent/src` and `packages/*/src`. Most states do end, but I found about 20 concrete ways a state can stay non-final for ever. Paths below are relative to `/home/luno/Code/provisioning/.claude/worktrees/test-worlds/`.

## What every flow below relies on

- **No time limits anywhere.** No workflow or activity sets a schedule-to-start or schedule-to-close timeout, or a workflow execution timeout. Every activity uses `startToCloseTimeout` of about 10,000 years and `heartbeatTimeout: '1 minute'` (`apps/backend/src/platform/lib/activity-liveness.ts:1-5`).
- **Retries never stop on a temporary failure.** `ACTIVITY_RETRY = WAITING_RETRY` sets no maximum attempts (`activity-retry.ts`). Only failures that `failureOf` calls final are made non-retryable (`packages/engine-core/src/classified-failures.ts:14-24`).
- **The heartbeat only proves the process is alive.** `heartbeatWhileRunning` beats every second while the activity's promise is pending (`packages/engine-core/src/liveness.ts:20-44`). It catches a dead worker, but an `await` that never returns heartbeats for ever.
- **Rollout waits are unbounded by design.** `until()` has no deadline (`packages/engine-core/src/until.ts:18`). `installArgsOf` refuses `--wait`/`--timeout`, with the message "Koala follows the rollout itself" (`apps/backend/src/instances/lib/koala-chart-install.ts:35`). So "waiting" ends only on a judged verdict.
- **A Kubernetes final condition nobody reads.** Nothing reads Deployment `Progressing=False / ProgressDeadlineExceeded`. A pod that cannot be scheduled is only ever "waits for room" (`packages/provision/src/rollout.ts:73-76`), which means waiting.
- **Machine queues.** Work on an offline machine's queue (`deviceQueue`) is never picked up and never times out (`apps/backend/src/workflows/machine-cluster.ts:14-18`, `deletion-telling.ts:43`).

## The states, one by one

### 1. App deploy, resize, sync-config and destroy: `DeploymentMetadata.status`
- **Stored:** `apps/backend/src/platform/lib/types.ts:104`
- **Non-final:** `deploying`, `destroying`. `discovered` is declared but nothing writes it.
- **What ends it:** the Temporal workflow result. `TemporalBridge.followUntilClosed`/`settle` (`apps/backend/src/infrastructure/services/TemporalBridge.ts:353-441`) is fed by a Mongo watch on `status ∈ {deploying, destroying}` with a non-empty `temporalWorkflowId` (`apps/backend/src/infrastructure/lib/followed-work.ts:12-25`), plus a scan when the backend starts (`TemporalBridge.ts:472-481`).
- **What does not end it:** the reconcile loop `checkApps` skips `deploying` (`TemporalBridge.ts:514`).
- **Escape hatch:** a person can still Destroy a stuck app (`TemporalBridge.ts:631-661`).

STUCK RISKS:
- **The workflow never starts.** `startAppDeploy` saves `deploying` with `temporalWorkflowId: ''` (`apps/backend/src/infrastructure/services/AppDeploy.ts:195-202`), then calls `workflow.start` (line 205). If start throws, or the process dies before line 212 writes the id, the app is `deploying` with no id. It is never followed and never reconciled. The same pattern is in `resizeDisk` (`TemporalBridge.ts:701-711`) and `syncConfig` (`TemporalBridge.ts:755-765`).
- **The workload never becomes ready.** `awaitWorkload` loops every 30 s while health is `starting` or `unknown` (`apps/backend/src/workflows/await-workload.ts:56-76`). Scenarios: a pod Pending for want of room or GPU, a Deployment past its progress deadline, a Service with no ready endpoints (`servingOf` waiting), or a cluster read failing with a temporary error. The workflow runs for ever and the app stays `deploying`.
- **The machine is offline.** `startMachineCluster` queues `MachineClusterActivity` on the device queue (`machine-cluster.ts:20-21`). If the machine is off, nobody polls the queue and the app stays `deploying`.
- **Settling fails once.** If `settle` throws (Mongo error, or `deployment()` with no `meta`), `follow()` only logs it and removes the follower (`TemporalBridge.ts:336-339`). It is retried only on the next write to that record or the next backend start.
- **Project or account removal stops halfway.** All the apps are marked `destroying` with `temporalWorkflowId: ''` up front (`apps/backend/src/activities/RemoveProjectActivities.ts:121`, `RemoveAccountActivities.ts:128`). Children are then destroyed one at a time (`apps/backend/src/workflows/project-apps.ts:9-15`, `DeleteAccountWorkflow.ts:60-62`). If one destroy fails, the parent stops and every later app stays `destroying` with an empty id, which nothing follows.
- **Module update runs in the backend process.** `AppService` sets `deploying` and runs a fire-and-forget closure (`apps/backend/src/infrastructure/services/AppService.ts:56-105`). If the backend restarts mid-build:
  - with no earlier workflow id, the app is stuck `deploying`;
  - with an old id still on the record, the watch follows the old, completed workflow and marks the app `running` early.
- **Odoo release creates the record without a workflow.** `deploymentFor` writes `deploying` with no workflow id (`apps/backend/src/releases/services/OdooReleaseService.ts:355-371`). Only `tellUntold` moves it on: to `running` when a release goes live, or to `failed` only if no other release is live or superseded (lines 499-500). If the first release ends `discarded`, `rolled-back` or `superseded`, the app stays `deploying` for ever.
- **Namespace stuck terminating (slow, not permanent).** `removeNamespace` waits 720 h for the namespace to go (`apps/backend/src/infrastructure/lib/app-namespace.ts:68-71`). A finalizer that never clears keeps the app `destroying` for 30 days before it fails.

### 2. Koala install on a machine: `install.state` plus the instance `status`
- **Stored:**
  - `KoalaInstallRecord.state` at `apps/backend/src/instances/lib/koala-installs.ts:9`, with values in `packages/engine-core/src/koala-install.ts:33`;
  - `InstanceRecord.status` at `apps/backend/src/instances/lib/instances.ts:7,48`.
- **Non-final:** `asked`, `installing`. On the instance: `waiting`, `joined`, `installing`.
- **What ends it:** only signals from the machine, through `KoalaInstallWorkflow`. The workflow waits on `condition()` with no timer (`apps/backend/src/workflows/KoalaInstallWorkflow.ts:31-49`). Cancellation writes `failed` (lines 22-28). Reconnecting the machine asks again; it does not fail anything.

STUCK RISKS:
- **Root dies before the workflow starts.** `placeOn` saves `joined` + `asked` (`apps/backend/src/instances/services/InstanceService.ts:135-146`) before `workflows.start` (`apps/backend/src/machines/services/KoalaInstalls.ts:93`). `installNotStarted` runs only if start throws; a crash in between leaves `asked` with no workflow. After that:
  - the machine's reports get 503 and the machine retries them for ever (`apps/local-agent/src/root-progress.ts:43`, `packages/provision/src/wait-until.ts:41-64`);
  - `connected()` signals a workflow that does not exist (`KoalaInstalls.ts:204`).
- **The machine-side install dies or gives up.** A local-agent crash or reboot, or an error that is not a `StepFailed` (for example root refusing a progress report with `Hopeless`), is only written to the machine's own output (`apps/local-agent/src/koala-install.ts:194-197`). If the "failed" report itself cannot be sent, the install also stays `installing` (`root-progress.ts:63-79`).
- **Koala is on the machine but never reports its setup.** The last stage is done, so `settled()` sets `installing` ("is setting itself up") (`koala-installs.ts:65-67`). It ends only when a setup report arrives, so it waits on state 3 below.
- **The person cannot retry.** "Set up again" is allowed only once the setup has `failed` (`apps/backend/src/instances/lib/instance-setup.ts:232-237`).
- **Self-upgrade dies mid-way.** `scripts/self-upgrade.ts:112` reports `installing` and then follows the release with no time limit (lines 146-158). If the pod waits for room, or the script dies, the instance stays `installing` "Upgrading from X to Y".

### 3. The provision procedure and its setup pieces: `ProvisioningRecord`
- **Stored:** `apps/backend/src/infrastructure/lib/provisioning.ts:7`. Run states and piece states are in `packages/engine-core/src/koala-install.ts:157,161`.
- **Non-final:** the run `running`; pieces `waiting`, `working`.
- **What ends it:**
  - `Provisioning.follow` waits for the workflow to end and then `settle`s the record (`apps/backend/src/infrastructure/services/Provisioning.ts:316-338`);
  - when the process starts, it resumes every `running` record (lines 137-139);
  - a record with no workflow is started again (lines 188, 254-267).
  - This flow is well covered.

STUCK RISKS:
- **A piece never finishes.** Pieces retry temporary failures for ever (`apps/backend/src/workflows/ProvisionPieceWorkflow.ts:8`). The wait helpers have no deadline:
  - `followRelease` (`packages/provision/src/chart.ts:112-121`);
  - `untilRolledOut` and `applyWatched` (`apps/backend/src/activities/watched-apply.ts:79-93`).
  - In `watched-apply.ts`, an unreadable cluster (`readAll` → `unread`, lines 27-33) is never final, even for 403. So pods waiting for room, or RBAC-forbidden reads, keep the piece `working`, the run `running`, and the instance `installing`.
- **A stuck run blocks every new run.** `startDecision` joins the existing `running` record instead of starting another (`provisioning.ts:87-94`), and `again()`/`rootAsked()` go through it. A stuck run therefore also blocks "set up again".
- **Machine-target piece on an offline machine.** The `finally` in `ProvisionPieceWorkflow.ts:22-24` calls `stopMachineClusterWhenIdle`, which waits on the device queue. If the machine is offline, it never returns.
- **Starting the run never gives up.** `begin()` retries a temporary start failure for ever (`Provisioning.ts:296-306`). That is reasonable while Temporal is down, but nothing bounds it.

### 4. The setup Jobs per chart revision
- **Where:**
  - from outside, `releaseRollout` for Jobs labelled `koala.app/setup` (`packages/provision/src/rollout.ts:224-250`), driven by `followRelease`;
  - from inside the chart, `setupWaits` (`apps/backend/src/instances/lib/setup-waits.ts:15-34`).
- **Non-final:** the Job is `changing` ("runs" or "has not started").

STUCK RISKS:
- **`setupWaits` only knows one kind of failure.** It fails only on the Job condition `Failed=True` (line 13). A predecessor Job with ImagePullBackOff, unschedulable pods, a large `backoffLimit`, or a missing Job means waiting for ever; a 404 counts as "not there yet" (`wait-until.ts:26`). The waiting Job's pod then runs for ever. `releaseRollout` sees that Job as "runs" with no crash, so it keeps rolling, and state 2 or 3 above never ends.
- **Pods waiting for room.** Setup Job pods that cannot be scheduled are only reported as "waits for room" (`rollout.ts:219-222`).
- **Helm release interrupted.** A release left `pending-install` or `pending-upgrade` by an interrupted helm makes every later apply fail. Nothing rolls it back (`chart.ts:79-85`). This fails rather than hangs, but it fails on every retry.

### 5. Machine cluster start and stop: `ClusterMetadata.status`
- **Stored:** `apps/backend/src/platform/lib/types.ts:15`
- **What is actually written:** only `stopped` and `healthy` (`apps/backend/src/machines/services/MachineClusters.ts:52-63`, `apps/backend/src/machines/lib/machine-clusters.ts:87`). Starting and stopping are not stored; they live inside the calling workflow.
- **Dead states:** `provisioning`, `destroying`, `failed`, `discovered`, `destroyed` are declared but nothing writes them. A legacy record in one of them would stay there.

STUCK RISKS:
- **Start or stop on an offline machine.** The activity waits on the device queue with no schedule-to-start timeout, so the caller (deploy or provision piece) hangs.
- **`healthy` goes stale.** Nothing moves `healthy` back when the machine goes off.

### 6. Machine join: `MachineJoinCode.progress`
- **Stored:** `apps/backend/src/machines/lib/machines.ts:12-23`
- **Non-final:** a progress state of `started`, before `connectedAt`.
- **What ends it:** reports from the machine. Expiry (`joinCodeLapsed`, line 39) applies only to an unused code.

STUCK RISKS:
- **The join script dies after using the code.** If it dies mid-stage (k3s, mesh, service), `usedAt` is set, `connectedAt` is not, and the progress stays `started` for ever. `joinShown` keeps showing it (line 25). A person can dismiss it, but nothing marks it failed.

### 7. Releases: `OdooRelease.state`
- **Stored:** `apps/backend/src/releases/lib/odoo-release.ts:27`. Unsettled states are listed at `apps/backend/src/releases/lib/release-run.ts:67`.
- **Non-final:** `queued`, `preparing`, `preview`, `cutting-over`, `rolling-back`.
- **What ends it:** the `watch` loop (`apps/backend/src/releases/services/OdooReleaseService.ts:505-550`). When the run is no longer running, in-flight releases become `failed` "stopped before it said how it went". `recover()` runs at startup (`apps/backend/src/index.ts:435`).
- **By design:** `preview` waits on a person's decision with no limit.

STUCK RISKS:
- **The watch loop throws.** An exception in `tellUntold`, `save` or `startRelease` is not inside a try, so the loop rejects. `follow` drops it (line 455) and nothing retries until the backend restarts.
- **Client import never settles.** `clientImport.state = 'importing'` (line 173) is settled only when the release ends `live` or `failed` (`settleImport`, line 268). A release that ends `superseded`, `discarded` or `rolled-back` leaves `importing` for ever.

### 8. Pipeline runs and builds
- **Stored:** `PipelineRunMetadata.status` (`types.ts:268`) and `ProjectMetadata.lastBuildStatus` (`types.ts:182`).
- **Non-final:** `queued`. `running` is declared but I found nothing that writes it.
- **What ends it:** `TemporalBridge.settle`, through the `watchLiveRuns` watch.

STUCK RISKS:
- **The workflow never starts.** Same pattern as apps: `queued` with `temporalWorkflowId: ''` is saved before `workflow.start` (`TemporalBridge.ts:854-872`).
- **The build pod is never scheduled.** The build Job loop treats a Pending pod as `starting` for ever (`apps/backend/src/activities/RunPipelineActivity.ts:159-167`).

### 9. Check runs: `Level2Run.state`
- **Non-final:** `running` (`apps/backend/src/checks/services/Level2Service.ts:196`).
- **What ends it:** the workflow result in `settle` (lines 241-257), with `recover()` at startup (lines 113-116).

STUCK RISKS:
- **Not followed until restart.** If `grants.issue` or `tools()` throws after the `running` record is saved (lines 208-212), the run is `running` with no workflow until the backend restarts. Then it ends `interrupted`.
- **`waitForBuild` has no idle limit.** It waits for ever on a build stuck `queued` or `running` (`apps/backend/src/activities/CheckRunActivities.ts:560-569`). `waitForRelease` does have one, but it counts a `queued` build as "moving" (line 550).

### 10. Dependency states: `DependencyStates`
- **Stored:** in memory plus written rows (`apps/backend/src/platform/services/DependencyStates.ts`).
- **States:** `answering`, `down`, `refused`.
- **How it moves:** `down` is rechecked with backoff while a check exists. `refused` is terminal and never clears (lines 97-105, 107-108).

No permanent stuck state for a person waiting. Two edge cases:
- **No check and no new answer.** A dependency reported only by its connection (`toldByConnection`, no check) stays `down` until something calls `answered()`.
- **Account removal waits on machines.** It waits for every machine's uninstall signal, and for the Koala to be `deleted`, with no limit (`apps/backend/src/workflows/RootAccountRemovalWorkflow.ts:41-44`). Only `offSince` is shown to the person.

## Where "temporary vs final" is decided

**Pods, workloads and Jobs:**
- `packages/provision/src/workload-health.ts:93` `assessWorkload`: CrashLoopBackOff, ImagePullBackOff or CreateContainer* → unhealthy at once; 3 or more restarts within the last hour while not ready → unhealthy; Pending → `starting` for ever.
- `packages/provision/src/workload-health.ts:119` `reconciledStatus`: moves only between `running` and `unhealthy`; never touches `deploying` or `failed`.
- `packages/provision/src/rollout.ts:63-71,173-174` `look`: `ReplicaFailure` or an image-pull refusal → hopeless at once.
- `packages/provision/src/rollout.ts:141-150` `verdictOn`: CrashLoop is final only after 3 tries counted since a sibling became available; no time limit; no ProgressDeadline.
- `packages/provision/src/rollout.ts:211-217` `jobRefused` (setup Jobs): `Failed=True` or a pull refusal → final; 3 crash tries → final.
- `packages/provision/src/rollout.ts:255-270` `stuckHook`: Helm hook pods; refusal → final; 3 crash tries → final; otherwise falls back to `assessWorkload`'s rule.
- `apps/backend/src/instances/lib/setup-waits.ts:13` `setupWaits`: only Job `Failed=True` is final; pull errors and crashes are not.
- `apps/backend/src/activities/cluster-jobs.ts:72-80` `runClusterJob`: `status.failed > 0` → final on the first failed pod; also takes `assessWorkload` unhealthy as final.
- `apps/backend/src/activities/RunPipelineActivity.ts:162-165` (build Job): same rule as `cluster-jobs`.
- `apps/backend/src/infrastructure/lib/cluster-workloads.ts:138` `podVerdict` (display only): its own `BROKEN` table; Pending past a grace period → "warning"; has its own "restarted in the last hour".
- `apps/backend/src/infrastructure/lib/app-serving.ts:24` `servingOf`: a Service that selects nothing → hopeless; no ready endpoints → waiting for ever.

**Cluster reads and watches:**
- `packages/provision/src/informer.ts:316-321` `kubectlFailure`: HTTP status via `statusFailure`; otherwise "cluster unanswered" text → temporary, anything else → final.
- `packages/provision/src/informer.ts:375-403` (watch): 410 → list again; final status → broke; anything else → reopen for ever.
- `apps/backend/src/activities/CheckWorkloadActivity.ts:34-37`: uses `failureOf`; a final read error → unhealthy.
- `apps/backend/src/activities/watched-apply.ts:27-33` `readAll`: every read error is "unread", never final.
- `apps/backend/src/activities/VerifyGpuRuntimeActivity.ts:39-41,58-60`: every read error is "rolling", never final.

**General failures, Temporal and outside services:**
- `packages/engine-core/src/failures.ts:206-252` `statusFailure` / `failureOf`: the master rule. 429 and 5xx → temporary; other 4xx → final; network codes → temporary; unknown → final.
- `packages/engine-core/src/classified-failures.ts:14-24` (activity boundary): `failureOf` final → non-retryable; temporary → retried for ever.
- `packages/provision/src/wait-until.ts:31-37` `waitUntil`: 404, 409 and 425 are temporary (not there yet), which contradicts `statusFailure`, where 404 is final.
- `apps/backend/src/platform/lib/readiness.ts:113-126` `readinessVerdict`: `refused` → hopeless; `down` → waiting.
- `apps/backend/src/platform/services/DependencyStates.ts:78-84`: final → returned without recording; temporary → `down`.
- `apps/backend/src/platform/services/DependencyStates.ts:161-166` (first check): a final check failure → `down`, retried, not `refused`.
- `apps/backend/src/platform/services/DependencyStates.ts:185-193` (recheck): any error → recheck again; never final.
- `apps/local-agent/src/root-progress.ts:19-31` `askRoot`: `failureOf`/`statusFailure` final → `Hopeless`, otherwise retry. But `waitUntil` then retries 404 and 409 anyway.

**Workflow results and release flows:**
- `apps/backend/src/platform/lib/workflow-close.ts:22-55` `closedWith` / `endingOf`: not found → failed; `WorkflowFailedError` → failed; final → throw; otherwise retry.
- `apps/backend/src/releases/services/OdooReleaseService.ts:531-534`: run gone while in flight → `failed`.
- `apps/backend/src/activities/CheckRunActivities.ts:550-554`: idle time (`RELEASE_IDLE_MS`) → final.

## Do they agree?

**Not fully.** The HTTP and error layer (`failureOf` / `statusFailure`) is one shared rule, and most code goes through it. The Kubernetes readiness layer has about five rules that each decide on their own terms:
- **A crash loop:** final at once in `assessWorkload`, `runClusterJob` and `podVerdict`; final after 3 counted tries in `rollout.ts`; never final in `setupWaits`.
- **A failed Job:** final on the first failed pod in `cluster-jobs` and the pipeline; final only on `Failed=True` in `rollout.ts` and `setupWaits`.
- **Image pull:** final in `rollout.ts`, `assessWorkload` and `cluster-jobs`; never in `setupWaits`.
- **Pending or unschedulable, and ProgressDeadline:** never final anywhere. `podVerdict` downgrades a long Pending to "warning", for display only.
- **Status codes:** `waitUntil` treats 404 and 409 as temporary, while `statusFailure` treats them as final. `DependencyStates` treats a final failure at its first check as `down`, which `readinessVerdict` then reports as waiting.
- **Deploy vs reconcile:** the deploy path judges with `rolloutOf` (3 crash tries plus Services). The reconcile loop judges the same app with `assessWorkload` (immediate CrashLoopBackOff, all pods in the namespace). An app can therefore be marked `running` by the deploy and flipped to `unhealthy` on the next pass by a different rule.