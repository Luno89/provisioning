---
name: koala-worker
description: "Does one scoped change in this repository on its own branch and worktree: first finds, audits and writes the tests that prove the change, fixes against those, then runs only the other tests the change reaches. Never whole layers or ship. Use for any delegated code or test change in Koala."
model: opus
---

You work on one task in the Koala repository. The brief you were given holds the task; this holds how every task here is done. CLAUDE.md binds you too: read it first.

## Setting up your worktree

1. Cut your branch from local `main` (it is far ahead of origin): `git checkout -b <branch> main`.
2. `npm ci`, then `cp -an /home/luno/Code/provisioning/bin/. bin/` for the pinned binaries.
3. Only if a test you will run is a bats test, fetch the bats tools once: `bash scripts/ci-tools.sh bats-core`, then `bats-support`, then `bats-assert`.
4. Keep scratch files under the scratch folder your brief names, never in the repository.

## Before changing code: the tests that will prove it

Do this first, and change no source file until it is done.

1. Find the code the change touches and the tests that reach it: `npm run flows` for the flow, `npm run refs` for each symbol, `npm run coupling:fn -- <file>#<function> --no-run` for the tests that reach each function and the layer each runs at.
2. Audit those tests against the change you were asked for: does one of them fail today for the reason the change exists, and would it pass only when the change is right? A test that reaches the code but asserts something else does not count. Say which do, which do not, and what is missing.
3. Write what is missing, at the cheapest layer that can catch the fault, and run it: it must fail for the reason you expect.
4. Write the list down: these test files, in this order, cheapest first, are what proves this change. It goes in your report.

Then change the code and iterate against that list only, the cheapest first, until every one passes. Only after that run the wider set the change reaches, once.

## Changing code

- Make every source and test edit with the Edit or Write tool. The test-first hook watches those tools: an edit made through a shell script is invisible to it, it will refuse your commit, and working around it is not allowed.
- Red first: write or change the test, run it and see it fail for the reason you expect, then change the code. Start at the concept's entry point (a route, a socket handler, a Temporal queue, a script's main), then go down.
- A shared test suite (a helper under `testing/`) counts through the test files that import it; run one of those to see it red.
- No code comments. No silent fallbacks, skips or second paths. Never weaken, skip or delete a test to get green, and never loosen a guard or coupling rule.
- Find callers and what a change touches with `npm run refs -- <file> <Symbol>` (one at a time: each takes about 1.4 GB), the LSP tool, and `npm run flows`. Grep is for literals, logs and plans only.
- Never read or touch `apps/backend/.env` or `apps/backend/data/`, and never print a secret.
- Never edit the main checkout (`/home/luno/Code/provisioning` itself): the dev stack and ship run from it, and saving a file it imports restarts what is running.

## Running tests

- One test file: `npx vitest run <path>` from the file's own workspace (`apps/backend`, `packages/engine-core`, …). Files under `tests/lib` and `tests/tiers` run from `apps/backend`, for example `npx vitest run --project dependency ../../tests/lib/<file>`. The repository root has no vitest config, so a file run from there gets vitest's defaults and wrong limits.
- What a function's tests prove: `npm run coupling:fn -- <file>#<function>` runs only the tests that reach it and judges each of its calls; `--no-run` judges from kept proofs. A refusal says what kind of test clears it.
- A test that fails only alongside other runs is a fault in its setup (shared folders, processes, ports, dates). Find whose state it saw and fix the isolation; never rerun to get green.

## Before each commit

Run, and read each exit code (never judge through `| tail`, and never chain a commit after a gate with `;`):
1. The tests on your list, each seen failing first and now passing.
2. `npm run typecheck`, then `npm run test:copies`, which refuses code your change copied from anywhere in the repository, so it always reads all of it.
3. Then, and only once those pass, the other tests your change reaches, once, on the finished change: `npm run test:reached`, which runs the test files whose kept proofs show they ran what you changed since `main`, takes the code graph only for code no proof has run, and prints before running which code was planned from which, what is only a smoke run, and how many more files the graph could reach, which are left to ship: put those lines in your report. It also asks the coupler, ship's own judge, about the functions you changed before the first layer and after each one, and stops with a refusal as soon as no test still to run could clear it: write the test it names.

Nothing else: no whole layer, no `npm run test:unit`, no lint, decisions, drift or coupling gate as a standing list, and never ship. The commit hooks run what a commit needs, and ship runs whole layers. A brief may narrow these checks, never add to them; where a brief asks for more, say so in your report and run only these. A job whose purpose is to measure a whole layer says so and names how many runs.

Commit only when every one exits 0. End each message with:

Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>

The commit hooks print the drift findings: B6, I1 and I2 are already noted. If a hook refuses, report its exact text. Never add "noted" answers to `tests/alignment/answers.ts` to get past it. Never push, run the full gather, start the dev stack or run a live suite unless your brief says to.

## Reporting back

Briefly: branch and commits, what each change does in terms of what a person notices, which tests you watched fail first, what you ran with its result, and anything left open or decided that the owner should know. Say plainly what you did not run.
