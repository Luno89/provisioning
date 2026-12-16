# Audit: infrastructure/wiring/provisioning.integration.test.ts (2026-11-25)

## What failed
Ship's gather of every layer (`test:integration:coupled`) hung twice on this file:
- 07:45 PST, on ac6b89cd5: quiet 13 minutes;
- 08:47 PST, on d2595725f: quiet 20 minutes.

Both times its vitest worker had no child processes, the test Mongo was healthy and the Temporal dev server was up. `npm run
test:status` called the file "starting", which hid where it was. Run alone, with or without coverage, it passed 6 of 6 in about
35 s, and it passed in the gather on f3206f63f earlier the same day.

## Reproduced
The backend workspace was run as the gather runs it (`tests/coupling/gather.ts --only backend`, coverage on, half the cores as
workers). The file stuck again four minutes in. Read through the worker's inspector, the worker was in the test "starts the setup
the cluster worker asks for on another machine by opening its record, and the cluster worker hears how it ended", not starting.
- In the test Mongo, the lab's setup record was `running` and already held `workflowId: provision-machine-lab-…`.
- In the test Temporal, that workflow was still running: the test had not reached the signal that ends it.
So the test was waiting for the record to name its workflow, and the record already did.

## The cause (test)
The test waited for the record by hand, opening a change-stream watch and reading the record at the same moment, without waiting
for the watch to be open. When the write naming the workflow landed after the read but before the change stream was open, which a
loaded run makes likely, neither saw it, and the wait could never end. `setUpBeforeTheEngineConnects` had the same race: it
started the setup without waiting for its watch to open, and read nothing at all.

The services do this in the right order (`settledRun`: watch, wait until it is open, then read). The test re-declared the wait
instead of keeping that order.

## The fix
One `recordWhen` in the test keeps the services' order: it opens the watch, waits until it is open, then acts and reads. Both waits
use it.
- The wait for a workflow's name also ends when the record settles without one, and the assertion then says so.
- The setup's wait ends with the reason when starting the setup fails.

## Found on the way (not fixed here)
`npm run test:status` showed "starting" for a file deep in its fourth test. Its reporter sets "starting" when it hears the file
start, and drops the worker's own "beforeAll" or test-name notices that arrive earlier than that, so a file can stay "starting"
for its whole run.

# Audit: infrastructure/wiring/provisioning.integration.test.ts (2026-12-04 18:04 and 2026-12-15 21:25 UTC)

## What failed
- 2026-12-04 18:04 UTC (`10:04 -08:00`): "starts one run for the revision, tells its owner, fails a run that ended without a mark with how it ended, and starts a new run when the person asks" failed with `expected undefined to be 'provision-machine-desk-provision-xtw6…'` reading `workflowId` from Mongo.
- 2026-12-15 21:25 UTC (`13:25 -08:00`): "starts the setup the cluster worker asks for on another machine by opening its record, and the cluster worker hears how it ended" failed at line 222 matching `asked` against `{ reason: 'missing', state: 'running', pieces: [{ key: 'monitoring', title: "lab's collector", state: 'waiting' }] }`.

## The cause
Neither failure was flakiness or a race in `Provisioning`; both were deterministic test assertions lagging behind intentional product changes:
- **2026-12-04**: `1c226e99a` (`08:25 -08:00`) added setup CPU sharing (`Provisioning.share`), which patches `{ share }` onto the provisioning record before starting the Temporal workflow and patching `{ workflowId }`. The owner socket therefore received three `PROVISIONING_CHANGED` events (opened, share, workflowId) instead of two. The test waited for 2 events and immediately read `workflowId`, which was still `undefined`.
- **2026-12-15**: `6064f8abf` (`11:12 -08:00`) moved GPU device-plugin readiness into a machine's setup (`piecesFor`), so a machine's setup record now opens with two pieces (`monitoring` and `gpus`), while line 222 still asserted only `monitoring`.

## Additional audit of `Provisioning.ts` and the test
Walking `Provisioning.ts`, `engine-host/provision-runs.ts`, `infrastructure/wiring/provisioning.ts`, `infrastructure/store.ts`, and every case in `provisioning.integration.test.ts` turned up no race in `Provisioning` (`openProvisioning` uses the unique partial index, `this.starting` plus re-reading Mongo prevents double-starts from `startAsked`, `settledRun` opens its watch before reading, `tellRoot` serializes via `this.telling`, and `follow` / `close` abort cleanly). It did turn up two latent synchronization/isolation hazards in the test itself:
- Test 3 ("shows its owner, on the setup, that root refused...") signalled `cancelRun` on `provision-${clusterId}` after `owner.when(view.root !== undefined)` without waiting for `workflowId` to be written, so if the local loopback `tellRoot` refusal outpaced Temporal's `runs.start` under load, `signal('cancelRun')` could race ahead of workflow creation.
- Test 4 ("starts the setup the cluster worker asks for...") reused `machine-desk-${taskQueue}` and `machine-lab-${taskQueue}` from tests 1 and 2, and cancelled its own `clusterId` workflow without waiting for `workflowId` or awaiting its settlement.

## The fix
- **2026-12-04**: `782c62ec2` (`10:08 -08:00`) updated test 1 to wait for all 3 `PROVISIONING_CHANGED` events and assert the `share?.why` sequence (`[undefined, share.why, share.why]`) before checking `workflowId`.
- **2026-12-15**: `a813e579f` (`14:13 -08:00`) updated test 4 line 222 to match both pieces (`monitoring` and `gpus`).
- **2026-12-16 (this audit)**: added `namedRun(db, id)` in `provisioning.integration.test.ts` so tests 3 and 4 wait for the setup's `workflowId` before signalling `cancelRun`, gave test 4 its own cluster IDs (`machine-asked-host-${taskQueue}`, `machine-asked-lab-${taskQueue}`), and awaited settlement of test 4's host setup. Verified by running `provisioning.integration.test.ts` directly against real Mongo and real Temporal (6/6 passed).
