# Readiness in the product: design

**Where it stands, 2026-12-30** (main at `2444fcdc8`): decided, and its heart is not built.

- **The kstatus watcher and the one judge are not on main and never were.** No Go program, no pin, no image, no client. Only the first
  two tasks of `docs/plans/readiness-foundation.md` are built.
- **The proof of concept is not on this computer.** It was the branch `readiness-poc`, commit `2dc278606`. This repository was cloned
  again on 2026-12-17; that commit is in no branch here, on origin or in the backup's branches, and the inventory and findings under
  `~/.claude/plans` named below are gone too. If it survives, it is on the disk used before that day.
- **What Koala does instead:** it lists and watches Kubernetes itself (`packages/provision/src/informer.ts`, `304b360db`) and judges a
  rollout in `rolled-out.ts` and `rollout.ts`. `assessWorkload` (`workload-health.ts`) still judges apart from it, for builds,
  sandboxes, cluster Jobs and an app's health.
- **Where that differs from the design below:** a crash is final after three tries (`TRIES_BEFORE_FINAL`; register,
  `crash-three-tries`), not by what the app usually does, and nothing records how long an app takes to start; an image that cannot be
  pulled is final even when only its registry is down; a pod that fits no node waits for room for ever.
- **What "ready" means to the person, in part.** A person is sent on to their Koala only once root has reached it through its own
  Caddy (`8342b63f4`). An app counts as running once it takes connections (`38d4c43c4`), but its own health check only raises an
  alert, and its public address is not checked. Root says it is ready only once its own cluster answered (`85a04da72`), but while it is
  ready it asks its cluster again only after something it did there failed.

2026-12-09. Inventory of today's code: `~/.claude/plans/readiness-inventory.md`. Proof of concept: `~/.claude/plans/readiness-poc-findings.md`, branch `readiness-poc` (2dc278606, throwaway). Decisions in `tests/alignment/decisions.ts`: `readiness-never-only-final-signals`, `readiness-final-layer-in-typescript`, `readiness-crash-judged-by-learned-behaviour`, `root-ready-stays-measured`, `koala-ready-when-root-serves-it`, `app-ready-when-its-check-answers`, `one-kubectl-for-packages-and-backend`. Learned behaviour is per machine (owner, 2026-12-09: "probably should be per machine").

## Intent

Koala must know, confidently, whether each thing it runs or depends on is **ready**, **not ready yet** (and why), or **never going to be** (and why), and tell the person. Today readiness is decided in five ways side by side (dependency states, an informer in one place, `waitUntil` loops, hand-rolled polls of 2 s to 30 s, bash `until` loops), the temporary-or-final rule is copied in six places that disagree, some waits never end on a state that can never recover, some end on counts, "never checked" reads as fine, and nothing proves a person's address reaches their Koala.

Owner: "we need to figure out readiness in the product"; "why are you polling against something? is there an event you can subscribe too or something? stop waisting time with bandades" (2026-11-22); "this has to be a solved problem where we know if something is ready in kube".

## Goals

1. One judge decides ready / not ready yet / final for everything Koala waits on, in Kubernetes and outside it.
2. Readiness comes from events wherever the thing offers them; a check on one steady rhythm only where it does not.
3. A wait ends on ready, on a truly final signal, or on the thing's own end. Never on a fixed clock or a count. The one learned clock is the crash rule below.
4. Each final signal is proven by causing it for real on the real thing at its pinned version.
5. "Ready" for a person's Koala and their apps means their path works: their address on root reaches it.
6. Root stays measured while ready; what is not measured is said to be unmeasured.

## Non-goals

