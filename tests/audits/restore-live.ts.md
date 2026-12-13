# Audit: restore-live.ts (2026-12-03, 11:49, 13:13, 14:01, 15:00 and 15:28 UTC)

## What failed
- 11:49, in `npm run release` on main: bootstrap.sh refused, "Root runs on AlmaLinux 10 only, and this is Ubuntu 22.04.5 LTS".
- 13:13, from the release-suites worktree: the first root's backup stopped, "restic is not installed", although hardening had installed it.
- 14:01: the backup and the restore ran, and then the suite said "the restored root does not serve the first root's certificates". The restored root had answered once and then went back to 502 from behind Caddy. The suite called that 502 a certificate problem, and its teardown took the logs that would say why.
- 15:00: a run sat at "waiting for the restored root to answer: 502". The restored backend was in a restart loop, and the run was stopped by hand.
- 15:28: everything was restored, account, old session, machine, mesh node and mesh address. The suite then failed reading Temporal's history: "Unexpected token 'U', "Unable to "... is not valid JSON".

## The cause
- 11:49, the suite's: it stood its roots up on Ubuntu, and root runs only on AlmaLinux 10.
- 13:13, the product's, and a hosting bug: harden-host.sh installs restic in /usr/local/bin. AlmaLinux's sudo leaves that out of its path, so backup.sh and restore.sh run with sudo could not find it. A restore by hand on a fresh root would have failed, and hardening downloaded restic again every time.
- 14:01, the suite's: it named a 502 as a certificate failure and kept nothing to say why.
- 15:00, the product's: restore.sh replaced root's data folder under the running Temporal key server. That server kept serving the deleted folder, so Temporal never took the restored key and refused every token ("PERMISSION_DENIED: Request unauthorized"), and the restored backend restarted without end. The restored root's own journal showed it.
- 15:28, the suite's: its SSH helper put the Temporal CLI's warnings in front of the JSON it read.

## The fix
- The suite stands its roots up on AlmaLinux 10, writes the node port setting back with k3s.sh as update.sh does, joins a machine through root's real join, and reaches Temporal through its admin tools (f174a505d).
- backup.sh, restore.sh and harden-host.sh name restic where it is installed. The red came first in the AlmaLinux step test (`tests/root-steps/harden-host.container.test.ts`), where hardening twice downloaded restic again (054feb579).
- When it fails, the suite says what the restored root answered, and prints each root's services and their last lines before its VMs go (ac02d0d57).
- restore.sh restarts every container that mounts a folder of root's data, so they serve what was restored, and the restored lab authority is readable to the backend (3f5917bb3).
- The suite reads the Temporal CLI's answer apart from its warnings, and shows them only when the CLI fails (c1218c94b).
- restore-live passed at 16:02.

## 2026-12-06 07:58, on d58d1dad1
The first run with root booted from its snapshot, so the first in which root had restarted: root's own k3s refused connections on 127.0.0.1:6443. Root's fault, the third that only a restart shows: `k3s.sh` installs root's k3s through the same `cluster.sh install` as a person's machine, which leaves k3s disabled so it starts only when Koala has work there, and nothing enabled root's. After any reboot root's cluster, its monitoring with it, stayed down. `k3s.sh` enables root's unit; machines keep their k3s on demand. Its test, in `tests/root-steps/k3s.container.test.ts`, was watched failing ("disabled"). Every other service root starts is enabled for boot.

## 2026-12-07 19:35, in `npm run release` on c927a146c
The first root was bootstrapped, its disk kept as the snapshot, and booted again from it at 19:34:41; its services started at 19:34:53, and the suite probed root's node ports at 19:35:01. None answered on loopback ("none of root's node ports (traefik/traefik:30565, traefik/traefik:32029) answers on its own loopback"). The suite's fault: root answering through its Caddy says nothing of its own k3s, and eight seconds after starting, Traefik in it was not serving yet. The earlier runs probed a root that had been up for minutes. The suite now waits for one of root's node ports to answer on loopback, saying root's pods while it waits, and ends only if the VM is gone, as its later wait for the ports to answer again already did; the checks on the mesh and from outside then run against ports that serve, where before an early probe from outside would have passed on nothing listening.

## 2026-12-08 07:34 and 2026-12-13 03:44
- 2026-12-08: bootstrap's fetch of Terraform's providers ended on `curl: (35) Recv failure: Connection reset by peer`. The run began at 07:29 UTC, before f05e7e648 (07:41 UTC), which makes every install fetch keep asking through a cut-off connection; the run on 2026-12-10 passed with it.
- 2026-12-13: `units.sh` refused, because the suite still wrote the four backup settings into the backend's env, where c2ffcb5a0 (2026-12-11) had taken them out: they live in `/etc/koala/backup.env`, root's alone and never backed up, and units.sh and backup.sh refuse while the backend's env names any. The suite now writes them as the runbook tells an operator to (`install -m 600 /dev/null /etc/koala/backup.env`, one `NAME=value` per line). This run also read as passed to the release check, through the live-hold exit fault fixed in 565d90994.
