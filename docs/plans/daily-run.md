# The daily run, with root on AlmaLinux — Implementation Plan (built in part; its runner is replaced by the soak)

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built, and in use:** root's install on AlmaLinux alone, split into the step scripts in `scripts/root-node/`, each with its own
  test in `tests/root-steps/`, traced for the coupling check (`5438d5028`); the pinned VM images (`tests/lib/vm-images.ts`); saved
  states of a VM (`tests/lib/vm-snapshots.ts`). Tasks 1, 2, 2b and 3.
- **Built, and nothing uses it:** the runner of task 4. `runDaily` in `tests/lib/daily.ts` (`1fa6879cd`) is reached only by its own
  test, and there is no `npm run daily`. The bridge of task 5, `scripts/lab-network.sh`, is reached only by its own container test:
  no suite puts its root there.
- **Built another way:** what the daily run was for is done by the soak (`npm run soak`, `tests/soak.ts`), decided later in
  `two-lanes`, `release-suites-on-the-lab-root` and `machine-live-into-mesh-live`. Its VMs share one root (`19c68f91b`) and reach
  each other through a switch the run holds itself (`tests/lib/lab-switch.ts`, `ef6d60057`), with root at 10.77.0.1 and its names under
  `koala.internal`.
- **Not built:** this computer joining the lab's root for real, `dev-stack.ts` taking root's address from settings (task 6), and the
  stages (task 7). `RELEASE_STEPS` (`tests/lib/gates.ts:57`) is seven suites, not the daily run plus two (task 8).

> Execute task by task (superpowers:executing-plans). Ledger: `.superpowers/sdd/2026-11-30-daily-run/progress.md`.

**Goal:** `npm run daily` installs root on an AlmaLinux 10 VM like a real root host, joins this computer to it for real, and runs Koala
through it stage by stage; the release runs it in place of its eleven separate VM suites. Root's install supports AlmaLinux only.

**Spec:** `~/.claude/plans/i-had-qwen-max-steady-whistle.md` section 8, and the owner's answers of 2026-11-30:
- "do step 1 then section 8, then release"; "AlmaLinux from the start, its easy to reinstall the ox";
- "I don't want to support ubuntu" (root); the lab's names are mine to choose; trusting the lab's CA on this computer during the
  join and removing it at removal "sounds alright".

## Global constraints
- Root's scripts: AlmaLinux 10 only, SELinux enforcing, firewalld; every repository key and download pinned in
  `dependencies.pins.json` with its checksum. Ubuntu branches are removed, not kept beside.
- Machines keep their promise (Ubuntu, Debian, Fedora); the machine VMs in tests are unchanged.
- No deadlines, no clock waits; each wait ends on what it waits for or a state that never recovers, and says which.
- No code comments. Failing test first. Unit tier and lint exit codes read before each commit.

## Tasks
1. **The VM image is a choice, pinned.** `createDisposableVm` takes `os: 'almalinux-10' | 'ubuntu-22.04'`; each image is a
   pins-file component with its sha256, checked after download; cloud-init's user and the SSH user follow the image.
2. **Root's install on AlmaLinux.** `bootstrap.sh`, `harden-host.sh`, `ssh-over-mesh.sh`, `install-root.sh`: dnf with pinned
   repository keys (Docker CE for RHEL, NodeSource, Tailscale), firewalld zones in place of ufw, `container-selinux` and
   `k3s-selinux`, SELinux labels on what containers mount, `dnf-automatic` in place of unattended-upgrades. Proven by
   `test:release-live` with its root VM on AlmaLinux.
2b. **Step tests and VM tracing** (owner, 2026-11-30: "build the step tests and coupler tracing first"). Root's install is split
   into step scripts (`packages.sh`, `k3s.sh`, beside `almalinux.sh`, `harden-host.sh`, `firewall.sh`) that `bootstrap.sh` runs.
   A cached AlmaLinux base image holds root's packages, rebuilt only when what built it changes. `runStep` runs one step script
   in a fresh copy of it with the coupler's shell tracing and brings the trace back mapped to this repo, so the coupler judges
   root's scripts from minute-long tests, not only from the 45-minute rehearsal. Every change to a step is test-first here.
3. **Snapshots.** The VM's monitor saves and loads named states (`savevm`/`loadvm` on its qcow2 overlay); a run keeps its VM and
   overlay between invocations.
4. **The runner.** `npm run daily`: stages in order, each reporting as it passes, recorded per commit beside the gate records; a
   run resumes at the first stage that has not passed, loading the root VM's snapshot from before it.
5. **The lab root this computer can reach.** Root sits at 10.88.0.2 on the run's own bridge `koala-lab` (`scripts/lab-network.sh`,
   owner 2026-11-30: "yeah go with A"); its names are under `koala-lab.internal`, which systemd-resolved sends to root alone, and
   inside the VM dnsmasq answers them. Each VM keeps QEMU's own network for the internet; the bridge routes nothing. The lab CA
   put in this computer's trust store before the join and taken out at removal.
6. **The suites take root's address.** `tests/lib/dev-stack.ts`'s root, instance and owner come from settings, so v1-live,
   gpu-live and checks-live run against the lab root.
7. **The stages:** root's own checks (mail, hardening, metrics, files), the join, the model, the agent, an app through root,
   removal, dev back.
8. **The release.** `RELEASE_STEPS` becomes the daily run plus restore and the upgrade from the last release, both on AlmaLinux.
