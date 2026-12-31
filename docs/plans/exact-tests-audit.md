# Handing a worker the exact tests: what "could reach" and "ran it" really say

Read-only audit at main `d33e90cbb`, 2026-12-31. No test was run, no product or test code changed, nothing committed.
Slash-separated counts are always unit/component/contract/dependency/container/integration.

## Short answer

- The kept proofs can name a short list. Over the last ten merges, for product code, they name 0 to 86 integration files (median 6.5) where the static walk names 1 to 189 (median 47).
- That short list is not safe alone. It cannot know code no test has run yet, and above unit it misses whole kinds of code.
- The static walk is not a superset either. In 8 of 10 merges it left out tests whose proofs show they ran the changed code.
- Workers get neither today: 9 of the 10 merges end as "run every test file", because of test-machinery or package files in the diff.
- For the four logged failures, naming the exact file and running it alone would not have reliably caught any. Three needed other files running beside them; one was a race.
- The integration layer does not run against dev. It starts its own Mongo and Temporal. Only the live suites use dev.

## 1. How each answer is made, and who uses it

**Could reach (static)**, `tests/coupling/impact.ts`: `changedUnitsIn` (35-46) turns changed lines into functions. A changed line outside any function, even an import or a blank line, counts as every function in the file. `testsToRerun` (58-71) walks callers back to test files. `tests/tiers/*`, configs and code outside the graph force "full". Test files the graph does not hold are "unheld" and always run.

**Ran it (proofs)**: each proof lists the product functions that ran (`units`) and every loaded file with its hash (`ran`).

| user | picks tests by | uses proofs for |
|---|---|---|
| ship's plan (`gate-since.ts` 98-101, `rerun.ts` 54-59) | static | nothing |
| `test:reached` (`reached.ts` 55-88) | static | only the live and VM suite list, by file |
| `coupling:fn` (`fn.ts` 36) | static | judging the result (`judging.ts` 110-151) |
| soak suite scopes (`gate-since.ts` 26-55, 81-90) | proofs, by file | choosing the suites |

Store: `/home/luno/Code/provisioning/.git/koala-coupling/proofs`, shared by all worktrees, 2.6 GB, 24,951 proofs, 2026-12-18 to 2026-12-31. It keeps 8 per test per worktree (`proof-store.ts` 11, 55-73).

| layer | test files | proofs | files with a passing proof | match today exactly | match, ignoring harness files | product code unchanged | median age |
|---|---|---|---|---|---|---|---|
| unit | 1636 | 16129 | 1634 | 0 | 1457 | 1451 | 5.6 h |
| component | 98 | 777 | 96 | 0 | 85 | 70 | 5.5 h |
| contract | 3 | 39 | 3 | 0 | 3 | 3 | 5.5 h |
| dependency | 13 | 170 | 13 | 0 | 9 | 3 | 5.5 h |
| container | 62 | 774 | 62 | 0 | 34 | 21 | 5.4 h |
| integration | 508 | 6589 | 508 | 0 | 298 | 274 | 5.2 h |

- "Harness" here is `tests/`, `packages/environments` and `packages/provision`.
- "Exactly" is 0 because every test loads `tests/lib/test-runs.ts`, which changed on Dec 30. Function-level use survives, since a function in an unchanged file still counts.
- No proof at all: `packages/coupling/src/confidence.test.ts`, and in `tests/coupling`: `reached.test.ts`, `change-since.component.test.ts`, `reached.component.test.ts`.

## 2. What a proof above unit misses

Seen: the test's own process, the backend when it runs inside it, Node children that inherit the environment and exit cleanly, Temporal workflow code, shell run through `runScript`, `spawnScript` or bats.

