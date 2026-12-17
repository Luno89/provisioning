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

# Audit: release-live.ts again (2026-12-03, 17:04 to 21:47 UTC, and 2026-12-04, 08:27 and 10:25 UTC)

All of these runs came from the release-suites and rehearsal-run worktrees while the rehearsal took on the checks of the suites it replaces.

## What failed, and why
- 12-03 17:04: the instance's install was marked failed at the egress proxy. Terraform's state load ended in "TLS handshake timeout" against the cluster's API while the instance rolled back. The product's fault: kubectl's failures counted a cluster that did not answer as temporary, but Terraform's did not. Fixed in 1dd360e91, which keeps one rule for both. ddd5ace31 narrowed it, so a provider that crashes with an EOF stays a final failure.
- 18:21, exit 130: the run sat about 20 minutes on the rejoin step and was stopped by hand. The product's fault: running the join command again kept the old agent running whenever its bundle was unchanged, so a replaced machine went on with the old key and settings. Fixed in 0e05d1a83 and b0f6ea8cd, with c41eb725f moving where the agent records its settings. The suite's fault too: that step waited for a reconnection with no ending. It now fails at once, naming both times (84a4766e5).
- 18:54: "the join wrote the machine's settings at 1796324068 but left its agent running from NaN". The suite's: it read systemd's Unix timestamp, which AlmaLinux's systemd refuses. It now reads UTC timestamps as the join does (2ba90386f).
- 19:14: six platform pieces failed together with Terraform's "Could not retrieve providers for locking", while Koala was put on the machine. The product's: cdktf's provider lock ignored the CLI config and asked registry.terraform.io. With no mirror, Terraform quietly fetched from the registry. Fixed in 559cea4df: Terraform installs and locks providers only from the pinned mirror, and a missing mirror is a final refusal. The suite now prints the tail of each platform log its failure names before the VMs go.
- 19:44: root's bootstrap stopped: "the system cluster's monitoring and telemetry could not be applied". The rehearsal booted root on the candidate's parent, 559cea4df. That commit required the mirror, but root did not build it until 607fe007d. The refusal was the new rule working. The candidate carried the fix.
- 20:31, exit 130: after root's update and the instance's self-upgrade, the instance showed the machine offline for seven minutes, and the run was stopped by hand. The machine's long-lived connection held the old backend pod Terminating while the new one listed the machine offline. socket.io never reconnects after a server's own close. Fixed in 0ecd51340, where a stopping backend refuses new connections for now and closes the ones it holds, and in d03d23dd2, where the agent connects again by itself after a close or a refusal for now.
- 21:29, exit 130: after the machine rebooted, the Koala answered 502 for ten minutes, and the run was stopped by hand. At boot the agent found no mesh address yet, because Tailscale had not rejoined, gave up, and never tried again. Earlier runs passed only because Tailscale was quicker. Fixed in fa76c9165: the agent waits for Tailscale to give the machine its address, and gives up only when Tailscale says it will not rejoin by itself.
- 21:31: the run did not start: "Package subpath './temporal-setup' is not defined by exports" in `@koala/engine-core`. It ran in the shared release-suites worktree while another agent had an uncommitted edit there. The rehearsal then ran from its own worktree, pinned to a commit.
- 21:41 and 21:47: root's bootstrap failed building Caddy, `xcaddy build … did not complete`. Go's checksum service dropped connections from inside the VM. The same service answered at once from this computer, so the session put it on QEMU's user-mode networking under the build's many parallel downloads. Fixed by root never building Caddy or its mail server. Each is built apart by the dependency image workflow from a signed tag (d6edc09e3) and run by its pinned digest (70a0c2c66).
- 12-04 08:27: root's bootstrap could not pull `nowrinkles/caddy:2.10.2`, "pull access denied". The rehearsal booted root on the candidate's parent, d6edc09e3, which no longer built Caddy and did not yet pin the published image. No root could run that commit. Fixed in 3dd62372e: for a release no root can run, the rehearsal stands in the last candidate it passed, recorded beside the gate records, or a commit named with RELEASE_LIVE_STAND_IN, and refuses when it has neither.
- After that, a run sat at the app deploy and was stopped by hand. It is not in the failure records. The machine agent's engine worker never started, "duplicate name 'ActivityHeartbeat' in Namespace coresdk", because the agent's bundle inlined Temporal's protos beside the copy the machine installs. So every deploy on a machine stayed unstarted. Fixed in 1ed5f4ae4, and the bundle's test refuses any Temporal package inlined in it.
- 12-04 10:25: "requests through root's Caddy were dropped while the instance upgraded from 1ed5f4ae448f to a73e84506d44". 492 of 538 answered. Nothing restarted. A second run, `--keep` with a watch on the machine every second, saw the same stalls while the instance set itself up again after the final rollback. The 4-core machine's load reached about 46, and the app stopped answering within 3 seconds. On every new chart revision the instance's setup reapplies every platform stack, about ten Terraform runs at once. The chart sets `resources: {}`, so setup competes with the person's apps on equal terms. In the failed run, the second window of drops began while the instance said "setting itself up: Monitoring", and Traefik is in that stack. That supports this cause, but the drops in the 10:25 run itself were not traced to it.

