# Readiness foundation (Plan 1 of 3) Implementation Plan

**Where it stands, 2026-12-30** (main at `2444fcdc8`): tasks 1 and 2 are built, tasks 3 to 7 are not. kubectl and helm run in one place,
`packages/provision/src/kube.ts` (`7a3ffba8b`, 2026-12-08), and lint holds every package to it, `eslint.clusters.mjs` (`3670f70f1`,
2026-12-11). There is no kstatus watcher, no client for it, no `readiness/` folder and no judge, and none was ever on main. The boxes
below were never ticked. What Koala does instead, and where the proof of concept went, is at the top of
`docs/plans/readiness-design.md`. Plans 2 and 3 were never written.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One way to run kubectl and helm, a pinned kstatus watcher Koala can subscribe to, and Koala's own judge that says ready / not yet (why) / final (why) for Kubernetes objects, each final signal proven on a real k3s.

**Architecture:** `packages/provision` gains `kube.ts` (the runner ClusterAccess used to own) and `readiness/` (the watcher's client and the pure judge). The watcher is a thin Go program on `github.com/fluxcd/cli-utils` (kstatus) built only by the dependency image workflow and pinned; it streams the objects it sees as JSON lines. The judge holds every Koala rule. Plan 2 adds learned behaviour and moves the consumers; Plan 3 adds the sources outside Kubernetes and path readiness.

**Tech Stack:** TypeScript (npm workspaces, vitest), Go 1.27 in a pinned `golang` image, `github.com/fluxcd/cli-utils` v1.2.2, client-go 0.37.2, k3s v1.36.4 (pins file `k3s-test-image`).

**Spec:** `docs/plans/readiness-design.md` (and the POC findings it links). Read both.

## Global Constraints

- Starts from `test-worlds` once Task 5 (k3s dependency) and Task 16 rounds 1–2 are merged into it. Work in a worktree cut from `test-worlds`.
- CLAUDE.md binds every task: no code comments; no deadlines, no try counts, no sleeps in tests; a wait ends on its thing or a state that can never recover; no silent fallback; one path per job; red first at the concept's entry point; callers through `npm run refs` (one at a time) or LSP, never grep.
- Only truly final signals end a wait (owner): a crash loop (judged in Plan 2; here it is `notYet`), a pod that can never be scheduled, a failed Job, an image that does not exist or is not authorized, a CRD whose names are not accepted, the watcher refused for lack of permission.
- Never trust kstatus's `Failed`, never end on its `Current` alone (POC: it calls a crash loop ready, a lonely Service ready, a running Job ready).
- Errors are classified only by engine-core's `failureOf`.
- Code Koala did not write is built only by `.github/workflows/dependency-image.yml` from a signed tag `image-<name>-<upstream version>-<folder hash>`, tested alone against its pinned digest, pinned in `dependencies.pins.json` only (then `npm run pins:write`).
- Pushing a tag is the owner's (a hook blocks Claude's push).

## Review Focus