| missed | why | example |
|---|---|---|
| anything in a container or pod | nothing collects there; images run compiled code | `system-setup.integration` runs `scripts/lib/system-setup.sh` by docker exec; it is not in its proof |
| global setups (Mongo, Temporal, k3s, MinIO, private clusters) | they run in vitest's main process, tied to no test | product steps in `packages/environments` and `packages/provision` |
| reporters, the runner, inner vitest runs | collection is switched off for inner runs | the proof of `at-once.component` lacks `at-once-reporter.ts` and `cut-runner.ts` |
| setup files loaded before collection starts | order | `tests/tiers/home.ts` was in no proof I checked |
| a real Chromium page | only live suites record pages | `page-editor`, `navidrome-sign-in.dependency` |
| Python and esbuild output | no collector | `model-download-job` |
| charts, except values read through `renderChart` | not traced | `chart-pods.container` holds no `charts/` file |
| children killed, outliving the test, or given a bare environment | no record is written, and nothing says so | possible in the `file-lock`, `gate-steps`, `running-logs` and `stuck-watch` component tests; not confirmed one by one |
| functions under `tests/` and `testing/` | kept as files, never as functions | `disposable-vm.ts` |

## 3. The last ten merges

Product code only. "Ran it" uses only proofs on file versions already on main before the merge, which is what a worker would have had.

| merge | product files / functions (new) | could reach | ran it | ran it, plus the change's own tests | ran it but static misses (any proof) | changed functions with no earlier proof |
|---|---|---|---|---|---|---|
| 0cae6a93d | 5 / 7 (2) | 32/4/0/7/6/66 | 4/0/0/2/0/28 | 11/2/0/2/0/30 | 0/0/0/0/0/6 | 2 new |
| 2444fcdc8 | 3 / 3 (0) | 25/1/0/7/4/66 | 3/0/0/1/0/9 | 11/7/0/1/10/20 | 0/0/0/0/0/2 | 0 |
| a6f3d6ea3 | 22 / 55 (30) | 58/0/0/0/2/19 | 28/0/0/0/0/9 | 30/0/0/0/0/9 | 17/0/0/0/0/60 | 30 new, 3 existing |
| f71236b87 | 1 / 4 (0) | 27/0/0/0/2/17 | 4/0/0/0/0/2 | 4/2/0/0/0/2 | 4/0/0/0/0/2 | 0 |
| b3bd22229 | 1 / 2 (1) | 200/3/1/7/43/115 | 2/0/0/0/0/1 | 9/2/0/0/0/5 | 1/0/0/0/0/0 | 1 new |
| 269bf9bab | 2 / 2 (0) | 10/0/0/0/12/7 | 2/0/0/0/8/3 | 4/2/0/0/9/4 | 0 | 0 |
| d24bdb7bb | 2 / 2 (0) | 4/0/0/0/3/1 | 4/0/0/0/3/0 | 4/0/0/0/5/0 | 0 | 0 |
| 0798d7185 | 2 / 5 (3) | 21/1/0/7/3/61 | 3/0/0/0/0/4 | 5/0/0/0/0/4 | 0/0/0/0/0/1 | 3 new |
| fe2a5dff0 | 21 / 42 (15) | 315/8/1/8/46/189 | 44/0/0/0/1/86 | 62/0/0/0/2/87 | 7/0/0/0/0/39 | 15 new |
| 0f56265ad | 11 / 22 (11) | 80/0/0/0/1/33 | 35/0/0/0/0/15 | 36/0/0/0/0/15 | 520/25/2/7/1/76 | 11 new, 1 existing |

Whole layers were 1602-1635/76-96/3/13/61-62/504-508 at those commits.

- The smallest set (picked greedily) that runs every changed function some earlier proof ran is 1 to 4 files in 8 of 10 merges, 9 for fe2a5dff0 and 12 for a6f3d6ea3.
- Counting an import, type or blank line as the whole file is costly. Without it, b3bd22229 falls from 200 unit and 115 integration files to 14 and 58.
- The 4 "existing" functions do have later proofs, so an earlier one may simply have been dropped from the store.

**Today's planner on each whole diff** (product, tests and machinery together): every file of every layer for 9 of the 10. Only 0798d7185 narrows, to 146/55/0/8/4/172. What forces the rest: files under `tests/tiers` (3 merges), `package-lock.json` (5), a root or workspace `package.json` (3). Some merges have more than one cause.

**Unheld files.** Even when the plan narrows, the files the graph does not hold always run: 112 to 116 integration files here, among them nearly all of the frontend's, because `apps/frontend/tsconfig.app.json` excludes them. That covers most of static's misses at frontend integration. For the product code alone, today's plan would really skip these tests that ran the code:

