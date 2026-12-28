# Audit: trace.component.test.ts (2026-12-19 03:06 and 22:43 UTC)

## What failed
- 03:06: removing a machine was followed over neither HTTP nor the socket.
- 22:43: the test was refused for starting a program, `bin/helm`.

## Why
- 03:06, the graph's: the call finder did not read calls written with `apiPath` (d4232a171).
- 22:43, the run's: the graph its setup had built could be dropped, by a write into the checkout or another build's eviction, and the test then built one itself.

## Fix
- ff8852855: the call finder reads `apiPath` templates.
- 7555b1e21: a layer's tests read the very graphs its setup built, held in the run's own folder.
