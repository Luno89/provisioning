---
paths:
  - "apps/backend/src/machines/**"
  - "apps/backend/src/models/**"
  - "apps/frontend/src/features/machines/**"
  - "apps/frontend/src/features/models/**"
  - "apps/local-agent/**"
  - "scripts/machine/**"
  - "packages/cdktf-infra/**"
  - "apps/backend/src/activities/**"
---

## Machines

- A machine is added at root with one command, is one person's only, with no limit on how many. Running the command again replaces
  it. Removing it uninstalls what the join installed and nothing of the person's own.
- The join asks for sudo once, for k3s (installed stopped), bubblewrap where it is missing and, with an NVIDIA GPU, NVIDIA's
  container toolkit for CDI. A k3s of
  the person's own is left alone.
- Everything an agent, a run or git runs on a machine starts through `confined` in `apps/local-agent/src/confinement.ts`, inside
  bubblewrap. Where bubblewrap does not work, nothing starts and My Machines says why.
- What runs there reads the person's home except the places known to keep secrets and the folders the person hid, and writes only
  its workspace, an agent's own sign-in folder and the build caches already there. Those places are listed once, in
  `apps/local-agent/src/home-places.ts`; a secret kept anywhere else can be read, and every text about it says so.
- Koala is put on a machine only through the machine join and root's install.
- The machine's own report is the only source of its GPUs, cores and memory. A machine that has not reported is shown so, never
  guessed.
- A device token lives 90 days and rotates over the authenticated socket; Koala keeps only its hash.
- A machine reaches its Koala with a five-minute token root gives it for its owner's Koala alone; the Koala checks root's
  signature and its own audience, and cuts the connection at the first packet after the token ends unless a fresh one came first.
- **A machine's agent updates itself**, only while the machine is idle, only to the bundle Koala names, checked by its sha256. A
  session never outlives its run.
- An agent on a machine is told everything a model is, gets its persona's tools through Koala, and works a checkout of the
  workspace on the machine. Its work comes back merged, never refused: a conflict is handed back to the agent to resolve, and what
  it cannot resolve is kept as a branch. Work handed on is merged into its folder.

## GPUs and model servers

- A deploy that asks for GPUs is decided by the machine's report: the count it names (1 or more), the vendor, and CDI support. A
  refusal says what to do.
- Koala readies the GPUs itself, when it sets up a machine whose report names GPUs: it applies the vendor's pinned device plugin
  and waits until the node advertises them. A deploy only checks that they are advertised.
- GPU passthrough needs native k3s; k3d never gets a GPU.
- An app that runs without a GPU, as Immich does, uses the CPU unless the person picks one. The part of it that takes the GPU is a
  Deployment of its own, labelled `koala.app/runs-without`: it never holds the app up, and the app's page says why it does not run.
- vLLM and TabbyAPI run the build Koala pins unless the person picks another, and the page says which they run.
- A model's Hugging Face token has one path: typed in the wizard, else the person's saved credential, else none. No process takes
  one from its environment.
