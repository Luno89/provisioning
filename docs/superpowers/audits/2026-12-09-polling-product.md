I found about 95 places that wait by checking again. About 40 of them are HANG RISK: they can run for ever with no final state. Nothing was changed.

Two shared causes explain most of the HANG RISK marks:
- **Activities have no time limit.** `LIVE_ACTIVITY` (`apps/backend/src/platform/lib/activity-liveness.ts:5`) sets `startToCloseTimeout` to the largest possible duration. The 1-minute heartbeat only catches a dead worker. A loop that heartbeats while waiting for a state that never comes runs for ever.
- **`assessWorkload` misses common stuck pods** (`packages/provision/src/workload-health.ts:102`). It only calls a pod unhealthy on image-pull or config refusals, CrashLoopBackOff, or 3 restarts. A pod stuck Pending (Unschedulable, PVC not bound), a readiness probe failing without restarts, or "no pods yet" stays "starting" for ever. `rolloutOfOne` and `rolloutAcross` share this gap: `waitsForRoom` only adds a note. Every Kubernetes loop below inherits it.

**`waitUntil`** (`packages/provision/src/wait-until.ts:41`) looks again every 0.5 s four times, then every 2 s with no limit. It ends only when the look finds it, the optional `hopeless()` gives a reason, or the error is final. The event-driven version already exists: `until()` in `packages/engine-core/src/until.ts` used with `informers()` in `packages/provision/src/informer.ts`, a Kubernetes list-and-watch, through `rolledOut()` in `packages/provision/src/rolled-out.ts`.

## 1. A Kubernetes watch exists (pods, jobs, workloads, secrets, nodes, EndpointSlices)

