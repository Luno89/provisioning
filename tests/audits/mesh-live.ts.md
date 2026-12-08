# Audit: mesh-live.ts (2026-12-04 11:47 and 2026-12-05 10:50 UTC)

## What failed
- 2026-12-04 11:47: the suite ran `tctl` inside the Koala's Temporal pod to see the machine's worker on its task queue. The pod had moved to the Temporal server image, which has no `tctl`.
- 2026-12-05 10:50, inside `npm run release:check`: after "destroying the apps stops k3s once nothing is left on it", the suite waited from 10:31 for k3s to stop on the machine. It never did. The machine's cluster held only its system and monitoring pods, and its agent had written `cluster-wanted` at 10:30:05.

## The cause
- 12-04: the suite's fault. It relied on what an image happened to contain. The suite now runs the pinned `temporalio/admin-tools` image, named by the Temporal pod's own schema step, as a debug container beside the pod, and checks that it is pinned by digest. mesh-live passed with that at 12-04 12:22.
- 12-05: Koala's fault, a race in the destroy workflow.
  - Each destroy removes its app from the machine's cluster, then asks whether anything is left on the cluster before stopping k3s.
  - The app's record is deleted only after its workflow completes, and it was excluded only from its own check.
  - The suite destroys two apps at once, so each check counted the other app, still recorded and not yet finished. Neither destroy stopped k3s.
  - Anyone who removes two apps together would keep a machine's cluster running for nothing.

## The fix
- When a destroy has removed its app from the cluster, it marks the app's record as gone from the cluster before it checks. Whether a cluster is idle counts only apps not marked gone. So whichever destroy checks last finds nothing left and stops k3s.
- Its test: `machine-cluster.integration.test.ts`, "destroying its last two apps at once stops k3s once both are gone, though each saw the other still on it", run on the real Temporal dev server. It was watched failing (k3s left running) before the fix. The store contract and the cluster behaviour carry the mark at unit and component.
- Two marks written at the same moment can both see the cluster idle, so both stop it. Stopping is idempotent; the machine answers stopped to the second.

## The runs after
- 2026-12-05 16:31: a TransformError before any step. Mine: I edited the suite in the worktree it was loading from. Since 2026-12-05 a VM suite refuses a checkout carrying uncommitted work (`vmSuiteRefusal`).
- 2026-12-05 16:55: the machine's join stopped at its end: "root did not take this machine's progress (401)". Koala's fault: a machine agent already running on the machine connected to root mid-join, and root's join treats any stage done as the join ending, so the join's last report was refused. The join now stops a running agent before its steps (ba8f5600b, its test in `join.test.ts` watched failing first). mesh-live passed with it at 17:38.
- 2026-12-05 23:25: stopped by me (130) while the root VM booted from its snapshot never answered SSH. The test world's fault: root's hardening turns cloud-init off for good, so a copy of a bootstrapped root never took a new key or network. A copy now keeps the SSH key and network card addresses of the root it was made from (e574c755c, `tests/lib/disposable-vm.container.test.ts` watched failing first).
- None of the three counted toward this audit when it should have: the runs recorded their failures in the worktrees they ran from, which the gate never read. Every run now records in the main checkout's ledger (`ledgerCheckout`).

## What is left
mesh-live passed at 2026-12-05 17:38 with the race and join fixes and machine-live's scenarios folded in (owner, 2026-12-05: "go with b, fold it into mesh-live"). It runs again on root booted from a snapshot, which now restarts root before every VM suite.

# Audit: mesh-live.ts again (2026-12-05 16:55 and 23:25, 2026-12-08 06:15 UTC)

## What failed
- 2026-12-05 16:55 (exit 1) and 23:25 (stopped, 130): their logs were not kept in tests/.vm-logs, so what failed is not known now. 23:25 was a run stopped by hand.
- 2026-12-08 06:15, in `npm run release` on 056505c6a: running the join command again with --yes on the second machine joined (step 1 done) and then stopped at step 9, root refusing the machine's progress: "that command has expired, or its join has finished or was dismissed" (401).

## Why
The product's: root ended a join on connecting as soon as any stage reported done or already done. A first join's agent connects only after the last stage, so it never showed; but running the command again on a machine whose agent is running connects it at once, so the first stage reporting already done ended the join and every later report was refused. Whether the agent reconnected before or after those stages is timing, which is why it passed on c927a146c.

## Fix
A join ends on connecting only once its last stage, starting the machine agent, is done; that stage is named once, shared by the agent and root (97d80c832). The red came first in the machine accounts suite, a join kept through stages reported already done after its machine connected; the earlier test that ended a join on helm, not the last stage, now ends it on the last.

## What is left
The two 2026-12-05 failures' causes are lost with their logs. From 88a1aec73 every VM suite's log is kept in tests/.vm-logs and its VMs in the run's folder, so the next failure keeps what it says.
