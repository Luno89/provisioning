# A worker's run planned from proofs, and the coupler after each layer: handover

Branch `feat/reached-from-proofs`, cut from main at `1c38d0fa3`, not merged and not pushed when this was written (2026-12-31).
Commits: `fcb67fd91` (the plan from proofs), `ae4dd900b` (the coupler after each layer), then this file.

## What drives it

The owner's words, in the register under `a-change-runs-only-the-tests-it-reaches`:

- "the big gain here is that the workers focus on just the tests they need to" (2026-12-31T07:27)
- "sounds like we need a smaller coupler too, that seems like something we should have been able to figure out before a 45 min run"
  (2026-12-31T15:28)
- "we need a coupler for each layer probably?" (2026-12-31T15:29)

The second came after ship on `1c38d0fa3` was refused by its last step, about 49 minutes after lint ended:
`packages/environments/src/applied.ts:78 mendApplied: runs only at component, container; its logic needs a unit test`. The function
came from `f93411c1f`. No worker was told, because `coupling:fn` judges one named function and nobody ran it, and `test:reached`
judged nothing.

## Read this first on another computer

**The kept proofs do not travel by git.** They are in `.git/koala-coupling/proofs` (28,459 files, 2.8 GB here), shared by all
worktrees of one clone. In a fresh clone the store is empty until a full gather there (`npm run test:integration:coupled`, part of
ship) fills it. The code graphs under `tests/.coupling/graphs` do not travel either.

What `npm run test:reached` does with an empty store, read from the code and not tried:

- It plans every changed function and file from the code graph, saying of each "no kept proof ran ..." or "no kept proof loaded it".
  The lists are then wider, and a layer the graph names whole is cut to one smoke file.
- **It does not say that the store itself is empty.** It should say so and that a gather fills it. Ship's coupling step and
  `coupling:fn` do refuse with that reason (`evidenceIn` in `tests/coupling/judging.ts`). This is the first thing to add.
- The coupler then judges from the run's own proofs alone, so a function whose test was left out of the plan can be refused though
  a test for it exists. Do not trust a refusal there before a gather.

## Built and proven

1. **The plan** (`tests/coupling/reached.ts`, `exact.ts`, `ran-it.ts`, `module-change.ts`): the test files whose kept proofs ran the
   changed function or file; the graph only for code no proof has run; one smoke file per layer for a changed setup; never a whole
   layer; everything else counted per layer and left to ship.
2. **Choosing the proof that judges each test** (`choosingProofs` in `proofs.ts`) reads each proof once. The old way took 89.5 s of
   processor time for 28,459 proofs, of every judging, ship's coupling step and `coupling:fn` included. Reading and choosing
   together now took 34 to 46 s while other work ran. The rules for which proof is chosen are the same, and their existing tests
   pass unchanged.
3. **Which refusals are certain** (`refusalsWith` in `judging.ts`): the same judge as ship's is asked twice, once with the proofs
   there are, once as if every test still to run that could run the function had. What is refused both times is certain. There is
   no second set of rules.
4. **A run's own proofs without reading the store again** (`keptProofs` in `judging.ts`): a layer's run is folded into the store as
   `coupling:fn` already did, and the same proofs are judged from memory.
5. **The run** (`runReached`): asks before the first layer and after each, stops with exit 1 at a certain refusal in the coupler's
   words with what clears it, and names the layers that did not run.

Commands and results on the branch as committed in `ae4dd900b`:

| Command | Result |
|---|---|
| `npx vitest run --project unit` on `proofs`, `judging`, `ran-it`, `proof-store`, `impact-machinery`, `setups`, `module-change`, `reached`, `held` (`.test.ts`, `tests/coupling`, from `apps/backend`) | 126 pass; `proofs`, `judging` and `reached` again after the last edit, pass |
| the same with `--project component` on `reached`, `proofs`, `plan-readers`, `live-fold` | 5 pass, before the last edit, which touched only `judging.test.ts` |
| `npm run typecheck` | exit 0; after the last edit only `typecheck:tests` again, exit 0 |
| `npm run test:copies` | exit 0, 49 s. It first refused a copy inside `judging.test.ts`, which was removed |

The 16 new or changed cases in `proofs`, `judging` and `reached` were seen failing first.

## Built and not proven

- **`npm run test:reached` has not been run end to end**, neither the plan alone nor with the coupler. `reached-cli.ts` is
  typechecked only. The replays below called the same functions from a scratch script.
- The cost on a cold checkout: the coupler needs its own graph beside the planning one. They are not interchangeable: 60 edges
  from product code into fake servers in tests differ. See the times below.

## Replays

Planning only, on last night's merges, using only proofs older than each merge. Files per layer: unit/component/contract/dependency/
container/integration. "Failed later" is `apps/backend/src/scripts/root-services.dependency.test.ts` (failed on `35c7db996`) and
`tests/coupling/gather-layer.component.test.ts` (failed on `45c2355af`).