| Site | Waits for | How it ends today | Event |
|---|---|---|---|
| apps/backend/src/workflows/await-workload.ts:22-37 (used by AppDeploy, ResizeDisk, SyncConfig workflows) | Pods healthy; Temporal `sleep('30 seconds')` loop around `CheckWorkloadActivity` | healthy or unhealthy only. **HANG RISK** (Pending / readiness gap) | Watch of pods and the deployment, or `rolledOut()` |
| apps/backend/src/activities/cluster-jobs.ts:50-60 `waitUntilRolledOut` (used by slot-cluster.ts:146, SyncConfigActivity.ts:80) | Rollout of one workload; `kubectl get` every 5 s | done, or hopeless on crash/refused. **HANG RISK** | `rolledOut()` / `informers()` |
| apps/backend/src/activities/cluster-jobs.ts:67-82 `runClusterJob` (used by DownloadModelActivity:47, ReleaseBrowserTests:170, slot-cluster:156) | Job succeeded or failed; every 5 s | succeeded, failed, or pod unhealthy. **HANG RISK** if the pod stays Pending | Job and pod watch |
| apps/backend/src/activities/RunPipelineActivity.ts:147-151 | Build pod name; 30 tries × 2 s | gives up quietly (no log follow) | Pod watch with a label selector |
| apps/backend/src/activities/RunPipelineActivity.ts:159-168 | Kaniko build job ends; every 5 s | succeeded, failed, or unhealthy. **HANG RISK** (Pending) | Job watch, or the `logs -f` it already runs ending |
| apps/backend/src/activities/ReleaseBrowserTestsActivity.ts:117-136 | Browser pod's done file appears (`cat` via exec every 5 s) | done file, pod ended, unhealthy, or cancel. **HANG RISK** (Pending, or a test that never writes the file) | Pod watch, plus the playwright container exiting or a `logs -f` "done" line |
| apps/backend/src/activities/VerifyGpuRuntimeActivity.ts:49-73 | GPU plugin DaemonSet rolled out and the node advertising GPUs; 4 `kubectl get` calls every 2 s | ready, or failed (refused event or verdict). **HANG RISK** if the plugin stays Pending | Watch of nodes, daemonset, pods and events |
| apps/backend/src/engine-host/sandboxes/image-builder.ts:362-383 `ensure` | Image build job ready or failed; every 5 s | ready, failed, or restart limit. **HANG RISK** (Pending) | Job and pod watch |
| apps/backend/src/engine-host/sandboxes/kube.ts:134-150 `applyWorkspace` | Workspace pod healthy; every 2 s | healthy, Failed/Succeeded, or unhealthy. **HANG RISK** (Pending) | Pod watch |
| apps/backend/src/extensions/releases/slot-cluster.ts:135-142 `vault` | Infisical secret has every key; every 5 s | only success. **HANG RISK** | Secret watch |
| apps/backend/src/extensions/releases/slot-cluster.ts:174-183 `running` | Pod phase Running; every 5 s | Running, ended, or unhealthy. **HANG RISK** (Pending) | Pod watch |
| apps/backend/src/activities/watched-apply.ts:54-76 `applyWatched` | cdktf deploy ends; `get ROLLOUT_KINDS` every 5 s to judge if it is hopeless | deploy result, or hopeless rollout or hook | Deploy promise plus `informers()` |
| apps/backend/src/activities/watched-apply.ts:82-95 `untilRolledOut` (used by platform-provision.ts:81, cluster-monitoring.ts:69) | Rollout across namespaces; every 5 s | done or hopeless. **HANG RISK** (Pending) | `rolledOut()` |
| apps/backend/src/instances/lib/setup-waits.ts:22 (waitUntil, via apps/backend/src/scripts/setup-waits.ts) | Setup Job succeeded | succeeded, or Failed condition. **HANG RISK** (Pending) | Job watch |
| packages/provision/src/k3s.ts:13 via service.ts:51 (local-agent machine-cluster.ts:195) | k3s node and DNS Ready | ready, or systemd unit `failed` | Node and pod watch once the API answers (scripts/cluster.sh:193 already does `get nodes --watch`) |
| apps/backend/src/platform/services/drain.ts:44-58 | EndpointSlices stop routing to this pod; every 0.5 s, backoff on read errors | not routed. Failed reads retry with no end; the kubelet's SIGKILL is the real stop | EndpointSlice watch |
| scripts/cluster.sh:300-305 `cluster_wait_for_ready` | `k3d cluster list` shows the cluster; every 1 s | only success. **HANG RISK** | `k3d` exit, then `kubectl get nodes --watch` |
| scripts/cluster.sh:320-332 `cluster_until_ready` | Node Ready; every 1 s, 600 s deadline | Ready, or deadline (a time limit, against the rule) | `get nodes --watch`, as at line 193 |
| scripts/root-node/units.sh:32-36 | ServiceAccount token secret filled; 60 × 1 s | token, or `die` | `kubectl get secret --watch` |
| scripts/root-node/root-telemetry.sh:66-70 | Deployment otel-collector exists; every 5 s | only success. **HANG RISK** | `kubectl wait --for=create` or `get --watch` |
| scripts/root-node/root-telemetry.sh:72 | `rollout status` with no limit (a watch) | rolled out, or ProgressDeadlineExceeded. Pending pods never exceed the deadline. **HANG RISK** | Already a watch |
| scripts/dev.sh:94 | `rollout status --timeout=0` | same as above. **HANG RISK** (dev only) | Already a watch |
| helm `--wait --timeout 720h`: ProjectSecretSync.ts:36, vcluster.ts:58 (only a test caller) | helm's own wait | helm success or 30 days. **HANG RISK** in practice | `rolledOut()`, as koala-chart-install.ts:18 already does by refusing `--wait` |
| `kubectl delete --wait=true --timeout=720h`: RemoveProjectActivities.ts:143, RemoveAccountActivities.ts:137; `--wait=true` with no limit: cluster-jobs.ts:65, ReleaseBrowserTests:180, kube.ts:158 | Deletion (kubectl uses a watch) | gone. A stuck finalizer means **HANG RISK** | Already a watch; the missing piece is a finalizer-stuck judgment |

## 2. A child process exit or output line exists

| Site | Waits for | Ends | Event |
|---|---|---|---|
| apps/backend/src/engine-host/tools/workspace-servers.ts:36 (shell) | Server answers HTTP; `until answers; sleep 1` | answers, or the process dies. **HANG RISK** if it lives without answering | Process exit plus a "listening" line, or a health endpoint |
| apps/backend/src/extensions/odoo/odoo-e2e.ts:85-88 | Odoo serves; 60 × 1 s | serves, or `FAILED` | Odoo log line "HTTP service running" |
| apps/backend/src/extensions/odoo/odoo-e2e.ts:109 | Old Odoo stops serving; 20 × 1 s | ends silently | `wait` on its pid, or `tail --pid` |
| apps/backend/src/engine-host/sandboxes/cluster-backend.ts:47 | Process group dies after TERM; 5 × 1 s, then KILL | always ends | pidfd (`pidwait`); not our child |
| packages/environments/src/held.ts:30 (waitUntil) | A pid we did not start dies after SIGTERM | only death; no KILL step. **HANG RISK** | pidfd / `pidwait`; Node has no API for it |
| packages/provision/src/service.ts:51 (waitUntil; minio-step, compose, mongo, temporal, caddy, k3s) | Service health probe answers | answers, or `provider.ended` (process exit, compose exited/restarted, systemd failed). **HANG RISK** if the process is alive but never healthy | Process exit is already raced in. The health part needs a ready line, `sd_notify`, or a compose healthcheck through `docker events` |
| scripts/quietly.sh:8-17 | Child exits; redraws the log every 0.3 s | process exit | `tail -f --pid` (already used in the non-tty branch at :20) |
| scripts/dev.sh:118 | `until kubectl logs -f …; do sleep 5` reconnect | never (dev log follower, by design) | Pod watch to know when to reattach |
| scripts/cluster.sh:152 | Fixed `sleep 1` after `kill -9` of leftovers | always | `pidwait` on the pids |

