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

# Audit: release-live.ts, a fifth time (2026-12-01, 08:53 UTC)

## What failed
Run 8, with `--keep`, got further than any run before it: root on AlmaLinux, the join, the port scan and the instance's project
passed. Its app then sat "deploying" for half an hour with nothing on the instance's cluster; once that was cleared by hand on the
kept VMs to see past it, root's update onto the candidate rolled back, its lint out of memory.

## The cause
Three faults in the code, none in the test:
- When an install of Koala ends ready, the install workflow writes that straight to root's store, and nothing told the person's
  machines. The machine had asked root for its Koala while it was still installing, heard "none", and waited for good, so it never
  served its device queue and the deploy's first step, starting the machine's cluster, waited on a queue nobody read.
- The machine's agent ran Node with Node's own certificate bundle, so it refused its Koala's lab certificate, which the machine
  itself trusts; restarting the agent on the kept VM showed root now naming the Koala and the agent refused at TLS.
- `update.sh` ran its build, typecheck and lint with Node's default heap, which a 12 GB host caps near 2 GB; the backend's lint
  needs about 3.5 GB. Run as a function under `if`, a failed build or typecheck was also ignored whenever lint passed.

## The fix
- Root tells the owner's machines where their Koala is when an install ends ready, once per install (ad0159e35), proven by a unit
  test and by a wiring scenario that watched the machine wait without it.
- The agent's service runs Node with `--use-system-ca` (e79e85981). With both on the kept VMs, the stuck deploy went on at once,
  the app answered through root's Caddy, and the sandboxed run finished.
- Root's checks are a step of their own with `set -e` and a 4 GB heap, as ship runs them; on the kept root VM the backend lint
  aborted out of memory with Node's default and passed with 4 GB.

# Audit: release-live.ts, a sixth time (2026-12-01)

## What failed
Run 9 passed every step run 8 had stuck on, the deploy included, and root's update onto the candidate; then root's record of the
candidate release had its chart's sha256 and no image digest.

## The cause
Root's units mark root's checkout safe for git through `GIT_CONFIG_*`, since the service runs as `koala` and the checkout is
root's. Every child process is started with an allow-list environment that left those variables out, so each git call root's backend
made in its checkout was refused as dubious ownership, and the release catalogue, which reads a failed git as "not this commit",
recorded each release with no digest and no signed tag. No smaller test ran git as one user in a checkout another user owns.

## The fix
A child keeps the git settings the host gives its parent (the fix after 81f9e6094). Restarting the kept root's backend with the
change recorded the candidate with its digest and its signed tag.

# Audit: release-live.ts, a seventh time (2026-12-01)

## What failed
Run 10 passed root's update onto the candidate with its release recorded whole; then the instance's self-upgrade completed, and
root heard the new release's setup end failed: "the run was stopped" for most pieces and "Terraform was stopped: WORKER_SHUTDOWN"
for others. The instance stayed failed.

## The cause
The upgrade rolls the instance's workers while the new revision's setup already runs on the old ones. Temporal cancels an activity
whose worker shuts down with the reason `WORKER_SHUTDOWN`, and the engine's tool and node activities read every cancellation as the
run being stopped: the provision tool cancelled every piece it had started, and the setup ended failed with nothing to run it again.

## The fix
A cancellation for `WORKER_SHUTDOWN` hands the attempt back to Temporal as a retryable failure, cancelling nothing; the retried tool
call re-attaches to its still running pieces, which start with `USE_EXISTING`, and only a real cancel stops the run. Unit tests
watched both activities read a shutdown as a stop before the change.

# Audit: release-live.ts, an eighth time (2026-12-01)

## What failed
Run 11 carried the hand-back of a worker going away; the instance's upgraded setup no longer ended "stopped", but root heard it
still setting itself up when the upgrade job ended, and it settled failed a minute later with "4 DEADLINE_EXCEEDED: context deadline
exceeded" for each piece.

## The cause
Two things, one in the code and one in the rehearsal:
- The upgrade restarts the instance's own Temporal. The provision tool waits for each piece workflow's ending through the Temporal
  client, and `endingOf` rethrew any error that was not the workflow failing, so a call dropped while Temporal restarted read as
  the piece failing.
- The self-upgrade job reports and ends before the new revision's setup it starts has settled; the rehearsal stopped listening at
  the job's end, so it read root mid-setup and had passed only when the setup won that race.

## The fix
- Waiting for a workflow's ending waits through temporary failures with the shared backoff, and gives up only on a refusal that will
  never pass, as `failureOf` judges it.
- The rehearsal's check-in waits for root to show the instance settled, and a good upgrade is root hearing it, then only the setup,
  then ready, whichever of the two settled first.

# Audit: release-live.ts, a ninth time (2026-12-01)

