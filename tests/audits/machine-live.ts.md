# Audit: machine-live.ts (2026-12-03 11:49 and 2026-12-05 10:01 UTC)

## What failed
Both runs: "root would not make a command to add a machine (409): Koala's root runs no private network (MESH_LOGIN_SERVER is not set)", at its join step. It last passed on 2026-11-04.

## The cause
The suite's. Its root was a container from the split stack, without Headscale. Root has since come to refuse adding a machine without the private network, which is right: a machine reaches its Koala only over the mesh. The suite's world was one people never get.

## The fix
The owner, 2026-12-05: "go with b, fold it into mesh-live". machine-live is retired; each of its scenarios, with its assertions, runs in mesh-live on a bootstrapped root with its mesh (docs/archive-ledger.md lists where each went). Serving a newer agent changed: a Koala's pod restarts from its image, so the suite builds the newer bundle in the running Koala and the machine is told when it connects again.

## The runs
- 2026-12-05: mesh-live passed with machine-live's scenarios folded in, in 33 minutes: the machine joined with no Node.js and its stub coding agents, ran its agent, updated itself to the newer bundle once idle, and was removed.

## What is left
Nothing for this audit.