## 3. A Temporal result, signal or cancellation exists

| Site | Waits for | Ends | Event |
|---|---|---|---|
| apps/backend/src/engine-host/grove-launcher.ts:116 `startOnceQuiet` | Running grove run ends; `describe()` every 5 s | when it is not running | `handle.result()` (as `groveRunStatus` already does once closed) |
| apps/backend/src/engine-host/tools/check-tools.ts:155-158 `read_check_result` | Check run leaves `running`; every 3 s | ended, or abort signal | CheckRunWorkflow `handle.result()` |
| apps/backend/src/engine-host/temporal/activities.ts:211-214 and :326-329 | Run cancelled; `runCancelled()` every 3 s during each node or tool activity | cleared when the activity ends | Activity cancellation; the `hearsStops` path already exists, so this is the fallback |
| apps/backend/src/activities/CheckRunActivities.ts — every `await wait()` (1.5 s HTTP poll of own API) | :345 MCP captured, :376 world app running, :455/491 turn log entries, :498/502 reply saved (20 tries), :535 release live/preview, :562 build settled, :580 cut-over, :605 app removed, :620 plan adopted, :656 tree run finished, :666 tree settled, :686 leaf running, :704 workspace published, :713 conversation workspace `none`, :729 tree workspace gone, :741 project removal 404, :774 file (20 tries), :802 run ending (20 tries), :883 MCP leaves capturing, :944 run effort (20 tries) | Most end on a success or failed state, or cancel; :535 also has an idle limit. **HANG RISK**: :713 (`waitQuiet`, success only), :729 (success only), :704 if never published and never failed, :455 if `run.finished` never comes, :883 if stuck capturing | Turn-log notify / socket.io (TurnLogWriter `deps.notify`), the Temporal result of runs, trees and deploys, `tellDeploymentChanged` pushes, Mongo change streams |

The OdooReleaseService, TemporalBridge and MachineRunWatch loops already wait on Temporal results and are not listed as polling.

## 4. Temporal workflows that loop with `sleep`

| Site | Waits for | Ends | Event or why not |
|---|---|---|---|
| apps/backend/src/workflows/RootNodeWorkflow.ts:11 | OVH order delivered; every 1 min | delivered, or OVH cancelled (final). **HANG RISK** if OVH stays pending | OVH has no push; a real prober (remote API) |
| RootNodeWorkflow.ts:13 | SSH answers on the new server; every 20 s | only success. **HANG RISK** | Allowed prober (remote SSH); needs a final state |
| RootNodeWorkflow.ts:14 | DNS records pointed; every 5 min | provider refusal is final, but partial `refused` loops for ever. **HANG RISK** | Provider API answers on the call; no push |
| RootNodeWorkflow.ts:16-19 | A signed release published; every 1 hour | only success (state `waiting-release`). **HANG RISK** by design | GitHub webhook or release feed; remote |
| RootNodeWorkflow.ts:22 | Reverse DNS set; every 5 min | refusals are noted, never final. **HANG RISK** | Remote API |

StoredFilesWorkflow.ts:20 and DependencyWatchWorkflow.ts:16 use `sleep('1 day')` then `continueAsNew`. They are scheduled sweeps, not waits (see section 8).

## 5. Socket and connection events exist (Mongo, root socket, HTTP server, Tailscale IPN bus, systemd)

