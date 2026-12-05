# Audit: instance-live.ts (2026-12-03 11:49 and 2026-12-05 15:59 UTC)

## What failed
Both runs stopped at the suite's first line, in tests/lib/suite-root.ts: "instance-live makes its root a database of its own beside MONGO_URI, which is not set". Neither reached Koala. It last passed on 2026-11-02.

## The cause
The suite's. It ran root as a container beside the dev stack, on the dev stack's Mongo, Temporal and Headscale, read from the dev stack's settings. In the release, the release runner (tests/lib/vm-rounds.ts) starts every suite with this computer's environment, and nothing loads the dev stack's backend settings file into it, so `MONGO_URI` was unset. Past that line it would have met machine-live's fault too: its k3d cluster was joined with a made-up machine on a root without the private network, a root nobody gets.

## The fix
The owner, 2026-12-05: "Yep we can move those too". The suite runs on the lab world (tests/lib/lab-world.ts): root on a disposable AlmaLinux VM bootstrapped by the real bootstrap.sh, the owner's Koala put on a machine VM by root's real join, mail through root's own mail server relayed to a Mailpit on root. It reads nothing of the dev stack. Every step and assertion is kept; the k3d cluster and the hand-run helm install went, since the join does that.

## The runs on the lab world
- 2026-12-05 17:38: every step passed until account removal's preview, which still expected the instance shown as `where: 'own'`; the preview names the instance's address now. The suite was out of date and asserts the address.
- 2026-12-05 21:15: every step passed until the last, which waited 44 minutes for the account to leave root and was stopped. The suite's fault: its leaving person's instance was a record it wrote by hand at a dead address, with no status, which root reads as a Koala in service; root rightly waits for that Koala to say it removed its owner, and nothing could. The step had last passed on 2026-11-02, before removal waited for anything. The owner, 2026-12-05: "go with 1, and note the admin gap". The leaving person now adds a machine at root that puts their own Koala on it for real, root waits for their Koala and their machine, and the wait ends at once, saying why, when root's removal waits on a Koala or machine that is away. Root's only admin cannot remove their account, since nothing makes someone else an admin; that is on the go-live watchlist.

- 2026-12-05 22:48, on e918e954c: every step passed until the check that the owner's Koala holds no one but its owner, which asked for a Mongo pod `instance-mongo-0`; the chart's Mongo is the StatefulSet `instance-mongo-stores`, and the step had never run on the lab world. The suite's fault; it reads through the StatefulSet the chart names (eb9f86c9d).

## What is left
The run with the real Koala's removal, after every lower layer passes on its commit, which the VM suites now require before they start.
