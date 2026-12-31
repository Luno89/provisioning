# Where the layers' and the soak's time goes, and what would shorten it

Measured on branch audit/layer-times (/home/luno/Code/provisioning-layer-times) at d33e90cbb. No code changed, nothing committed.
[1] = the first auditor's figure, reused. "Ship" = the 2026-12-31 02:08 UTC ship of 2444fcdc, with coverage, read from the timing store.
"Simulated" = the files' recorded times replayed in another order or with other worker counts; not run that way.
Savings overlap and must not be added up.

## The short version

- Layers: most of the avoidable time is in five places: the longest files start last, container files wait for Kubernetes to delete
  their namespaces, three layers are as long as one serial file, every unit file imports everything again, and two graphs are rebuilt.
- Soak: the VM part is 2 to 2.5 hours, of which about half is building roots and joining machines. No built root is on disk today.
- Biggest unexplained item: applying root's cluster stack took 2.1-2.4 min in four rehearsals on 12-29 and 9.1 and 10.5 min in both
  on 12-30, installing the same previous release (v2026.12.18). Find out why before building anything for the soak.

## 1. The layers

| layer | in ship | my or [1]'s plain run | global setup | teardown | side by side, and its limit | what sets the length |
|---|---|---|---|---|---|---|
| backend unit | 246 s (236 next ship) | 157 s (load 29); 119 and 122 s as ship's own plain step | 2.5 s | 0 | 12.0 average of 15; cores | importing |
| backend component | 159 s (152) | not run | 72-82 s | not measured | 15; cores | building two repo graphs, then one 55 s file |
| backend contract | 9 s | not run | 2-4 s | not measured | - | nothing worth doing |
| backend dependency | 200 s (202) | not run | not recorded | not recorded | 9 files | one 195 s file |
| backend container | 371 s | about 377 s [1] (load 22) | 65-86 s | 8-9 s; 279-316 s if stopped early or one file is run | 12.6 of 15 | waiting for namespaces to go; 28 s tail of one file |
| backend integration | 665 s | 1103 s (load 28, max 39) | 52-64 s in ships, 200 s in mine | 2-6 s in ships, 28 s in mine | 6.9 of 8; `--maxWorkers=50%` | 8 workers; longest files last |
| environments dependency | 360 s | 338 s [1] (load 14) | 0.2 s | 0 | 1.4; 4 files | one serial 338 s file |
| local-agent integration | 175 s | not run | not recorded | not recorded | 8; 26 files | two files waiting on Temporal's idle poll |
| frontend unit / integration | 120 / 72 s | not run | - | - | - | not looked into |

### Summed thread time (seconds; many files at once, so larger than clock time)

| layer | setup per file | import | tests and hooks | slowest shared beforeAll |
|---|---|---|---|---|
| unit, plain (mine) | 108 | **1430** | 103 | none over 1 |
| unit, with coverage [1] | **704** | 1191 | 562 | none over 1 |
| container, plain [1] | 126 | 71 | 1160 tests, 797 beforeAll, **1388 other hooks, mostly namespaces going** | loki-store 119, root-steps/mongo 94, hermes-sign-in 92, root-watch 66, cluster-monitoring-secret-first 43 |
| integration, plain (mine) | 484 | 304 | 5426 | odoo-sign-in 161, engine 49 (ship: koala-telemetry 20, odoo-sign-in 19, engine 19, frontend-routes 15, routes-mounted 15) |
| dependency, ship | - | - | 502 tests, 137 beforeAll | nextcloud 59, immich 31, k3s-ending 29, audiobookshelf 18 |
| component, ship | 109 | 123 | 311 tests, 19 beforeAll | worker-activities 13 |

### Slowest files and tests

- **Unit** (mine; time occupied): RootSignIn 20.4, CheckRunActivities 19.7, tests/lint/polling 18.4 and swallowing 18.3 (nearly all
  import, both at the very end), AppDeploy 12.5, auth routes 11.5, root-k3s 11.3, split-stack 10.3, device routes 8.4, engine-host 7.2.
  Slowest test 2.1 s.
- **Component** (ship): watched-page 55, flows 23, runners-apart 18, graph 17, first-model 15, worker-activities 14.
- **Dependency** (ship; 9 files): scripts/root-services 195 (one test 97), wiring/root-services 126, nextcloud 100, navidrome 67,
  temporal-schema 53, immich 45, k3s-ending 38, audiobookshelf 21, headscale-key 3.
- **Container** [1]: loki-store 167, cluster-monitoring-secret-first 165, root-steps/k3s 162, hermes-sign-in 162, cluster-steps 150,
  root-watch 140, private-cluster 105, root-steps/mongo 104. Slowest tests 75, 45, 41, 38, 38, 35, 34, 34, 32, 31.
- **Integration** (ship): system-setup 179, code-scan 158 (one test), AgentRunWorkflow 158, budget 154, work-on-host 94, RunCopies 85,
  CheckRunActivities.api 70, InfrastructureService 69, AppExposureService 68, projects 64.
  In my run the files that build or run Docker images were 3 to 8 times their usual time (system-setup 655, odoo-sign-in 269,
  build-cache 251, built-images 168), so its order of files is not a normal one.