| Site | Waits for | Ends | Event |
|---|---|---|---|
| apps/backend/src/instances/lib/setup-waits.ts:16 (waitUntil) | Instance Mongo answers | only success. **HANG RISK** | Mongo driver `serverHeartbeatSucceeded` / topology events |
| apps/backend/src/projects/services/ProjectRepoService.ts:71-75 | Another writer saves the Gitea account; 1 s × 30 | found, or take over | Mongo change stream |
| apps/backend/src/engine/services/TurnLogWriter.ts:47-56 `drain` | Pending turn-log writes flushed; retries every 4× flushMs | flushed. **HANG RISK** at shutdown while Mongo is down | Mongo topology "reconnected" |
| apps/backend/src/platform/services/drain.ts:65 | Open HTTP connections reach 0; every 0.5 s | 0 connections; a long-lived connection keeps it waiting until kubelet SIGKILL | `server.close(cb)` fires when the last connection closes; per-socket `close` events |
| apps/backend/src/instances/services/InstanceAddresses.ts:51-56 | Root finishes issuing nested addresses; `setInterval` | stops when not `issuing`. **HANG RISK** if root stays issuing | Root socket push (root already talks to the instance over socket.io) |
| apps/backend/src/platform/services/DependencyStates.ts:178 | A down dependency answers again; backoff recheck | answers (by design) | Mongo/Temporal client connection events, socket `connect` |
| apps/local-agent/src/join/steps/mesh.ts:31 (waitUntil) | `tailscaled` answers | answers, or systemd `failed` | `systemctl` / journal (`journalctl -f -u`), `sd_notify` |
| apps/local-agent/src/join/steps/mesh.ts:90 (waitUntil) | Machine online on Headscale | online, or NeedsLogin/Stopped. **HANG RISK** in `Starting` | Tailscale IPN bus (`tailscale debug watch-ipn` / localapi `watch-ipn-bus`) |
| apps/local-agent/src/machine-cluster.ts:221 `backOnTheMesh` (waitUntil) | Tailscale gives an IP | IP, or NeedsLogin/NeedsMachineAuth/Stopped. **HANG RISK** otherwise | IPN bus |
| scripts/root-node/join-mesh.sh:21-41 | `tailscale ip -4`; reads the journal every 2 s | IP, `tailscale up` failure, or TLS error. **HANG RISK** otherwise | IPN bus, `journalctl -f` |
| scripts/root-node/restore.sh:126 | Back on mesh; 60 × 2 s | IP, or `die` | IPN bus |
| scripts/root-node/root-ready.sh:44-61 `wait_for_root_ready` | `/api/ready` says ready; every 2 s | ready, hopeless, or systemd restart. **HANG RISK** while it stays "waiting" | `sd_notify READY=1` (Type=notify), or a readiness stream |
| root-ready.sh:68-75 | Old release answers HTTP; every 2 s | answers, or unit restart | same |
| root-ready.sh:90-104 | Host worker `/healthz` returns 200; every 2 s | 200, foreign answer, or unit restart. **HANG RISK** if 503 for ever | same |
| apps/backend/src/scripts/dev-machine.ts:36-40 `untilRootAnswers` | Root HTTP up; every 1 s | only success (dev). **HANG RISK** | Watcher restart line |
| dev-machine.ts:92-114 `untilKoalaReady` | Koala ready; every 2 s | ready, or failed | Root's install follow SSE (the one follow-install.ts uses) |

## 6. docker events or fs.watch exist

| Site | Waits for | Ends | Event |
|---|---|---|---|
| scripts/root-node/bootstrap.sh:226-229 | Caddy's local CA file exists (docker cp every 1 s) | file, or Caddy not running. **HANG RISK** if it runs without writing the file | inotify on the volume path; `docker events` |
| scripts/root-node/bootstrap.sh:244 | DKIM key file in the mail container; every 1 s | only success. **HANG RISK** | inotify on the volume, or a container log line; `docker events` die |
| scripts/root-node/update.sh:318-322 | Caddy admin answers a reload; every 1 s while refused | reload, or any other error. **HANG RISK** if Caddy crash-loops | `docker events --filter container=… event=start/health_status` |
| scripts/root-node/bootstrap.sh:346 | Fixed `sleep 5`, then one TLS check | warns | Caddy log line "certificate obtained" |

## 7. Nothing can push (the "one visible prober" cases)

| Site | Waits for | Ends |
|---|---|---|
| scripts/root-node/bootstrap.sh:131-134 | Authoritative NS resolves A; `dig` every 2 s | only success. **HANG RISK** (allowed prober, needs a final state) |
| scripts/root-node/bootstrap.sh:264 | `https://MESH_DOMAIN/health` (public TLS); 36 × 5 s | success or `die` |
| RootNodeWorkflow.ts:13, 14, 22 (section 4) | Remote SSH and DNS | as above |
| scripts/root-node/bootstrap.sh:332-333 `koala-release-watch.timer` → release-watch.sh | GitHub newest release, hourly | ends each run (a periodic prober) |
| scripts/lib/fetched.sh:15-35 | Download; retries 429, 5xx, refused or cut-off with backoff up to 60 s | 2xx, or other error. **HANG RISK** while the server keeps answering 5xx |

