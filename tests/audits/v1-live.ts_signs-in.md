# Audit: v1-live.ts, signs-in (2026-12-18 17:44, 2026-12-20 06:39 and 09:43, 2026-12-28 00:32 UTC)

## What failed
The step expects Koala to ask for a first model, and it did not.

## Why
The run's world, each time: the Koala already had a default model, so it had nothing to ask. v1 is a person's first day and needs a fresh Koala. The run of 17:44 could
only say that a heading was not found.

## Fix
- 3809c844b: the suite stops at its first step on a Koala that is not fresh, naming the default model or the apps it found and `npm run dev:reset`. The three later runs
  ended there, in seconds, with that reason.
- Passed 2026-12-28 03:17 UTC, on a Koala reset just before.
