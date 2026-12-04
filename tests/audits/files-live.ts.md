# Audit: files-live.ts (2026-12-03, 11:49, 12:32, 12:33, 12:33, 12:33 and 12:37 UTC; and 2026-11-08, 00:36 UTC)

## What failed
- 2026-11-08 00:36: "no such user". The run came while 1b18caa27 moved the suite onto dev as it is now; it still looked the owner up in a database and keys of its own. With the dev-stack helpers it passed a minute later.
- 2026-12-03 11:49, in `npm run release` on main: "Koala did not read the file: undefined". Every files and share-link step passed first. The chat with an attached file ended with no tool call.
- 12:32 to 12:37, five runs from the release-suites worktree while the cause was found. All five failed at the same step. Each run made its failure say more: first the reply, then the run's own traces.

## The cause
Two faults in the suite, and two in the product.
- The suite's: files-live ran its chat on whatever default model the dev stack had, and it hid the run's error. On the release's stack there was no model the chat could use, so the assertion said only `undefined`. The release ran it beside a dev stack it did not build (87eb05937).
- The product's, found once the suite ran on a model of its own (b4d26da91), a stand-in on this computer's mesh address:
  - An instance could not use a model on its owner's own machine. Before calling a mesh address, it asked Headscale whether the address was one of the person's machines. Only root runs Headscale, so on an instance the check always failed: "Cannot verify ownership of 100.64.0.1, the mesh is unreachable".
  - That chat still ended "ok" with an empty reply. Choosing the model failed and saving the conversation failed, but the person saw an empty answer and no reason. No test ran a chat whose model could not be chosen.

## The fix
- Root trusts a machine's mesh address only while Headscale gives it to that person's node. It checks when the machine reports the address and each time the machine takes its five-minute token. An instance checks a model on the person's own machine against those records, not Headscale (2c61c1ba6).
- files-live is gone (216085a99). Its one check that no other test made, a chat with no project reading an attached file with `read_stored_file`, is now in `worker-engine.integration.test.ts`. That test runs the engine worker, a stream worker and the run starter on the real Temporal dev server, with the file in the chat's own files on MinIO. 8e3765d4b moved its entry to the engine route a person's chat posts to, and a file someone else keeps is refused there with 400. The test was seen failing with a stand-in that never calls the tool. Everything else files-live checked was already proven in integration tests, per 216085a99.

## What is left
- A chat whose model cannot be chosen ending "ok" with an empty reply: no commit for this was found, and no test for it. Whether it is fixed is not established.
- The 12:37 run left its project, `files-live-mx7jhfod`, on the dev stack. Its teardown dropped every error (`.catch(() => undefined)`), so why the project survived is not known. That project later failed v1-live at 15:41 (see `v1-live.ts.md`).
