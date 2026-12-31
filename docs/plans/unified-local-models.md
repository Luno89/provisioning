# One way to run a model on your machines (done)

**Where it stands, 2026-12-30** (main at `2444fcdc8`): built and merged (`ace113c0a`, 2026-12-23; `c33ed5bf2`, 2026-12-27). The
redesign then moved its pages, so read the places below as: Studio → Models is Models (`/models`), Run a model is `/models/run`, My
Machines is Machines, the infrastructure page's cluster section is the machine's own page, the wizard is the page `/apps/new`, and
the weights kept on a machine are listed once, on its Downloaded models tab. One thing it names is not built: running a model without
the internet, even when its weights are kept.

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

**After (on main since 2026-12-23)**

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

- `models/lib/local-run.ts` — engine choice, the search sources per vendor, naming what a
  machine keeps, and candidate merging. Unit tested.
- `GET /models/local-search?q=&vendor=&machineId=` — one search answering "what can I run on this
  machine's GPU": what the machine already keeps (read from the machine itself — `machineId` +
  `MachineService.listDownloadedModels` — complete weights only, in a cache the vendor's GPU runs, flagged
  `onMachine`), then the vendor's formats from the catalogue. Each result is named with its engine, deduped
  by the folder its repo, revision and file are kept in, so what is on the machine beats its catalogue name.
  A machine that cannot be read is said in `machineUnread` with the reason, and each engine whose catalogue
  search failed in `unsearched`; neither is shown as nothing found.
- What weights are is recorded, never read back from their folder's name: the download writes the repo, revision and
  file into its `.complete` marker, and the machine's agent reports them. Weights from before that are named by the
  app deployed from them, or by a catalogue result kept in that very folder; the rest are listed apart, not runnable.
- Offline: the search still answers with what is already on the machine, and says which engines' models it could not
  search. **Running a model from here needs the internet even when its weights are kept**: the download is skipped, but the
  deploy reads the model's size, configuration and tool call format from Hugging Face. The page says so before the
  person clicks. Running offline would mean reading all of those from the machine through a new agent operation, for
  the plan, the wizard and the deploy alike; it is not built.
- A deploy whose name an app of the person's already has is refused when it asks for other weights or another type of
  app, saying so; the same weights deploy the same app again.
- `ModelService.NO_MODELS` now says "Run a model on one of your machines…" (the three tests that
  assert the string move with it).

Frontend (new sections, no changes to the deploy path):

- `models/lib/local-run.ts` (+ tests) — GPU vendors of a cluster, the preset, variant needs, labels.
- `models/components/RunModel.tsx` — the flow above. It passes the picked machine to the search, shows
  "on this machine · N GB" where a download count would be for weights already kept, and says each part that could
  not be read with Try again. A run whose short name is taken gets its publisher's name in front; a model already
  served on that machine starts nothing and names the app.
- `models/components/LocalModels.tsx` — the two lists (On your machines, Downloaded). A machine whose downloads cannot
  be read, or that is offline, is said to be so.
- `ModelsView` gains the three sections; `ModelPicker` keeps its "Local" tier; `FirstModel` copy.
- `AppDeployPreset` gains an index signature so a model pick can preset wizard fields; the wizard
  merges a preset over its defaults, and keeps a revision the preset names, none included.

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
- No model is deployed without the internet (see Offline above).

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
