# CLAUDE.md

Rules and decisions for working in this repository. How the code carries them out lives in the code and its tests, not here
(owner, 2026-11-11: "I really don't think its important to update the claude.md with specific implmentation details that are
going to drift if the code changes"). When a change lands, add only the rule a future change must respect, in a sentence.

## Where the work stands

- **v1 is done (2026-11-17)**: a person joins their GPU machine, Koala runs on it, they deploy TabbyAPI or vLLM and chat with their
  own model, signed in through root. The areas frozen during v1 (the hub, Odoo releases, the pool, the marketplace, payments, checks
  and the bench, memory, telemetry extras) are open again.
- **Staying aligned** (owner, 2026-11-06: "I feel like its important we don't drift from each others understand, and that you ask me
  about inconsitances before we keep developing any more"):
  - Before asking the owner anything, find what they already said with `npm run said -- <words>` and quote it. Never restate a
    decision in other words.
  - Product questions are settled first by "always side with the user and whatever decision makes it easier and less invasive to
    them" (the user being whoever uses Koala).
  - What we agreed lives in `tests/alignment/`: each decision once, in the owner's words with when, and each v1 step. A quote of
    the owner's in CLAUDE.md or a plan must be in that register. `npm run decisions` holds the register to the transcripts for the
    days this computer's transcripts cover, and says how many quotes it could not. Plans live in `docs/plans/`,
    and drift holds every one there to the register.
  - Before each development step run `npm run drift`. Every finding for the owner is asked before code and recorded as asked, or as
    noted with why. Ship refuses while one is neither. "Decided, not done" findings are the work list, not questions.
- **A change list comes from the coding tools, never from grep** (owner, 2026-11-08: "grep isn't the right tool most of time why do
  you keep using it"). The `change-list` skill is the procedure: each affected flow from its frontend action to every way it ends
  (`npm run flows`), and every symbol touched through `npm run refs` and LSP, tests included. Grep is for literals, logs and plans.

## What Koala is

A person's own Koala on their own machines. It deploys apps (vLLM and TabbyAPI first, then Odoo, WordPress, Nextcloud,
Audiobookshelf, Open WebUI and others) and runs agents that work on the person's projects.

- **Root** holds accounts and signs people in (it is the OpenID provider for everything else), routes addresses through its Caddy,
  runs the mesh (Headscale), sends mail and keeps the release catalogue. It keeps one k3s cluster of its
  own.
- **A machine** is one of a person's computers, added to their account at root, and is exactly one cluster: native k3s (needed for
  GPU passthrough) or k3d in Docker without it. It starts its cluster when something runs on it and stops it when idle. Its agent
  also runs coding agents (Claude Code, Codex, Gemini, Antigravity, Goose) over ACP.
- **An instance** is a person's Koala: the instance chart's pods on one of their machines. It serves one owner, and the
  collaborators the owner invites to a project, each seeing only the projects they are on; it signs people in only through root.
- **The hub is archived** (owner, 2026-11-20: "archive it like the pool"); `docs/archive-ledger.md` says where its code is.
  **Collaborators** (owner, 2026-12-18: "I think the colaborator role is the most important right now"): a project's owner
  invites people by email; root makes their account and signs them in to the owner's own Koala, limited to that project.
- **The pool** (trials on Koala's servers, and the move from there to one's own machine) is tabled until the hosted version is out
  (owner, 2026-11-20: "lets table the pool trial until the hosted version is out"); `docs/archive-ledger.md` says where its code is.

Koala makes no clusters (owner, 2026-11-08): a cluster comes with a machine and goes with it. There is no other kind of cluster. The
`combined` role, mock cloud, Hetzner, DigitalOcean and "Provision a cluster" are gone (owner, 2026-11-08: "Ok I think those are all
good, sweet").

npm workspaces: `apps/*` (backend, frontend, local-agent: the machine agent) and `packages/*` (engine-core, agent-engine,
context-engine, harness-types, cdktf-infra).

## Agent Rules & Standards

1. **Zero half-implementations.** Every feature is implemented end to end: backend, persistence, API, UI, real-time events and
   tests. Each of these shipped in this repo and passed its tests:
   - a control the server never reads;
   - a fake that passes by construction;
   - canned tool handlers standing in for real ones;
   - an invented placeholder shown as real;
   - data kept only in memory when it is history the user comes back to;
   - a field sent in a shape its consumer silently ignores.

   Test doubles belong in tests.
2. **Ask when not sure.** If requirements, terms, trade-offs or boundaries are unclear, check the plans, CLAUDE.md and the owner's
   words first, then ask with your reading in the question. Architectural decisions and UX shifts get the owner's sign-off. Bring
   proposals with their trade-offs, never "shall I".
3. **Live end-to-end verification.** Nothing is done on unit tests and typechecks alone: prove the user's flow against the running
   app through the real path. A run in a mock mode proves the mock. Say what was exercised live and what was not.
4. **No silent fallbacks** (owner, 2026-11-05: "you need to never do half assed shit like "skip" or fallback without making it explicit
   to me first, everything needs to be implemted cleanly"). No skip, fallback, "else the old way", guessed default for missing
   config, warn-and-carry-on, quiet degrade (CPU for GPU, missing as empty, an error read as "not running") or second path for one
   job without asking first. A missing dependency is an error with its reason or a state the person sees.
5. **Fix the model, not the symptom.** Find every place the same wrong model lives and fix them together. One path per job: a new
   feature that overlaps an existing one refactors it into one path ("There shouldn't be two paths").
6. **Map before code.** Read the flow map of the flow you change, and show the owner the flow before and after. Before each step the
   owner gets its exact list of changes and removals.
7. **Never weaken a test to get green.** No deleted test or suite, removed assertion, relaxed check, dropped gate step, grown coupling
   baseline or loosened coupling rule without the owner's yes. A test that fails is the code's problem; one that fails twice gets its
   audit and a code fix. A new test is watched failing first.

Also: no code comments; remove proven leftovers of an old model without asking (say so in the change list); never print or read
secrets; commit as work lands, and push only on the owner's say.

## Commands

```bash
npm run setup        # from a clean clone, as yourself (bash scripts/setup.sh before Node.js is here): on Linux, sudo only for the exact commands what is missing needs, shown first; then binaries, packages, CDKTF bindings, the platform keys
npm run dev:reset    # starts dev over: this computer's cluster emptied (k3s stays installed), off the mesh (Tailscale keeps you as its operator, so the next join asks no password), dev's databases, Temporal and Headscale; -- --all removes k3s too
npm run dev          # root and its worker on this computer; this computer joins as a machine (sudo only when something the join installs is missing) and Koala installs on its k3s

npm run ship         # the merge lane on this commit, then push main; Claude runs it with --no-push at least once a day and pushes on the owner's say
npm run gate -- <step>  # one ship step alone, its pass kept for this commit
npm run soak         # the live and VM suites on this commit, on its schedule each night; by hand only when the owner asks (release:check is the same)
npm run soak:schedule  # installs the soak's nightly timer, run by the owner
npm run release      # a signed tag on a commit that shipped and soaked (-- --commit <sha> names an older one); GitHub builds and publishes the image

npm run test         # the three tiers in order, each only once the one below passes
npm run test:unit    # typecheck and every workspace's unit tier (*.test.ts)
npm run test:integration  # every workspace's integration tier (*.integration.test.ts)
npm run test:integration:coupled  # the same, gathering what each test file runs for the coupling rules
npm run test:coupling   # coupler v2 over what the tiers gathered, against the list of untested functions, which only shrinks
npm run coupling:fn -- <file>#<function> [--no-run]  # runs only the tests that reach those functions, then judges each call of theirs and what would clear a refusal
npm run test:e2e     # the soak's live suites, against the running dev stack
npm run test:<name>-live  # one live suite (tests/<name>-live.ts); every run records its pass or failure
npm run test:vm-live [suite…]  # the VM suites, packed into rounds by free memory
npm run lint

npm run flows        # flow maps and the concept index from the coupling graph
npm run refs -- <file> <Symbol>  # every reference to a symbol across the workspaces
npm run said -- <words>  # the owner's own words across every session
npm run decisions    # the decisions register held to the transcripts
npm run drift        # where agreement and code part

npm run pins:write   # write every pinned version and checksum from dependencies.pins.json into the files that name it
npm run deps:update -- <package>  # take a vulnerability fix that is due
npm run worktrees:sweep  # removes linked worktrees merged into main, clean, unlocked and unused, prunes Docker's build cache, unused anonymous volumes and images unused for 72h, and warns when / or /home is under 15% free; the post-merge hook runs it after every merge into main and never fails the merge
```

Single test file: `npx vitest run <path>` from its workspace. Per-workspace scripts: `npm run <script> -w <workspace>`.

**The live suites.** Which ones the soak runs is its gate list in `tests/lib/gates.ts`. Every live suite is on
it but `ovh-live`, run by hand (owner, 2026-12-13: "make it hand-run"): the other hand-run suites were archived (owner, 2026-11-20), and `docs/archive-ledger.md` says where each scenario lives now. The soak runs `v1-live` (v1 end to end in Chromium, the GPUs included)
on this computer's GPUs. `tests/LAST-PASSED.md` shows when each last passed.

## The dev stack

- **Dev runs as production does** (owner, 2026-11-05) and is **disposable** (owner, 2026-11-14): `npm run dev:reset` wipes
  everything it can without a password, and the next `npm run dev` builds it again (owner, 2026-12-02: "wipe as much as we can and
  setup everything like its fresh but you for sure need to be able to run it once a day"). Only k3s's install, the join's sudo
  rule and the person as Tailscale's operator stay; the release's VM suites prove the join from nothing. Nobody keeps their own Koala on it.
- `npm run dev` runs root (API :3002, web http://koala.localhost:5175, sign in there) and its host worker as processes on this
  computer. Your Koala is the instance chart's pods on this computer's k3s, running
  this checkout under a watcher, its backend on :30320 and its web at http://dev.localhost:5173. Port 3001 is not used.
- **Setting up a computer runs as the person.** Only the exact commands that need root run under sudo, only for what is
  missing, each shown with why before sudo asks; a computer that has everything is never asked. No third party's script runs
  as root. Setup supports the Fedora and RedHat families, Debian and Ubuntu, each proven in its own container.
- **Everything hot-reloads, and a reload kills what is running.** Saving a file a worker imports restarts it, and a step that is not
  idempotent gets one attempt, so a save during a live run can fail the run. Wait for it to finish.
- Never touch `apps/backend/.env` or `apps/backend/data/`, and never drop the old `provisioning` database.

## Security and accounts

- **Accounts live on root** (owner, 2026-10-26). An instance makes no accounts and signs people in only through root's OpenID provider. The
  first account needs the setup code; every later sign-up needs an invite and confirms its email before it is an account (owner,
  2026-10-28). Nothing tells a stranger whether an address has an account.
- **Who may do what is decided in one place**, the permissions table, which every route, socket handler, service and tool call asks,
  and the browser asks the same answers. A person is a set of claims (operator, instance owner, collaborator
  on a project), never an `isAdmin` shortcut. Adding a permission is a row in the table and a call where the action happens.
- **Every signed token says what it is for**, and a session ends on the server when signed out. Revocation is one event: signing out
  everywhere, a password or two-factor change, an account's removal, or a person's removal from a project ends that person's
  sessions, connections and runs' grants at once (for a project, those on its Koala and its grants), on root and on every client.
- **Risky changes ask for proof** (owner, 2026-10-30): turning two-factor on or off, changing the password and removing the account
  take a current code or the password. Wrong passwords and codes lock per account, never the person out of their own browser, and
  the person is told once (owner, 2026-10-30).
- **Limits** are per address and count only failures where a person succeeds and a guess fails. An address on the open internet
  may have only so many requests open at once, a cap that adapts, in place of an idle timeout, which would be a deadline (owner,
  2026-10-28).
- **Nothing next door can act as you** (owner, 2026-10-25): people's addresses are under a registered domain of their own, never
  root's; cookies are `__Host-` over https; a cross-site write is refused.
- **What Koala fetches for a person stays on the open internet**: no private, loopback, mesh or metadata address, at connect time and
  on every redirect. A lab may reach loopback (owner, 2026-11-03).
- **Temporal answers only what Koala's own processes sign** (owner, 2026-10-27), each token for one role on one namespace, over TLS
  to a CA of the install's own. A machine reaches Temporal only through the machine gateway, which serves only its own queue.
- **An instance's internal services answer only its own pods.** On a person's machine nothing of the instance answers on the
  machine's network address; NodePorts answer on loopback and the mesh only.
- **Secrets never reach a model or a Deployment.** An app's passwords and tokens are in a Secret it reads by reference. An app's
  sign-in is generated per deploy and shown only on asking (owner, 2026-10-27). Stored secrets are sealed with the data key, and
  every key comes from the role's settings, never a literal.
- **A pattern a model, the keeper or a person writes runs on RE2**, so it cannot freeze the engine.
- **Signing in with Google, GitHub or an organisation's own OpenID provider** happens only on root, each provider one description
  and one client. A provider joins an existing account only by a verified email the account confirmed. There is no pretend
  provider; tests run a real one on loopback.

## Account and project removal

- Removing an account removes everything it owns, the account last. On root and an instance, an account is root's.
- Every collection says how account removal removes it; a test fails on one that does not.
- Removal and project deletion **mark** what they remove at once, refuse new work for it, cancel what runs and kill its programs at
  once, and say deleted only when nothing is left (owner, 2026-11-21: "Yep kill at once"). No timer is waited on.
- Workflows are stopped by cancelling, never terminating, so a run hands its claimed work back.

## Machines

- A machine is added at root with one command, is one person's only, with no limit on how many (owner, 2026-11-04: "adding a machine
  is the core product"). Running the command again replaces it. Removing it uninstalls what the join installed and nothing of the
  person's own.
- The join asks for sudo once, for k3s (installed stopped) and, with an NVIDIA GPU, NVIDIA's container toolkit for CDI (owner,
  2026-11-13: "C sounds good"). A k3s of the person's own is left alone.
- Koala is put on a machine only through the machine join and root's install.
- The machine's own report is the only source of its GPUs, cores and memory. A machine that has not reported is shown so, never
  guessed.
- A device token lives 90 days and rotates over the authenticated socket; Koala keeps only its hash.
- A machine reaches its Koala with a five-minute token root gives it for its owner's Koala alone; the Koala checks root's signature
  and its own audience, and cuts the connection at the first packet after the token ends unless a fresh one came first.
- **A machine's agent updates itself** (owner, 2026-10-30), only while the machine is idle, only to the bundle Koala names, checked
  by its sha256. A session never outlives its run.
- An agent on a machine is told everything a model is, gets its persona's tools through Koala, and works a checkout of the
  workspace on the machine. Its work comes back merged, never refused: a conflict is handed back to the agent to resolve, and what
  it cannot resolve is kept as a branch. Work handed on is merged into its folder (owner, 2026-11-05).

## GPUs and model servers

- A deploy that asks for GPUs is decided by the machine's report: the count it names (1 or more; owner, 2026-11-13: "I don't want to
  offer any inference deployments targeting the cpu"), the vendor, and CDI support. A refusal says what to do.
- Koala readies the GPUs itself, when it sets up a machine whose report names GPUs: it applies the vendor's pinned device plugin and
  waits until the node advertises them (owner, 2026-12-15: "it should probably advertise any resources avalible"). A deploy only
  checks that they are advertised.
- GPU passthrough needs native k3s; k3d never gets a GPU.
- vLLM and TabbyAPI run the build Koala pins unless the person picks another, and the page says which they run.
- A model's Hugging Face token has one path: typed in the wizard, else the person's saved credential, else none. No process takes
  one from its environment.

## Configuration and roles

- **Each process reads its settings in one place**, its role's reader, and gets typed settings or stops naming every problem. Nothing
  else reads the environment.
- A setting is one of four things: **required** (the process stops naming it), **off with a reason** the person sees, **a constant**
  in code, or **a test parameter**. Half of a feature is a problem, never off. Adding a setting means reading it in the role's
  reader, setting it in every writer, and extending the writer tests.
- **`ROLE` is root or instance**, each exactly one thing. A process started without it stops.
- **Where work runs is no setting** (owner, 2026-11-10): every queue and the roles that run it are named once in code.
- Five platform keys, one per purpose, plus root's `ROOT_IDENTITY_KEY` (Ed25519) and `ROOT_APP_SIGNING_KEY` (RSA-3072 for app `id_token`s, with optional `ROOT_APP_SIGNING_PREVIOUS` for rotation); no process starts without them. Nothing is derived from an old secret any more.

## Clusters

- **`ClusterAccess` is the only way to reach, start, stop or check a cluster, and the only caller of kubectl and helm.** Lint refuses
  either anywhere else. The machine agent, a separate program on the person's machine, is not held to it.
- Every cluster that runs apps has monitoring before an app is deployed on it; an app never goes on without its probe.
- An app's name is unique per owner, and its namespace carries its own id.
- Terraform's state on an instance lives in Kubernetes, a Secret per stack, locked; root keeps it in its data folder.
- **Terraform waits on nothing it makes** (owner, 2026-11-09: "1 for helm"). Koala watches the rollout itself and stops Terraform the
  moment a workload can never recover.
- Koala's own chart is applied by one install step (machine, self-upgrade and dev alike) with helm waiting on nothing; its setup
  steps are ordinary Jobs per revision that wait on what they need, and putting Koala on a machine is a workflow on root that the
  machine's agent carries out (owner, 2026-11-18: "The agent, driven by root").
- A Koala's platform services and monitoring are set up only by the provision procedure: on every new chart revision, when a piece
  is found missing, and when the person asks; root's ready waits for it. Each service is a CDKTF stack applied through that same
  watch, taking over what is already there; their secrets live in Secrets Koala makes, which the stacks read by name.
- An install of Koala is judged only by the setup of the chart revision the machine says it put on: an earlier revision's
  setup, failed or not, is never what anyone sees of the new one.

## Outside dependencies

Owner, 2026-11-08: "it should be a layer for any dependency that might be slow or can be retried"; "if a dependecy is down we should
inform the user and have metrics alerts and best practices around our dependecies". Then (2026-11-09): "yep go for it".
- Each dependency is described once, with its state, shown under Needs attention and measured. One HTTP client and one backoff serve
  every call.
- A caller of a dependency that is down is answered with its state (503 with since and why). Nothing falls back to something else:
  web search is SearXNG, pages are Crawl4AI, recall fails with why.
- One rule decides temporary or final. Opening a connection has a limit; an answer never does.
- Adding a dependency: its description, the processes that use it, its check, and its client reporting to it.

## No deadlines

Nothing has a deadline: work ends when it finishes, fails for good, or is stopped.
- Activities heartbeat so a dead worker is noticed in a minute, and a slow one is never cut off.
- A wait ends on the thing it waits for or on a state that will never recover, never on a count of tries or a clock. That holds in
  tests too.
- Model calls, commands, sandboxes, builds, releases and people's answers wait as long as they take, unless the person set a limit.
- A model going in circles is asked again, not stopped, until it circles the same way twice.

## Temporal

- Temporal is not optional and there is no polling fallback. A backend whose Temporal is down still starts and says so.
- A record names its workflow only once the workflow has started, and the backend follows every one to its end.
- Every workflow says whose it is; a start without an owner is refused.
- Payloads are compressed and encrypted, a plaintext one refused, and large ones stored outside Temporal. Every new process that talks
  to Temporal uses the same converter.
- Workflow code imports only pure code; Temporal bundles it.

## Files and data

- Code is in git; records are in Mongo; every other file is on the instance's own MinIO. There is no fallback store.
- Overwriting a file asks (owner, 2026-11-07: "make sure the user is aware they would overwrite it"). Room is checked before an
  upload and the person is told when it would not fit (owner: "the size should be calculated before the upload and inform the user if
  it wouldn't fit"). A drop is one batch, all or nothing (owner: "I'm ok with a batched approach").
- Share links follow their file and stop when it moves or goes. A person's file is served only in a type Koala judged.
- Mongo is a replica set. A field left undefined is not stored.
- Startup migrations run once, by name.

## The engine

- **An agent never lists its tools.** It holds grants: shipped, granted or revoked. A built-in agent stays built in when only its
  tools change. MCP servers are a catalogue of their own, offered only while their capture matches how they run.
- **Every run works with a grant** that ends with the run or on revocation; every tool call is checked against it.
- **Asking before a call** is separate from what is allowed: on a person's own machine every call asks, elsewhere a destructive tool
  asks, and auto mode (per agent, tree or chat) turns asking off.
- **Poisoning is noticed, never blocked** (owner, 2026-10-28: notice it, never block or ask). Hidden text never reaches the model. A
  call the watch could not check goes on, and the person sees it (owner, 2026-11-13).
- **Memories are made by the memory keeper**, driven by events, never by a hidden model call.
- **Checks** run each scenario in a fresh hidden space that is removed afterwards. Every mechanics check passes on an instance except
  those marked with why (owner, 2026-11-09). A failed check says where it failed (owner, 2026-11-09).
- A tree's workspace is composed, built and published; a task that needs what is not built yet waits for it, never fails.

## Projects and releases

- A project's channel hears what happens to its work. Koala changes work in a chat only through a card the person approves.
- A collaborator reaches a project only through the one check the permissions table answers; only its owner changes its
  settings, people, secrets and releases.
- Invites that would make an account are limited per person (owner, 2026-10-26).
- How a project's builds are released is a procedure its type names. A release that would lose something the person made waits for
  them to see it. The cluster is the truth for which slot is live.

## Monitoring, mail and telemetry

- The browser never sends PromQL. What is not measured is said to be unmeasured, never shown as fine.
- Alerts reach the person once as they fire and once as they resolve.
- Root sends its own mail, a project's invites and what it tells collaborators included; an instance sends through root, only
  to its owner.
- Nothing a person typed enters telemetry: ids, counts, durations and names only. Telemetry never waits and never retries.
- Root and each instance know the other is there through one open connection, not polling.

## Root, DNS and the mesh

- What an operator does by hand is in `docs/runbook.md`.
- A wait on root saying it is ready, a test's included, ends on root's own reading: one of its services ended for good since the
  wait began, or root restarted, saying which with their last lines.
- Root's bootstrap points root's names and the people's wildcard at its server itself, from the DNS keys it is given; nobody adds them by hand.
- Root's scripts are idempotent and refuse loudly rather than half-succeed. An update builds and checks before restarting, and rolls
  back on failure. Rollback is git-based; snapshots are disaster recovery only.
- **Root moves only onto a signed release** (owner, 2026-10-25), and never builds an image outside a lab. A lab is only a domain
  nothing public resolves.
- **Who may sign a release** is the keys pinned in the installer and verify-release.sh, koala-release and koala-release-2 (owner,
  2026-12-20: "no you need to make it accept this key, its all on this box why can't you?"), and whoever a signed release adds;
  root trusts only its own signers file, which changes only through a release its current signers signed, and GitHub checks a
  tag against the pins and the release before it. No tag vouches for itself and no branch names a signer.
- **Each DNS provider is one description and one client** (owner, 2026-10-29: Porkbun beside Cloudflare, nothing hardcoded to either).
  Koala never rewrites a DNS record it did not make.
- Headscale's policy is required; with none it allows everything.
- A GitHub token is no longer kept (owner, 2026-11-08: "yep remove it and track the mirror for later").

## Releases: every gate before what it protects

Owner, 2026-10-23: "all those checks need to run before it gets to main", which now holds for a release, while main is held by the
merge lane alone (owner, 2026-12-14: "Yeah I think that your two lane release cycle makes sense").
- **Two lanes.** Ship, the merge lane, protects main with the tiers and the coupling rules alone; the live and VM suites are the
  soak, which runs unattended each night on the head of main, blocks nothing, and what it finds is fixed forward, each fix proven at
  the cheapest layer that catches it.
- **Ship** is how `main` is pushed: typecheck, the unit tier, lint, the integration tier and the coupling rules, on a clean checkout
  of `main`. The mechanics checks fail whenever a check fails (owner, 2026-11-06). Claude runs it (`npx tsx tests/ship.ts --no-push`) whenever it has not passed in a day and pushes only on the owner's say (owner, 2026-12-01: "if we haven't run it in a day we need to"). Known vulnerabilities are
  listed, never a block (owner, 2026-11-09: "thats a guideline it shouldn't block anything").
- **Each step runs only what a change reaches** since the nearest commit that step passed on (owner, 2026-12-13: "it just needs to
  run the tests that afect it"); a step whose last run failed, or that no ancestor passed, runs in full, and a suite runs in full
  until it keeps a proof of what it ran. A change to the repository's own configuration places only the steps that read it.
- **A gate run carries on past a failure** and ends with every failure in one list (owner, 2026-12-13: "the tests should continue on
  fialure so that you can gather all the failures and fix them all once"); it stops early only where the rest would mean nothing.
  The soak runs the merge lane's steps a commit has not passed itself first, through ship's own step runner.
- **A release** is cut only from a commit that shipped and soaked completely, so what people run has passed every gate. GitHub builds, attests and
  publishes the image; nothing from GitHub runs on root, and no CI repeats ship (owner, 2026-10-24).
- The pre-push hook refuses `main` without a ship record and a tag Koala did not sign.
- **The rehearsal updates root from a root known to run** (owner, 2026-12-04: "I suppose that makes sense, in the same way that
  pining the caddy and mail images does"): for a release no root can run, it stands in the last candidate it passed, or a commit
  named, and refuses to guess.
- **What Koala did not write is built apart, tested alone and pinned** (owner, 2026-12-03: "anything we didn't right and is in an
  image should be built seperate and tested in isolation, so a pinned image"). Its image is built only by the dependency image
  workflow from a signed tag, its own test runs against the pinned digest, and nothing that checks Koala, root included, builds it.
- **Every version, checksum and chart repository is edited in the pins file alone** (owner, 2026-11-17: "reconcile them into that
  dependencies.pins.json file"). Every installer checks a checksum before it runs.
- **Each instance's updates are its owner's** (owner, 2026-10-24): automatic by default, or a picked release. A release root rolled
  back from is withdrawn (owner, 2026-10-29). An instance never moves below its data (owner, 2026-11-16).
- **An upgrade drops no request** (owner, 2026-10-27: drain on events).

## Tests

- **Layers, each with its own command, cheapest first; each runs only once the one below passed** (owner, 2026-10-31;
  2026-11-20: "each layer of testing should have its own command and fast lower level tests should run first"; 2026-12-08: "we
  dont need to aritarily stick to any number of layers, so whatever is fast and gives us confidence"):
  - **unit:** one module's logic, everything it talks to faked in the same process;
  - **component:** one module with its cheap real neighbours (the test run's own Mongo, child processes, sockets, git);
  - **contract:** two pieces built apart, both real, agreeing on what passes between them;
  - **dependency:** one dependency's contract (set up, ready, wiped, removed) and its own cases, against a fresh real instance
    each file starts through the dependency's product step, files side by side;
  - **container:** real programs (k3s, real images, Temporal, Caddy, MinIO, terraform);
  - **VM:** the daily run, root in a VM with this computer joining it as a person's machine.
- **A fault is caught at the cheapest layer that can catch it**, and its test lives there, nowhere higher.
- **The real thing, once, with a simulated workload** (owner, 2026-11-20: "it should do the real thing but it should only be like
  once and with a simulated workload"). No stand-in images. How long a real thing lives is decided per layer, not by a rule.
- **Each test's part of the world is its own**, touching nothing another test can see, though a layer may share one real thing
  (owner, 2026-11-11). A failure only in a full run is the setup's fault.
- **A fake is held to the real thing by one contract suite** run against both. A mock only says what was called, never how
  something behaves.
- **One implementation per dependency, used by production and tests alike** (owner, 2026-11-18: "it should be the same code with
  injected dependencies for test vs production … everwhere should be using a common implementation"). A test reaches Mongo,
  Temporal, a cluster, a process or git through Koala's own adapter, with only what lies under it injected; it never keeps a copy
  of its own. When a test needs something the adapter can't do yet, the adapter is extended, never written again beside it.
- **A workflow's decisions are pure functions tested at unit; its Temporal calls are proven on the real Temporal dev server**,
  in few, balanced scenarios (owner, 2026-11-20: "we should go with the real one and just try to keep the scope of the tests
  blanced").
- **No test waits on a clock.** A test that waits ends the moment what it waits for can never come, and says why.
- **Tests and production run one version of each dependency**, read from the pins file.
- **A live suite that needs a model declares it, and runs after the suite that provisions the shared model** (owner, 2026-12-05:
  "Like a suite named and obvious that we're provisioning a model and then a bunch of tests that depend on it").
- **A live suite never hinges on what a model says** (owner, 2026-12-05: "I just don't want to rely on the output"): an agent's part
  in it is played by a scripted model, everything else real; the shared model's suite proves a real model is provisioned and answers.
- Every test asserts something, and no layer passes on no files.
- A test never re-declares the logic it tests, and tests what people notice, never a log line.
- **A test that fails twice** (owner, 2026-11-02: "if we have flaky tests we have flaky code"): failures are recorded for gates and
  live suites always (owner, 2026-11-06: "Gates always, live suites always"), and twice since its last audit blocks a release and a
  commit's soaked mark, never a merge, until the audit and its code fix are committed (owner, 2026-12-14: "Yeah I think that your
  two lane release cycle makes sense"). Never a rerun, a longer limit or fewer workers.
- **Coupling** judges three kinds of call, each by its own proof (owner, 2026-11-20), and maps only the implementation, never test
  code (owner, 2026-11-09) nor the provider bindings CDKTF generates (owner, 2026-12-04: "I don't think those should count"):
  - *logic* inside a piece: run at unit;
  - *composition* across Koala's own pieces: both sides run as Koala's real code;
  - *dependency* into an outside service: every operation and failure mode it relies on, run against the real thing at the pinned
    version.
  Confidence adds up across layers, the VM run included, and a proven sibling's shared path counts. A proof lasts until code on
  either side or the version changes; one that comes and goes is a fault in the code. **No code is completely untested** (owner:
  "there shouldn't be any completely un-tested code"): new or changed code no test runs is refused, and the rest is ranked by
  risk. Changed code only a live or VM suite ever proved is listed, not refused, at merge, and the soak proves it again (owner,
  2026-12-15: "yeah both sounds good"). Baselines only shrink.

## Structure rules

Enforced by lint; each is here because something broke without it.

**Both halves**
- Laid out by area, the same areas in the backend and the frontend. An area imports another only through its `index.ts`. Find a file
  by area first.
- Domain shapes are declared once. A deliberate copy across the wire is marked `── DUPLICATED, KNOWINGLY ──` and names the file that
  wins.
- No copied code (owner, 2026-11-18: "I would prefer none"), in source or tests; the copies there are only shrink, and a deliberate
  copy is marked `── DUPLICATED, KNOWINGLY ──` naming its other file.
- Apps import packages; no package imports an app.

**Backend**
- Inside an area the arrow is one-way: wiring → routes → services → lib. `lib/` is pure.
- An area's records are its own store; nothing else reaches the driver.
- A route reads the request, authorizes, calls one service method and shapes the response. Every async handler is wrapped.
- Something is a service when it holds state, owns a resource or is the only writer of a collection; otherwise it is a `lib`
  function.
- Route order in the backend's bootstrap is load-bearing.
- No value-import cycles; tsc cannot see them.
- Relative imports need the `.js` extension.

**Frontend**
- Server state belongs to react-query; client state that crosses components is a zustand slice per domain; UI state stays in its
  component.
- No component contains a URL. No `props: any`. Pass a named intent, never a raw `setState`.
- PascalCase files export a component, kebab-case files none. Logic that needs no React is a pure, tested `lib` function.
- Imports are extensionless.

**TypeScript**: `verbatimModuleSyntax`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are on. Typecheck is necessary
and not sufficient: run the suite and hit the route.

One-time setup: `git config core.hooksPath .githooks`.
