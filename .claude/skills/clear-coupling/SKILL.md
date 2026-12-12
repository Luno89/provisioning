---
name: clear-coupling
description: Use when npm run test:coupling or ship refuses code ("runs only at container; its logic needs a unit test", "no test runs it", a surviving fault), when asked whether a function is tested enough, or before calling new code done. Finds what proves a function, what kind of test would clear a refusal, and writes it at the cheapest layer.
---

# Clearing a coupling refusal

The coupler judges every call a function makes by its own proof:
- **logic** inside a piece must be run at unit;
- **composition** between two of Koala's pieces must be run with both sides as Koala's real code;
- **dependency** into an outside service must be run against the real thing at its pinned version.

A proof is kept per test file, stamped with the files it ran and the versions it ran against, and goes stale only when one of those changes.

## Steps

1. **See the verdict for the function alone:** `npm run coupling:fn -- <file>#<function> --no-run`. It lists each call, whether it is proven, at which layer and by which test file, and, when refused, what kind of test clears it. Drop `--no-run` to run the tests that reach it first.
2. **Pick the cheapest layer that can catch the fault**, from the refusal's "cleared by": logic gets a unit test of what the function decides, with what it calls faked in the same process (reuse the fakes in `testing/` folders and `tests/lib`; a fake must be held to the real thing by a contract suite). A dependency gets a test against the real service through Koala's own adapter.
3. **Test what a person notices**: the outcome, the record, the message. Never a log line, and never re-declare the logic under test.
4. **Red first** (see the koala-worker agent's rules), then run the file alone so its proof is kept, then `coupling:fn` again.
5. When the refusal is a wiring line only the running app reaches, it is proven by a live suite recorded with `COUPLING_LIVE=1`; say so rather than writing a test that only runs the line.

## Never

- Grow `untested.json` or any baseline, or loosen a rule, to clear a refusal.
- Write a test whose only purpose is to execute a flagged line.