## What failed
Run 12 waited for the upgraded instance to settle, as the rehearsal now does; its setup ended failed, pieces saying "4
DEADLINE_EXCEEDED", "Terraform was stopped: WORKER_SHUTDOWN" and "activity Heartbeat timeout", while three pieces came up.

## The cause
The setup record and the workers' logs on the kept instance showed three faults, all of the same kind: something temporary read as
final.
- While the instance's Temporal restarted, the engine worker could not heartbeat; Temporal gave up on the provision node's attempt
  and ran it again, and the SDK cancelled the old attempt with `TIMED_OUT`, which the engine read as the run being stopped, so the
  old attempt cancelled the piece workflows the new one had taken up. Only `WORKER_SHUTDOWN` had been handed back.
- The provision handler made any error from a piece's Temporal calls that piece's failure, a dropped call included.
- The cluster worker stopped for good at start on Temporal's "Timeout expired", which Temporal's client words only in text, and the
  Terraform runs on it died with it.

## The fix
- Only a cancel the run asked for stops an engine call; an attempt that is over for any other reason cancels nothing.
- A temporary failure from a piece's Temporal calls fails the attempt, which is retried, and never the piece.
- `failureOf` reads a Temporal transport failure as temporary.

# Audit: release-live.ts, a tenth time (2026-12-01)

## What failed
Run 13's upgraded setup ended failed with every unfinished piece saying "Terraform was stopped: WORKER_SHUTDOWN".

## The cause
Every activity's error passes through one interceptor that judges it temporary or final, and an error it does not know is final.
Terraform stopped by its worker shutting down threw such an error, so the piece's activity was never run again and the piece workflow
ended with it. The engine's own calls had been handed back since run 11; the cluster's activities had not.

## The fix
The interceptor reports any activity whose attempt ended without a cancel being asked for as retryable, whatever it threw. A test on
the real Temporal test server shuts a worker down under an activity that throws a final-looking error and watched it fail the
workflow, then pass once a second worker takes the retry. The kept instance showed no Terraform state lock left held.

# Audit: release-live.ts, an eleventh time (2026-12-01)

## What failed
Run 14 passed the instance's upgrade for the first time, its setup handed across the replaced workers and settled ready; it then
failed at the check that automatic updates off keep the instance where it is, though the instance had stayed: root said "Ready"
where the check-in says "Running <release>".

## The cause
A setup that settled said a bare "Ready", and a check-in says what the instance runs. The rehearsal's own helm upgrade started a new
revision whose setup settled after the check-in, so which report reached root last decided what the person read.

## The fix
A settled setup says what the instance runs, as the check-in does.

# Audit: release-live.ts, a twelfth time (2026-12-01)

## What failed
Run 15 passed everything up to the last step, the instance's upgrade, automatic updates held, the broken release rolled back and
root's own rollback included; it then failed reading the instance's helm history: "Unexpected token 'W', "WARNING: K"... is not
valid JSON".

## The cause
The rehearsal's, not the code's: the join leaves k3s's kubeconfig readable by the person's group so their agent can use it, helm
warns of that on stderr, and the rehearsal's shell helper hands back stderr with stdout, so the warning came first in what it parsed.

## The fix
The rehearsal's helm keeps stderr aside and shows it only when helm fails; on run 15's kept instance the history then parsed and a
failing helm call still said why.

# Audit: release-live.ts, a thirteenth time (2026-12-01)

## What failed
Run 16 reached the rehearsal's last step: root rolled back, helm rolled the instance back, and the check-in after it found the
instance failed: "stopped setting itself up at The egress proxy: the setup could not start: Failed to start Workflow".

## The cause
A rollback restarts the instance's Temporal as an upgrade does. The rolled-back revision's setup asked Temporal to start its run
while Temporal came back, and the setup ended failed on the first refusal, temporary or not.

## The fix
The setup waits for Temporal to start its run with the shared backoff, and fails only on a refusal that will never pass.

# Audit: release-live.ts, a fourteenth time (2026-12-01)

## What failed
Run 17 reached the last step again; after helm rolled the instance back to revision 1, root showed it installing for good.

## The cause
A helm rollback re-applies an earlier revision's manifest as it was rendered, so the rolled-back pods and their setup carry revision
1, while the check-in named helm's newest counter, 6. Root followed only forward: it refused revision 1's setup as past and waited for
a revision 6 nothing would report. The self-upgrade's own rollback after a failed upgrade reaches the same state whenever the failed
revision's setup had reported.

## The fix
With the owner's yes ("yeah go ahead with 1 and 2"): the revision a machine names is the one whose manifest is live, following
"Rollback to N" back through helm's history; and root follows the setup of an earlier revision once the check-in says it runs,
refusing the abandoned revisions' late lines and taking up any later one. Tested in isolation before rerunning: the rule at unit, the
whole sequence in the service, the stored setup on real Mongo through the reporter (watched failing without the change), and the
history rule on run 17's kept instance, whose helm said 6 where its pods carried 1.

