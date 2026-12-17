# pins.integration.test.ts failing twice

## What failed

- 2026-12-04 (`2026-12-04T18:04:33Z`, recorded on `31e32292b` in `734d99457`): `what the repository downloads > accounts for every image and chart repository the code names: a recorded use, or listed unpinned with why: expected [ Array(1) ] to deeply equal []`.
- 2026-12-16 (`2026-12-16T22:58:34Z`): the same assertion failed at `tests/lib/pins.integration.test.ts:16` with one unrecorded reference (`apps/frontend/src/test/tool-call-parsers.ts:15 vllm/vllm-openai:v0.32.0`).

## Why

Neither failure was flaky; `tests/lib/pins.integration.test.ts` deterministically scans `git ls-files` through `referencesIn` (`tests/lib/dependency-references.ts`) and compares every found image or chart repository against `dependencies.pins.json`. Each failure came from what was checked in:

- **2026-12-04 (scanner false positive):** `1c226e99a` added a PromQL subquery range `[1h:1m]` in `apps/backend/src/monitoring/lib/free-cpu.ts`. The `IMAGE` regex in `tests/lib/dependency-references.ts` matched `1h:1m` inside `[1h:1m]` as an unrecorded container image.
- **2026-12-16 (unrecorded image literal in a scanned test helper):** `b289187df` added `apps/frontend/src/test/tool-call-parsers.ts` with `const IMAGE = 'vllm/vllm-openai:v0.32.0'` on line 15. `SKIPPED` in `tests/lib/dependency-references.ts` excludes `*.test.*` and `/testing/`, not `src/test/`, so the unpinned `vllm/vllm-openai:v0.32.0` literal was scanned and rejected.

## Fix

- **2026-12-04 (`922e642b1`):** `referencesIn` in `tests/lib/dependency-references.ts` skips bracketed PromQL duration subqueries matching `PROMQL_DURATION` (`[1h:1m]`, `[30m:15s]`), held by unit tests in `tests/lib/dependency-references.test.ts`.
- **2026-12-16 (`45f0d12ba`):** `apps/frontend/src/test/tool-call-parsers.ts:15` replaced the unpinned `'vllm/vllm-openai:v0.32.0'` literal with `'test-vllm-image'`.

## What is left

`tests/lib/pins.integration.test.ts` remains a deterministic static check with no timers, polling, or shared state. Test helper folders outside `testing/` (such as `apps/frontend/src/test/`) stay scanned by `referencesIn`, so fixture image names there must either come from `dependencies.pins.json` or avoid unrecorded `repo:tag` literals.
