# String links in this repository: audit report

## Short answer

**No, it is not the only scenario.** I counted 18 kinds of string link. They need three different remedies:

- **Both ends are TypeScript.** This covers socket names, signals, service addresses, CDKTF env names, app types and metric names. One shared constant or union type carries the link, and a lint rule can then refuse the bare literal in most of them.
- **One end is not TypeScript.** This covers yaml, sh, the Caddyfile and Dockerfiles. An import cannot reach that end, so it needs a generated typed module (as `pins:write` could make) or an edge reader (as `env-edges.ts` is for the chart).
- **The test sweeps an open-ended set of files.** No constant fixes this, because any new file can break the test. It has to become a per-file lint rule, declare what it reads so the plan can use it, or always run.

**A shared constant does not replace a channel edge.** The constant reaches both sides' tests when the *name* changes. If the sender stops sending, or its payload changes, only an edge reaches the hearer's tests. I reasoned this from how the graph works; I did not test it.

**The most frequent real breakage in the history is the same list or type written twice.** Misspelt names come after that.

## How I checked

- No tests, typecheck or lint were run. Nothing was committed and no tracked file changed.
- Counts come from an AST pass over 5,089 TS files plus text searches. Treat them as approximate.
- The channel edge counts come from the coupler's own graph at d33e90cbb.
- I also asked the new planner on `feat/plan-knows-test-helpers` (cc3adb156) which tests it would pick for given files. I called `rerunWithReaders` with each file marked wholly changed and ran no tests. Below, "reached" and "not reached" are that planner's own answers.

## 1. Tests that read repository files they do not import

An AST pass flagged 164 test files with path reads. Some of those only read temp folders or fixtures; I did not sort all 164 one by one, so 1b groups them rather than listing each.

### 1a. Sweepers: they read an open-ended set of files

| Test (layer) | Reads | Agreement it checks | Product change that breaks it | Planner answer for sampled files |
|---|---|---|---|---|
| `tests/lib/pins.integration` | every tracked ts, sh, yaml, Dockerfile and similar, minus tests and docs | each image or chart repo is a recorded pin use, or listed unpinned with why | a new image or chart literal anywhere, or a string that looks like one | not reached (5 of 5) |
| `tests/coupling/ends.component` | whole graph and chart | each route, event and env name has its other end | a new or renamed event, or a new way of writing a call | product TS not reached (2 of 2); chart reached |
| `tests/coupling/presence-ends.component` | whole graph | presence events have both ends | same | reached (2 of 2) |
| `tests/coupling/flows.component` | whole graph, `flows.json` | each `file#symbol` entry exists | renaming or moving an entry symbol | `ProjectPresence.ts` not reached; `flows.json` forces a full run |
| `tests/alignment/trace.component` | whole graph | v1 steps trace; no "decided, not done" leftovers | same | 1 of 2 reached |
| `tests/alignment/v1-flows.integration` | tracked files and exports | each step's `file#Component` exists; its decision id is registered | renaming or moving a page component | not reached |
| `tests/copies/markers.component` | all ts/tsx in apps, packages, tests | a DUPLICATED marker names a file that exists and mentions a copied name (not that the copies are equal) | moving the authority file or type | not reached (2 of 2) |
| `tests/lib/dependency-images.component` | root compose files, `docker/<name>` tree hash | compose image equals the pin; its tag holds the folder's hash | editing `docker/caddy` or `docker/mail` | reached (3 of 3) |
| `tests/lib/k3s-mirror.integration` | all `tests/*-live.ts` | a mirror that is opened is closed | test code only | reached |
| `tests/coupling/shell-trace.integration` | all test files | a test that runs a script imports shell-trace | test code only | not reached |
| `tests/lib/runners-apart.component` | every live suite's imports | matches RUNNERS | test code only | not reached |
| `tests/tiers/setup-names.component` | vitest configs and setups | each global setup has a title | test code only | reached |
| `tests/coupling/mutation` (unit) | `stryker*.config.json` | report names equal `AREAS` | config only | full run |
| `tests/lib/dockerfile-scripts` (unit) | Dockerfile, scripts, each `package.json` | the image copies what its scripts source | a new `source` line, a new package | Dockerfile and `terraform-providers.sh` reached; `setup-binaries.sh` not |
| `tests/lib/scripts-bats` (unit) | all `.bats` | they pass | any script with bats | `update.sh` not reached here (the planner has a separate path for bats) |
| `tests/lib/bootstrap-inputs.component` | what root's bootstrap reads | the list is complete | a new bootstrap input | reached (2 of 2) |
| `worker-activities.component` (backend) | all backend and frontend src | each proxied activity is registered on its queue's worker | a new activity or workflow | **not reached (3 of 3)** |
| `frontend-routes.integration` (backend) | frontend src and the real routes | each browser call has a route | either side | **not reached (2 of 2)** |
| `accounts/lib/account-removal` (unit) | every area's `store.ts` | each collection is classified for account removal | **a new collection** | **not reached (3 of 3)** |
| `platform/lib/permissions-reach` (unit) | all backend src | roles are read only in the one file | any `.roles` or `can(` elsewhere | not reached (2 of 2) |
| `projects/lib/tree-type-sources` (unit) | **only `src/projects`**, though its wording says src | no branch on a project type id | a branch in `projects` (one elsewhere is not caught) | not reached (2 of 2) |
| `workflows/retry-bounds` (unit) | all workflows, the workers | each activity has a retry; workers use `createWorker` | a new workflow or worker | **not reached (every file tried)** |
| `workflows/bundle.component` | the workflows folder | it bundles | a workflow importing a Node module | not reached (1 of 1) |
| `no-terraform-waits` (cdktf-infra, unit) | all constructs and lib | no Terraform wait | a new construct | not reached (2 of 2) |
| `instance-chart.integration` | the whole chart | rendered chart shape | any template | reached (2 of 2) |

