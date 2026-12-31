---
paths:
  - "scripts/root-node/**"
  - "headscale/**"
  - "docs/runbook.md"
  - "tests/root-steps/**"
  - "tests/root-*.ts"
  - "apps/backend/src/instances/**"
  - "apps/backend/src/infrastructure/**"
---

## Root, DNS and the mesh

- What an operator does by hand is in `docs/runbook.md`.
- A wait on root saying it is ready, a test's included, ends on root's own reading: one of its services ended for good since the
  wait began, or root restarted, saying which with their last lines. So a service that needs another waits as it starts until that
  one takes its connections, never only until its port is open: Postgres opens its port while it still recovers.
- Root's bootstrap points root's names and the people's wildcard at its server itself, from the DNS keys it is given; nobody adds
  them by hand.
- Root's scripts are idempotent and refuse loudly rather than half-succeed. An update builds and checks before restarting, and
  rolls back on failure. Rollback is git-based; snapshots are disaster recovery only.
- **Root moves only onto a signed release**, and never builds an image outside a lab. A lab is only a domain nothing public
  resolves.
- **Who may sign a release** is the keys pinned in the installer and verify-release.sh, koala-release and koala-release-2, and
  whoever a signed release adds; root trusts only its own signers file, which changes only through a release its current signers
  signed, and GitHub checks a tag against the pins and the release before it. No tag vouches for itself and no branch names a
  signer.
- **Each DNS provider is one description and one client**. Koala never rewrites a DNS record it did not make.
- Headscale's policy is required; with none it allows everything.
- Headscale's tracked settings file stays as v2026.12.18 had it, since roots installed then edited it in place; a root gets its
  mesh address from `MESH_DOMAIN` in its compose settings, and a check of that address asks Headscale what it serves, never the
  file or the container's environment.
- **Root's watch tells the operator itself**, by root's own mail server, never through root's backend. Anything Koala changes on
  root outside `update.sh` has the watch record it, a port Koala opens is named in `listening.sh`, and what it tells is names and
  paths, never contents.
- A route whose path carries a credential is masked in the Caddyfile's logs, and no log of root's holds a query or a header.
- Koala keeps no GitHub token.
