# Audit: instance-live.ts (2026-12-03 11:49 and 2026-12-05 15:59 UTC)

## What failed
Both runs stopped at the suite's first line, in tests/lib/suite-root.ts: "instance-live makes its root a database of its own beside MONGO_URI, which is not set". Neither reached Koala. It last passed on 2026-11-02.

## The cause
The suite's. It ran root as a container beside the dev stack, on the dev stack's Mongo, Temporal and Headscale, read from the dev stack's settings. In the release, the release runner (tests/lib/vm-rounds.ts) starts every suite with this computer's environment, and nothing loads the dev stack's backend settings file into it, so `MONGO_URI` was unset. Past that line it would have met machine-live's fault too: its k3d cluster was joined with a made-up machine on a root without the private network, a root nobody gets.

## The fix
The owner, 2026-12-05: "Yep we can move those too". The suite runs on the lab world (tests/lib/lab-world.ts): root on a disposable AlmaLinux VM bootstrapped by the real bootstrap.sh, the owner's Koala put on a machine VM by root's real join, mail through root's own mail server relayed to a Mailpit on root. It reads nothing of the dev stack. Every step and assertion is kept; the k3d cluster and the hand-run helm install went, since the join does that.

## The runs on the lab world
- 2026-12-05 17:38: every step passed until account removal's preview, which still expected the instance shown as `where: 'own'`; the preview names the instance's address now. The suite was out of date and asserts the address.
- 2026-12-05 21:15: every step passed until the last, which waited 44 minutes for the account to leave root and was stopped. The suite's fault: its leaving person's instance was a record it wrote by hand at a dead address, with no status, which root reads as a Koala in service; root rightly waits for that Koala to say it removed its owner, and nothing could. The step had last passed on 2026-11-02, before removal waited for anything. The owner, 2026-12-05: "go with 1, and note the admin gap". The leaving person now adds a machine at root that puts their own Koala on it for real, root waits for their Koala and their machine, and the wait says what root's removal waits on while it waits. Root's only admin cannot remove their account, since nothing makes someone else an admin; that is on the go-live watchlist.

- 2026-12-05 22:48, on e918e954c: every step passed until the check that the owner's Koala holds no one but its owner, which asked for a Mongo pod `instance-mongo-0`; the chart's Mongo is the StatefulSet `instance-mongo-stores`, and the step had never run on the lab world. The suite's fault; it reads through the StatefulSet the chart names (eb9f86c9d).

- 2026-12-06 01:58, on e48152d94, the first run booting root from its snapshot: the owner's machine could not resolve nodejs.org, and root's Temporal restarted over and over. Two faults, found by booting a copy of the snapshot and looking:
  - Root's, and the one that matters for hosting: units.sh gave the backend's whole data folder to koala recursively, Temporal's TLS folder included. bootstrap.sh runs units.sh again after Temporal's key is made, and update.sh runs it on every update, so the running Temporal was fine and the next one to start, after a reboot or an update that recreates its container, could not read its key ("open /etc/temporal/tls/server.key: permission denied"). units.sh now leaves Temporal's TLS folder to the user Temporal runs as; `tests/root-steps/units.container.test.ts`, watched failing first, runs units.sh twice over a laid-out data folder.
  - The lab's: its dnsmasq bound with bind-interfaces, which refuses to start when the lan address is not up yet, as at a reboot; it binds with bind-dynamic.

- 2026-12-06 03:02, on 4f5e6ab09: the lab's names and root's Temporal came back with root this time, and the join stopped at the Koala's first image: root's registry reader at 100.64.0.1:5001 refused connections. Root's fault, the second that only a restart shows: the reader is published on root's mesh address, which Tailscale brings up after Docker has started root's containers at boot, so the bind failed and Docker does not retry a container that could not start. Waiting for the mesh is circular, since root's own Headscale runs in Docker; root's sysctl lets a socket bind an address the host does not have yet (`net.ipv4.ip_nonlocal_bind = 1`), so the reader is published at boot and answers once the address is up. The port stays bound to the mesh address alone, and the firewall still opens 5001 only to the mesh zone. Its test, in `tests/root-steps/harden-host.container.test.ts`, binds 100.64.0.1:5001 on a host without that address, and was watched failing without the setting.

- 2026-12-06 04:02, on a33817668: every step passed, roots booted from its snapshot included, until the last, a second after the leaving person removed their account: "root's removal waits for machines that are away". The suite's fault, a check of mine: removing the account cuts the machine's connection, as revocation must, and root asks the machine to uninstall when it is back (`root-link.integration.test.ts`, "has a machine of an account being removed uninstall when it is back"), so away is a state that recovers, and the suite ended on it. Away is now said while the suite waits; a removal root marks failed still ends it, and a machine VM that goes ends it through the world's watch.

