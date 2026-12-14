# shell-trace.integration.test.ts failing twice

## What failed

Both failures were in the same test, "every test that runs one of Koala's scripts > runs it through shell-trace, so its lines count as covered".

- **2026-12-04 18:04.** It named one test file that started a shell on a script without the tracer. The rule did its job: the file was moved onto `runScript`, and the rule passed in every gather after that, up to 2026-12-14.
- **2026-12-14 08:53, on 0abaf507f.** It named `tests/lib/gate-since.component.test.ts`, `tests/lib/gates.test.ts` and `tests/lib/script-runs.test.ts`. None of them runs a script. Each holds the text of a file that does, such as `"spawnSync('bash', ['scripts/root-node/update.sh'])"`, and hands that text to the gates' script placing to prove it places `update.sh`.

## Why

The rule found a test that starts a shell by matching the test file's raw text against `spawn|spawnSync|execFile|execFileSync('sh'|'bash'`. It could not tell a call in the code from the same characters inside a string. The script-placing tests that came with the gates' run-only edges (2026-12-14) are made of exactly such strings.

Nothing here is flaky. Both runs failed on what the code was: the first on a real offender, the second on the rule reading text as code. The matching also had a blind spot the other way: a call written with double quotes, `spawnSync("bash", …)`, was never seen.

## Fix

`startsAShell` in `tests/coupling/shell-trace.ts` reads a test file's syntax tree. A test starts a shell only through a call expression to `spawn`, `spawnSync`, `execFile` or `execFileSync` whose first argument is the literal `sh` or `bash`, in either quote. A string holding such a call is a string. The rule is otherwise unchanged: a test that names one of Koala's scripts and starts a shell must run it through shell-trace.

Its own test, written first and watched failing ("startsAShell is not a function"), proves four cases:

- a real call with single quotes counts;
- a real call with double quotes counts;
- the same call inside a fixture's text does not;
- a call starting node does not.

## What is left

The rule still finds a script by its name in the file's text (`scripts/….sh`, `ROOT_NODE`). A file that names a script only in a fixture string and also starts a shell for some other reason would still be asked to use the tracer. None does today. If one does, the rule should take the script from the call's own arguments, as the gates' `codeRuns` does.
