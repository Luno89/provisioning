All paths below are relative to one of two roots:
- **TW** = `/home/luno/Code/provisioning/.claude/worktrees/test-worlds` (HEAD 657c39c2b)
- **K3** = `/home/luno/Code/provisioning/.claude/worktrees/tw-k3s` (HEAD 1aa03ad38, plus uncommitted changes to `packages/environments/src/k3s/k3s{,.test}.ts` and `packages/provision/src/k3s{,.test}.ts`)

A path with no prefix is in TW. K3 split off at 0248cace. It does **not** contain TW's root-readiness commits or 657c39c2b, so the two trees differ in both directions. "K3 adds" below means added since that split.

## Short answer

- **A hung test runs for ever.** Every layer sets `testTimeout: 0` and `hookTimeout: 0`. Time is only judged after the whole run ends, and only for tests that passed. `run-layer.ts` starts vitest with `spawnSync` and gives it no timeout. Nothing in the runners stops a hung test.
- **The unit budget is not enforced.** Unit (1 s per test, 2 min per layer) and integration (30 s per test, no layer budget) only print. Only component, contract, dependency and container fail.
- **About 200 polling waits in TW can wait for ever.** Most come from three helpers that have no end at all.
- **Every dependency start polls**, and each one ends only when its process or container dies. One that keeps running but never gets ready keeps the run waiting.

## How the wait helpers end