The rehearsal then passed end to end on a73e84506, in 55 minutes, and that commit is recorded as its known-good root. It passed again on ef6d60057, which joins every lab VM to one switch. The ledger's last pass is 2026-12-04 13:10 UTC.

## What is left
- The owner decided the fix for setup starving the person's apps, 2026-12-04: "Yeah we can cap the cpu but only do it if there's something running already, maybe an avg avalible cpu over an hour to tell how much we can use to update?" The cap on setup's CPU, sized from the machine's average free CPU over the last hour, is not built.
- The rehearsal counts requests during the upgrade and the failed release, but not during the final rollback, where the stalls were seen. The passes since may have been luck there.
- `tests/lib/node-ports.ts` still probes with a four-second deadline, as the 12-03 audit said.

# Audit: release-live.ts again (2026-12-06, 10:49 and 14:20 UTC)

## What failed
- 10:49: the instance's self-upgrade to the candidate rolled back. Its setup had failed with "kubectl exited 128" while the machine's cluster stopped answering. The run kept only root's side, so the cause could not be read then; 007af2fc5 made the suite keep the machine's side as well.
- 14:20, run with `--keep` on 007af2fc5: the self-upgrade rolled back again, and the run then waited about four and a half hours on root showing the instance settled, and was stopped by its pids. Its VMs were kept for `--from-candidate`.

## Why
The product's faults, read from the kept machine:
- The machine ran out of memory. At 14:13:47 the kernel killed a Koala `node` process (600 MB), `esbuild` and `kubectl`. The node went NotReady for four minutes, and every pod showed unavailable. None of Koala's pods said how much memory they need, so Kubernetes started the new processes beside the old, with the setup Jobs, on a 4-core, 12 GB machine with no swap, until the kernel settled it. The load reached 41.
- The upgrade had in fact finished: the last old pod was gone about 14:13. The chart step's one look after applying caught the node NotReady and judged it final, so a release that worked was rolled back.
- Two self-upgrades ran at once. The schedule's Forbid kept only its own runs apart, so the hourly check-in at 14:17 upgraded again while the rehearsal's check-in was rolling back.
The suite's faults:
- Its wait for root showing the instance settled ended only when a VM was gone. After the check-in failed, root showed the hourly check-in's "installing" and nothing could change it, so the wait never ended.
- A stop sent to a `--keep` run tore its VMs down and removed its work folder.

