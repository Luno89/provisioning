# Audit: ci-tools.integration.test.ts (2026-12-18 19:11 and 21:58 UTC)

## What failed
Both times a caller of the concurrent download exited 0 and had printed nothing.

## Why
The test's, not the script's: its own copy of spawn read a caller's output when the process exited, and Node may say `exit` before the pipe is drained. It came with load.

## Fix
- cc8d110ab: the test runs its callers through Koala's process adapter, which gives the result once the program's streams have closed. Two more tests with a copy of
  their own were moved with it.
