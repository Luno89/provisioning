# Audit: routing-live.ts (2026-12-03 11:47 and 2026-12-05 15:59 UTC)

## What failed
Both runs stopped at the suite's first line, in tests/lib/suite-root.ts: "routing-live makes its root a database of its own beside MONGO_URI, which is not set". Neither reached Koala. It last passed on 2026-11-02.

## The cause
The suite's. It ran root, its worker, Caddy, a Tailscale container, a relay and Mailpit as containers beside the dev stack, on the dev stack's settings. In the release, the release runner (tests/lib/vm-rounds.ts) starts every suite with this computer's environment, and nothing loads the dev stack's backend settings file into it, so `MONGO_URI` was unset.

## The fix
The owner, 2026-12-05: "Yep we can move those too". The suite runs on the lab world: root's real Caddy, Headscale and mail server on a bootstrapped AlmaLinux VM, the owner's Koala on a machine VM through root's real join, mail read from a Mailpit root's mail server relays to. Every step and assertion is kept.

## The runs on the lab world
- 2026-12-05 17:38: every step passed until the last, signing out everywhere. Root could not tell the instance: `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`. Koala's fault: bootstrap.sh copied Caddy's own authority into the trust anchors with Caddy's mode 0600, so root's backend, which runs as `koala`, could not read it and Node ignored `NODE_EXTRA_CA_CERTS`. restore.sh had the same copy with a chmod, so the two had drifted. Both now run one step, `scripts/root-node/lab-trust.sh`, which installs it readable by all; its test, `tests/root-steps/lab-trust.container.test.ts`, was watched failing first.
- 2026-12-05 20:56: the join stopped at Gitea, "configure-gitea: CrashLoopBackOff", and the pod ran three seconds later. Koala's fault: the rollout judgement called one crash after every sibling was available final, but Gitea's Postgres reports ready before it takes Gitea's connections. The owner, 2026-12-05: "Yeah I would like three tries". A crash is final on its third try with nothing it may wait for changing, counted by the container's restarts, in every watch of a rollout (`packages/provision/src/rollout.test.ts`, the workload check in `cluster-steps.test.ts`).
- 2026-12-05 22:21, on 6ce6f8932: passed, every step, in 22.2 minutes.

## What is left
Nothing for this audit.