- **Environments dependency** [1]: k3s 338, temporal 98, mongo 20, caddy 6. Slowest tests 59, 45, 31, 31, 30, 29, 24.
- **Local-agent integration** (ship): device-worker-follow 167 (one test 113, one 50), device-worker 106 (51 and 51), then 15.

### Lock waiting
Waiting for the timed-run lock was about 75 s and 545 s in two of [1]'s runs, and none that I saw in mine. It is not in the figures.

### What coverage adds
- Unit: 119 and 122 s plain against 246 and 236 s gathered in the same ships, so about 2 times.
- Environments dependency: about 21 s (6 %) [1]. Container: within the noise [1]. Integration: not measurable, my plain run was slower.
- Loading the collector costs about 0.5 s per file, 0.35 s of it loading TypeScript for `shell-trace` [1].

### My two runs were not green
- Integration, 5 of 394 files failed: two (shell-trace, guards) because I had not fetched bats; WorkspaceBuildService because the
  Temporal test server was not up within 5 s; odoo-sign-in at its 60 s limit; DependencyStates on a 503 from MinIO. The last three came
  with load 28-39. I did not establish the cause of any of the three.
- Unit, 1 of 1014 failed: scripts-bats, also bats not fetched.
- The last three may be tests that hinge on a clock ("**No test waits on a clock.**"); worth an audit.

## 2. The soak (records only, nothing run)

### Suites and rounds, minutes

| part | recorded |
|---|---|
| start to first live suite, new dev stack | about 24 (12-30) |
| browser / checks / v1 | 0.6 / 17.9, 33.6, 37.1 / 9-11.7 |
| odoo-release / collaborators / sharing | 18-21 / 3.1-4.3 / 5.9-8.1 |
| all live suites | about 54 to 77 |
| VM round 1: world A, then mesh, routing, root-metrics, instance | 50 (12-28): build 20.3, then 13.5, 3.7, 2.5, 10.1 one after another |
| VM round 2: release and hardening | release 55.7 (12-29), 80.5 and 79.7 (12-30); hardening 0.9 |
| VM round 3: restore | 15.0, of which 12.4 is two new roots side by side |

- 12-28's VM part took 81 min because release failed at 15.9. With a passing release it is about 2 to 2.5 hours (my sum).
- Rounds follow one another because of memory: world A needs about 40 GB, release and hardening 34 GB, restore 24 GB, against 37.7 free.
- The 12-30 soak never finished its VM part: the computer restarted 2 min into mesh.

### VM worlds