## Fix
- 5ee1ffa64: a chart's step follows a rollout that is only waiting, before and after applying, and fails only on one that can never finish.
- 97dda62bd, 571a2f4c8: every container of Koala's chart and of every built-in app says the memory it needs; the chart refuses to render one that says none, and an app spec without a memory request is refused.
- d87b2791d: the join holds back 15% of the machine's memory, at least 2 GB, for the person (owner, 2026-12-06).
- 22b8e679f: one self-upgrade at a time, however each was started.
- 68aefff1b: an upgrade starts the new Koala beside the old only when the machine has the memory for both, and otherwise tells root first, then stops the old before starting the new (owner, 2026-12-06: "b, and tell the user first about not having enough memory to do a a/b deployment").
- The suite: the settle wait ends at once, saying why, when the check-in failed and root still shows the instance installing; a stop under `--keep` keeps both VMs and the work folder.

## What is left
- The room check before an app deploy, and the platform services' and monitoring's memory requests, which are other people's charts, come after root is hosted (owner, 2026-12-06: the cut scope). Their pods are still placed with no request, so the room check counts what they use, not what they may grow to.
- The settle wait still has no end when the check-in succeeded but the new revision's setup never reports. That case was not seen; if it is, the run prints root's last word every few seconds, and a monitor on the run reads it.
- A machine that joined before d87b2791d holds back nothing until it joins again.

# Audit: release-live.ts again (2026-12-07, 01:5x and 02:30 UTC)

## What failed
- The resume of the kept rehearsal (`--keep --from-candidate`), about 12 hours after its VMs were saved: its first call to root failed with CERT_HAS_EXPIRED.
- The full rehearsal on bd7c5c62c that followed: the instance upgraded itself to the candidate with no rollback, then 67 of 400 requests through root's Caddy to the instance's app answered 502, in one run of 75 s (02:29:08 to 02:30:22) while the instance set itself up again.

## Why
- The resume: the suite's. Restoring the saved VMs brings back root's lab certificates, which last about 12 hours, so a resume half a day later cannot reach root.
- The dropped requests: the product's, and the cause the 2026-12-04 audit suspected. The machine's load reached 46 on 4 cores while the new revision's setup applied its stacks. Traefik, which every app's address goes through, declared no CPU or memory, so it was best effort: under contention its cgroup got almost none of the CPU beside the setup worker's Terraform processes. Its liveness probe timed out at 02:29:43, the kubelet killed it at 02:29:51, and the app answered 502 until it was back. The app itself, which declared memory but no CPU, failed its probes beside it. Nothing was killed for memory. The setup's CPU cap (2026-12-04) does not apply here, since it uses the whole machine until a full hour has been measured.

## Fix
- Traefik asks for 100m of CPU and 64 MiB, tested at unit, so its cgroup's share of a busy machine is weighed beside the setup worker's rather than left to best effort.
- Every built-in app, its databases and the VPN sidecar ask for 100m of CPU beside their memory, tested for every app.

- The suite's: with `--keep` it skips its teardown, and so never closed the k3s mirror it serves the VMs; the failed run printed its kept VMs at 02:30 and its process never ended. It closes the mirror on that path too, and the check that every suite closes its mirror now looks at the `--keep` ending as well.

## What is left
- The resume should say at once that its kept state's certificates have expired; on the go-live watchlist.
- The other platform services and monitoring still declare nothing, after hosting with their memory (owner, 2026-12-06).

# Audit: release-live.ts again (2026-12-07, 04:08 and 05:14 UTC)

## What failed
- 04:08, the rehearsal from ef6d60057947 on 22b117cbfd95: 140 of 524 requests to the app answered 502 or 404 over two minutes while the instance set itself up again after its upgrade.
- 05:14, the rehearsal standing in 98f02e46d (the first commit with Traefik's and the apps' CPU) on 22b117cbfd95: 2078 of 3206 requests to the instance and its app failed over 23 minutes.

