# world-builder-live failing twice

## What failed

- **2026-12-14 18:27:** exited with code 130.
- **2026-12-15 04:51:** stopped by SIGINT.

## Why

- Both runs were stopped by hand with SIGINT. The agent building the world builder stopped the second one on purpose, to test cleanup on interrupt. Neither is a failure of the code under test.
- What the second run did show before it was stopped: on a root booted from a kept stage, root's Temporal refused root's backend with PERMISSION_DENIED.
  - After a boot, Docker can start Temporal before the container that serves its keys.
  - A Temporal started that way refuses every token.
  - That is a real fault in root's compose setup, not in this suite.
- That run also showed that the suite runner (tsx) killed a suite with SIGKILL 30 ms after relaying the signal. That is why Ctrl-C left a VM running.

## Fix

- The owner dropped the kept-stage design this suite tests (2026-12-14: "snapshots doesn't make sence on a moving target"), so the suite goes with the world builder's stage keeping.
- The two real faults it found are fixed with red tests on branch `world-builder`, commit 65a118f77, and are taken onto main as their own commits:
  - Temporal reads its keys from the mounted file;
  - suites start with `node --import tsx`.

## What is left

Bringing those two fixes onto main from 65a118f77. Until then, a root that reboots can still start Temporal before its keys.