- A registry that is down, rate-limited (429) or answers 5xx must be `notYet`, never `final` (today's `workload-health.ts` calls them final). Test in Task 5.
- A node restart leaves every container's last exit 255 "Unknown"; that must not read as a crash. Test in Task 5.
- The watcher process dying, or the API server restarting, must show as "unmeasured", never as ready or final, and the client must recover. Test in Task 4.
- A pod asking for more GPUs than any node advertises is `final`; one that would fit an empty node is `notYet("waits for room")`. Test in Task 5.
- A Service is ready only with a ready endpoint; a Job that is still running is not ready. Test in Task 5.

---

### Task 1: One runner for kubectl and helm (`provision/kube.ts`)

**Files:**
- Create: `packages/provision/src/kube.ts`, `packages/provision/src/kube.test.ts`
- Move (with their tests): `apps/backend/src/infrastructure/lib/apply-races.ts` → `packages/provision/src/apply-races.ts`; `apps/backend/src/infrastructure/lib/chart-sources.ts` → `packages/provision/src/chart-sources.ts`
- Modify: `packages/provision/src/index.ts` (exports); `apps/backend/src/infrastructure/services/ClusterAccess.ts` (delegate lines 104–177 to `kube`, delete `ClusterCommandFailed` and `CLUSTER_TOOL_PATHS`); `apps/backend/src/infrastructure/index.ts:71`; every importer of `CLUSTER_TOOL_PATHS` and `ClusterCommandFailed` (list them with `npm run refs`; ~40 files, including `testing/real-k3s.ts` and `tests/lib/dev-stack.ts`)
- Test: `ClusterAccess.test.ts` describes at :63-137, :138-162, :182-231 and the error at :128 move to `kube.test.ts`; the rest stay.

**Interfaces:**
- Produces:
  - `interface KubeTools { kubectl: string; helm: string; watcher: string }`; `const KUBE_TOOLS: KubeTools` (repo `bin/`, resolved from provision's own folder; `watcher` is filled in Task 3).
  - `class ClusterCommandFailed extends Error { constructor(readonly clusterId: string, readonly run: ProcessRun, readonly result: ProcessResult) }` (same message rule as today).
  - `interface KubeAt { clusterId: string; kubeconfig: string }` (a kubeconfig file path).
  - `interface KubeDeps { processes: Processes; streams: Streams; tools: KubeTools; chartSources?: string; answered?: (clusterId: string, outcome: { ok: true } | { ok: false; error: ClusterCommandFailed }) => void }`
  - `interface Kube { kubectl(at, args, input?): Promise<string>; helm(at, args): Promise<string>; apply(at, manifest, options?: { serverSide?: boolean }): Promise<string>; pipe(at, args, input: NodeJS.ReadableStream): Promise<string>; start(at, args, io?: Io): Promise<Followed>; follow(at, args, onOutput: (chunk: string) => void): Promise<Followed>; watch(at, path, heard: (chunk: string) => void): Promise<Watch>; chartCluster(at): ChartCluster; packageChart(chartDir: string, out: string): Promise<void>; renderChart(args: readonly string[]): Promise<string> }`
  - `function kube(deps: KubeDeps): Kube`; `function kubectlAt(kube: Kube, at: KubeAt): Kubectl`; `function writtenKubeconfig(folder: string, name: string, kubeconfig: string): Promise<string>` (mode 0600 through `writePrivate`).
- `ClusterAccess` keeps `reach`, `kubeconfigOf`, `own`, `ownId`, `ClusterUnreachable`, `ownClusterAnswers`, `runnersByRecord`, `clusterAccessFrom`, `clusterAccessOfKubeconfig`; its methods resolve `kubeconfigOf(target)` into a `KubeAt` and call `kube`; its `answered` callback reports `'cluster'` to the reporter only for its own cluster, as today.

- [ ] **Step 1:** Move the runner describes into `kube.test.ts` against `kube({ processes: fake, streams: fake, tools })`; add one: `answered` is called `{ ok: false, error }` with a `ClusterCommandFailed` whose message is kubectl's stderr. Run `npx vitest run src/kube.test.ts` in `packages/provision`: FAIL (module missing).
- [ ] **Step 2:** Implement `kube.ts`; move `apply-races.ts` and `chart-sources.ts` with their tests. Run the provision tests: PASS.
- [ ] **Step 3:** Make `ClusterAccess` delegate; update the importers found by `npm run refs`. Run `ClusterAccess.test.ts` and `ClusterAccess.integration.test.ts` (backend): PASS, assertions unchanged.
- [ ] **Step 4:** `npm run test:unit`, `npm run lint`: exit 0. Commit: "kubectl and helm run in one place, provision's kube, which ClusterAccess and the packages share".

### Task 2: The one-door rule holds in the packages

**Files:**
- Create: `eslint.clusters.mjs` (repo root, beside `eslint.bug-backed.mjs`): the plugin now at `apps/backend/eslint.config.js:76-131`, message `only @koala/provision's kube runs kubectl or helm`.
- Modify: `apps/backend/eslint.config.js` (import it; drop `ClusterAccess.ts` from the ignores at :214), `packages/provision` and `packages/environments` eslint configs (apply it; ignore only `packages/provision/src/kube.ts`).

- [ ] **Step 1:** Run `npm run lint`: FAIL, naming `packages/environments/src/k3s/k3s.ts` (`resolve(..., 'bin', 'kubectl')` and `k3sKubectl`). That is the red.
- [ ] **Step 2:** In `k3s.ts`, `k3sKubectl` becomes `kubectlAt(kube(...), { clusterId: place.name, kubeconfig: kubeconfigAt(place) })` (`k3sKubeconfig` stays: it copies the file out of the container); `root-k3s.ts`'s kubectl goes through `kubectlAt`. Move onto `kube`: `testing/cluster-wide.ts`, `testing/test-namespaces.ts`, `testing/chart-sources-stand-in.ts`, `private-cluster.integration.test.ts`, `cluster-wide.integration.test.ts`, `instance-chart-stores.integration.test.ts`, `temporal-schema.integration.test.ts`, `tests/lib/memory-budget.ts`, and widen the rule to cover backend tests and `testing/` (remove those ignores).
- [ ] **Step 3:** `npm run lint`, `npm run test:unit`, the environments package suite and `npm run test:dependency`, plus each moved integration test file: exit 0. Commit.

### Task 3: The kstatus watcher, a pinned dependency image

**Files:**
- Create: `docker/kstatus-watcher/{main.go,go.mod,go.sum,Dockerfile}`; `packages/environments/src/kstatus-watcher/watcher.dependency.test.ts`.
- Modify: `dependencies.pins.json` (the image, and the Go builder image by digest), `scripts/setup-binaries.sh` (or whatever `npm run setup` uses to fill `bin/`: extract `bin/kstatus-watcher` for this platform from the pinned image by digest, checked by its sha256).

**What the program does (and nothing more):** flags `--kubeconfig PATH --selector LABELS` (label selector for namespaced objects; Nodes and CRDs are watched whole); it list+watches Deployments, StatefulSets, DaemonSets, ReplicaSets, Pods, Jobs, Services, EndpointSlices, PVCs, Namespaces, Nodes, CRDs, and Events of type Warning, cluster-wide (one watch per kind), and writes JSON lines to stdout:
- `{"type":"seen","object":<the full object>,"kstatus":{"status":"<Current|InProgress|Failed|Terminating|NotFound|Unknown>","message":"..."}}`
- `{"type":"gone","kind":"...","namespace":"...","name":"...","uid":"..."}`
- `{"type":"watch","kind":"...","state":"listing|watching|reconnecting|forbidden","why":"..."}`
- `{"type":"synced"}` once every initial list is in.
No Koala rules, no verdicts. The image is `FROM scratch`, non-root, holds `/kstatus-watcher` (linux-amd64) and `/bin/{linux-amd64,linux-arm64,darwin-amd64,darwin-arm64}/kstatus-watcher`; `go mod verify` runs in the build; module versions are the ones Helm 4.3.3 uses (`fluxcd/cli-utils v1.2.2`, client-go 0.37.2). The spike at branch `readiness-poc` (`spikes/readiness-watcher/main.go`) is reference only; its judge parts do not come across.

- [ ] **Step 1:** Write `watcher.dependency.test.ts` (k3s started once per file, as the contract does): it runs the binary against the k3s, applies a Deployment, and expects `synced`, then `seen` lines for the Deployment and its Pod with kstatus `Current`; `docker restart` of the k3s gives `watch` `reconnecting` then `watching` for every kind; a kubeconfig whose account lacks `watch` gives `forbidden` and the process exits non-zero naming the kind. Run it: FAIL (no binary).
- [ ] **Step 2:** Write the program and Dockerfile; build locally only to make the test pass; run: PASS.
- [ ] **Step 3:** Commit; the owner signs and pushes tag `image-kstatus-watcher-1.2.2-<folder hash>`; when the workflow publishes, pin it (image, version, sha256, and `uses` for setup and the backend Dockerfile), `npm run pins:write`, and point the test at the pinned digest. Run it again: PASS. Commit.
- [ ] **Step 4:** `npm run setup` fills `bin/kstatus-watcher`; `KUBE_TOOLS.watcher` names it; the backend's Dockerfile copies the linux binary for its arch from the pinned image by digest (the Dockerfile test that holds copied files to what they load covers it). Commit.

### Task 4: The watcher's client (`provision/readiness/watcher.ts`)

**Files:**
- Create: `packages/provision/src/readiness/watcher.ts`, `watcher.test.ts`, `view.ts`, `view.test.ts`; export from `src/index.ts`.
- Test (real): `packages/environments/src/kstatus-watcher/watcher.dependency.test.ts` (extend Task 3's file).

**Interfaces:**
- Produces:
  - `type KStatus = 'Current' | 'InProgress' | 'Failed' | 'Terminating' | 'NotFound' | 'Unknown'`
  - `interface Seen { kind: string; namespace?: string; name: string; uid: string; object: KubeObject; kstatus: { status: KStatus; message: string } }` (`KubeObject` = the parsed JSON with `apiVersion`, `kind`, `metadata`, `spec?`, `status?`)
  - `type WatchHealth = { state: 'starting' } | { state: 'synced' } | { state: 'unmeasured'; why: string } | { state: 'forbidden'; kind: string; why: string }`
  - `interface ClusterView { objects(kind: string, namespace?: string): Seen[]; byUid(uid: string): Seen | undefined; ownedBy(uid: string): Seen[]; warningsFor(uid: string): KubeObject[]; health: WatchHealth }` (`view.ts`, a pure store fed line by line: `applyLine(view, line): ClusterView`)
  - `interface Watcher { view(): ClusterView; changed(listener: (view: ClusterView) => void): () => void; stop(): Promise<void> }`
  - `function startWatcher(deps: { streams: Streams; tool: string; kubeconfig: string; selector: string; reopen?: Reopening }): Watcher` — runs the binary through `streams.follow`; when the process ends (other than `stop`), health becomes `unmeasured` with its exit and stderr's last line, and it is started again on engine-core's reopening backoff; `forbidden` is final for that watcher and not restarted.

- [ ] **Step 1:** Unit tests for `applyLine` (seen/gone/watch/synced, malformed line → `unmeasured` naming it) and for `startWatcher` over fake `Streams` (process ends → `unmeasured`, restarted; `forbidden` → not restarted). Run: FAIL.
- [ ] **Step 2:** Implement. Run: PASS.
- [ ] **Step 3:** Extend the dependency test: kill the watcher process by pid → listeners see `unmeasured`, then `synced` again with the same objects; `docker restart` of the k3s → `unmeasured` while reconnecting, then `synced`. Run: PASS. Commit.

### Task 5: The judge (`provision/readiness/judge.ts`)

**Files:**
- Create: `packages/provision/src/readiness/judge.ts`, `judge.test.ts`, `pull-errors.ts`, `pull-errors.test.ts`, `scheduling.ts`, `scheduling.test.ts`, `fixtures/<scenario>.jsonl` (recorded, Step 1).

**Interfaces:**
- Consumes: `ClusterView`, `Seen` (Task 4).
- Produces:
  - `type Verdict = { state: 'ready' } | { state: 'notYet'; why: string } | { state: 'final'; why: string } | { state: 'unmeasured'; why: string }`
  - `interface Subject { namespace: string; selector?: Record<string, string>; what: string }` (what is waited on, e.g. a release; `what` names it in every why)
  - `interface Judged { verdict: Verdict; parts: { kind: string; name: string; verdict: Verdict }[] }`
  - `function judge(subject: Subject, view: ClusterView): Judged` — pure. The subject's verdict: `unmeasured` if the view is not synced; else `final` if any part is final (why names it and, for an update, that the previous version still serves); else `notYet` if any part is not ready (first why); else `ready`.
  - `function pullFailure(message: string): 'final' | 'temporary'` (`pull-errors.ts`): final for "not found", "manifest unknown", "pull access denied", "unauthorized", "denied", "403 Forbidden"; temporary otherwise (connection refused, i/o timeout, 429, toomanyrequests, 5xx, TLS, no such host).
  - `function neverFits(pod: KubeObject, nodes: Seen[]): string | undefined` (`scheduling.ts`): a reason when requests (cpu, memory, `nvidia.com/gpu`, `amd.com/gpu`) exceed every node's allocatable, or nodeSelector / required node affinity matches no node, or no node's NoSchedule/NoExecute taints are tolerated; undefined when an empty node would fit ("waits for room").
- Rules per kind (the spec's list): Pod — Current by kstatus and Ready; `final` on a final pull failure, on `neverFits`, a Job's pod excepted; `notYet` with the container's waiting reason and message otherwise; CrashLoopBackOff is `notYet("crashing: exit <code>, <last message>")` (Plan 2 makes it final by learned behaviour); a last exit 255 with reason Unknown after a node restart is not a crash. Deployment/StatefulSet/DaemonSet/ReplicaSet — `observedGeneration` caught up, every replica of the current revision Ready, old ones gone, and the worst verdict of their pods. Job — ready on Complete, `final` on Failed=True with the reason, `notYet("running")` while active. Service — ready only when an EndpointSlice for it has a ready endpoint, else `notYet("matches no ready pod")`. PVC — Bound. CRD — `final` on NamesAccepted=False, ready on Established. Namespace terminating — `notYet` naming its finalizers. Everything else — kstatus `Current` and a Ready condition if it has one.

- [ ] **Step 1:** Record fixtures: a recorder in `packages/environments/testing/record-readiness.ts` applies each POC scenario (`spikes/readiness-watcher/scenarios/*.yaml` on `readiness-poc`, copied into `packages/environments/testing/readiness-scenarios/`) to the dependency k3s through Task 4's watcher and writes the view's lines to `packages/provision/src/readiness/fixtures/<scenario>.jsonl` at the moment the scenario reaches its outcome. Run it once; commit the fixtures with the recorder.
- [ ] **Step 2:** Write `judge.test.ts` over the fixtures, one test per scenario, asserting the verdict and the why's key words: a healthy → ready; b crash loop → notYet "crashing"; c, d, e → final "pull"; f → final "offers"; g → final "Failed"; h → notYet "crashing" (StatefulSet); i → notYet "probe"; j → notYet "no ready pod"; k → notYet naming the finalizer; l → final, "still serves"; m, n → notYet (temporary); o → notYet "room"; plus a node-restart fixture → ready. `pull-errors.test.ts` and `scheduling.test.ts` table tests include 429, 503, GPU over and under the node's count, a taint with and without toleration. Run: FAIL.
- [ ] **Step 3:** Implement. Run: PASS. Commit.

### Task 6: Proven on the real thing

**Files:**
- Create: `packages/environments/src/kstatus-watcher/readiness.dependency.test.ts`.
- Interfaces: `function untilJudged(watcher: Watcher, subject: Subject, said?: (judged: Judged) => void): Promise<{ state: 'ready' } | { state: 'final'; why: string }>` in `packages/provision/src/readiness/until-judged.ts` (with unit test): resolves on ready or final, reports every change through `said`, keeps waiting through `unmeasured`, never on a clock.

- [ ] **Step 1:** One test per scenario on the dependency k3s (started once per file, wiped between tests): apply it, `untilJudged`, and assert the outcome for the final and ready scenarios; for the `notYet` scenarios (b, h, i, j, k, m, n, o), assert the `said` reports reach the expected why and that `untilJudged` has not resolved when the scenario's own state is reached (wait on that state through the view, never a clock). Run: FAIL.
- [ ] **Step 2:** Implement `untilJudged`. Run: PASS. `npm run test:unit`, `npm run lint`, `npm run test:dependency`: exit 0. Commit.

### Task 7: Mongo and Temporal judged by their own events (the pattern for the rest of test-worlds Part B)

**Files:**
- Create: `packages/provision/src/readiness/source.ts` (+ test).
- Modify: `packages/provision/src/service.ts` (a service step waits on a source instead of polling `answers`), `packages/environments/src/mongo/mongo.ts`, `packages/environments/src/temporal/temporal.ts` (their `answers` become sources), the backend's dependency wiring for `mongo` and `temporal` (`apps/backend/src/platform/wiring/dependencies.ts`, `DependencyStates`) so the product's states come from the same sources.
- Test: `mongo.dependency.test.ts`, `temporal.dependency.test.ts`, `DependencyStates.integration.test.ts`.

**Interfaces:**
- Produces: `interface ReadinessSource { verdict(): Verdict; changed(listener: (verdict: Verdict) => void): () => void; stop(): Promise<void> }`; `function untilReady(source: ReadinessSource, said?: (verdict: Verdict) => void): Promise<{ state: 'ready' } | { state: 'final'; why: string }>`; `serviceStep` takes `source: (ctx) => ReadinessSource` in place of `answers`, and still ends on the provider's `ended`.
- Mongo's source: the driver's `serverHeartbeatSucceeded` / `serverHeartbeatFailed` / `topologyDescriptionChanged` events; ready when a writable primary exists and one authenticated command succeeded at connect; `final` when sign-in fails (`failureOf` final); `notYet` with the driver's reason otherwise.
- Temporal's source: gRPC `grpc.health.v1.Health/Watch` on the frontend for SERVING; the system worker's pollers have no event, so that part is a check on the steady rhythm until present, then no more; `final` on a handshake `failureOf` calls final.

- [ ] **Step 1:** Prove Temporal's frontend serves `Health/Watch` at the pinned version with a test against the dependency's Temporal. If it serves only `Check`, stop and report to the controller (no fallback without the owner).
- [ ] **Step 2:** Red at the entry point: in each dependency test, stopping Mongo (and Temporal) mid-run turns the source `notYet` and starting it again turns it `ready`, with the step's wait given a pause that never resolves (so only an event can move it; a poll would hang the test, which then names the poll); a wrong password is `final` at once. `DependencyStates.integration.test.ts`: the product's `mongo` and `temporal` states follow the same transitions. Run: FAIL.
- [ ] **Step 3:** Implement `source.ts`, `untilReady`, the `serviceStep` change, both sources and the backend wiring. Run: PASS. `npm run test:unit`, `npm run lint`, `npm run test:dependency`, the touched integration files: exit 0. Commit.

## After Plan 1

Plan 2 (written once Plan 1 lands): learned behaviour (per machine, the app's starting estimate, the crash rule, history and its page), then each consumer moved onto `untilJudged` and the old paths removed (spec, "Consumers that move onto the judge"). The rest of test-worlds Part B (MinIO, Gitea, Mail, Headscale, the registry) is built on Task 7's pattern. Plan 3: the remaining sources outside Kubernetes (`docker events`, systemd over D-Bus, the steady check), `DependencyStates` measured while ready and never defaulting to answering, a Koala and an app ready only when their path answers, the shell scripts.
