---
paths:
  - "apps/backend/src/engine/**"
  - "apps/backend/src/memory/**"
  - "apps/backend/src/checks/**"
  - "apps/frontend/src/features/engine/**"
  - "apps/frontend/src/features/memory/**"
  - "apps/frontend/src/features/checks/**"
  - "apps/backend/src/engine-host/**"
  - "apps/backend/src/eval/**"
  - "packages/agent-engine/**"
  - "packages/engine-core/**"
  - "packages/context-engine/**"
  - "packages/harness-types/**"
---

## The engine

- **An agent never lists its tools.** It holds grants: shipped, granted or revoked. A built-in agent stays built in when only its
  tools change. MCP servers are a catalogue of their own, offered only while their capture matches how they run.
- **Every save of a procedure or an agent is a version, never changed afterwards**, named by a digest of its contents. Every writer
  goes through the one save path and says which version it edited; a save from an older one is refused, and one that changes nothing
  makes no version. Versions are kept until the account is removed; deleting the procedure or agent keeps them.
- **A run works from the copy it took when it started**: its procedure and groups, its agent and every agent it may hand work to,
  their tools' contracts, MCP tool lists and models. The copy is kept by content name and the run carries only that name. A step
  reads definitions through `registryFor`, never the live registry. What is taken away applies at once; what is given waits for the
  next run; a tool that no longer takes what the copy says is refused with why. Secrets are looked up when used, never copied.
  Which copy a run works from is written down as the run starts, and what it used and the steps a project's people see are read
  from that record alone.
- **Every run works with a grant** that ends with the run or on revocation; every tool call is checked against it.
- **Asking before a call** is separate from what is allowed: on a person's own machine every call asks, elsewhere a destructive
  tool asks, and auto mode (per agent, tree or chat) turns asking off.
- **Poisoning is noticed, never blocked**. Hidden text never reaches the model. A call the watch could not check goes on, and the
  person sees it.
- What the egress proxy refuses a sandbox again and again is told once per run, by the run's id on its pod. The proxy's log names
  the host, port and verdict only.
- **Memories are made by the memory keeper**, driven by events, never by a hidden model call.
- **Checks** run each scenario in a fresh hidden space that is removed afterwards. Every mechanics check passes on an instance
  except those marked with why. A failed check says where it failed.
- A tree's workspace is composed, built and published; a task that needs what is not built yet waits for it, never fails.