| world | time to build | kept between soaks |
|---|---|---|
| A (root and the owner's machine) | 20.3 min (12-28), 34.3 min (12-30) | root's disk only, by a key; the machine never |
| release's root (previous release) | 5.9 min (12-29), 14.1 and 13.3 (12-30) | nothing |
| release's machine and Koala | 9.8 / 15.9 / 13.6 min | nothing |
| restore's two roots | 12.4 min | root's disk, by a key |

- "World A about 35 minutes" holds for 12-30 only. Its log has no times, so its build cannot be split.
- **On disk now: no root snapshot**, only the AlmaLinux image and a base disk (2.3 GB).
- The snapshot's key covers 5093 files, 2036 of them tests. 48 of the last 120 commits on main change one, so a nightly soak nearly
  always builds root again. Only 5 of those 48 change nothing but tests or docs, so leaving tests out of the key gains little.
- The key also takes the suite's settings, so world A and restore's roots do not share a snapshot.

### What it carries without running
- A suite that passed on this commit is kept. One that passed on an ancestor is carried if nothing it covers has changed.
- A failure is never carried. Single checks are kept only for the same commit. Release is never carried.
- Ship's steps already passed on the commit are not repeated (about 42 min otherwise).

### How wide "covers" is
- Every suite imports 1117 to 1207 files, 14 to 74 of them under tests/. Judged one commit at a time over 36 recent commits, each suite was
  reached by 17 to 22. Over a day of commits, practically all of them rerun.
- checks, v1, odoo-release, collaborators and sharing keep a proof of what they ran. **browser and the seven VM suites keep none**, so
  any product change reruns them. That was the commonest reason given (104 of about 250).
- Imports used only for types widen it very little: leaving them out spares 1 to 3 commits in 120.

### The three places it does not cache
1. **Steps inside a suite.** A failed suite starts again from its first step: up to 80 min for release, 34 for checks on a new commit,
   and about 10 each for the three that failed on 12-30.
2. **A shared helper under tests/lib.** 32 of 120 commits touch one, but only 5 do so with no product change. It is almost never the
   only reason, so narrowing it saves close to nothing on a nightly soak.
3. **VM worlds built again.** 20-34 min for world A, 12 for restore, 16-30 for release: the largest of the three.

## 3. One ranked list

### A. The same work done faster

| # | change | saves per run | how I know | risk | owner's yes |
|---|---|---|---|---|---|
| 1 | Find why root's cluster stack went from about 2 to about 10 min between 12-29 and 12-30 | about 7-8 min per root built; release and world A both slowed by 14-25 min overall | log times of six rehearsals | none; an investigation. Cause unknown: could be load, image caches or the network | no |
| 2 | Start failed and changed files first, then the **longest** | integration 91-97 s, container 43 s, component 13-24 s | simulated, on two data sets | gives up "soonest answers first", chosen on 12-30 (168f95671). I found no words of the owner on it | yes, small |
| 3 | Split the environments k3s test into 3 files | 170-210 s of 338-360 | one serial file is the layer; the next is 98 s [1] | three k3s at once, more memory; isolation kept | no |
| 4 | Container files stop waiting for their namespaces to go; the run's end checks they went | 56 s alone, 116 s with #2 | simulated [1]; the wait is Kubernetes' own, tuning it did nothing [1] | names must be unique per file. Rule: "**Each test's part of the world is its own**, touching nothing another test can see" | no, if names are unique |
| 5 | Unit files share a worker's modules (`--no-isolate`) | plain unit about 45-55 s; with coverage not measured | 65 files, twice each: 21.4 and 19.8 s against 10.8 and 12.5 s, all 836 tests passing | state left in a module reaches the next file. Bends the same rule as #4 | yes |
| 6 | Local-agent's test Temporal ends idle polls after 5 s | about 140 s of 175 | idle poll 53.9 s against 5.0 s [1]; new length is my estimate, the two files were not run with it | a setting production does not have | no |
| 7 | Split scripts/root-services and wiring/root-services in the dependency layer | up to 95 s of 200 | simulated, assuming even halves | more services at once | no |
| 8 | Keep the repo graphs by content between runs | up to about 70 s per component run, only when the code they read is unchanged | 66 and 70 s to build, 0.3 s when held [1] | a wrong key would give an old graph | no |
| 9 | Integration on 12 workers instead of 8 | about 150-180 s; 255-285 with #2 | simulated | memory, and tests with time limits: at load 28-39 three failed. "Half the cores" dates from 2026-11-02, another mix of tests | no, but try it on a quiet machine first |
| 10 | Make only the private clusters the chosen files need, and remove them side by side | about 280-310 s, only when one file is run or a run stops early; none on a full pass | teardown 316 s for one file [1], 279 and 284 s in stopped runs | none seen | no |
| 11 | Coverage collector loads TypeScript only when a shell script runs | about 25-30 s per gathered unit run | 0.35 s for each of 1014 files over 12 side by side; estimate | none seen | no |
| 12 | Checks suite starts its longest checks first | 1.4, 2.3 and 5.9 min in three runs | simulated from recorded checks | the two Odoo checks run beside others | no |
| 13 | Keep a disk of the joined owner's machine, as is done for root | at most 10-16 min per join | join times in the rehearsal | keys and names baked into a disk; must be rebuilt when its inputs change, which is often | yes |
| 14 | One root snapshot shared by world A and restore | at most about 12 min | restore's root building time | their settings differ; they would have to be applied after the disk is made | no |
| 15 | Put times in world A's log | none; lets #1 and #13 be measured | the log has none | none | no |

### B. Doing less (each needs the owner's decision)

| # | change | saves | what it gives up |
|---|---|---|---|
| 16 | Ship runs backend unit once, with coverage, not also plain | about 120 s | the fast first answer. Rule: "each runs only once the one below passed" |
| 17 | VM suites keep a proof of what they ran, so unrelated changes do not rerun them | up to 2 h on a small change; little on a nightly soak | needs measuring inside VMs. Rule: "A release is cut only from a commit that shipped and soaked completely" |
| 18 | A failed suite takes up again from its failed step | up to the suite's length, after a failure only | the steps before it would be proven on an earlier world |
| 19 | Narrow what a shared helper reruns | close to nothing | not worth doing |

What I would do first: 1, 3, 6, 10 and 12, which need no decision; then ask about 2 and 5.

## 4. What I could not measure
- Every figure of mine was taken with other workers, a restarting GPU container and image pulls running: load 23-39 on 16 threads. They
  are upper bounds. My integration run was 1.7 times ship's, so I used ship's figures for its savings.
- What coverage adds to integration, component and dependency; #5 with coverage; #6 on the real files.
- What fills world A's build, and why it, the cluster stack and the Odoo checks (1119 and 1142 s on 12-30, 349 and 467 on 12-28) slowed.
- Per-file setup and teardown for the layers I read only from the store, where marked "not recorded".

## 5. What I ran
One plain backend integration run (exit 1), one plain backend unit run (exit 1), and six small runs of 65 unit files (each passed all
836 tests). Container and environments dependency were not run again: [1] had used their one run.
Not run: component, contract, dependency, typecheck, ship, gather, soak, dev, any live or VM suite.

Raw files: /tmp/claude-1000/s/956210843191/scratchpad/layer-audit/ (be-integration.*, be-unit.*, iso-*.log, soakscope.out, helpers.out,
reachtypes.out, simstore.py, an.py, sim2.py).