`tests/lib/code-scan.integration` copies the chart, `tests/lib/lab-root.component` reads the last release by `git show`, and `join.integration` lists its own folder. I did not ask the planner about these.

Of the earlier worker's nine, six are not reached by at least one ordinary product file I tried: `trace`, `ends`, `flows`, `markers`, `v1-flows` and `pins`. The same gap covers at least eight backend and cdktf-infra tests that were not on that list.

### 1b. Named-file readers: a fixed path written as a string

| Group | Examples | Breaks when |
|---|---|---|
| Compose, Caddyfile, headscale and otel config | `root-exposure`, `root-telemetry`, `root-secrets`, `lab-world`, `root-services(.dependency)`, `root-access-log`, `BrowserSessions.integration` | a port, mount or header changes |
| Root shell scripts | `release-lab`, `harden-host`, `server-orders`, `RootNodeActivities`, the `root-*` integrations (8 use `scriptExcerpt(script, ['fn'])`, tied to a shell function's name) | a function is renamed or a script moves |
| `dependencies.pins.json` | about 12, such as `agent-install`, `versions`, `k3s-reset`, `image-caches` | a pin is edited |
| Chart and k8s yaml | `workspace-spec`, `egress-rules`, `platform-services`, `temporal`, `SetupCpu.container` | the yaml is edited |
| `package.json`, entrypoint, `index.html` | `process-starts`, `backend-lint-halves`, `contacts-nobody`, `tab-title` | a script or title is renamed |
| Product TS read as text | `index.test`, `pipeline-jobname`, `service-health`, `app-env-plumbing`, `retry-bounds` | the wording of the source changes |

The planner reaches most of these. I gave it 403 pairs of test and named file: 283 reached, 50 forced a full run, 70 not reached. **Many of the 70 are only sample data** (a README in a temp repo, path strings in the `gates`, `impact` and `test-runs` tests).

The ones I judge real, from the names and the parts of the code I read:

- `index.test` ← `apps/backend/src/index.ts`
- `pipeline-jobname` ← `RunPipelineActivity.ts`
- `service-health` ← `TemporalBridge.ts`
- `settings-boot.integration` ← `index.ts` and the three worker entry files
- `root-k3s.component` ← `root-k3s.ts`
- `account-removal` ← `accounts/store.ts`, `mongo-db.ts`
- `retry-bounds` ← 9 files
- `AgentRunWorkflow.integration`, `acp-session.integration` and `agent-discovery.integration` ← `acp-script-agent.ts`
- `join.integration` ← local-agent `index.ts`
- `app-stack.component` ← cdktf `main.ts`
- `StoredFiles.integration` ← `StoredFilesWorkflow.ts`
- `machine-lock.integration` ← `bundle-machine.mjs`

The likely cause is in `testsThrough` in `tests/coupling/impact.ts`. A test held in the graph (inside `apps/` or `packages/`) that names a graph-held TS file by path is followed only by graph edges, not by the path. The same naming from a test under `tests/` is followed. This comes from reading the code and matches the results, but I did not debug it.

## 2 and 4. Kinds of link, and the smallest change for each

| Kind | Rough count and where | Carried today by | Graph edge? | Held today by | Smallest change | Can lint then refuse the literal? |
|---|---|---|---|---|---|---|
| **HTTP paths** | 464 joined edges; about 280 `/api/` literals in product | path builders `apiPath`, `nestedPath` | yes | `ends`, `frontend-routes` | teach the reader the 43 unmatched sends, among them **the Koala-to-root service calls** (`/api/instances/projects`, `/people`, `/apps`), written with a template query | not needed; the edge does the job |
| **Socket events** | 68 names: 30 bare everywhere, 27 constants, 11 mixed | `engine-core/{downloaded-models,koala-install,machine-join,socket-again}.ts` | yes | `ends` | move about 41 names into engine-core modules | yes, first argument of `emit`/`on` on a socket |
| **Temporal workflows and queues** | 21 workflows, 5 queues | `platform/lib/work-places.ts` | yes (device activities have no target) | lint refuses `start('Name')`; `worker-activities` | join device activities to the agent's worker; `` `device-${id}` `` is written 3 times in product (`contracts.ts`, `temporal-gateway.ts`, agent `engine-worker.ts`) | already done for starts |
| **Temporal signals and queries** | about 19 names, 10 or so bare on both sides (`cancelRun`, `answer`, `approve`, `revokeRun`, `cancelCheck`, `turnStarted`, `benchActivity`...) | constants for about half | **no** | nothing general | export each `defineSignal` and signal by the object; about 10 names, 15 to 20 places | yes |
| **Chart env to backend** | 98 names set, 60 edges | none | yes | `ends` | none needed | no, yaml |
| **Compose, script and .env settings to backend** | 61 names the backend reads with no sender in the graph | `platform/lib/settings.ts` is the one reader | **no** | `settings-boot`, `root-secrets` | an edge reader for compose, like the chart's | no |
| **Backend to CDKTF env** | 102 names read; 85 also set by bare key in the backend | none | **no** | `app-env-plumbing` (partly) | one typed interface in a package both import; about 100 names, 2 main files | the compiler refuses it |
| **Images, charts, versions** | 151 components, 335 places in 88 files (165 in TS); 37 components used in more than one place | `dependencies.pins.json`; some modules (`model-images.ts`, `join/pins.ts`, `agent-pins.ts`, cdktf `*-images.ts`) | **no** | `pins.test`, `pins.integration`, `pins:write --check` | `pins:write` also generates a typed module; about 165 literals in about 45 TS files import it; sh and yaml stay as now | yes, for TS. The TS half of `pins.integration` could become that rule |
| **App types** | 26 names, about 700 literals, 280 branches in 67 files; `appType: string` nearly everywhere | only `ModelServerAppType` | **no** | nothing general | one `AppType` union and list in engine-core; type the fields first and let typecheck find the rest (large) | the compiler does it once typed |
| **Kubernetes namespaces, services, ports, labels** | namespace-like literals: monitoring 60, gitea 49, traefik 40, infisical 35 (some are service keys); 154 labels, 10 shared; ports 30320/30321 in backend and agent | `KOALA_PLATFORM_NAMESPACES` (`engine-core/koala-install.ts`), `infrastructure/lib/cluster-dns.ts`, `cdktf lib/app-probe.ts` | **no** | container and live suites | extend the engine-core module; the egress proxy address is written 3 times (`workspace-image-seeds.ts`, `egress-proxy.ts`, `agent-engine workspace.ts`), the npm mirror and gitea hosts twice each | yes for `svc.cluster.local` (about 20 places); namespaces only after the list exists |
| **Metric names** | defined in `engine-core/telemetry.ts` and `MetricsService.ts`; queried as text in 4 modules | none for the queries | **no** | `koala-telemetry.integration` covers some | export the names and build queries from them; script-written metrics stay text | partly (`koala_` prefix) |
| **Lists and types copied knowingly** | about 104 markers in 58 files; also `ROOT_SERVICES`, `NO_WEB_UI_APP_TYPES`, `koala-metrics` | the marker; 39 frontend tests compare types with the backend's | no | typecheck for those 39; `markers` checks the mention only | move the shared contract to engine-core, which the frontend already imports; start with the copies no type test holds | yes, refuse new markers with a shrinking count |
| **Agent tool names** | 84 names, about 535 other uses in 30 files (common words inflate this) | the tool registry | no | registry tests | a union derived from the registry; not sized properly | the compiler |
| **Mongo collections** | 112 names, 4 used in more than one product file | each area's `store.ts` | recorded, not joined | `account-removal` | little to gain; make `account-removal` reached | not needed |
| **Permission actions** | 38 names, 20 shared | typed unions | through types | typecheck | none; one copy in the frontend | not needed |
| **npm script names** | 100 scripts, about 600 mentions | none | placed by text in the planner | `gates`, `held` (some) | a check that each `npm run X` exists | yes, as a repo check |
| **File paths as strings** | thousands, mostly tests, baselines and docs | none | planner follows many | scattered | planner fix above; a check that named paths exist | yes, as a repo check |
| **Text and page behaviour quoted by tests** | about 150 frontend texts in live suites; 254 `data-testid` lines | none | no | only the live run | not worth constants everywhere | no |

**What needs no work:** most of the roughly 1,945 status and kind comparisons look like union types the compiler already checks. A blanket "no string literals" rule would mostly flag those. The rule should target named kinds of link.

## 3. What already exists to build on

- **Name modules:** the engine-core files above, `work-places.ts`, `settings.ts`, `cluster-dns.ts`. The frontend, backend and agent already import engine-core. cdktf-infra already imports `@koala/provision`.
- **Generators:** `pins:write` (rewrites literals in place, has `--check`), the CDKTF `.gen` bindings, `gen-procedure-builder`.
- **Lint rules that already refuse a literal or a second reader:** workflow started by name; `clusters/one-door` (kubectl, helm); `ONE_READER` (process.env); the access rules; `boundaries/areas`; `polling/no-polling`. Rule tests are in `tests/lint/` with `linter.ts`.
- **Counts that only shrink:** `eslint-suppressions.json` per workspace, `tests/copies/baseline.json` (362 entries), `tests/coupling/untested.json`, guarded by `tests/lib/baseline-growth.ts`. A new rule can land with today's count held and shrink from there.
- **Precedent:** the lint rule for workflow starts gives this reason: "so a renamed or misspelt workflow fails the typecheck".

## Ranking by what the history shows

This ranks episodes found by searching commit messages and `tests/test-failures.json`. It is a floor, not a full count.

1. **Copied lists and types** (real product faults):
   - `3e5a95d05`: app types written five times; one app could never be discovered
   - `7451ca2e2`, `6831ef030`, `99a916ccc`: agent tool lists; two copies differed on 26 of 49 tools
   - `c8dd180ec`: the pack list; choosing the extra pack failed
   - `54a0fcedc`: persona records disagreed
   - `e11252fe1`: the browser did not know an answer the server gives
   - `11bf6a730`: markers naming files that were gone
2. **HTTP paths:**
   - Real fault: `3d344d653`, where sharing an app was refused because root's open-route list lacked those routes
   - The graph reader could not follow a new way of writing calls (the product was not shown broken): `ff8852855` after `d4232a171`, and `60ce45c9c` after `65c9d9941`
3. **Settings and env names:** `25d09ec0f` and `c03b12842` (a signing key never reached dev's root), `8fc6d21d8` (git settings dropped from child processes), `0d1f80750`.
4. **Files named across Docker and scripts:** `096512d9a` after `f05e7e648`, `31d5e4cbf`, `4e32ff064`.
5. **Tests quoting product text or page behaviour:** `12bbd9bbb` (audited in `be377bc03`, 18 frontend files), `1fdba5e34`, `b72e8aadc`.
6. **Images:** `45f0d12ba` (a literal with no record) and `922e642b1` (false alarm: `[1h:1m]` read as an image).
7. **Socket events:** `ends` failed on 2026-12-30 with `hears here-changed` and four more. The presence work in `5c5b84267` the day before is the likely source; I inferred that from the name and date. **The new planner does not reach `ends` from `ProjectPresence.ts`**, so a worker still would not have been told to run it.
8. **Temporal activity names:** `72490df63` (a test's worker did not serve new activities).

I found no clear mismatch commit for Kubernetes names, metric names, signals or CDKTF env names. Those have no edge and little checking, so a break there may simply have gone unrecorded.

## Broken or stale links found today

- `apps/backend/src/instances/lib/dev-split.ts:118` tells the person their instance is "run by npm run dev:split". **No such script exists.**
- `packages/cdktf-infra/app-stack.ts` reads 8 env names whose literal appears nowhere else outside `.gen` and `docs`: `VLLM_SHM_SIZE`, `VLLM_CPU_LIMIT`, `VLLM_MEMORY_LIMIT`, `GITAPP_CONTAINER_PORT`, `ENABLED_MODULES`, `GIT_REPO_PATH`, `TEMPORAL_IMAGE`, `ENABLE_BACKEND`. They look like settings nothing sets, unless a name is built at run time.
- `semgrep.toml` lines 1683 and 1689 name an `AppDeployWizard/index.test.tsx` folder that is gone. `headscale/config/config.yaml` line 3 names a service file that moved. `.gitleaksignore` names two files that are gone.

## Suggested order, for the owner to decide

1. Make the planner reach the sweepers and the named product files. This is the gap that misleads workers today, and no constant closes it.
2. Move shared lists and types into engine-core, starting with app types and the copies no type test holds.
3. Close the cheap TypeScript pairs with a lint rule each: signals (about 10 names), socket events (about 41), service addresses (about 20 places).
4. Type the backend-to-CDKTF env, and generate a typed module from the pins.
5. Add edge readers for compose settings and the Koala-to-root calls.

## What I could not establish

- How often each kind really broke: a fault whose commit message does not say so is not counted.
- Exactly how many status and kind literals the compiler checks; I did not go case by case.
- A reliable total for file paths written in product code and Docker files. My first count was inflated, so I left it out.
- Whether the 8 CDKTF settings are truly dead, and whether frontend route paths and Mongo field names are fully typed.
- Planner answers for files I did not sample. "Reached" means at least the file I tried, marked as wholly changed; a one-line change could reach less.

## Left behind

- Worktree `/home/luno/Code/provisioning-string-links`, branch `audit/string-links` at d33e90cbb: no commits, clean. I briefly checked out cc3adb156 there, detached, and switched back. It can be removed.
- Raw data in `/tmp/claude-1000/s/956210843191/scratchpad/magic-strings/`: `plan-reach.txt` and `sim.json` (planner answers), `short.txt` (the 164 readers), `lits.json` (all literals). `repo-audit.md` there holds only short notes; this report is the full result.
