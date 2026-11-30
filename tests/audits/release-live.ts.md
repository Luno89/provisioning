# Audit: release-live.ts (2026-11-30)

## What failed
Two runs on 2026-11-30 (19:39 and 19:42 UTC), each recorded as "exited with code 130". Both were rehearsals of root on AlmaLinux
during its port. Each had ended its own work, and its VMs were gone, but its process never exited; a third run started meanwhile
showed it, and the stale runs were stopped by their pids, which the ledger reads as 130.

## The cause
A fault in the suite, not a flake: release-live, mesh-live, restore-live and routing-live each serve the pinned k3s binary from
this computer through `k3sMirror()`, an HTTP server, and none of their teardowns closed it. With the server still listening, Node
had a handle open and the run could never end once its VMs were destroyed. A wait with no end, which the rules forbid.

## The fix
Every VM suite that opens the k3s mirror closes it in its teardown (c91c3c23c), and a test checks that each suite opening the
mirror also closes it, so a new suite cannot leave one open.

## Also found by the same runs, fixed in the port
- On AlmaLinux journald kept the journal in `/run` until flushed; `harden-host.sh` makes the journal's folder with its label and
  flushes (7d983f885, 72483722a).
- `update.sh` called the `temporal` CLI, which the Temporal server image has not carried since 2026-11-19, so every root update
  since then refused; it uses the CLI from Temporal's admin tools (b246b6545, b0417c224).
- A machine on Ubuntu 22.04 could not finish its join: its service step asked systemd 249 for `--timestamp=unix`, which 249 does
  not know (16355767d, 8f99e9818).