| Merge | Old plan | New plan | Graph not stopped at proven callers | Smoke only when nothing else is found | New plan holds what failed later |
|---|---|---|---|---|---|
| `10ce76c03` | 1641/100/3/13/62/508 (all) | 29/19/1/1/2/8 | same | 29/19/0/0/2/8 | neither; the old plan held both |
| `fe4a13cbd` | 1641/101/3/13/62/508 (all) | 391/18/1/11/41/30 | same | 391/22/0/11/0/35 | both |
| `5a158c667` | 1638/101/3/13/62/511 | 451/30/1/11/17/185 | 468/33/1/13/19/199 | same as new | both |
| `a0e9b0fe8` | 26/14/0/0/62/8 | 26/14/0/0/12/8 | same | same | neither, nor did the old plan |
| `45c2355af` | 1038/92/3/13/62/468 | 82/43/1/8/18/168 | same | 82/43/0/8/18/168 | both |
| `1c38d0fa3` | 1643/102/3/13/62/511 (all) | 50/35/1/6/53/30 | same | 40/34/0/6/1/26 | both |

`root-services.dependency` was an old fault a slow disk showed, not one a change caused. `5a158c667` selects it; which of its
changed files does was not singled out.

Seconds before the first test in those replays, other work running: graph 50 to 112 cold and about 1 warm, readers 6 to 17, proofs
29 to 59, the plan itself under 2 (19 once). So about 90 to 190 s cold and 35 to 40 warm, before adding the coupler's graph, 51 to
116 cold and under 3 warm. That is over a minute. Not tried, in the order they look worth it: carry the graphs' cache from the main
checkout into a new worktree; keep a small index of the store in place of parsing 2.8 GB.

The coupler after each layer, replayed on three of the six merges and then stopped. A layer "done" used the proofs now in the store
for its files, so it is a simulation, not a run:

| Merge | Functions judged | Outcome | Ship's judge on the same tree |
|---|---|---|---|
| `fe4a13cbd` (brings `f93411c1f`) | 20 | `mendApplied` refused from the start, certain after component | the same one refusal |
| `1c38d0fa3` | 1 | passes after unit | nothing |
| `45c2355af` | 0 | nothing to judge | nothing |

No false refusal in those three. Each judging took 1.4 to 4.3 s. `10ce76c03`, `5a158c667` and `a0e9b0fe8` were not judged.

## When a refusal is certain

Only a function's layers and its place in the code refuse it. Links, weights, confidence and shared paths rank risk and never
refuse, so "confidence adds up" does not enter. The coupler also takes a test's layer from what it ran, not from its file name: of the
newest proofs here, 17 component files, 2 contract and 3 integration files count as unit. So "certain once unit is done" is not quite right.

| Refusal | Earliest certain | Why |
|---|---|---|
| `its logic needs a unit test` | after unit, unless a later file that could run it counts as a unit test | `mendApplied` waited for component for this reason |
| `no test runs it`, ordinary logic | the same | a later layer only changes the words to the line above |
| `no test runs it`, an adapter to an outside service or code that assembles the app | after the last layer that could run it | any layer clears it |
| any of them, no test file reaching the function | before the first test, only if no test is left that could | with nothing known to reach it, `test:reached` waits for every planned test, as the graph can miss a function handed to a library |
| `new untested function` (`tests/coupling/untested.json`) | after the last layer | counted over the whole repository, unchanged functions included. `test:reached` never says this one |

## Design choices

1. **The owner may overrule:** for a changed setup every test loads, one quick smoke file in each layer that has no other file,
   said to be no proof. The table shows the alternative.
2. **The owner may overrule:** the graph stops at the first caller whose proofs say who runs it. The table shows the alternative.
3. Failed runs count for planning, since they ran the code. A proof counts only if its code is this tree's or in its history.
4. A certain refusal stops the run, before the first test too. One that a test left out of the plan could clear is named as not
   settled and does not fail the run.
5. If the code changes while the tests run, the command stops and asks to be run again.
6. A worker's run is still folded into the shared store, as `coupling:fn` did. Its pass never counts for ship.

## Not started

1. Say that the store is empty (above).
2. One real `npm run test:reached` on this branch, timed.
3. The coupler's replay on the other three merges.
4. Whether `npm run test:copies` would have caught the copy refused on `fe4a13cbd` (`impact-machinery.test.ts` and
   `impact-placing.test.ts`), run at `10ce76c03`, where both files came in.
5. The proposal for ship, for the owner's decision and not to be built before it. What is known for it:
   - Ship's unit step keeps no proofs (`tierEnv` in `tests/coupling/staged.ts` turns it off unless asked), so asking the coupler
     right after it would judge from older proofs, or need that step to keep them.
   - The gather runs workspace by workspace, each through its own layers, so "after each layer" does not exist there today.
   - Four of the nine coupling logs in the main checkout's `tests/.gate-logs` hold refusals. The time from the end of lint to the refusal
     was about 114, 110, 46 and 49 minutes. In the first, 159 of 172 refused functions were outside the code that assembles the app; the
     other three held 2, 2 and 1, all outside it. Which of them call an outside service, and so are certain only later, was not looked
     up. The third also had 14 `new untested function` lines, certain only at the end.
   - How many of those minutes an earlier judging would have saved was not worked out.

The replay scripts were scratch files and are not kept. They checked out each merge in a worktree of its own, took the change from
its first parent, and called `planReached` and `refusalsWith` with proofs filtered by date.

`packages/environments/src/applied.ts` and its tests belong to the branch `fix/mend-applied-unit-proof`; this one does not touch them.