## 8. Intervals that reconcile or sweep state (by design, never end)

| Site | What | Event that could replace it |
|---|---|---|
| apps/backend/src/infrastructure/services/TemporalBridge.ts:566-570 | Reconcile deployment health every 30 s; consolidate memory every 30 min | Pod watch per app namespace (health); consolidation is scheduled work |
| apps/backend/src/monitoring/services/AlertWatchService.ts:41 | Read Prometheus alerts every 30 s and open or resolve them | Alertmanager webhook receiver |
| apps/backend/src/instances/services/InstanceRoutes.ts:103 | Re-sync Caddy routes every 15 s (`changed()` is also called on events, instances.ts:252) | Already event-fed; the interval is a safety net. Mongo change stream |
| apps/backend/src/worker-engine.ts:331 | Sandbox sweep every 10 min | Temporal run close (`handle.result()`) per run |
| apps/backend/src/index.ts:451-452 | Payload sweep | Workflow close |
| apps/backend/src/engine/wiring/engine.ts:473-474 | Image prune daily | Scheduled GC |
| StoredFilesWorkflow.ts:20, DependencyWatchWorkflow.ts:16 | Daily sweep and check | Scheduled |
| scripts/root-node/units.sh:163 | Backup timers (OnCalendar) | Scheduled, not a wait |
| apps/backend/src/workflows/DeleteProjectWorkflow.ts:110-119 | Sweep passes again with no pause until a pass finds nothing | Ends when clean. **HANG RISK** if something keeps coming back |

## 9. Retry after a failure (re-asks a dependency with backoff)

These all retry with no end while a dependency gives temporary failures. Final failures end them. The dependency shows as "down" meanwhile:
- `keepTrying` (apps/backend/src/platform/lib/keep-trying.ts:90). Used by index.ts:237, engine.ts:673, files.ts:63, RunTokens.ts:108, EgressService.ts:50, gitea-start.ts:17, ProjectRepoService.ts:380 and :394, RootClient.ts:36, RootSignIn.ts:103.
- worker-interceptors.ts:53 and :72.
- engine-core temporal-setup.ts:69, :81 (untilConnected, untilServing, untilRegistered) and :113.
- `untilAnswered` (reopening.ts:38). Used by self-upgrade.ts:84 and InstanceReporter.
- Provisioning.ts:296, :238 and :288; RootProvider.ts:549; image-builder.ts:249; machine-key.ts:73.
- local-agent root-progress.ts:43 and follow-install.ts:148. These are waitUntil wrappers that re-POST, or reconnect the SSE.

The matching events are the client's own connection events: the Temporal connection, socket.io `connect`, and Mongo topology. link-again.ts:12 is already event-driven (socket `disconnect` / `connect_error`).

## 10. Timers that are not polling (left out)
- **Heartbeats and keepalives:** liveness.ts:33, engine-worker.ts:101, activities.ts:234, external-agents.ts:323, local-mcp.ts:146, machines.ts:93.
- **Credential renewals:** kept-sudo.ts:20, temporal.ts:54.
- **Grace and deadline timers set off by events:** RootPresence.ts:124/149, InstancePresence.ts:103, follow-install.ts:93 quiet watchdog, acp-session.ts:153/258/328.
- **Caches:** ClusterProxyService.ts:111.
- **Pacing:** checks.ts:33 (scripted stream), model-rate-limiter.ts and model-call.ts:177 (rate-limit backoff).
- **Already event-based:** TurnLogWriter flush timers, self-update.ts:123 (`whenIdle`), KoalaInstall, AgentRun and BenchIdle `condition()`.
- **Bounded:** machine-cluster.ts:89 is only the clock-safe sleep inside waitUntil's pause. The waitUntil caller root-progress.ts:43 is in section 9.

## The worst cases to fix first
1. The `assessWorkload` and `rolloutOfOne` gap for Pending/Unschedulable. Fixing it gives a final state to every row in section 1 at once.
2. Moving the 5-second `kubectl get` loops in cluster-jobs, slot-cluster, kube.ts, image-builder, RunPipeline, VerifyGpu, BrowserTests, await-workload and watched-apply onto the existing `rolledOut()` / `informers()` watch.
3. Loops that end only on success: slot-cluster `vault`, setup-waits Mongo, `held.ts`, `cluster_wait_for_ready`, root-telemetry.sh:66, bootstrap.sh:131/226/244, update.sh:318, InstanceAddresses, and CheckRun `waitQuiet` / `deleteTree`.