| merge | skipped |
|---|---|
| 0cae6a93d | 6 integration |
| 2444fcdc8 | 2 integration |
| a6f3d6ea3 | 17 unit |
| f71236b87 | 4 unit |
| fe2a5dff0 | 7 unit, 4 integration |
| 0f56265ad | 505/10/2/7/1/18 |

`feat/plan-knows-test-helpers` places unheld files by import and by named path, and narrows the machinery and package cases. I read it but did not measure it.

**Why static misses tests that ran the code**

- **Rendered components and functions passed by name.** The planner builds its graph without `handOffs` (`rerun.ts` 47); only drift passes it (`tests/alignment/drift-run.ts` 27). I compared five merges with it on:

| merge | unit misses, off to on | could-reach unit files, off to on |
|---|---|---|
| a6f3d6ea3 | 17 to 2 | 58 to 222 |
| f71236b87 | 4 to 3 | 27 to 48 |
| fe2a5dff0 | 7 to 6 | 315 to 432 |
| 0f56265ad | 520 to 476 | 80 to 126 |
| 0cae6a93d | 0 to 0 | 32 to 190 |

- **Programs started by path.** `settings-boot.integration` starts `src/index.ts` as a string, so nothing links them.
- **Code that runs when a file loads.** Most of 0f56265ad's misses are `limit` in `packages/agent-engine/src/procedure/number-ranges.ts`, called at module level.
- The rest (for example `device-worker`, `ShellRoutes.test.tsx`) I did not trace to a cause.

## 4. The four logged failures

| failure | cause | static names it | ran it names it | alone, would it fail? |
|---|---|---|---|---|
| `at-once.component` | `168f95671`: a file still starting was not told the run had ended | yes: a changed test, and `tests/tiers` forces everything | no: no proof existed, and today's still lacks the reporter files | sometimes: it failed at 03:12:50Z and passed at 03:13:16Z |
| `disposable-vm.container` | `6a7eef83b`: each VM refuses to start without room, while four other VMs of the run held the memory | not checked on that commit's own diff | by file yes, by function no | no |
| `bubblewrap-step.integration` | `dd6a0f7e5`: a second user of one apt cache, with the lock kept in each test's own HOME | yes: a changed test | no proof yet | no |
| `system-setup.integration` | the same | yes: a changed test | no: its proof held none of the files that change got wrong | no |

"Alone" is read from the causes and logs; I did not run them.

For these four, naming was not the gap: files sharing a machine's memory or cache were. Isolation catches those, or a run with the resource's other users, which the run after the merge can be.

For the change being shipped when the last two failed (0798d7185), ran-it does name `bubblewrap-step`, which static misses.

## 5. Where "ran it" is wrong by construction

| case | example |
|---|---|
| code newly reached | a6f3d6ea3 added a request interceptor in `apps/frontend/src/api/client.ts`. 59 frontend integration files now run its `sent`; earlier proofs named 9 for the whole merge |
| new function | 30 of a6f3d6ea3's 55 functions; `files/wiring/files.ts#holdOpen` in 0cae6a93d |
| module-level code | constants are not functions, so `REPLY_CEILING` in `number-ranges.ts` (0f56265ad) is invisible. `limit` beside it now runs in 589 unit files; earlier proofs named 35 |
| stale proof | one harness file makes every proof stale by exact hash. I found no stale proof naming a test that no longer runs the function |
| reached only through data or a shared resource | the apt cache lock; `system-setup.sh` inside a container. I found no example among the ten of a changed route, queue or config name |

## 6. The integration layer

**What it is.** 508 files, chosen only by file name: 504 `.integration.test` and 4 `real-*`. The 42 in `tests/audits` are written audits, not tests. The layer has no guard on what a test may use (`tests/tiers/projects.ts` 107), and `.claude/rules/tests.md` does not define it.

By workspace: backend 339, frontend 60, `tests/lib` 35, local-agent 26, engine-core 13, `tests/tiers` 10, provision 7, `tests/coupling` 7, environments 5, cdktf-infra 2, `tests/alignment` 2, agent-engine 1, `tests/copies` 1.

**What one backend file starts**

| command | starts |
|---|---|
| bare `npx vitest run <file>` | Mongo, Temporal and all six optional setups: k3s, private clusters, MinIO, mail, Caddy, mesh (`projects.ts` 45-51: `KOALA_SETUPS` unset means all) |
| narrowed `test:reached`, `coupling:fn`, ship's narrowed run, the failed-first rerun | Mongo, Temporal, and only the setups its files ask for (`rerun.ts` 78-81 sets `KOALA_SETUPS`) |
| `npm run test:integration`, the full gather, a whole layer in `test:reached` | everything |

