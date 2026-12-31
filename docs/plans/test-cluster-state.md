# Test clusters and VM suites: fewer writes to the SSD

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built:** step 1. A test's k3s writes only to memory (`33f453904`, merged 2026-12-20 in `16f276058`, corrected in `270a1cd92`;
  `K3S_IN_RAM` in `packages/environments/testing/k3s-container.ts`).
- **Not built, by its own advice:** step 2, the saved image store. It asks for the pulling and unpacking to be measured first, and no
  measurement is recorded.
- **Built in part:** step 3. The VM images and root's package base are kept once for the computer, in `~/.cache/koala/vm`
  (`598a15f0b`, `tests/lib/vm-cache.ts`), and what a newer one replaced is swept (`9b92b840a`). Left: root's bootstrapped disk is still
  kept per checkout in `tests/.vm-cache` (`tests/lib/lab-root.ts:16`); `restore-live` still gives its first root a stand-in issuer
  with a new secret each run (`tests/restore-live.ts:171`), and that goes into the disk's key, so that disk is made again every time;
  the app image still goes into root through `docker load` (`tests/lib/lab-root.ts:148`); no disk's size is logged as it is removed.

A plan for the owner's sign-off before code (CLAUDE.md rule 6), asked for on 2026-12-20 after the NVMe took 3.3 TB in 57 hours.

## How this was made

On `b3055feca` (main), in the worktree `provisioning-test-writes`:
- **refs**: `k3sContainer` (9 references: `k3s-ending.ts`, `test-namespaces.ts`, the package index, its unit test, and
  `k3sContainerStep`). Every test k3s in Docker is made by `composedK3s` in `packages/environments/testing/k3s-container.ts`,
  started through `composeStep` (`@koala/provision`), and removed by `k3sContainer(place).remove` through
  `containersOn(...).remove`, which is `removeDockerContainer` in `packages/provision/src/container-removal.ts` (`docker rm --volumes`).
- **read**: `apps/backend/vitest.k3s-setup.ts`, `vitest.setups.ts`, `real-k3s.ts`, `test-namespaces.ts`, `k3s-ending.ts`,
  `packages/environments/src/k3s/k3s.dependency.test.ts`, `tests/lib/disposable-vm.ts`, `lab-root.ts`, `root-steps.ts`,
  `root-snapshot.ts`, `vm-rounds.ts`, `gates.ts`.
- **measured**: one test k3s, bare, plus one pulled image (`docker.io/library/mongo:8.0`), with the code before and after step 1
  (numbers below). The integration tier's own shared k3s was not measured: the computer was at a load of 30 to 60 all session.

## Who starts a test k3s today

| Who | How many per run | Lives |
| --- | --- | --- |
| `apps/backend/vitest.k3s-setup.ts`, the layer's shared k3s, for each of the backend's `container` and `integration` projects | one per project per run | the whole layer; files isolate by stamped namespaces (`testNamespaces`) |
| `packages/environments/src/k3s/k3s.dependency.test.ts` | the contract's one, two of its own real ones, four on `alpine` that never start k3s | the file |
| `apps/backend/src/infrastructure/testing/k3s-ending.dependency.test.ts` (new in step 1) | one | the file |

So option (a) of the brief, one long-lived cluster per layer shared by its files, is already how the layers run. What is left is
that every run of every layer, in every worktree, starts its cluster empty and unpacks every image it uses again.

## Step 1 (built): a test k3s keeps everything it writes in RAM

