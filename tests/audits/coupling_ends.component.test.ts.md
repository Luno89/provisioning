# Audit: ends.component.test.ts (2026-12-15 06:35 and 2026-12-19 03:06 UTC)

## What failed
- 2026-12-15: the repository graphs it reads were not built for the run.
- 2026-12-19: 181 http edges where more than 350 are expected.

## Why
- 2026-12-15, the runner's: a rerun of part of the layer read only a workspace's optional setups, so the layer's `repo-graphs` setup was left out.
- 2026-12-19, the graph's: d4232a171 moved every call to `apiPath`, a tagged template the call finder did not read.

## Fix
- e6ac43fd0: a rerun of part of a layer starts every shared setup its files need.
- ff8852855: the call finder reads `apiPath` templates; 391 http edges after it.