## Why
- 04:08: the rehearsal's own design. The Traefik running during the upgrade is the previous release's, set up by its setup, and ef6d60057947 declared no CPU for it, so the setup's load (69 on 4 cores) starved it again; the candidate's values reach Traefik only when its own setup reapplies that stack. No upgrade from ef6d60057947 could pass, and no real root ever ran it, so the rehearsal stood in 98f02e46d.
- 05:14: the product working as decided, on a machine too small for the path the rehearsal checks. The machine VM had 12 GB; with the 15% the join holds back, 9.9 GB is left for pods, and the Koala and its services ask for 8.8 GB of it. Side by side needs 3 GB more, so the upgrade told root first and stopped the old Koala before starting the new (owner, 2026-12-06, "b"). The Koala and the app behind its edge were then down until the new Koala answered, 23 minutes later, its setup running at a load up to 137. And root was told the machine had "-945885184 B of memory unclaimed".

## Fix
- The words say "no memory unclaimed" when what runs already claims more than the machine gives pods, never a negative size, tested at unit.
- Every lab machine that holds a Koala gets 16 GB (`KOALA_MACHINE_MB`), so the rehearsal checks the side-by-side upgrade it is meant to check, and the VM suites' memory budgets carry it.

## What is left
- On a 12 GB machine every upgrade is a stop-first upgrade, and it lasted 23 minutes, not the "few minutes" the person is told. On the go-live watchlist, first: start the new Koala before its setup reapplies every service, or cap the setup's CPU from the start.
- `tests/lib/memory-budget.ts` sizes VMs from the monitoring charts alone; it counts neither the Koala nor its other services.

# Audit: release-live.ts again (2026-12-07, 05:31 and 07:13 UTC)

## What failed
Both are recorded as stopped (130, 143), not as failed assertions: each run had failed and then never ended (the hang after `--keep` on the watchlist), and was stopped by its pids.
- 05:31: the 05:14 run on 12 GB machines, audited above.
- 07:13: the rehearsal standing in 98f02e46d on a 16 GB machine. The upgrade again stopped the old Koala first, telling root "This machine has 1.6 GB of memory unclaimed, and running 98f02e46db71 and 01b486919070 side by side needs 3.0 GB", and the check of what root heard, which expects the side-by-side path, failed.

## Why
The rehearsal's machine, not the code under it: a 16 GB machine gives its pods 13.3 GB, the Koala and its services claim 10.6 GB of it (the more of what each pod asks for and what it uses), and side by side needs 3 GB more. A Koala with its services needs about 20 GB to upgrade with no outage.

## Fix
Lab machines that hold a Koala get 20 GB (25757e941), and the VM suites' budgets carry it.

## What is left
That a Koala needs about 20 GB to upgrade without an outage, and that the stop-first upgrade took 23 minutes, is first on the go-live watchlist. The hang after a failed `--keep` run is on it too.

# Audit: release-live.ts again (2026-12-07, the 20 GB run, upgrade at 08:41)

## What failed
The rehearsal standing in 98f02e46d on a 20 GB machine: the upgrade ran side by side as it should, and 436 of 452 requests through root's Caddy answered. The 16 that did not all got 502 between 08:41:50 and 08:41:58, on both the instance's and its app's address.

## Why
Not the switch from old to new: the old backend was still the one serving, and the new pod was still pulling its image until 08:42:29. In the same seconds k3s logged slow SQL and API server handler timeouts (08:41:41 to 08:42:01) and the Prometheus and Temporal probes failed, so the machine most likely stalled on its disk while the image was written.

## Fix
Owner's call (register `upgrade-gap-until-hosted`): the release goes out with the rehearsal passing an upgrade whose dropped requests all fall within 10 seconds; the rollback still drops none. The rule is held in `tests/lib/dropped-requests.ts`, unit-tested.

## What is left
Pulling the new image before the upgrade starts and finding the disk stall, then the allowance back to zero: first on the go-live watchlist.

# Audit: release-live.ts again (2026-12-10 15:13 and 2026-12-13 03:28 UTC)

