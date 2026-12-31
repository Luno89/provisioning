# Links are imports, not strings written twice

**Where it stands (2026-12-31):** decided, not built. Main holds none of it. The first step, the tests that read the whole
checkout always running at ship, is on the branch `feat/plan-knows-test-helpers`.

## Why

The plan that says which tests a change reaches follows imports and calls. Two places tied together by a string written in both
are invisible to it, so a change to one side does not run the tests of the other. The owner, 2026-12-31 (register,
`links-are-imports-not-magic-strings`): "we need a way to associate things like that accross, so string literals like that probably
shouldn't be allowed, no magic strings".

## What the audit of this repository found

- 18 kinds of string link. The fault that recurs most in the history is the same list or type written twice (app types written
  five times, agent tool lists that differed on 26 of 49 tools), then HTTP paths, then settings names.
- A blanket "no string literals" rule would mostly flag status and kind comparisons the compiler already checks through union
  types. The rule names kinds of link, one at a time.
- About 25 tests sweep an open-ended set of files (every tracked file, every workflow, every store). No constant fixes these: any
  new file can break them.
- Stale links found on the way: `apps/backend/src/instances/lib/dev-split.ts:118` names `npm run dev:split`, which does not exist;
  `packages/cdktf-infra/app-stack.ts` reads 8 settings nothing sets; `semgrep.toml`, `headscale/config/config.yaml` and
  `.gitleaksignore` name files that are gone.

## What outside practice says

There is no adopted "no magic strings" tool. Three moves are used together: make the string a symbol that is imported; where one
side cannot import (YAML, shell, Helm), generate one side from the other or declare the file as an input; keep it so with lint
against a count that only shrinks. A marked type is the only pattern where the compiler itself refuses the bare string. A check
over the whole repository belongs in an always-run step, or is made unnecessary once both sides import one definition.

## The three remedies

1. **Both ends are TypeScript**: one definition in a module both import, a marked type where a bare string must be refused, and a
   lint rule that refuses the literal outside that module, landing with today's count held and shrinking from there.
2. **One end is not TypeScript**: a typed module generated from the one source (`npm run pins:write` for the pins), or an edge
   the graph reads from the other file, as it already does for the chart's settings.
3. **A test that sweeps an open-ended set of files**: it becomes a lint rule over each file, or says what it reads so the plan
   can use that, or always runs at ship.

A shared constant reaches both sides' tests when the name changes. When a sender stops sending or changes what it sends, only an
edge in the graph reaches the hearer's tests; the edges stay.

## Order

1. **The plan stops misleading workers.** The tests that read the whole checkout are named in one place and always run at ship;
   a test that names a file by path reaches that file's changes wherever the test lives. On the branch now.
2. **Each sweeping test says what it reads**, in its own file, and a check refuses one that reads repository files without saying
   so. This replaces the list of step 1.
3. **Lists and types written twice move to `engine-core`**, app types first (26 names, `appType: string` nearly everywhere), then
   the copies no type test holds. New "duplicated" markers are refused with a count that only shrinks.
4. **The cheap TypeScript pairs, a lint rule each**: Temporal signals and queries (about 10 names), socket events (about 41 names
   not yet constants), service addresses in the cluster (about 20 places).
5. **Images, charts and versions**: `pins:write` also writes a typed module; the about 165 literals in TypeScript import it, and
   the TypeScript half of the pins sweep becomes that lint rule. Shell and YAML stay as they are, held by `pins:write --check`.
6. **Settings between the backend and CDKTF** (about 100 names) become one typed interface both import.
7. **Edges the graph lacks**: compose and script settings read by the backend, and a Koala's calls to root.

Each step is its own branch, test first, with the lint rule's own test in `tests/lint/`.

## Not doing

Constants for page text and `data-testid` quoted by the live suites, Mongo collection names, and permission actions: the first is
not worth it, the others are already typed or local.

## Sources

The audit's full tables, as its worker reported them on 2026-12-31, are in `no-magic-strings-audit.md`. The outside research
was read through a summarising tool; its quotes and version numbers are to be checked at their sources before they are relied on.