In the integration layer, k3s and private clusters are asked for by 1 file (`AppExposureService`), MinIO by 26, and mail, Caddy and mesh by none. The command the worker rules teach is the bare one, so it pays for all of them.

**What the files really use**

| group | files |
|---|---|
| nothing outside the process (`temporal-keys`, `transcripts`, `show-growing`) | 3 |
| component-shaped: Mongo, own listeners, own children (58 are frontend pages) | 377 |
| the layer's Temporal, some with MinIO or gitea | 71 |
| MinIO without Temporal | 3 |
| gitea only | 6 |
| start docker themselves | 36 |
| a Temporal of their own (`temporal-late`, `agent-work`) | 2 |
| helm, real or stand-in | 4 |
| terraform | 2 |
| others (`seed-all`, `gate-runs`, `join`, `machine-cluster`) | 4 |

**If they were renamed into a guarded layer**

- **Component** (refuses docker, helm, kubectl, k3s, Temporal, unix sockets and other connections): about 390 would pass. 3 name unix sockets and need a look: `socket-caddy`, `confinement`, `root-settings`.
- **Container** (refuses starting k3s, k3d, docker or Temporal): about 80 fit.
- **Neither**: about 38, because they start docker or Temporal themselves. Only the dependency layer, which has no guard either, would take them.

These are estimates. The raw record of programs and connections exists for 303 of the 508; the rest is read from proofs and loaded files. No record says where a connection went.

**Do they need breaking up?** The layer does, not the files: about three quarters are component tests by what they use. Backend integration took 664.5 s in the 02:08 ship; I cannot say what a move would save without running it.

## Proposal (not built)

One path: `npm run test:reached` and its `planReached`. No second planner.

1. **Two lists in one plan.** "These N ran what you are changing": from kept passing proofs, matched to today's lines the way `runsFromProofs` already does, plus the change's own tests. "These M more could reach it": the static walk, plus tests that proofs show and static misses.
2. **A worker runs the first list, cheapest layer first**, and is told which changed functions no proof has run. For those it writes a test or runs the static picks.
3. **Both lists run again after the merge**, on the merged code, as the owner said. That is what the static answer stays for.
4. **Fix static whatever is decided above.** Finish the helper branch, since 9 of 10 merges say "everything". Stop counting import, type and blank lines as the whole file. Link programs started by path. `handOffs` is a trade: it finds missed frontend tests but widens the list up to six times, so it suits the after-merge list, not the worker's.

| choice | gain | cost |
|---|---|---|
| ran it only | shortest | misses new code and everything in section 2 |
| static only, fixed | one source | still about 60 or more integration files in half of the merges |
| both, split as above (recommended) | a short list for the worker, the wide one still runs | a fault only the second list catches shows up after the merge, not in the worker's hands |

**What must be true before a worker relies on proofs above unit**

1. A child process that left no record is reported, not silent.
2. What global setups run is recorded and tied to the files that use them.
3. Code run in containers, inner vitest runs, browsers and Python is recorded, or the proof says it is not covered and the static answer is used there.
4. Changes to test helpers are matched by file, or helpers' functions are recorded.
5. Harness files do not decide whether a proof still holds.
6. Tests sharing a machine resource are isolated or declared. Neither list sees collisions.

**Integration layer, a separate decision**: make a bare one-file run start only what the file asks for, then move the component-shaped files workspace by workspace. Recording where connections go would turn the estimate above into a proof first.

## Not established

- Whether the short list would have caught an ordinary product fault. The logs hold only the four failures above, and none is of that kind.
- Time saved, for the worker's list or for moving layers. No test was run.
- What each merge's plan said on its day. I ran today's planner on the old commits.
- How much the store's retention shrinks "ran it".
- The cause of every static miss beyond the three above.

## Left behind

Worktree `/home/luno/Code/provisioning-exact-tests` (branch `audit/exact-tests`, no commits). Scripts, data and a private clone in `/tmp/claude-1000/s/956210843191/scratchpad/exact-tests/`.