## What failed
- 2026-12-10: "the instance is not offered broken-mxhnzpbd: undefined", with automatic updates off and root serving a broken release.
- 2026-12-13: at its very start, `ENOENT … release-live-PUXDRC/ca.crt`, before any VM was made.

## Why
- 2026-12-10: the rehearsal's own step (27a745128) copied the candidate's chart in as root under the broken tag's name, a file root's backend, running as koala, could not overwrite when it recorded the release, so root never offered it.
- 2026-12-13: 85a04da72 (2026-12-08) made the rehearsal wait on root's readiness through `readyAt(httpsSide(...))`, built when the run starts; `httpsSide` builds a lab fetch, which reads the lab's CA, and the CA is written only once root's VM exists. The run on 2026-12-10 predates the merge that brought it in (d38313a1e, 2026-12-11).
- The 2026-12-13 run also read as passed to the release check: since 9f835fbee every live suite exited 0 whatever its outcome (the live-hold release left nothing holding Node's event loop open). The ledger recorded the failure.

## Fix
- 2026-12-10: 847f2feea took the copying step out, and a28f69056 keeps root's backend journal when the rehearsal fails.
- 2026-12-13: root's readiness side is built when root is first asked, after the CA is written. The exit code: 565d90994, tested by pausing flock's child so the race cannot hide the fault.

## What is left
Nothing from these two; the rehearsal runs again in the release check on the commit carrying both fixes.

# Audit: release-live.ts again (2026-12-13 04:36 and 04:51 UTC)

## What failed
- 04:36: stopped by its runner (SIGTERM) a minute in: I had started it beside restore-live, and the two need 56 GB where 36 GB was free; the release packs them into separate rounds for that reason. Not a fault of the code.
- 04:51: the owner's machine VM, its first look at root, `curl -fsS http://app.koala.internal:3001/api/ready`, answered 401.

## Why
85a04da72 (2026-12-08) turned the lab machine step's first look at root (`labMachineVm`) from `/api/identity/keys` into `/api/ready`. That step runs against whatever release root runs, and in the rehearsal root runs the release before the candidate (here the stand-in 056505c6a, older than root's ready route), which answers an unknown route with 401. The rehearsal's own waits on that root already ask `/api/identity/keys` for this reason; the shared step did not. It is the third fault from 85a04da72 the VM suites met (root's backend account, the CA read when the rehearsal starts, this).

## Fix
The step asks `ROOT_REACHED_AT`, `/api/identity/keys`, and a unit test (`tests/lib/lab-root.test.ts`) holds it to a route open to anyone on today's root and on the last release's, read from its tag, so a later change cannot make the step ask what an older root does not answer. Root's readiness is still waited on where it matters (`standUpRoot`, and the rehearsal's own waits on the candidate).

# 2026-12-13 12:57 (f37889508): the Temporal probe ran against an image that predates it

## What failed
"the instance's own pods reach its Temporal only over TLS…": the probe the suite writes into the instance's backend pod imports `temporalToken` from `/app/packages/engine-core/src/temporal-auth.ts`, which came in with 3e97243cc (2026-12-11). At that step the instance still runs the stand-in for the last release, 056505c6a16c, whose tree has no such file, so node answered ERR_MODULE_NOT_FOUND and the step failed before probing anything.