# Audit: release-live.ts, a fifteenth time (2026-12-01)

## What failed
Run 18 passed the instance's upgrade again; the setup of the revision the rehearsal re-applied then failed at Infisical:
"infisical-opera-controller-manager: CrashLoopBackOff", though the instance had stayed on its release.

## The cause
Infisical's secrets operator runs one replica with leader election, and stops whenever it cannot renew its lease within five
seconds. Under the load of the re-applied revision the instance's API server answered slower than that, so the operator restarted
four times, and the setup's rollout watch read a crash after everything it waits on was up as one that never recovers. The kept
instance showed the operator running afterwards and its log ending "leader election lost".

## The fix
The operator runs without leader election, which one replica never needed, keeping its metrics and health addresses; real helm
rendered the arguments exactly. No other workload on the instance uses leader election.

# Audit: release-live.ts, a sixteenth time (2026-12-01)

## What failed
Run 19 passed everything through the rollback step, the secrets operator holding; after helm rolled the instance back, root followed
revision 1 as it now should, showed "Going back to the release it ran before", and waited.

## The cause
Revision 1's setup was up from the original install, so the rolled-back Koala rightly ran nothing again, and it had told root once
at its restart, while root still followed revision 3 and refused it; nothing told root again. The kept instance's setup records
showed revision 1 up since the install and nothing newer for it.

## The fix
When a check-in shows root a rollback, root asks the Koala to set itself up again at that revision, through the ask the Set up again
button uses, which keeps the pieces that are up and reports. Proven at root (the ask recorded and told, on the memory store and on real
Mongo) and on the instance (an ask after a rollback starts a setup of the revision it went back to, though a later one ran last).

# Audit: release-live.ts, a seventeenth time (2026-12-01)

## What failed
Run 20 reached the last step with root following the rollback and asking the Koala to set itself up again; root kept waiting on
"Going back to the release it ran before".

## The cause
The ask was answered, by the wrong copy of the Koala. A rolled-back backend keeps draining for as long as its work lasts (its grace
is seven days, so an upgrade drops no request) and stays connected to root; root's ask reached both copies, the old revision-3
backend answered first with a setup of revision 3, and the new revision-1 backend then read the ask as answered. The kept instance's
setup records showed the asked run at revision 3, started after the revision-1 backend had come up.

## The fix
Root's ask names the revision it is for, and a Koala answers only an ask for the revision it runs; an older root's ask, naming none,
is answered as before.

# Release-live passes (2026-12-01)

Run 21, with `--keep`, passed every step in 52.1 minutes: root bootstrapped on AlmaLinux 10, the machine joined and Koala went on
it, the deploy and the sandbox, root's update onto the candidate, the instance's upgrade, updates held while off, the broken
release rolled back, root's rollback and the instance's helm rollback followed and set up again, and SELinux denied root nothing.
Stopping the kept run afterwards was recorded as "stopped by SIGINT" at the last entry; that entry is a passed run being torn down,
not a failure. A stop after a pass now exits 0, so a kept run that passed is torn down without being recorded as failed.

# Audit: release-live.ts again (2026-12-03, 11:49 and 12:56 UTC)

## What failed
- 11:49 UTC, in `npm run release` on main: the rehearsal stopped two seconds in, with `ENOENT … ca.crt`.
- 12:56 UTC, from the release-suites worktree with that fixed: root was bootstrapped, updated, signed up and joined by the machine, and Koala was installed. Then the port check said "root answers on 3001", when SSH, DNS, HTTP and HTTPS should have answered too.

## Why
- The first failure was the suite's own fault, from 36e0bc181 (`--keep` and `--from-candidate`). The fresh setup moved under `if (!resumed)`, but the first sandboxed run stayed above it. So a fresh rehearsal asked an instance that did not exist yet. The 12-01 pass came from a run on the code before that commit, so the new ordering had never run in full.
- The second failure was also the suite's own fault: its port scan ran on a deadline. It opened all 65,535 ports, a thousand at a time, and counted any connection not made within one second as closed. With that many connections at once, SSH, HTTP and HTTPS missed the second, so the check recorded them as closed while they were open. A wait that ends on a clock instead of the thing it waits for, which the rules forbid.

## Fix
- The first sandboxed run comes after the instance's project and app exist, inside the fresh setup.
- The port check probes only the ports root could answer on: the sockets root listens on (`ss`), plus the cluster's NodePorts and host ports, which kube-proxy serves without a socket. Each is probed from the instance with no deadline. Root's firewall rejects at once, so a closed port says so at once, and an open one answers.
- helm's `--wait --timeout 720h` on the instance's upgrade and rollback became `kubectl rollout status` for each deployment, which ends when the rollout does.

## What is left
`tests/lib/node-ports.ts` still probes with `PROBE_WAIT_SECONDS = 4` for restore-live's node port checks. That is the same kind of deadline, and goes with restore-live's rebuild.
