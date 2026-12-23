# One way to run a model on your machines

A rethink of how inference frameworks and local models are represented. Owner decisions on 2026-12-21:
"Run a model, engine hidden" and "One 'On your machines' tier: deployments + mesh endpoints, same row
type"; downloaded weights shown in Models, engine-agnostic.

## The model

The unit is a **model run**: a machine + weights, served by whatever engine the weights and the GPU
allow. The engine is a fact derived from two inputs, never a choice the person makes first:

- `.rad` weights → Radiance (AMD only)
- EXL3 weights → TabbyAPI (NVIDIA only)
- plain weights → vLLM (NVIDIA or AMD)

An incompatible pair is refused with what would run, never silently swapped (no silent fallbacks).

## Before → after

**Before**

- Studio → Models: default picker + provider cards only; the local servers were a hidden mechanism
  ("a TabbyAPI or vLLM app you deploy shows up by itself").
- To run a model you went to Apps → Deploy an app → picked a **framework** (vLLM / TabbyAPI /
  Radiance) → a 6-step wizard whose model step spoke the framework's own vocabulary (EXL3 collection
  for TabbyAPI, .rad files for Radiance, Hugging Face search for vLLM).
- Three separate vocabularies for the same thing: deployments (`vllmModel`/`tabbyModel`/
  `radianceModel`), mesh endpoints (Radiance as a self-hosted provider), and per-framework cache
  folders on the machine, invisible from Models.

**After (this branch)**

- Studio → Models, top to bottom:
  1. **Default model** (unchanged).
  2. **Run a model** — pick a machine (only machines reporting a GPU), search one list, click. vLLM
     deploys straight away with tool calling on; TabbyAPI/Radiance open the wizard prefilled so the
     person only picks the variant (quantization branch / .rad file).
  3. **On your machines** — deployments + mesh endpoints in one list; the engine is secondary text,
     with the machine, context window, chat problem, Make default, Manage.
  4. **Downloaded on your machines** — weights kept on each machine, one list per machine, with
     size, what uses it, and a link through to My Machines, where removal lives (a run using it keeps it, as before).
  5. **Providers** — hosted gateways, unchanged.
- The wizard stays as the advanced path (and the only path for apps that are not a model run), with
  `AppDeployPreset` extended so a model pick prefills it.
- Pickers and first-run copy no longer name frameworks: "run a model on one of your machines", "then
  run a model on it". The default-model picker keeps its short "Local" tier: the page section below is
  the home for the full list, and the same words in both places would read as one.

## The changes

Backend (one new pure lib, one route, one string):

- `models/lib/local-run.ts` — engine choice, the search sources per vendor, candidate merging, and
  the run→wizard preset. Unit tested.
- `GET /models/local-search?q=&vendor=&machineId=` — one search answering "what can I run on this
  machine's GPU": what the machine already keeps (read from the machine itself — `machineId` +
  `MachineService.listDownloadedModels` — complete weights only, in a cache the vendor's GPU runs, flagged
  `onMachine`), then the vendor's formats from the catalogue. Each result already named with its engine, deduped
  by on-disk folder so what is on the machine beats its catalogue name. Behaviour tested against the mocked
  Hugging Face, next to the per-framework search it replaces in this flow.
- Offline: what the machine keeps is read from the machine, not the catalogue, so with Hugging Face unreachable
  the search still answers with what is already on the machine; the catalogue failure rides back in a `catalogue`
  field (`'ok'` or the reason) instead of failing the request. And running it never needed the internet: the
  download job finds its `.complete`/`.listing` markers and reports "already on this machine" without touching the
  network, and `modelPreDownloaded` (app-env → `VLLM_MODEL_PREDOWNLOADED` → the construct) makes the pod serve the
  machine's cache path directly.
- `ModelService.NO_MODELS` now says "Run a model on one of your machines…" (the three tests that
  assert the string move with it).

Frontend (new sections, no changes to the deploy path):

- `models/lib/local-run.ts` (+ tests) — GPU vendors of a cluster, the preset, variant needs, labels.
- `models/components/RunModel.tsx` — the flow above. It passes the picked machine to the search, shows
  "on this machine · N GB" where a download count would be for weights already kept, an amber note when the
  catalogue failed but the machine keeps something, and the read-failed state only when it keeps nothing.
- `models/components/LocalModels.tsx` — the two lists (On your machines, Downloaded).
- `ModelsView` gains the three sections; `ModelPicker` keeps its "Local" tier; `FirstModel` copy.
- `AppDeployPreset` gains an index signature so a model pick can preset wizard fields; the wizard
  itself is untouched (it already merges a preset over its defaults).

## What deliberately did not change

- The per-framework storage (`vllmModel`/`tabbyModel`/`radianceModel`), the CDKTF constructs, the
  deploy plan and GPU refusal — the engine choice lands on them through the same fields, so nothing
  downstream learns about the new front door.
- The per-framework search endpoints — the wizard's model step still uses them; `/local-search`
  composes the same Hugging Face functions, it is a second reader, not a second implementation.
- Hosted providers, the default/override, packs naming their own endpoint, and the routing layers
  (request → pack → global → sole).

## Known limits, named

- Run a model always asks for 1 GPU first; the wizard's GPU count select is where a person gives it
  more. (The deploy plan refuses what does not fit, as before.)
- A machine reporting both vendor lines gets an explicit NVIDIA/AMD choice — the formats do not
  overlap enough to guess.
- TabbyAPI runs go through the wizard's tool-call-format step: a model without a format Koala knows
  still refuses to be a default, as before.
- "Run a model" is fully offline for plain weights (vLLM). TabbyAPI and Radiance runs of models the machine
  already keeps still open the wizard, whose variant steps (branch list, .rad file list) read Hugging Face —
  those need the network.

## Where models show up, and why

A model has three shapes: weights on a machine (a fact about the machine), a running endpoint (a fact
about the cluster), and a capability an agent or app is pointed at (a fact about the person's work).
Each page organizes around the unit its reader makes decisions about:

- **Studio → Models** — the person decides which model to use, so the model is the row. Run, download
  and configure live here; it is where the agent's picker points.
- **Infrastructure → a machine's cluster** — the person decides how to use the box, so the machine is
  the row. The cluster page carries a read-only "Models on this machine" section: the weights it keeps
  (engine, size, partial, what runs them) with a link through to Run a model. Running model endpoints
  already appear under Workloads; the section adds the weights.
- **My Machines** — the ownership view; the downloaded-weights list with remove stays there.

Actions (run, download, remove) live in exactly one place each; the infrastructure section is a mirror
that links out, never a second copy of the buttons.
