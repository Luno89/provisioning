# CLAUDE.md

What every session in this repository needs. The rules for one area are in `.claude/rules/`, each loaded when a file it covers is
read; read the matching one yourself before planning work there. How the code carries a rule out lives in the code and its tests.
The owner's own words, with when, live in `tests/alignment/decisions.ts`, not here. When a change lands, add only the rule a future
change must respect, in a sentence, to the file for its area.

## What Koala is

A person's own Koala on their own machines. It deploys apps (vLLM, TabbyAPI, Odoo, WordPress, Nextcloud, Audiobookshelf, Open WebUI
and others) and runs agents that work on the person's projects.

- **Root** holds accounts and signs people in (it is the OpenID provider for everything else), routes addresses through its Caddy,
  runs the mesh (Headscale), sends mail and keeps the release catalogue. It keeps one k3s cluster of its own.
- **A machine** is one of a person's computers, added to their account at root, and is exactly one cluster: native k3s (needed for
  GPU passthrough) or k3d in Docker without it. It starts its cluster when something runs on it and stops it when idle. Its agent
  also runs coding agents (Claude Code, Codex, Gemini, Antigravity, Goose) over ACP. A cluster comes with a machine and goes with
  it; Koala makes no other kind.
- **An instance** is a person's Koala: the instance chart's pods on one of their machines. It serves one owner and the people the
  owner invites, and signs people in only through root.
- **A collaborator** is someone a project's owner invites by email. Root makes their account and signs them in to the owner's own
  Koala, limited to the projects they are on. The owner can also share one app on its own; that person reaches only the app.
- The hub and the pool are archived; `docs/archive-ledger.md` says where their code is.

npm workspaces: `apps/*` (backend, frontend, local-agent: the machine agent) and `packages/*` (engine-core, agent-engine,
context-engine, harness-types, cdktf-infra, provision, environments, coupling).

## Working with the owner

- Before asking the owner anything, find what they already said with `npm run said -- <words>` and quote it. Never restate a
  decision in other words.
- Product questions are settled first by the owner's rule: "always side with the user and whatever decision makes it easier and less
  invasive to them" (the user being whoever uses Koala).
- Each decision is recorded once in `tests/alignment/`, in the owner's words with when. A quote of the owner's in this file, a rule
  file or a plan must be in that register; `npm run decisions` holds the register to the transcripts. Plans live in `docs/plans/`.
- Before each development step run `npm run drift`. Every finding for the owner is asked before code and recorded as asked, or as
  noted with why. Ship refuses while one is neither. "Decided, not done" findings are the work list, not questions.
- **A change list comes from the coding tools, never from grep.** The `change-list` skill is the procedure: `npm run flows` for each
  affected flow from its frontend action to every way it ends, `npm run refs` and LSP for every symbol touched, tests included. Grep
  is for literals, logs and plans.

## Agent rules

1. **Zero half-implementations.** Every feature is implemented end to end: backend, persistence, API, UI, real-time events and
   tests. Each of these shipped in this repo and passed its tests:
   - a control the server never reads;
   - a fake that passes by construction;
   - canned tool handlers standing in for real ones;
   - an invented placeholder shown as real;
   - data kept only in memory when it is history the user comes back to;
   - a field sent in a shape its consumer silently ignores.

   Test doubles belong in tests.
2. **Ask when not sure.** If requirements, terms, trade-offs or boundaries are unclear, check the plans, the rules and the owner's
   words first, then ask with your reading in the question. Architectural decisions and UX shifts get the owner's sign-off. Bring
   proposals with their trade-offs, never "shall I".
3. **Live end-to-end verification.** Nothing is done on unit tests and typechecks alone: prove the user's flow against the running
   app through the real path. A run in a mock mode proves the mock. Say what was exercised live and what was not.
4. **No silent fallbacks.** No skip, fallback, "else the old way", guessed default for missing config, warn-and-carry-on, quiet
   degrade (CPU for GPU, missing as empty, an error read as "not running") or second path for one job without asking first. A missing
   dependency is an error with its reason or a state the person sees.
5. **Fix the model, not the symptom.** Find every place the same wrong model lives and fix them together. One path per job: a new
   feature that overlaps an existing one refactors it into one path.
6. **Map before code.** Read the flow map of the flow you change, and show the owner the flow before and after. Before each step the
   owner gets its exact list of changes and removals.
7. **Never weaken a test to get green.** No deleted test or suite, removed assertion, relaxed check, dropped gate step, grown coupling
   baseline or loosened coupling rule without the owner's yes. A test that fails is the code's problem; one that fails twice gets its
   audit and a code fix. A new test is watched failing first.

Also: no code comments; remove proven leftovers of an old model without asking (say so in the change list); never print or read
secrets.

## No deadlines

Nothing has a deadline: work ends when it finishes, fails for good, or is stopped.
- Activities heartbeat so a dead worker is noticed in a minute, and a slow one is never cut off.
- A wait ends on the thing it waits for or on a state that will never recover, never on a count of tries or a clock. That holds in
  tests too.
- Model calls, commands, sandboxes, builds, releases and people's answers wait as long as they take, unless the person set a limit.
- A model going in circles is asked again, not stopped, until it circles the same way twice.

## The dev stack

- `npm run dev` runs root (API :3002, web http://koala.localhost:5175, sign in there) and its host worker as processes on this
  computer. Your Koala is the instance chart's pods on this computer's k3s, running this checkout under a watcher, its backend on
  :30320 and its web at http://dev.localhost:5173. Port 3001 is not used.
- Dev runs as production does and is disposable: `npm run dev:reset` wipes everything it can without a password, and the next
  `npm run dev` builds it again. Only k3s's install, the join's sudo rule and the person as Tailscale's operator stay (`-- --all`
  removes k3s too). Nobody keeps their own Koala on it.
- **Everything hot-reloads, and a reload kills what is running.** Saving a file a worker imports restarts it, and a step that is not
  idempotent gets one attempt, so a save during a live run can fail the run. Wait for it to finish.
- Setting up a computer runs as the person. Only the exact commands that need root run under sudo, only for what is missing, each
  shown with why before sudo asks. No third party's script runs as root. Setup supports the Fedora and RedHat families, Debian and
  Ubuntu, each proven in its own container.
- Never touch `apps/backend/.env` or `apps/backend/data/`, and never drop the old `provisioning` database.

## Commits, ship and pushing

- Commit as work lands. **Push only on the owner's say.**
- `npm run ship` is how `main` is pushed. Run it with `-- --no-push` whenever it has not passed in a day.
- The live and VM suites are the soak (`npm run soak`), run by hand only when the owner asks. `tests/LAST-PASSED.md` shows when each
  last passed.
- One-time setup: `git config core.hooksPath .githooks`.

## Commands

`package.json` lists every script. What its names do not say:

- `npm run test` runs every layer in order (unit, component, contract, dependency, container, integration), then the live suites
  against the running dev stack, each only once the one before passed. Run one layer with `npm run test:<layer>`.
- One test file: `npx vitest run <path>` from its own workspace, never from the root; files under `tests/` run from `apps/backend`.
- `npm run coupling:fn -- <file>#<function>` runs only the tests that reach a function and says what would clear a refusal
  (`--no-run` judges from kept proofs).
- `npm run gate -- <step>` runs one ship step alone and keeps its pass for this commit.
- `npm run refs -- <file> <Symbol>` takes about 1.4 GB; run one at a time.
- Versions and checksums are edited in `dependencies.pins.json` alone, then `npm run pins:write`.
- `npm run test:<name>-live` runs one live suite; `ovh-live` is run by hand only.