| Helper | How it ends |
|---|---|
| `waitUntil` (`packages/provision/src/wait-until.ts:41`) | Polls 4 × 0.5 s, then every 2 s, with no deadline. Ends when the thing is found, on a Hopeless, an assertion, a final HTTP status or a programming error, or when its `ended` callback gives a reason. With no callback it ends only when the check itself throws. |
| `tests/lib/until.ts:5` | `waitUntil` with an optional `ended`. Prints "still waiting" every 12 checks. |
| `apps/backend/src/platform/testing/three-roles.ts:97` `until` | **Never ends except on success.** It passes `ended = undefined`, waits 250 ms between checks, and turns every error the check throws into "still waiting", even a Hopeless or a failed assertion. |
| `apps/backend/src/machines/testing/wiring-world.ts:118` `until` | **No end.** `for(;;)` with a 20 ms sleep. `untilWhile` (:127) ends when the `going` promise settles. |
| `packages/engine-core/testing/temporal.ts:149` `untilPolling` | Polls every 100 ms; ends on `wait.ended()`. |
| `tests/lib/watch-file.ts:4` `untilFileSays` | **Event-driven** (fs.watch plus an `ended` promise). |
| `packages/engine-core/src/until.ts:18` | **Event-driven** (source and listener). Its 12 uses in `until.test.ts` are left out of the lists below. |
| K3 `apps/backend/src/infrastructure/testing/rolled-out.ts:11` `untilRolledOut` | Polls `kubectl get`. Ends on Hopeless from `assessWorkload`/`rolloutOfOne`, or on `ended`, which defaults to `sharedK3sEnded` (k3s's container exited, dead or gone). |

## 1. Polling waits

The "event" column names a push source that exists or could be used. Where I write "candidate", it is my judgement, not something already wired up. I listed one line per site, except that large groups calling the same helper are folded into one line per file, with all their line numbers.

### 1A. HANG RISK: no end at all

**three-roles `until`** (no end, swallows errors; 40 sites):
- `apps/backend/src/accounts/account-hardening.integration.test.ts:56,269` — a mail arriving → candidate: Mailpit's push of new messages. **HANG**
- `account-hardening.integration.test.ts:170` — the instance ending the kept session → the instance's session-end socket event. **HANG**
- `apps/backend/src/instances/sign-in-across.integration.test.ts:37,137,153` — mails; `:112` root redirecting to the instance; `:172,179,181,183` presence and root-down; `:196,206` grant live or revoked; `:202` session ended → presence socket events, Mailpit push. **HANG**
- `apps/backend/src/platform/services/DependencyStates.integration.test.ts:64,72,76,120,127,159,162,165,169,190,192,195` — dependency state recorded or seen → the dependency watch's own change callback. **HANG**
- `apps/backend/src/monitoring/koala-telemetry.integration.test.ts:38` check run ending (workflow result); `:75,104` trace spans and metrics in the collector (no push). **HANG**
- `apps/backend/src/infrastructure/routes/infrastructure.integration.test.ts:87` two workflows listed; `:257` the instance saying root is down. **HANG**
- `apps/backend/src/infrastructure/routes/app-names.integration.test.ts:52` every deployment failed; `apps/backend/src/infrastructure/routes/running.integration.test.ts:79` run listed as running; `apps/backend/src/activities/DeleteProjectActivities.integration.test.ts:34` run and child listed; `apps/backend/src/workflows/project-attribute.integration.test.ts:21,27` workflow started or listed → Temporal workflow handle and result. **HANG**
- `apps/backend/src/models/routes/models-traffic.integration.test.ts:42` — the model server holding the call → the stand-in server's request callback. **HANG**
- `three-roles.ts:70,222,267` (inside the helper file) — sign-up mail, redirect, account removal. **HANG**

**wiring-world `until`** (no end, 20 ms; 61 sites; the event is the in-process fake's push, a socket connect or disconnect, or a db write):
- `apps/backend/src/machines/wiring/koala-placement.integration.test.ts:78,87,90,94,97,106,126,130,133,140,143,150,153,159,180,191`
- `apps/backend/src/machines/wiring/root-link.integration.test.ts:93,190,192,198,201,217,219,231,235,255,261,274,275,277,284,286,301,304`
- `apps/backend/src/machines/wiring/agent-updates.integration.test.ts:67,72,88,92,111,138,147,160,163`
- `apps/backend/src/machines/wiring/machine-cluster-reports.integration.test.ts:85,90,92,99,105,107`
- `apps/backend/src/machines/wiring/sides.integration.test.ts:225,238,239,241,243`
- `apps/backend/src/machines/wiring/machine-agents-reports.integration.test.ts:101,106,130,133`
- `apps/backend/src/machines/wiring/run-logs.integration.test.ts:69,71,76`
- `apps/backend/src/workflows/RootAccountRemovalWorkflow.integration.test.ts:91,111` (workflow query)
- `apps/backend/src/machines/wiring/machine-tokens.integration.test.ts:654`
- `apps/backend/src/machines/testing/placing-root.ts:115`
- Not a hang risk: `untilWhile` at `koala-placement:112,115,187` and `apps/backend/src/machines/routes/agent-to-root.integration.test.ts:296` ends when `going` settles.

**Other local helpers with no end:**
- `apps/backend/src/instances/services/InstancePresence.integration.test.ts:19` — `for(;;)` 20 ms, 31 callers (lines 134 to 319): socket connected, counts of said/mailed/pushed/logged → socket.io events and the fakes' callbacks. **HANG**
- `apps/backend/src/infrastructure/services/RunningService.integration.test.ts:29` (callers 99, 116) — `service.view` state → the service's change emitter. **HANG**
- `tests/coupling/live.integration.test.ts:19` (callers 42, 47, 48) — live processes appearing or disappearing → process exit / candidate: Linux pidfd. **HANG**
- `apps/backend/src/workflows/KoalaInstallWorkflow.integration.test.ts:41` (callers 76, 78, 80, 104) — `heard.length` → the activity callback. **HANG**
- `apps/backend/src/projects/testing/gitea-contract.ts:28` (callers 57, 312) — a webhook push arriving; repo serving files → the webhook handler callback. **HANG**
- `apps/backend/src/engine-host/temporal/run-cancellation.integration.test.ts:90` (callers 77, 81) — told/logged entries → callback. **HANG**

**`waitUntil` / `until` called with no `ended`:**
- `apps/backend/src/activities/hermes-sign-in.container.test.ts:69` — dashboard answering through the port-forward → the port-forward process's exit. **HANG**
- `apps/backend/src/scripts/self-upgrade.integration.test.ts:232` — the job's pod appearing → k8s watch. **HANG**
- `apps/backend/src/platform/routes-mounted.integration.test.ts:122` — root `/api/ready` → the root child's exit. **HANG**
- `packages/environments/testing/leftovers.ts:141` — a SIGKILLed stray pid leaving `/proc` → candidate: pidfd. **HANG** if the process is stuck in D state.
- `packages/environments/testing/world.integration.test.ts:155` — the sleeper's cmdline showing vitest → the child's exit. **HANG**
- `tests/hardening-live.ts:123` — container `Running=false` → `docker wait` / docker events. **HANG**
- `tests/lib/machine-chat.ts:46` — the assistant answer for a run → the run's stream / workflow result. **HANG**
- `tests/lib/lab-switch.component.test.ts:28,32` — 3 VMs connected; frame heard → socket connect/data events. **HANG**
- `tests/lib/show-growing.integration.test.ts:23` — text shown → the write callback. **HANG**
- `tests/lib/stop-dev-servers.integration.test.ts:41` — server process gone → the child's `exit` event. **HANG**
- `tests/v1-live.ts:141`, `tests/model-live.ts:77` — deployment running. The check throws Hopeless when the deployment is gone or failed, otherwise nothing ends it. **HANG** while it stays pending.
- `tests/v1-live.ts:166` — `/v1/models` giving the window. **HANG**
- `tests/lib/file-lock.ts:35` — its `ended` is `async () => undefined`, which never fires. The check does end when the holder process dies; **HANG** while the holder lives.

**Sleep / setTimeout loops with no end:**
- `apps/backend/src/engine-host/sandboxes/kube.integration.test.ts:114` — exec pid file + `ps` in the pod. **HANG**
- `apps/backend/src/engine-host/temporal/stop-delivery.integration.test.ts:49,54` — `startedAt` / `heardAt` set → the activity callback. **HANG**
- `apps/backend/src/infrastructure/wiring/provisioning-to-root.integration.test.ts:155` — root record revision → `watchProvisioning` (a change stream already used in `provisioning.integration.test.ts:113`). **HANG**
- `apps/backend/src/instance-boot.integration.test.ts:52`, `apps/local-agent/src/device-worker-follow.integration.test.ts:30`, `apps/backend/src/worker-stops.integration.test.ts:33` — Temporal pollers appearing → `untilPolling` with the worker's exit. **HANG**
- `apps/backend/src/platform/wiring/dependencies.integration.test.ts:47` — `states.down()` empty → the states change callback. **HANG**
- `apps/backend/src/process-starts.integration.test.ts:27` — the `.started` file → fs.watch / `untilFileSays`. The `exited` promise exists but goes unused. **HANG**
- `apps/backend/src/workflows/AgentRunWorkflow.integration.test.ts:1418,1446,1634,1991` — the query's `asking` → `handle.result()` races, as lines 425 and 1462 already do. **HANG**
- `apps/backend/src/workflows/RootNodeWorkflow.integration.test.ts:88` — follow steps done → activity callback. **HANG**
- `apps/local-agent/src/agent-work.integration.test.ts:112` (pollers / heard), `:183,218` (socket connected → `connection` event). **HANG**
- `packages/cdktf-infra/constructs/infisical-memory.integration.test.ts:55` — `pg_isready` in a container; no check that the container is alive. **HANG**
- `apps/backend/src/infrastructure/testing/hugging-face-stand-in.ts:30` — `for(;;)` that catches every error (TW). K3 replaced it with `waitUntil` + `sharedK3sEnded`.
- `tests/checks-live.ts:48` — level-2 runs leaving `running`, checked every 2 s. **HANG**
- `tests/tiers/fixture-run/run.held.ts:8` — a fixture held on purpose; its driver ends on `run.stopped`.

**Shell and kubectl waits with no end** (these are k8s watches, which are events, but nothing ends them):
- TW `--timeout=720h` / no timeout:
  - `apps/backend/src/activities/cluster-monitoring-secret-first.integration.test.ts:99`
  - `apps/backend/src/engine-host/sandboxes/kube.integration.test.ts:80`
  - `apps/backend/src/infrastructure/services/AppService.integration.test.ts:62`
  - `apps/backend/src/infrastructure/services/AppExposureService.integration.test.ts:100`
  - `apps/backend/src/infrastructure/services/ClusterContentsService.integration.test.ts:28,58`
  - `apps/backend/src/infrastructure/services/PodLogTails.integration.test.ts:28`
  - `apps/backend/src/infrastructure/services/EgressService.integration.test.ts:29`
  - `apps/backend/src/infrastructure/services/SetupCpu.container.test.ts:39`
  - `apps/backend/src/infrastructure/testing/private-cluster.ts:66-68`
  - `apps/backend/src/infrastructure/testing/private-cluster.integration.test.ts:33`
  - `apps/backend/src/infrastructure/testing/test-namespaces.ts:30`
  - `apps/backend/src/infrastructure/testing/real-k3s.ts:69` (in globalSetup)
  - `apps/backend/src/infrastructure/testing/hugging-face-stand-in.ts:27`
  - `apps/backend/src/instances/lib/instance-chart-stores.integration.test.ts:42,46` — through `execFileSync`, which also blocks the event loop
  - `apps/backend/src/models/services/ModelService.integration.test.ts:187`
  - `apps/backend/src/monitoring/services/own-rules.integration.test.ts:81,101`
  - `apps/backend/src/workflows/AppDeployWorkflow.integration.test.ts:55`
  - `apps/backend/src/infrastructure/services/ClusterProxyService.integration.test.ts:26` (rollout status with no timeout)
  - `tests/instance-live.ts:83,101`
- All are **HANG** on a workload that never becomes ready (ImagePull, Pending). K3 replaced every one except `instance-live.ts:83,101` and `ClusterProxyService:26`.
- `tests/root-steps/k3s.container.test.ts:45-46` (K3:64-65) — `kubectl wait --timeout=-1s` inside the VM. **HANG**
- `instance-chart-stores.integration.test.ts:50` (K3:48) — `until wget …; do sleep 1; done` inside a pod. TW waits on it with 720h; K3 with `waitUntil` + `sharedK3sEnded` (:40). **HANG** if MinIO never answers.

### 1B. Ends, but on something partial (can still wait for ever)

- `apps/backend/src/infrastructure/services/AppExposureService.integration.test.ts:103` — ends only if the edge container stops. Can wait for ever while k3s or the app never serves.
- `packages/engine-core/testing/kept.integration.test.ts:38` — the loop runs until the program is gone or a zombie; the assertion inside fails only if its parent changes.
- `tests/lib/gate-runs.ts:266` — the dev stack: ends on failed, stopped or "not this checkout". Can wait for ever while it stays provisioning.
- `apps/backend/src/checks/services/temporalCheckRunner.integration.test.ts:78`, `apps/backend/src/workflows/CheckRunWorkflow.integration.test.ts:77` — activity heartbeat loops that end on the cancellation signal (an event; the test cancels).

### 1C. Has an `ended` (ends when the process, container, VM or port-forward dies)

These still poll, but they end on a final state.

- **Live suites, `ended = gone`/`goneOr` (VM or stack gone):**
  - `tests/mesh-live.ts:120,129,134,135,145,154,155,167,172,173,181,204,212,215,229,245,249,267,280,301,308,313,319,324,337,338,373,377,388`
  - `tests/release-live.ts:262,267,280,288,304,330,394,428,493,505,552,553,560,561,571,573,577,594,606,662,663,668,670,685,726,747,755,779,780,784,789,806,816,822,852,885,896`
  - `tests/routing-live.ts:43,55,72,73,101,113,131,147,148,155,156,165,166,171,179,185,189,197,204,206,212,213,224,239,247`
  - `tests/instance-live.ts:73,107,205`
  - `tests/restore-live.ts:86,171,188,196,200,235,259`
  - `tests/root-metrics-live.ts:54,142`
- **Odoo and model live suites** (their own failed checks): `tests/odoo-release-live.ts:175,206,355,390,433,447,503,517,533`; `tests/model-live.ts:25,87,98`; `tests/v1-live.ts:171,224,340`.
- **Containers:**
  - `containerNotRunning`: `tests/hardening-live.ts:105,180,212`; `tests/lib/own-stack.ts:73,78`; `tests/lib/split-stack.ts:160,189,200,212,228`
  - `stopped`/`ended`: `apps/backend/src/infrastructure/services/mesh-isolation.container.test.ts:72,96,134`; `apps/backend/src/platform/testing/real-mail.ts:61,65`; `apps/backend/src/platform/services/MailService.container.test.ts:32`
- **VMs:** `tests/lib/lab-root.ts:95,144,152`; `tests/lib/lab-world.ts:138`; `tests/lib/root-steps.ts:124`; `tests/root-steps/k3s.container.test.ts:77`; `tests/lib/disposable-vm.ts:312` (loop ends on QEMU exit; `:318` uses `untilFileSays`, an event).
- **Child processes:**
  - `apps/backend/src/activities/cluster-monitoring-secret-first.integration.test.ts:105`
  - `apps/backend/src/infrastructure/testing/private-cluster.ts:65,72`
  - `apps/backend/src/infrastructure/testing/real-k3s.ts:67,68`
  - `packages/environments/testing/world-test-steps.ts:40`
  - `packages/environments/testing/world.integration.test.ts:309`
  - `tests/lib/ci-tools.integration.test.ts:84`
  - `tests/lib/quietly.integration.test.ts:26`
  - `tests/lib/quiet-watch.integration.test.ts:62`
  - `tests/lib/test-status.integration.test.ts:19`
  - `tests/tiers/status-reporter.integration.test.ts:19,27,41`
  - `tests/lib/sign-up.ts:37`
  - `tests/lib/watched-page.ts:41,44`
  - `tests/lib/where-it-failed.ts:24`
- **Loops that check for an exit:**
  - `apps/backend/src/engine-host/sandboxes/cluster-backend.integration.test.ts:460`
  - `apps/backend/src/engine/lib/mcp-template.integration.test.ts:33`
  - `apps/backend/src/infrastructure/services/InfrastructureService.integration.test.ts:124`
  - `apps/backend/src/infrastructure/services/StateLocks.integration.test.ts:50`
  - `apps/backend/src/platform/testing/roles-on-loopback.ts:85`
  - `apps/backend/src/projects/lib/project-templates.integration.test.ts:46` — the test ends through a race on exit, but the loop keeps running in the background
  - `apps/backend/src/projects/testing/real-gitea.ts:126`
  - `apps/backend/src/workflows/AgentRunWorkflow.integration.test.ts:425,1462`
  - `apps/local-agent/src/agent-program.integration.test.ts:171,178,221,247,250`
  - `packages/cdktf-infra/constructs/infisical-memory.integration.test.ts:60`
  - `packages/engine-core/src/temporal.integration.test.ts:37` (through `runUntil`)
  - `packages/engine-core/testing/kept.integration.test.ts:30`
  - `packages/provision/testing/containers.integration.test.ts:39`
  - `tests/coupling/live.ts:101`
- **`untilPolling` with `ended`:**
  - `apps/backend/src/engine-host/temporal/stream-worker.integration.test.ts:37`
  - `apps/local-agent/src/device-worker.integration.test.ts:31`
  - `apps/local-agent/src/engine-worker-tls.integration.test.ts:73,83`
  - `apps/backend/src/worker-cluster.integration.test.ts:24`, `apps/backend/src/worker-host.integration.test.ts:26`, `apps/backend/src/worker-engine.integration.test.ts:112` — the `polling` object these pass would need checking
- **Bounded loops** (a count limit, then they carry on or throw):
  - `apps/backend/src/checks/routes/evals.integration.test.ts:180,196`
  - `apps/backend/src/checks/services/Level2Service.test.ts:58`
  - `apps/backend/src/infrastructure/services/ClusterProxyService.integration.test.ts:37`
  - `apps/backend/src/monitoring/services/CollectorReach.integration.test.ts:40`
  - `apps/backend/src/monitoring/services/MonitoringService.integration.test.ts:296` (callers 301, 303)
- **`vi.waitFor` / `vi.waitUntil` / Testing Library `waitFor`:** about 400 sites, about 330 of them in `apps/frontend` (for example `ChatSurface.test.tsx` has 44 and `Files.test.tsx` has 21). All poll, and all end on vitest's timeout (1 s by default, longer where given, for example `apps/backend/src/infrastructure/services/PodLogTails.integration.test.ts:52` at 60 s). They are not a hang risk, but they are polling.

### 1D. What K3 adds or changes

- **New:** `rolled-out.ts:14` (`ended` defaults to `sharedK3sEnded`). `untilRolledOut` replaces the 720h waits:
  - with `k3s.gone()`/`gone`: `cluster-monitoring-secret-first:100`, `AppExposureService:101`, `EgressService:28`, `private-cluster.ts:71`
  - with the default: `kube.integration:86`, `AppService:63`, `ClusterContentsService:29,59`, `PodLogTails:29`, `SetupCpu.container:40`, `hugging-face-stand-in:29`, `private-cluster.integration:38`, `instance-chart-stores:36`, `ModelService:188`
- **New `waitUntil` with an end:**
  - `hugging-face-stand-in.ts:32`, `instance-chart-stores:40`, `AppDeployWorkflow:57` (`sharedK3sEnded`)
  - `private-cluster.ts:70` (`gone`)
  - `own-rules:24` (`k3s.gone()`)
  - `packages/environments/src/k3s/k3s.ts:81,88` — the namespace and volume wipe, ended by `provider.ended`
- **Still a hang risk in K3:**
  - `sharedK3sEnded` fires only on exited, dead or gone. A pod stuck Pending, which `assessWorkload` does not call unhealthy, keeps waiting while k3s runs.
  - The wipe at `k3s.ts:81` waits for ever on a namespace stuck Terminating. It runs per file and in the dependency contract's `afterEach`.

## 2. How the time budgets are enforced

- **Budgets** (`tests/lib/timings.ts:91-93`): per test, unit 1 s, component and contract 10 s, dependency and container 60 s, integration 30 s. Per layer, unit 120 s, component and contract 300 s, dependency and container 900 s.
- **Which layers fail:** `HELD` = component, contract, dependency, container. **Unit and integration only print** (`slow.ts:22-28`, `judgeLayer:36`). The owner's unit rules (1 s per test, 2 min per layer) fail nothing.
- **Timeouts are off everywhere:**
  - Every project built by `tiers()`: `tests/tiers/projects.ts:71-72` and `:87`.
  - Also the top-level configs: `packages/agent-engine/vitest.config.ts:5`, `packages/engine-core/vitest.config.ts:8`, `apps/backend/src/platform/testing/run-ends/vitest.config.ts:7-8`, `tests/tiers/fixture-*` configs.
  - `afterAll(…, 0)` in `apps/backend/vitest.setup.ts`, `vitest.temporal.setup.ts` and `vitest.k3s-check.ts`.
  - No `teardownTimeout` is set.
- **When a test's time is judged:** only in `tests/tiers/timing-reporter.ts:11`, `onTestRunEnd`, after the whole vitest run ends, from `diagnostic().duration`, and **only for tests that passed** (:15). An over-budget held test sets `process.exitCode = 1` (:22). Nothing is judged during the test.
- **When a layer's time is judged:** `tests/tiers/run-layer.ts` adds up the wall-clock time of each workspace's `spawnSync` (:41-43, including globalSetup and startup). It judges after every workspace has finished (:50). If a workspace fails it exits first, so the layer is never judged.
- **`npm run test:integration`** does not go through `run-layer.ts` (`package.json:48`), so it has no layer budget at all.
- **The slow list** (`tests/tiers/slow.json`) has 8 test entries and no layer entries:
  - unit: `agent-engine model-call.test.ts`, `frontend usePlanProposals.test.tsx`, `backend workflows/bundle.test.ts`, `backend CheckRunActivities.test.ts`, `tests/coupling/graph.test.ts` ×2, `tests/lib/until.test.ts`
  - container: `tests/root-steps/k3s.container.test.ts > …log collector…`
  - Only the container entry does anything. Unit tests are never held, so their 7 entries are reported "stale, prune" every time their file runs (`slow.ts:27`).
- **A test that hangs:** vitest never times it out, `onTestRunEnd` never fires, and `spawnSync` (`run-layer.ts:25,42`) has no `timeout`. So the run waits for ever and no budget is ever judged.
- **Nothing in the runners stops a hung test:**
  - `own-processes.ts:69-82` kills leftover programs only after a file's last `afterAll`.
  - `status-reporter.ts` only records status.
  - The only exits are Mongo's and Temporal's `onEnded` → `process.exit(1)` (`apps/backend/vitest.global-setup.ts:20`, `packages/environments/testing/temporal-setup.ts:9`), and only when those dependencies die.
- **K3** has the same budget files and the same `slow.json`. It only adds a test that a dependency test over 60 s fails (`tests/lib/slow.test.ts`).

## 3. Where dependencies start, and how they end

The shared pattern: `serviceStep.apply` (`packages/provision/src/service.ts:51`) polls `running` plus `answers` with `waitUntil`, ends on `provider.ended`, and races `ending` (the process exits). A dependency that keeps running but never answers keeps it waiting for ever.

- **World** (`packages/environments/testing/world-setup.ts:33`, every layer; unit via `unit-world-setup.ts`): starts no dependency, only the run folders, the leftovers sweep (`leftovers.ts:141`, no end) and the room check. `tests/tiers/own-dependencies-setup.ts` is only a guard.
- **Mongo** (`apps/backend/vitest.global-setup.ts:16` → `packages/environments/src/mongo/mongo.ts:59,118`):
  - Ready: the process runs and `mongoAnswers` answers.
  - Failed: process exit (the `ending` race), or a final error turned into Hopeless.
  - After start, `onEnded` exits the run.
  - **HANG** if mongod runs but never answers.
- **Temporal** (`packages/environments/testing/temporal-setup.ts:7` → `temporal.ts:150-167,229`):
  - Ready: `getSystemInfo` plus the system worker polling.
  - Failed: process exit.
  - `onEnded` exits the run.
  - **HANG** if the frontend answers but the system worker never polls.
- **k3s, TW** (`apps/backend/vitest.k3s-setup.ts` → `apps/backend/src/infrastructure/testing/real-k3s.ts:76`):
  - Steps: `containerProvider` + `k3sStep`, then the add-ons step (`waitUntil` ×2 with the container's `ended`), then a `kubectl wait … --timeout=720h` (:69).
  - Failed: container exited, dead or missing.
  - `k3sAnswers` treats every kubectl error as "not yet", including auth and kubeconfig errors.
  - No `onEnded` after start.
  - **HANG** at :69, or while the API keeps refusing.
- **k3s, K3** (`real-k3s.ts:27` `sharedK3s` → `packages/environments/src/k3s/k3s.ts` `k3sContainerStep`):
  - Ready (`k3sReady`): node and DNS Ready since start, add-ons applied, kube-system deployments Available. The 720h wait is gone.
  - Failed (`k3sContainer.ended`, :238): exited, dead or gone. `created` and `paused` do not count.
  - No `onEnded`.
  - **HANG** while the container runs but never gets ready.
  - Root's k3s (`k3sThroughClusterSh`, :140) ends only on `failed`. A unit stuck `activating` or `inactive` waits for ever.
- **MinIO** (`apps/backend/vitest.minio-setup.ts` → `apps/backend/src/files/testing/real-minio.ts:30`): `serviceStep` with an HTTP health check; ends when the container exits, dies or is missing. No `onEnded`. **HANG** while it runs and never answers.
- **Mail** (`apps/backend/vitest.mail-setup.ts` → `apps/backend/src/platform/testing/real-mail.ts:36`):
  - Mailpit: ready on HTTP (:61); the mail server: ready when the `docker logs` output contains "daemon started" (:65). Both checks poll.
  - Failed: the container is not running, or is gone.
  - **HANG** if the server runs but never logs that line.
- **Caddy** (`apps/backend/vitest.caddy-setup.ts` → `tests/lib/real-caddy.ts:24` → `packages/environments/src/caddy/caddy.ts:63`): `serviceStep` checking the admin socket; ends through `containerProvider`. K3's `real-caddy.ts:69` still has its own older `waitUntil`, ended by container status.
- **Headscale** (`apps/backend/vitest.mesh-setup.ts` → `apps/backend/src/infrastructure/testing/real-mesh.ts:61` → `composeStep` checking `/health`): `ended` = compose `endedForGood`, which covers exited, dead, no container, or the restart count growing (`packages/provision/src/compose.ts:96`). This is the most complete end. The tailscale binaries are copied out with no wait.
- **Gitea** (`apps/backend/src/projects/testing/real-gitea.ts:126`) and **backend roles** (`apps/backend/src/platform/testing/roles-on-loopback.ts:85`): loops that poll HTTP and end on the child's exit.
- **Lab and live worlds:** `tests/lib/lab-world.ts:138`, `lab-root.ts:95,144,152`, `disposable-vm.ts:312,318`, `own-stack.ts:73,78`, `split-stack.ts:160-228` all poll and end when the VM or container is gone. `tests/lib/world-a.ts` has no waits.

I didn't run anything. The site lists come from a TypeScript AST scan of `until`, `waitUntil`, `untilWhile`, `untilRolledOut` and loops that sleep, across the test globs in both trees. I then read each loop and each helper by hand.