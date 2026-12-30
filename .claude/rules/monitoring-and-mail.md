---
paths:
  - "apps/backend/src/monitoring/**"
  - "apps/frontend/src/features/monitoring/**"
  - "apps/backend/src/platform/**"
  - "scripts/root-node/*mail*"
  - "scripts/root-node/root-telemetry.sh"
---

## Monitoring, mail and telemetry

- The browser never sends PromQL. What is not measured is said to be unmeasured, never shown as fine.
- Alerts reach the person once as they fire and once as they resolve.
  Something that happened on root is not a state: root's watch mails it, it is pushed once, and nothing says it is over.
- Root sends its own mail, a project's invites and what it tells collaborators included; an instance sends through root, only to
  its owner.
- Nothing a person typed enters telemetry: ids, counts, durations and names only. Telemetry never waits and never retries.
- Root and each instance know the other is there through one open connection, not polling.