**Before.** The image `rancher/k3s` declares four volumes (`/var/lib/rancher/k3s`, `/var/lib/kubelet`, `/var/lib/cni`, `/var/log`).
Compose made an anonymous Docker volume for each, on the SSD. containerd unpacked every image into the first. A run killed before
its removal left the volumes behind (the owner's count was 231).

Measured on a bare cluster plus `mongo:8.0`, the code on `main`: ready in 56 s, mongo running at 85 s; containerd wrote
**1.47 GB** (its `/proc/<pid>/io` `write_bytes`), the container's cgroup **2.48 GB** of block writes, and the volume held 1.4 GB.

**After.** The four folders are tmpfs mounts (`K3S_IN_RAM` in `k3s-container.ts`): `/var/lib/rancher/k3s` 12 GiB,
`/var/lib/kubelet` 12 GiB, `/var/lib/cni` 64 MiB, `/var/log` 1 GiB, mounted `exec` and `suid` as a disk would be (k3s runs its
binaries from its data folder). A tmpfs takes RAM only for what is written, and a size is a ceiling, not a reservation. Docker
makes no volume for a path a tmpfs covers, so nothing is left after removal, even after a crash.

Measured after, the same cluster and image: containerd wrote 0.3 MB and the container 565 kB, for 1.4 GB held in RAM (the table
under "Numbers" at the end).

**When a cluster outgrows it.** The kubelet reports `DiskPressure` on its node before a tmpfs is full (k3s sets its thresholds
to under 5% free, for the kubelet's folder and for images alike; at 95% full the node still said no pressure, at 98% it did). The layer's watch on its shared k3s (`watchK3sEnd`, which already publishes the
container's death) now also follows the node's `DiskPressure` through `ClusterAccess.follow`, and when it turns true publishes
the end: `k3s's node in <name> is short of room in RAM: /var/lib/rancher/k3s holds <n> of its 12288 MiB, ...; the layer
outgrew K3S_IN_RAM in packages/environments/testing/k3s-container.ts`. Every wait on the layer's k3s ends at once with that
reason. There is no second place to write to.

**Tests.**
- `k3s.dependency.test.ts`: a new case starts a test k3s and reads its `/proc/mounts`: each of the four folders is tmpfs of the
  size `K3S_IN_RAM` names, Docker lists no volume mount, and once removed the container is gone. It failed first (no sizes).
  That k3s becomes ready, with coredns and local-path running, proves containerd's overlayfs snapshotter works with its root on
  tmpfs.
- `k3s-ending.dependency.test.ts` (new): starts its own test k3s, follows it with `watchK3sEnd`, fills `/var/lib/kubelet` to 95%,
  and expects the published end to name each folder with what it holds of its size. It failed first (no sizes), then hung at a
  95% fill, which is how k3s's 5% threshold was found; it passes at 98%.
- A test run killed mid-way (this one, while it hung) left its container, and once that was removed by hand no Docker volume was
  left: the count of dangling volumes stayed what it was before.

**Private clusters (corrected 2026-12-27).** The first sizes came from one cluster with one workload, and both layers that make
private clusters could not start on them. Each private cluster copies its control plane's programs (428 MiB) into the kubelet's
folder. On a tmpfs those bytes are charged to the copying step, whose chart limit is 256 MiB, so the kernel killed it every
time; and the container layer's 17 copies need 7.3 GB of a folder that had 2. The copy's limit and the folder's size now follow
`CONTROL_PLANE_COPY_MIB` and the number of private clusters, which `private-cluster.test.ts` holds together.

**Risks.** Two layers' clusters running at once hold their images and copies in RAM together (up to about 15 GB for the
container layer); the VM rounds already pack by free memory and do not count this.

## Step 2 (plan): save the state, unpack once

What step 1 changes about the question: **once a test k3s writes only to RAM, unpacking images again writes nothing to the SSD.**
What is left to save is time and CPU (the bare cluster above: 56 s to ready, then 29 s to pull and unpack mongo from the local
mirror), and the mirror's reads. So step 2 is about speed, not writes. Options, weighed:

- **(a) One cluster per layer, kept across runs.** Already one per layer per run. Keeping it between runs would make a run see
  what the last one left, against "each test's part of the world is its own" (CLAUDE.md, Tests) and the dev stack's disposability.
  Not recommended.
- **(b1) A golden overlay as the lower layer of containerd's root.** containerd's overlayfs snapshotter cannot keep its
  snapshots on an overlay mount (an overlay's upper folder may not be on overlayfs), so a read-only base under a tmpfs upper does
  not work for `/var/lib/rancher/k3s/agent/containerd` without fuse-overlayfs or the copying `native` snapshotter. Not recommended.
- **(b2) A k3s image built with the images already imported.** The tmpfs mounts hide whatever the image holds at those paths, and
  without them containerd's snapshots would sit on Docker's own overlay, the nested-overlay problem again. Not recommended.
- **(b3) A saved containerd store, copied into each fresh tmpfs.** Built once per pinned k3s digest and image set by a product
  step (start a test k3s, pull the set, stop it, tar `agent/containerd` and k3s's data folder), kept under `~/.cache/koala` keyed
  by those digests, and untarred into the new cluster's tmpfs before k3s starts. Each cluster still gets its own copy, so nothing
  is shared between tests. It saves the decompression and the mirror's reads; it costs a read of the saved tar (page cache) and the
  same RAM. It couples to containerd's on-disk layout and its bolt database, so a k3s upgrade rebuilds it.
- **(b4) k3s's own airgap images.** Put the image set as a tar in `/var/lib/rancher/k3s/agent/images/`; k3s imports it at start.
  Still unpacks, so it saves only the mirror's network hop. Little gain.

**Recommendation.** Do not build step 2 for writes: step 1 removes them. Measure first what the integration and container layers'
shared k3s spend pulling and unpacking (the time from ready to each image's first pod) once step 1 lands. If it is a real part of
the layers' time, build (b3), whose image set is the pinned images those layers deploy, keyed by their digests and k3s's.

**What each test file would see with (b3).** Nothing different: the same fresh cluster per layer, its images already present.
A file that asserts an image is pulled (none found today) would have to pull one outside the set.

## Step 3 (plan): the VM suites

**How they are built today** (`npm run test:vm-live` runs `tests/lib/vm-rounds.ts`: `restore-live`, `mesh-live`,
`routing-live`, `instance-live`, `root-metrics-live`):
- Every VM disk is a qcow2 copy-on-write overlay over a read-only base (`qemu-img create -b`), in `~/.cache/koala-tests/<run>/vms`
  on the SSD, removed when the VM is destroyed. QEMU's drive options are the defaults (`disposable-vm.ts`, the `-drive` line).
- World A (mesh, routing, root-metrics, instance): root (AlmaLinux 10, 12 GiB, 60 GB) boots from a saved, bootstrapped root disk
  (`root-snapshot.ts`, keyed by the files bootstrap reads and its inputs); the owner's machine (Ubuntu 22.04, 20 GiB, 60 GB) boots
  from the bare cloud image and joins. mesh-live adds two more machines and instance-live one more, all from the bare image.
- restore-live boots two roots from saved disks.
- The machines join from nothing (`machine.sh --yes --k3s-mirror`): Node.js and the agent, `npm ci`, Tailscale, k3s and its
  images, Helm, then Koala's chart and its images, the app image from root's own registry.

**What one run writes (estimated, not measured).** Each Koala machine writes its whole chart: the app image is 3.6 GB unpacked
(`docker images`), about half that compressed, plus the platform services and monitoring, so several GB a machine, times three
machines that install Koala. Root writes the app image twice (`docker save | docker load`, then a push into its own registry,
`lab-root.ts`). restore-live's first root is rebuilt every run: its snapshot key takes in the stand-in issuer's random port and
client secret (`restore-live.ts`, `stand-in-issuer.ts`), so it bootstraps root from scratch and then copies the whole disk into
`tests/.vm-cache`, and these copies pile up, since a new key under the same files is never pruned. Separately, every worktree has
its own `tests/.vm-cache`: four worktrees built their own root base today (about 1.7 GB each, plus the build's own writes and a
0.55 GB AlmaLinux download each).

**Would a saved base cut writes?** Only where the saved part is not what is being proven.
- **Root**: already saved, and should stay so. Fix restore-live's key (the issuer's port and secret are not what root's disk
  depends on; pass them at start, or key on everything but them) and prune the snapshots a key replaces. That removes a whole root
  bootstrap and a whole-disk copy from every run: likely the largest single item.
- **The app image on root**: push it once, from this computer straight into root's registry over the forwarded port, instead of
  `docker load` then push. One copy instead of two.
- **The machines**: a saved base may hold only the bare OS, since the join must start from a machine with nothing of Koala's on it
  (CLAUDE.md, the dev stack: the release's VM suites prove the join from nothing). The bare cloud image already is that base, read
  only and shared, so a saved machine base saves nothing. What the machines write is the join itself.
- **The machines' disks in RAM**: the overlays can live in a tmpfs folder instead of `~/.cache/koala-tests`. QEMU's overlay then
  writes to RAM, and nothing of the join changes inside the VM. Each machine's overlay grows by what it installs (several GB), on top
  of its 20 GiB of memory, so the rounds' memory budgets (`RELEASE_STEPS[].memoryMB`) must count it and a round that would not fit
  is refused naming the room, as rounds already are packed by free memory. With 62 GB here, world A alone (12 + 20 GiB of VMs) plus
  its overlays leaves little; it fits only if rounds run one world at a time.
- **One cache for every worktree**: move `tests/.vm-cache` under `~/.cache/koala/vm`. Every file in it is already keyed by its
  content, so worktrees can share it safely, and each builds the root base and downloads the cloud images once instead of once each.

**Recommendation, in order of writes saved for the work:** fix restore-live's snapshot key and prune replaced snapshots; one VM
cache for all worktrees; the app image pushed once into root's registry; measure each overlay's size at destroy (`qemu-img info`,
logged with the run) so the next step is chosen from numbers; then, if the machines' overlays still dominate, put them in RAM
with the rounds' memory budgets counting them. None of these touches the join, which still starts from the bare image.

## Numbers

One test k3s, bare, then `docker.io/library/mongo:8.0` pulled from the local mirror and running, measured by a script that starts
it through `k3s.step` and reads Docker and `/proc` inside the container before removing it:

| | before (main) | after (step 1) |
| --- | --- | --- |
| containerd's `write_bytes` | 1,468,051,456 (1.47 GB) | 307,200 (0.3 MB) |
| the container's block writes (`docker stats`) | 2.48 GB | 565 kB |
| what it held | 1.4 GB in an anonymous volume on the SSD | 1.4 GB in its `/var/lib/rancher/k3s` tmpfs (12%) |
| memory (`docker stats`, tmpfs included) | 491 MiB | 1.84 GiB |
| ready / mongo running | 56 s / 85 s (load about 30) | 17 s / 21 s (load under 20) |
| Docker volumes left after removal | none (removed with the container) | none made |

The times are not a fair comparison (the computer's load differed), so step 1 claims no speed-up. The memory grows by exactly
what the cluster wrote, which before sat in the page cache on its way to the SSD.
