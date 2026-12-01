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

# Audit: release-live.ts again (2026-11-30, 20:16 and 20:37 UTC)

## What failed
- 20:16: the check that root's k3s confines its pods with SELinux, added that day, ran `sudo k3s crictl info` straight after
  bootstrap. AlmaLinux's sudo does not search /usr/local/bin, so k3s was not found; and the rehearsal was still on the release
  before the candidate, whose k3s was never told to use SELinux.
- 20:37: the next run could not forward its port: the run stopped before it was still running. A stop sent to the run-live
  wrapper alone ended the wrapper and left the suite under it running on, orphaned, holding its VM and port.

## The cause
Both were the code's, both found only by the 45-minute run because nothing smaller ran those lines:
- the SELinux setting lived only in a flag given at install, so an update never applied it, and the check was written without
  first being run anywhere small; `k3s crictl` also looks only in k3s's default data folder, not root's own;
- run-live passed no signal on to the suite it starts.

## The fix
- k3s's settings, SELinux included, are a step of their own (`scripts/root-node/k3s.sh`) that install and update both run, and
  the rehearsal reads the runtime through root's own data folder by k3s's full path (c2d083e1a, 4c9a5697f, 5438d5028).
- run-live hands every Ctrl-C and stop to its suite, which tears down its machines (2c37068b4).
- Root's install steps now have step tests that run one step on AlmaLinux in about a minute, with the coupler tracing their
  shell lines (5438d5028); the first, for k3s, also found `cluster.sh`'s clocks hiding a missing kubectl.

# Audit: release-live.ts, a third time (2026-11-30, 23:30 UTC)

## What failed
The run stopped by hand after 75 minutes: root's deploy of its monitoring had waited since minute eight on promtail, which never
became ready.

## The cause
Turning SELinux on for root's k3s (c2d083e1a) confined every pod, promtail included. A confined pod may not read other pods' log
files, watch their folders or write to the host's `/run/promtail`, so promtail found no logs to tail, and the rollout watch, rightly
without a deadline, waited for a pod that could never be ready. Nothing smaller than the rehearsal ran promtail on an SELinux k3s.

## The fix
promtail alone runs as SELinux's `spc_t`, as node log collectors on SELinux are run, since its job is reading every pod's logs;
every other pod stays confined. The k3s step test installs promtail with root's own values on root's k3s and races its first
denial against its positions file being written, so this is caught in two minutes; it failed with SELinux's log-reader domain
before passing with `spc_t`.

# Audit: release-live.ts, a fourth time (2026-12-01, 00:49 and 07:19 UTC)

## What failed
- 00:49: the rehearsal deployed its app on root's management cluster, which no instance has reached since a cluster became a
  machine's, and was refused "Cluster not found".
- After that fix, a run sat still at the instance's first project and was stopped by hand; it never printed its teardown, and both
  VMs outlived it.
- 07:19 (run 7, with `--keep`): the port scan from the instance found root answering on 9009, which nothing on root opens. Rescans
  on the kept VMs found a different stray port about one scan in ten (5145, 28028, 55525, 13013), never the same twice.

## The cause
- The deploy used a cluster id the rehearsal assumed, not the one cluster the instance lists.
- release-live, restore-live and routing-live each asked root and the instance through their own copy of a curl helper run with
  `execFileSync`. A call that never answered froze Node behind it, so the run could neither say what it waited on nor hear a stop.
- The scanner counted a port as answering when `asyncio.open_connection` returned. Under a thousand concurrent connects against
  root's firewall, which rejects with an ICMP error, asyncio now and then returns a socket whose connect actually failed: a capture
  on the instance's lan showed only its SYN to the stray port and no answer from root, and the returned socket had no peer and read
  "No route to host". Root was never open; the scanner misread a refusal.

## The fix
- The deploy takes the instance's only cluster (38580f4c9).
- The three rehearsals ask through Koala's one `fetchSide` over `labFetch`, asynchronously, so a stop always reaches the teardown;
  `labFetch` has its own component test (7caecfcbf). A stop sent to run 7 tore both VMs down.
- A port counts as answering only when its socket has a peer, which is what an established connection is. Thirty back-to-back
  scans on run 7's kept VMs, run before the change went in, met the race once (port 3003) and reported exactly root's five ports
  every time.