## Cause
The step checked a property of the candidate (Temporal answers only TLS with a token the instance's key signed) on the release before it, with a probe built from today's tree. Every earlier run of the suite stopped before this step (ca.crt on 12-13 03:28, the stand-in root's 401 at 04:51), so this was its first reach.

## Fix
The step runs once the instance has upgraded itself to the candidate, the release the property is asked of, where the probe's import is the candidate's own code. It runs in a resumed `--from-candidate` run too, which never ran it before.

# 2026-12-13 15:16 (6f176334b): a public app turned private when its Koala updated

## What failed
The keepAsking on anonymous requests to the app through the upgrade: "books", deployed and exposed on the release before (056505c6a16c), answered anonymous requests through root's Caddy until the instance moved to 6f176334b; from the moment the new backend took the edge, every anonymous request got 401 "Sign in through Koala or pass an OAuth Bearer token."

## Cause
847f2feea (2026-12-10) made apps private by default: the edge lets a request through unsigned only when the app's record says `publicAccess: 'public'`, and reads a record with no access as private. Every app deployed before 847f2feea carries no access, so a person's public app silently began refusing its visitors when their Koala updated. A fault in the code the suite exists to catch, not in the suite.

## Fix
Apps deployed before private-by-default keep the access they had (decided 2026-12-13 by Claude, for the owner's review; on the go-live watchlist). A startup migration run once by name, `apps-before-private-stay-public`, makes every app stored with no access public, and the deploy path now writes `private` on every new app, so no record made today is left without one for the migration to read as old. `scripts/seed-all.app-access.integration.test.ts` holds it on the test run's Mongo: an app saved with no access answers an anonymous request after the migration, an app deployed through today's path stays private. The suite's keepAsking is unchanged and is the live proof.

# 2026-12-13 18:10 (f65450264): stopped, waiting for an app that keeps its access to refuse anyone

## What happened
With the app-access migration in (1e24ebfd8), the upgrade dropped no request and every step through the machine agent's update passed. Then `appAnswers('edge')` waited for the app made on the release before to refuse an anonymous request with 401, which it never will now: an app made before private-by-default keeps answering anyone after an upgrade. The wait could never end, so the run was stopped by hand.

## Cause
The suite's own model: written beside 847f2feea, it took for granted that an app from before became private on upgrade, the very behaviour 1e24ebfd8 decided against. It would have failed later too: the rollback steps keep asking the app anonymously, which a private app answers 401.

## Fix
After the upgrade a step checks the app made on the release before still answers anyone (the migration, live), then its owner makes it private through `PUT /api/deployments/:id/public-access` and the edge sign-in is proven as before. Once the suite has the app's edge cookie, the requests it keeps asking through the rollbacks carry it.

## 2026-12-14 03:06 (63113c52a): hung 49 min waiting for its check-in job, which the CronJob had deleted

The suite starts each check-in as `kubectl create job --from=cronjob/instance-self-upgrade <name>`, which makes the job the CronJob's own. The CronJob's hourly run fired at :17, a minute before the suite's job finished, and with `successfulJobsHistoryLimit: 1` the CronJob deleted the suite's finished job ("Saw a job that the controller did not create or forgot: upgrade-to-candidate" → "Deleted job upgrade-to-candidate"). The suite then read the job by name forever: NotFound was read as still waiting.

The product is not affected: InstanceUpdates shows a check-in only while its job is active and learns how it ended from the instance's reports to root, never from the finished job.

Fix (second, 2026-12-14 05:45, after 1bba2ccf1): the first fix made the suite's job ownerless, and the check-in refused to run, since it tells whether another check-in started first by its job being the CronJob's (`self-upgrade.ts`: "is not a job of the self-upgrade's CronJob"), so join-again failed in 7 s. The job stays the CronJob's own. The CronJob removes only jobs that ended, so a job that is gone has ended, and the suite reads how from the job's own events, which the cluster keeps after the job: `Completed`, or `BackoffLimitExceeded`/`DeadlineExceeded`. With neither, the wait ends saying so. The suite's evidence now keeps the check-in jobs' logs too, which it missed here.

## 2026-12-14 12:47 (2c6ac4165): hung 46 min at nested addresses on a private app

The rehearsal now updates from the last candidate it passed, d7c941b9f, which already makes every app private by default. The suite still treated its app as one made before that, which answers anyone. The nested-address step asked the app's nested address without signing in and waited on its 401 forever. The app-made-private step would have failed next, on its claim that the app was still public after the upgrade.

Nothing here is flaky: the suite's world no longer matched the release it updates from, and its wait had no end for a refusal that could never change.

Fix:
- The owner opens the app to anyone on the release before, through the same public-access setting a person uses, once it answers them signed in.
- The app-made-private step now claims what holds for any release it updates from: an app its owner opened to anyone still answers anyone after the upgrade, and once made private, the edge asks for sign-in. Apps made before private-by-default kept public can no longer be rehearsed, since no release the rehearsal can start from predates it; that is recorded for the owner.
- The nested-address wait ends the moment the app asks for sign-in there, saying so.

## 2026-12-14 12:47 (2c6ac4165) and 2026-12-17 06:28 (5ee9104f1): root-ports still expected closed port 80, and instance-upgrades failed at Your GPUs

### What failed
- `root-ports` failed on both 2026-12-14 12:47 UTC and 2026-12-17 06:28 UTC: root answered the instance on `22, 53, 443, 3001`, while the step still expected `[22, 53, 80, 443, 3001]`.
- `instance-upgrades` failed on 2026-12-17 06:28 UTC (`release-live-2026-12-17T05-50-07-097Z`, upgrading from `db275f0149c1` revision 1 to `5ee9104f10cb` revision 2): after the 10 prior platform pieces finished, root heard `failed "Koala on release-instance stopped setting itself up at Your GPUs: the setup of machine-924efffd-0be0-414a-9e3d-ee8d3372f724 cannot be up while gpus are not"`.

### Cause
- `root-ports`: the suite's expectation lagged behind commit `42b5ef2d2` (2026-12-11, decision `root-exposure`), which intentionally closed HTTP port 80 in `scripts/root-node/firewall.sh` and set `auto_https disable_redirects` in `Caddyfile` so only 443 (and 25 for mail) answer from the internet.
- `instance-upgrades`: a rolling-upgrade race in the product. During the side-by-side upgrade (`maxSurge: 1, maxUnavailable: 0`), Kubernetes started the revision-2 `backend`, `worker-engine`, and `worker-cluster` pods while all revision-1 (`db275f0149c1`) pods remained alive for ~11 seconds waiting on readiness probes. The revision-2 `backend` immediately opened a revision-2 setup record in Mongo (carrying the new `gpus` piece) with `workflowId: undefined` before awaiting `cpu.cap()` and Temporal. Mongo's change stream delivered that record to the still-running revision-1 `backend` (`Provisioning.heard` had no revision check and `shutdown()` never closed `Provisioning`), which raced to start `AgentRunWorkflow` with `PROVISION` v4 (without `gpus`); revision-2's `runs.start` then swallowed `WorkflowExecutionAlreadyStartedError`. When the 10 old pieces finished, `provision.mark(up)` threw `cannot be up while gpus are not`. In the same overlap window, still-running revision-1 `worker-engine` and `worker-cluster` pods polling `engine-queue` and `cluster-ops-queue` would likewise fail new operations (`provision.gpus`) or pieces (`gpus`) non-retryably on any upgrade that adds a piece.

### Fix
- `tests/release-live.ts`: `root-ports` explicitly includes port `80` among probed ports and asserts answering ports are `[22, 53, 443, ROOT_PORT]`, proving HTTP port `80` stays closed per `root-exposure`.
- Product (`Provisioning`, `koala-rollout`, `rollout`, `until`, `index.ts`):
  - `Provisioning` now waits (event-driven via Kubernetes informers on `backend`, `worker-engine`, and `worker-cluster`, aborted cleanly on shutdown) until this revision's Deployments have replaced every old pod before opening or starting a setup run — protecting upgrades from both immutable older releases (`db275f0149c1`) and any future release adding setup pieces or operations.
  - `Provisioning` only starts, reports to root, or lifts CPU cap for records matching its own chart revision (`record.revision === this.deps.koala.revision`), while still following an earlier running workflow to completion.
  - Backend `shutdown()` closes `provisioning` immediately on SIGTERM before HTTP draining completes.
  - Proven at unit (`until.test.ts`, `rolled-out.test.ts`, `rollout.test.ts`, `koala-rollout.test.ts`, `setup-cpu-for.test.ts`, `Provisioning.test.ts`), chart (`instance-chart.integration.test.ts`), and integration on real Mongo and Temporal (`provisioning.integration.test.ts`).

## 2026-12-17 16:34 (8679c1dc1): pull-fails had its rolled-back upgrade failure overwritten by a duplicate settled setup report

### What failed
- `root-ports` and `instance-upgrades` both passed on `8679c1dc1` (292/292 requests served through the upgrade, zero drops).
- `pull-fails` (`release-live-2026-12-17T15-53-55-654Z`) failed at `pickedFailsAndRollsBack`: after `nothing-mxrqopsu` failed to pull (`ErrImagePull`) and rolled back to `8679c1dc1b7f`, root heard `failed "The upgrade to nothing-mxrqopsu failed, so it was rolled back to 8679c1dc1b7f: ..."` followed immediately by `ready "Running 8679c1dc1b7f"`.

### Cause
- A product race on root (`InstanceService.reportSetup`): the instance had 712.6 MB unclaimed memory, so `self-upgrade.ts` scaled `8679c1dc1b7f` (revision 3) down before upgrading (`upgrade.sideBySide=false`) and `helm rollback` scaled the same revision-3 `backend` pod (`KOALA_RELEASE_REVISION=3`) back up.
- On startup, `Provisioning.start()` waited for `koalaRolloutWaitFor` (the same rollout `self-upgrade.ts`'s `followRelease` waited for) and then called `tellRoot(current)` on revision 3's already-completed setup run (`state: 'up'`), since `toldRoot` is in-memory only.
- That redelivered `{ revision: 3, run, progress: set-up done }` landed on root right after `self-upgrade.ts` reported `status: 'failed'`. Root's `InstanceService.reportSetup` unconditionally overwrote `instance.status` and `instance.detail` with `setupSaid(setup, ...)` (`ready "Running 8679c1dc1b7f"`), clobbering the failed-upgrade status even though root had already recorded that exact `(revision, run)` as `'up'`. Any backend restart after a rolled-back upgrade or during an in-flight upgrade hit the same clobber.

### Fix
- Added pure `alreadySettled(before, heard)` in `apps/backend/src/instances/lib/instance-setup.ts` and guarded `InstanceService.reportSetup` in `apps/backend/src/instances/services/InstanceService.ts`: when root already holds the same `(revision, run, state)` for a settled (`'up'` or `'failed'`) setup run, redelivery succeeds idempotently (`200 OK`) without overwriting `instance.status` or `instance.detail` or firing `serviceChanged`/`routesChanged`.
- At-least-once delivery from `Provisioning.start()` is preserved (if root never heard `'up'` before a restart, `before.state` is `'running'` or `undefined` so the report still settles root to `'ready'`).
- Proven at unit in `instance-setup.test.ts` and `InstanceService.test.ts` (reproduced failing red first).

## 2026-12-17 18:07 (f2d080364): pull-fails still clobbered failed status via replayed piece lines before set-up: done

See `tests/audits/release-live.ts_pull-fails.md`: `progressSince(undefined, upRecord)` on a restarted backend replays all 11 piece `done` events (`state: 'running'`) before `set-up: done` (`state: 'up'`). `f2d080364`'s `alreadySettled` checked `before.state === heard.state`, so the first piece `done` event rewound `instance.setup.state` from `'up'` to `'running'` and let `set-up: done` overwrite `status: 'failed'` with `ready`. Fixed `alreadySettled` to treat any replay of an already-`'up'` `(revision, run)` (and any `'running'`/`'failed'` replay of an already-`'failed'` `(revision, run)`) as already settled, reproduced red → green in `InstanceService.test.ts` and `instance-setup.test.ts`.
