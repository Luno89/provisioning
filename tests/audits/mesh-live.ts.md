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

## What is left
mesh-live is rerun alone with the fix, and with machine-live's scenarios folded into it (owner, 2026-12-05: "go with b, fold it into mesh-live").