- 2026-12-06 05:17, on b8d365fec: every step passed until the last, which waited on root's removal of the leaving person's account, root still listing their machine as uninstalling and away, and was stopped. Koala's fault, in the machine's agent: root asks it to uninstall, the agent uninstalls and then answers root, but its removal forgot the machine by deleting its token and service files and also stopping its own service, the process doing the removal, so systemd ended it before it could answer. Root heard only the machine go away, and the removal waited for an answer that could not come; the account would never have finished being removed. The machine's journal showed the order: uninstall finished at 05:47:30, "Stopping koala-machine.service" the same second, no answer. The agent now answers before it stops: forgetting the machine deletes its token and service files, and stopping its service is the removal's last act, once root has the answer and closed its link (`rootRemoval`, its test in `root-link.test.ts`, watched failing first). The suite also read root's removal state as a word, though it is a record, so it could never have seen a removal fail; it reads the record.

## What is left
The run with the real Koala's removal, after every lower layer passes on its commit, which the VM suites now require before they start.

# Audit: instance-live.ts (2026-12-08 11:29 and 12:48 UTC)

## What failed
Both runs were the first in world A, the root and owner's Koala that mesh-live, routing-live and root-metrics-live used before it. Both stopped at "the instance holds someone other than its owner". The second run, which named who it found, found the owner and `space-443975c2…@checks.internal`, made at 12:46:48, a minute before instance-live began.

## Why
The test's, not the instance's: the instance runs its checks each in a hidden space, which is a user record carrying `space` by design until the check removes it (the backend's own `isSpace`). A Koala only instance-live had used had never run a check, so counting every user record happened to count only people; in a world other suites used first, it counted a check's space as a second person.

## Fix
The check counts people, the user records without `space`, and holds every check space it finds to being its owner's (6cb587fa7); the count names whom it finds (186feac37). Claude's provisional reading, recorded in ~/.claude/plans/shared-test-world.md for the owner's review.

## What is left
Nothing of the instance; the next world A run proves the check.

# Audit: instance-live.ts (2026-12-08 13:43 and 14:39 UTC)

## What failed
- 2026-12-08 13:43: failed at the Mongo user query with a `mongosh` syntax error (`Unexpected token, expected ","`) introduced by shell-quoting `\"space.person\"` inside `--eval "..."` in `6cb587fa7` (patched in `e08d3fff7`).
- 2026-12-08 14:39: failed earlier at the Temporal probe (`Temporal refused a token signed by the instance's own key`), never reaching the Mongo query.

## The true cause (including the 11:29 and 12:48 runs)
The 11:29 and 12:48 failures were misdiagnosed in `6cb587fa7`. VM logs (`tests/.vm-logs/test-instance-live-2026-12-08T*.log`) show that sharing World A stretched the Koala VM's lifetime past 15 minutes (`DEFAULT_BENCH_SETTINGS.idleMinutes = 15`). During `mesh-live`, a chat turn called `BenchService.activity()` and armed `BenchIdleWorkflow`. Right as `instance-live` began, the 15-minute idle timer fired and launched a full 75-scenario background `CheckRunWorkflow` on World A's Koala VM (creating `space-*@checks.internal` users and spawning `books-*`, `koala-run-*`, and `ws-build-*` pods). On the 14:39 run, that 75-scenario bench load timed out the Temporal `signed` probe (`connectTimeout: '10s'`), and the probe's bare `catch { return 'refused'; }` swallowed the timeout and reported it as `'refused'`.

## The fix
- `tests/lib/world-a.ts` pauses idle bench when building World A via the real API (`PUT /api/evals/level2/bench` with `{ enabled: false, idleMinutes: 15, fullEveryHours: 24 }`) and checks `benchEnabled === false` in `holdsForNext`.
- `tests/instance-live.ts` reverts the `6cb587fa7` filter back to asserting `held.length === 1` (keeping the full user listing on failure), and both `instance-live.ts` and `release-live.ts` now use `tests/lib/temporal-probe.ts`, which surfaces exact gRPC/transport errors instead of swallowing them behind `'refused'`.
- World A suites also clean up leaked Headscale users (`mesh-live`), Mailpit messages (`routing-live`), and backup files (`root-metrics-live`), and `world-a.ts` guards `letGo` against accidentally destroying shared VMs.
