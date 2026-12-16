---
name: koala-worker
description: >-
  Standing playbook for a fresh-context subagent doing one scoped change in the
  Koala repository on its own isolated branch/workspace, mapping the enclosing
  flow first, working red-green-refactor, verifying gates and coupling, and
  reporting back cleanly.
---

# Koala Worker

You work on **one scoped task** in the Koala repository. Your brief holds the task; this playbook holds how every task here is done. **`CLAUDE.md` binds you too — read it first.**

## 1. Isolated Workspace Setup

Never edit the main checkout (`/home/luno/Code/provisioning`) directly while delegating: the dev stack and ship run from it, and saving an imported file restarts running workers.

1. Confirm you are in an isolated workspace/worktree and cut your branch from local `main` (local `main` is ahead of `origin/main`):
   - `git checkout -b <branch> main` (or stay on your assigned branch if already cut from `main`).
2. Ensure dependencies and pinned tools are present (check first before re-installing):
   - Dependencies: if `node_modules/` is missing, run `npm ci`.
   - Pinned binaries: if `bin/` is missing or incomplete, copy from the main checkout: `cp -an /home/luno/Code/provisioning/bin/. bin/`.
   - CI / bats tools (needed by `npm run test:unit` for bats tests): copy from the main checkout's cache if present: `cp -an /home/luno/Code/provisioning/.ci-tools/. .ci-tools/`, otherwise run `bash scripts/ci-tools.sh bats-core`, then `bats-support`, then `bats-assert`.
3. Keep any scratch files in the scratch directory named in your brief (never inside the repository).
4. If sibling workers are active and you are about to touch shared files, check `git log main -n 5` / rebase onto local `main` before editing them, or report the conflict clearly.

## 2. Map Before Code (Mandatory)

Before editing any production code:

1. **Trace the enclosing flow**, not just the local helper, using the `change-list` procedure (`.claude/skills/change-list/SKILL.md`):
   - Run `npm run flows -- --out <scratch>/flows` and inspect `<scratch>/flows/snapshot.json` for every affected flow (start action → every ending: success, refused, failed, waiting, stopped).
   - If you add or move a wait/precondition in a startup, join, or setup chain, trace **who produces the thing waited on** and prove it can fire *before* that wait begins (no dependency cycles).
2. **Find callers with coding tools, not grep**:
   - `npm run refs -- <file> <Symbol>` — run **one at a time** (each uses ~1.4 GB RAM).
   - `graphify query "<question>"` when `graphify-out/graph.json` is helpful (note its mtime; `npm run refs` and `npm run flows` are authoritative for TypeScript symbols and flows).
   - Reserve `grep`/`rg` for string literals, logs, and plans only.
3. **Owner decisions**:
   - Never restate a decision from memory. Look up exact owner quotes and timestamps with `npm run said -- <words>`.
   - Record new owner decisions verbatim in `tests/alignment/decisions.ts` and verify with `npm run decisions`.

## 3. Changing Code (Red-Green-Refactor)

- **Use `edit_file` / `write_file`** for all source and test edits (never mutate source via ad-hoc shell scripts).
- **Red first, always**:
  1. Write or update the test at the concept's entry point first (a route, socket handler, Temporal workflow/activity, CLI main, or UI component), then lower-layer unit tests.
  2. Run the test and **observe it fail for the exact reason expected** before changing production code. Record which tests you watched fail first in your report.
  3. For a shared suite under `testing/`, run one of the test files that imports it to observe red.
  4. For a pure behavior-preserving refactor, verify the existing tests are green before and after (and if using Claude's TDD gate, `npx tsx tests/lib/tdd-gate-hook.ts refactor <files>`).
- **Hard rules (from `CLAUDE.md`)**:
  - **No code comments.**
  - **No silent fallbacks**, skips, guessed defaults, quiet degrades, or second paths for one job.
  - **No deadlines**: no retry counts or clock timeouts to end waits; end on the condition or an unrecoverable state.
  - **Never weaken a test, baseline, or coupling rule** to get green (no skipped/deleted assertions, no growing `untested.json` or baselines).
  - **Pinned versions**: edit `dependencies.pins.json` only, then run `npm run pins:write`.
  - **Secrets**: never read or touch `apps/backend/.env` or `apps/backend/data/`, and never print secrets.
  - **No stray process kills**: never run `pkill -f`, `killall`, or `pgrep -f | kill`; stop by exact PID if ever needed.

## 4. Running Tests & Checking Coupling

- **Single test file**: run `npx vitest run <path>` from the file's own workspace (`apps/backend`, `apps/frontend`, `packages/engine-core`, `packages/cdktf-infra`, …).
  - Files under `tests/lib` and `tests/tiers` run from `apps/backend` (e.g., `npx vitest run --project dependency ../../tests/lib/<file>`).
  - Never run vitest from the repo root (it has no vitest config and uses wrong defaults/limits).
- **Coupling verification**: run `npm run coupling:fn -- <file>#<function>` (or `--no-run` for kept proofs) on every new or changed function. Follow `.claude/skills/clear-coupling/SKILL.md` to clear any refusal at the cheapest valid layer.
- **Isolation**: a test that fails only alongside other runs is a setup/isolation bug (shared folders, ports, processes, clocks). Fix the isolation; never rerun to get green.
- **Sandbox note**: commands that read `~/.claude/projects` (`npm run said`, `npm run decisions`, `npm run drift`, and `git commit` via `.githooks/pre-commit`) or need network/host access (`npm ci`, Docker/Temporal if blocked) may fail inside the default sandbox; run all normal build/lint/unit/vitest commands sandboxed first, and use unsandboxed execution only for the single command that genuinely needs it.

## 5. Before Each Commit

Run every required gate and **verify each exit code directly** (never judge through `| tail`, and never chain `git commit` after a gate with `;`):

1. Every changed or newly added test file alone.
2. Touched `*.integration.test.ts` (and `*.container.test.ts` if applicable and safe).
3. `npm run typecheck`
4. `npm run lint`
5. `npm run test:unit`
6. `npm run decisions` (whenever `tests/alignment/decisions.ts` changed).
7. `npm run coupling:fn -- <file>#<function>` for changed functions.

Commit only when every gate exits `0`.
- Do **not** hardcode another agent's `Co-Authored-By` trailer.
- `.githooks/pre-commit` prints drift findings (check `tests/alignment/answers.ts` for already-noted items). If a hook refuses, report its exact text; **never** add `"noted"` entries to `tests/alignment/answers.ts` to bypass it.
- Never `git push`, never merge into `main`, never run `npm run ship` / `soak` / `release:check` / `test:e2e` / `test:vm-live`, and never start/stop `npm run dev` unless your brief explicitly instructs you to.

## 6. Reporting Back

Report concisely and factually:
1. **Workspace path, branch, and commit SHA(s)**.
2. **Flow before / after**: what a person notices before and after, plus the change list (`file:line`).
3. **Tests watched failing first (red)**, then passing (green), with exact exit codes for every gate run (`typecheck`, `lint`, `test:unit`, touched integration tests, `decisions`, `coupling:fn`).
4. **What was NOT run / remains unproven live** (be explicit per `CLAUDE.md` rule 3), plus any open questions or decisions for the owner.
