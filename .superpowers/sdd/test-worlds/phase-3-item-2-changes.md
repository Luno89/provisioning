# Phase 3, item 2: followers can't die quietly. Change list

Concept: **a follower of work keeps following until the work's state is written.** Source: audit
`docs/superpowers/audits/2026-12-09-states-that-never-finish.md` §1 ("Settling fails once"), §7 ("The watch loop throws"), §9
("Not followed until restart").

Found with: `npm run flows` (snapshot in the scratchpad: flows deploy-model, change-app-settings, odoo-push, withdraw-app-ask,
ask-app-again, refused-build, plan-adopted and chat run through TemporalBridge.ts, OdooReleaseService.ts or Level2Service.ts; the
`work` concept lists every workflow start), `npm run refs` (TemporalBridge `follow`, `engineProvisionRuns`, `OdooReleaseDeps`,
`DependencyStates`), then reading each place a backend process reads a workflow's end (`closedWith`, `endingOf`, `closedAs`,
`.result()` callers, found by literal search and confirmed by refs).

## The followers, before and after

| Follower | What the person sees today when recording the end fails | After |
|---|---|---|
| `TemporalBridge.follow` → `followUntilClosed` → `settle` (TemporalBridge.ts:337-441) | settle throws (Mongo error, or `deployment()` with no meta): the follower logs and is deleted; the app stays `deploying`/`destroying`, the build `queued`, until the next write to the record or the next start | a temporary failure waits for its dependency (Mongo or Temporal) to answer again, on `DependencyStates`' own event, then settles; a final one writes the app `failed` (or the build `failed`) with why |
| `TemporalBridge.followUntilClosed`'s own catch and `resultOf` | a lost Temporal is followed again on a backoff timer, a final Temporal error read again for ever | the same rule: temporary waits on Temporal answering; final writes failed with why |
| `OdooReleaseService.watch` (OdooReleaseService.ts:505-550) | an exception in `tellUntold`, `save`, `getProjects` or `startRelease` rejects the loop; `follow` drops it; the release stays `queued`/`preparing`/... until the backend restarts | the loop runs through the same follower: temporary waits on Mongo or Temporal; final marks the project's unsettled releases failed with why, after stopping a run that still runs (cancel, never terminate) |
| `Level2Service.settleLater` (Level2Service.ts:235-239) | a throw logs "stays running until the backend next starts" and the check run stays `running` | temporary waits for Mongo or Temporal; final ends the run `failed` with why |
| `Provisioning.follow` (Provisioning.ts:316-338) | never drops, but follows again on a timer for any error, final ones included, so a final one keeps the setup `running` for ever | temporary waits on its dependency's event; final settles the setup `failed` with why |

Not followers of this kind (checked and left): `KoalaInstalls.follow` (a machine's socket view; a throw tells the listener
`broke`), `MachineRunWatch` (socket relay), `deploySettledOn`, `StoredFileCommits`, `WorkspaceConclusionService`,
`grove-launcher` (each returns its read to a caller that is itself an activity or route, which says the failure),
`AccountRemovalService` (reads on asking).

## Changes

**Shared (platform)**
- `apps/backend/src/platform/services/DependencyStates.ts`: new `answering(dependency, signal?)`: resolves at once when the
  dependency answers, else on its next `answered`; rejects when it is refused (final) or the states stop, and on the signal.
- `apps/backend/src/platform/lib/follow-through.ts` (new): `DependencyWaits` (`DependencyReporter` + `answering`),
  `followThrough(step, how)`: runs the step; a failure that names a down dependency (a `DependencyDownError`, or a Mongo driver
  error, reported through `failed`) waits on `answering` and runs the step again; any other failure runs `how.failed(why)`
  through the same rule; a failure writing failed is logged as the end of the line.
- `apps/backend/src/platform/index.ts`: exports.

**TemporalBridge** (`apps/backend/src/infrastructure/services/TemporalBridge.ts`)
- seam `dependencies` typed `DependencyWaits` (index.ts passes `DependencyStates`, which has it).
- `follow`: through `followThrough`; no `.catch` that drops.
- `followUntilClosed`: Temporal errors through `thrownFor('temporal')`; no reopening timer.
- `resultOf`: no loop; throws attributed to Temporal.
- new `failedRecording(...)`: reads the record by id (not the followed meta) and writes `failed` with why; tells browsers.

**OdooReleaseService** (`apps/backend/src/releases/services/OdooReleaseService.ts`)
- `OdooReleaseDeps.dependencies: DependencyWaits` (required); `releases/wiring/releases.ts` passes the backend's states.
- `watch`: its body through `followThrough`; Temporal calls attributed; `lost` and `reopenMs` go (reopening timer removed).
- new final path: stop a running run, mark the project's unsettled releases failed with why.

**Level2Service** (`apps/backend/src/checks/services/Level2Service.ts`)
- option `dependencies: DependencyWaits`; `engine/wiring/engine.ts` passes it.
- `settleLater` through `followThrough`; final: run `failed` with why.

**Provisioning** (`apps/backend/src/infrastructure/services/Provisioning.ts`)
- dep `dependencies: DependencyWaits`, `followAgain` removed; `wiring/provisioning.ts` passes it.
- `follow` through `followThrough`; final: `settle(record, why)`.

**Tests that build these** (all move together): TemporalBridge.test.ts ("follows a workflow again after losing Temporal",
"reads a finished deploy's verdict again" change from timers to Temporal answering again), TemporalBridge.follow.integration.test.ts
(new red), OdooReleaseService builders in releases/*.integration.test.ts, engine-host/release-runs.integration.test.ts,
repo-changes.integration.test.ts, frontend test/backend/projects.ts and RootLayout.integration.test.tsx; Level2Service builders
in checks/*.test.ts, frontend checks api test; Provisioning builders in Provisioning.test.ts, provisioning.integration.test.ts,
provisioning-to-root.container.test.ts, ProvisioningCard.integration.test.tsx; DependencyStates tests for `answering`.

Removals: the reopening timers in the four followers (`reopenMs` on OdooReleaseDeps, `followAgain` on Provisioning). No test is
removed; the two timer tests keep their concept (lost Temporal, followed again, recorded once it answers) and pass the event.

## Rulings (owner, 2026-12-09: "don't stop on questions like that again")
1. **What "temporary" waits on.** Only a failure that names its dependency waits: a `DependencyDownError` or a Mongo driver error.
   Each follower attributes its Temporal calls with `thrownFor('temporal')`. A temporary failure that names no dependency has no
   event to wait on, so it is final with why: the person sees it, and it is a fault in the follower to fix, never a timer.
2. **A follower built without dependency states** (tests that do not wire them) has no event to wait on: its temporary failures
   are final with why. Product always wires them.
3. **Final settle failure** shows `failed` with "Koala could not record how its work ended: <why>", on the app, the build, the
   release, the check run or the setup. The person can deploy, build or release again.
4. **A release whose follower fails finally** has its run stopped by cancelling it, then its unsettled releases failed with why:
   a release nobody follows would end untold.
5. **Writing failed itself fails finally**: logged, the end of the line (no store to tell the person through).
6. **Provisioning is included** though it never dropped: its final failures waited for ever on a timer, the same wrong model.