- Rewriting the machine agent's own presence model (an open socket) or Temporal's workflow mechanics.
- The shell scripts that run before Node exists on root (bootstrap's earliest steps); they keep their loops until a later step, listed below.

## Anti-goals

- A second readiness path beside an old one. Every consumer moves onto the judge; the old paths are removed.
- A fixed timeout, a try count, or "any error means still starting".
- Trusting kstatus's Failed or ending a wait on its Current alone.

## Approaches considered

- **A. Thin pinned Go watcher (kstatus) + Koala's TypeScript judge.** Chosen by the owner ("Your take sounds good"). kstatus is the standard (Helm 4's `--wait`, Flux) for "is it current"; the watch is upstream code; the judge of final signals is Koala's own, unit-tested with Koala's tools, and also judges what is outside Kubernetes.
- B. Everything in Go. One program, but Koala maintains its own Go and the judge cannot serve non-Kubernetes sources from TypeScript.
- C. A TypeScript port of kstatus on Koala's informer. No upstream code; Koala tracks upstream rules by hand.
- D. Deadlines like Helm `--timeout` / Flux `timeout` / the Deployment progress deadline. Rejected: "only truly final signals".

## The design

### The watcher (code Koala did not write)

- A static Go program on `github.com/fluxcd/cli-utils` (the fork Helm 4 uses; v1.2.2 with client-go 0.37.2 in the POC, versions kept to Helm's in the pins file). It list+watches the objects it is asked for and streams JSON lines on stdout: each object as seen (the full object, for the judge) with kstatus's status, and its watch health (reconnects, relists, forbidden).
- It holds no Koala rules. Its image is built only by the dependency image workflow from a signed tag, `FROM scratch`, non-root, `go mod verify` in the build, pinned by digest in `dependencies.pins.json`. Its own test is the POC's scenarios plus an API server restart and a missing watch permission, against the pinned digest on the pinned k3s.
- **How it runs:** a child process, one per process per cluster, shared by every wait in that process: the machine agent (host, the machine's kubeconfig), the instance backend (in its container, its in-cluster credentials), root's backend (root's cluster). The binary reaches each by copying it from the pinned image by digest (backend image) and in the machine agent's bundle (checked by sha256). It watches cluster-wide by label (the POC opened ~100 watches for 7 kinds × namespaces; one per kind by label is the target), not per namespace.
- If the watcher process ends, that is a state the person sees ("readiness unmeasured on <cluster>: watcher ended: <why>"), and it is started again; waits do not read its absence as anything.

### The judge (Koala's code, `packages/provision`)

- Pure functions: object(s) seen + the thing's learned behaviour → `ready` | `notYet(why, temporary)` | `final(why)`. Errors are classified only by engine-core's `failureOf` (the one rule); `waitUntil`'s own list (404/409/425), `k3sAnswers`' catch-all, `PERMANENT_CODES` in Caddy and `workload-health.ts`'s pull rule fold into it.
- **Truly final signals** (owner: "only truly final signals"):
  - an image that does not exist or is not authorized (from the pull error and the pod's events; connection refused, 429 and 5xx are temporary);
  - a pod that can never be scheduled: it asks for more than the largest node offers, or its node selector / affinity / taints match no node, or it asks for more GPUs than any node advertises. "Would fit an empty node" is not yet ("waits for room");
  - a Job whose Failed condition is True;
  - a CRD whose names are not accepted;
  - the watcher refused for lack of permission;
  - a systemd unit in `failed`;
  - a crash loop, by the learned rule below.
- **Not final, always with why:** a readiness probe failing (with its message), a Service whose selector matches no ready pod, a namespace held by a finalizer (named), a missing Secret or ConfigMap, a node not Ready, a registry down.
- **kstatus's known wrongs are corrected by the judge:** a Service is ready only when its EndpointSlices have a ready endpoint; a crash-looping pod under a StatefulSet, DaemonSet or Deployment makes its owner not ready; a running Job is not "ready"; a node restart's exit 255 "Unknown" is not a crash.
- An update whose new pods are final while old pods still serve says both: "the new version can never start: <why>; the previous one still serves".

### Learned behaviour and the crash rule (owner's exception, a learned clock)

Owner: "can we keep track of dependencies behaviour and do the netflix style backoff timeout we've implemented other places?"; "starting estimate in the app's description".

- **An observation per start**, recorded when the start ends: the key (app type, version, model for vLLM and TabbyAPI, machine), seconds from the container's first start to ready (image download excluded; a pull is its own `notYet("pulling", progress)`), the ending (ready, or final with why), the crashes before ready (each with exit code and last log line), and what it waited on and for how long.
- **Where:** a Mongo collection owned by one store in the area that owns the thing: a person's apps on their instance (the apps area); platform dependencies on root for root's own and on the instance for the instance's own. One row per key: the last N observations (history the person sees: "usually ready in about 40 s") and the learned usual time.
- **The usual time** is an exponential average learned slowly, as `in-flight-limits.ts` keeps its long average, but stored (that class holds its numbers in memory, which history may not be). One slow start moves it a little.
- **Which row judges a start:** this app on this machine. With no row yet, the starting estimate in the app's own description (each app type and each platform dependency's description declares one); the first observation replaces it.
- **No polling:** crashes arrive as the watcher's events (Kubernetes' restart backoff keeps producing them). At the first crash Koala notes when crashing began and sets one timer for 2 × the usual time (a durable Temporal timer inside a workflow, one scheduled call in a process). Each crash event and the timer make the judge decide again.
- **The verdict:** `notYet("crashing; usually ready in ~X")` while it has crashed for less than 2 × its usual time to ready (the in-flight limit's tolerance), and `notYet("waiting on <dependency>")` while anything it depends on in its release is not ready. Past the bound, with everything it depends on ready, crashing the same way twice (same exit code, same last log line) is `final`, saying both facts.
- A start slower than usual that still succeeds goes to Needs attention ("took longer than usual"); nothing is ended for it.

### Sources outside Kubernetes

- Mongo: the driver's heartbeat events (in use).
- Temporal: gRPC health `Watch`.
- Root's compose services and test containers: `docker events` (die, health_status) for the container's end and health; the same crash rule judges a container that keeps dying.
- systemd units (root's backend and worker, k3s on a machine): unit state changes over D-Bus.
- What has no events (Caddy's admin, Headscale, HTTP dependencies like SearXNG and Crawl4AI): one check on one steady rhythm while answering, and the existing reopening backoff while down.
- The dependency layer (`DependencyStates`) is fed by these and by the judge. It stops defaulting to answering: never measured is shown as unmeasured. A final failure stays refused. It measures again while answering, on that one rhythm (owner: "1 - yes").

### What "ready" means to the person

- A person's Koala is ready only once its address on root answers it through root's routing (owner: "2 - yes"): root asks through its own Caddy for the Koala's address and expects that Koala's own answer (its readiness naming its own id).
- An app (owner, 2026-12-09: "yes, that matches"): ready when the judge says its workloads are ready and its own health check answers; each app type's description names that check (vLLM's `/health`, for example). An app exposed publicly must also answer at its public address, asked by the person's Koala itself, out and back through root, so the real path is proven and root learns nothing of the instance's apps. Unexposed and local-only apps are judged on their workloads and their health check. The check keeps running on the steady rhythm after ready: a broken route turns the app not ready and shows under Needs attention. Its own signals say why it is not ready, or that it never will be.
- Root's `/api/ready` stays the summary of root's needs (Task 16's work): strangers hear ready or not, the operator hears what it waits on and what is refused; root's update waits on that verdict and rolls back on a refused need.

### Consumers that move onto the judge (one path; the old goes)

- The machine join's k3s step (`k3sAnswers`), the cluster start on demand, the GPU device plugin wait (`VerifyGpuRuntimeActivity`, `cluster-gpus.ts`).
- Koala's chart install and self-upgrade (`followRelease` / `informer.ts` / `rollout.ts` verdicts), the instance's setup Job waits (`setup-waits.ts`).
- App deploys: `applyWatched` / `untilRolledOut` (5 s polls), `awaitWorkload` (30 s Temporal sleeps), `CheckWorkloadActivity`, the 30 s reconcile in `TemporalBridge`, `assessWorkload` (`workload-health.ts`), cluster Jobs (`cluster-jobs.ts`), image builds and sandboxes.
- Platform services and monitoring (`platform-provision.ts`, `cluster-monitoring.ts`).
- `app-namespace.ts`'s `kubectl wait --for=delete --timeout=720h`, `chart.ts`'s re-upgrade of a release that can never roll out.
- Routing: `InstanceRoutes`' 15 s loop reports through the judge; certificates "issuing" get a final state where Caddy's log says one.
- Mesh: the two disagreeing lists of hopeless Tailscale states become one.
- Removed once moved: `informer.ts`, the verdict half of `rollout.ts`, `workload-health.ts`'s counts (`TRIES_BEFORE_FINAL`, `RESTARTS_BEFORE_FAILING`, `RECENT_RESTART_MS`), the hand-rolled poll loops.

### Tests

- The judge: unit tests over real objects recorded from the POC's runs (each scenario), one per rule, plus the learned-behaviour arithmetic.
- The watcher image: its own suite (above).
- Each final signal and each not-yet case caused for real on the pinned k3s at the dependency/container layer, through the product's own path (the POC's scenarios become these tests); the crash rule with a dependency that comes up late (not final) and one that never does (final).
- Non-Kubernetes sources: a real container killed (`docker events`), a real unit failed, a real Mongo stopped, Temporal stopped.
- Live: v1-live and the VM suites pass unchanged in what they assert.

## Claude's calls (for the owner's review)

- **What a thing depends on is declared**, never guessed: each app type's description names the workloads it depends on (Odoo on its Postgres); Koala's own chart already declares its order in its setup Jobs, which become that declaration; a platform dependency's description names its own. With nothing declared, it depends on nothing. Guessing "everything else in the release" would let two crashing workloads wait on each other forever.
- **The machine's own starts are judged on root.** Root drives the join, the cluster start and Koala's install (owner, 2026-11-18: "The agent, driven by root"), the agent streams what its watcher sees to root over its socket, and root keeps that history per machine. k3s's step and Koala's chart each carry a starting estimate in their own description.
- **Every platform the agent ships gets the watcher**: the dependency image workflow builds it for linux-x64, linux-arm64, darwin-x64 and darwin-arm64, each with its sha256 in the pins file; the image (FROM scratch, Linux) serves the backend. On a Mac, the cluster is k3d in Docker, so the cluster's own process is judged through `docker events` where Linux uses the systemd unit. One path, two sources of the same event.
- **Ready is not frozen.** The judge keeps following after ready: a pod that is ready and then crashes turns its app not ready, and the person sees it. Every app type Koala deploys declares a readiness probe in its description, so "ready" means its probe passed, not only that its process started.
- **A deploy waiting on something that is never final stays the person's**: they can edit, redeploy or cancel it while it waits; cancelling stops its workflow by cancelling, never terminating.
- **Base and order:** this plan starts from `test-worlds` once Tasks 5 and 16 (rounds 1–2) merge into it; the kubectl move (`one-kubectl-for-packages-and-backend`) is its first steps.

## Left to the builder

- The order of steps, the wire format of the watcher's stream, how waits subscribe (the judge's API shape), the history's field names and N, the average's smoothing, the steady check rhythm's value, the pull-error text table per registry (Docker Hub and ghcr say the same for missing and private; both are final).
- The bash loops in `scripts/root-node` (bootstrap's `until dig`, DKIM, mesh health 36×5 s, `units.sh` 60×1 s, update.sh's `sleep 3; pgrep`, root-telemetry's `until kubectl`): after the TypeScript consumers, each either waits through the watcher binary's `-wait` mode (Kubernetes) or ends on the thing's own state; listed in the plan, none left as a count.

## Running work this touches

- Task 16 (root's readiness) merges rounds 1–2; its round 3 (measuring while ready; a Koala ready once root's route serves it) is done here instead.
- Task 5 (k3s as a dependency) merges with `k3sAnswers`' catch-all as a known gap, replaced here.
- The kubectl move (ClusterAccess's kubectl/helm into `provision/kube.ts`) comes first or alongside: the judge and the watcher's kubeconfig handling sit in `provision` next to it.
