---
paths:
  - "apps/backend/src/workflows/**"
  - "apps/backend/src/activities/**"
  - "apps/backend/src/platform/**"
  - "apps/backend/src/engine-host/**"
  - "packages/provision/**"
---

## Temporal

- Temporal is not optional and there is no polling fallback. A backend whose Temporal is down still starts and says so.
- A record names its workflow only once the workflow has started, and the backend follows every one to its end.
- Every workflow says whose it is; a start without an owner is refused.
- Payloads are compressed and encrypted, a plaintext one refused, and large ones stored outside Temporal. Every new process that
  talks to Temporal uses the same converter.
- Workflow code imports only pure code; Temporal bundles it.
