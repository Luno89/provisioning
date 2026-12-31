---
paths:
  - "apps/backend/src/**"
  - "apps/local-agent/**"
  - "packages/environments/**"
  - "packages/provision/**"
  - "charts/**"
  - "scripts/dev*"
  - "scripts/setup*"
  - "scripts/root-node/**"
---

## Configuration and roles

- **Each process reads its settings in one place**, its role's reader, and gets typed settings or stops naming every problem.
  Nothing else reads the environment.
- A setting is one of four things: **required** (the process stops naming it), **off with a reason** the person sees, **a
  constant** in code, or **a test parameter**. Half of a feature is a problem, never off. Adding a setting means reading it in the
  role's reader, setting it in every writer, and extending the writer tests.
- **`ROLE` is root or instance**, each exactly one thing. A process started without it stops.
- **Where work runs is no setting**: every queue and the roles that run it are named once in code.
- Five platform keys, one per purpose, plus root's `ROOT_IDENTITY_KEY` (Ed25519) and `ROOT_APP_SIGNING_KEY` (RSA-3072 for app
  `id_token`s, with optional `ROOT_APP_SIGNING_PREVIOUS` for rotation); no process starts without them.

## Outside dependencies

- Each dependency is described once, with its state, shown on Home under Needs you and measured. One HTTP client and one backoff
  serve every call.
- A caller of a dependency that is down is answered with its state (503 with since and why). Nothing falls back to something else:
  web search is SearXNG, pages are Crawl4AI, recall fails with why.
- One rule decides temporary or final. Opening a connection has a limit; an answer never does.
- Adding a dependency: its description, the processes that use it, its check, and its client reporting to it.
