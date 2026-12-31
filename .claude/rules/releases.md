---
paths:
  - "tests/ship.ts"
  - "tests/soak.ts"
  - "tests/release*.ts"
  - "tests/gate-check.ts"
  - "tests/lib/**"
  - ".github/**"
  - ".githooks/**"
  - "docker/**"
  - "dependencies.pins.json"
  - "scripts/pin*"
  - "scripts/deps*"
  - "scripts/root-node/*release*"
  - "scripts/root-node/update.sh"
---

## Releases: every gate before what it protects

- **Two lanes.** Ship, the merge lane, protects main with the tiers and the coupling rules alone; the live and VM suites are the
  soak, which runs on the head of main (each night once `npm run soak:schedule` has installed its timer), blocks nothing, and what
  it finds is fixed forward, each fix proven at the cheapest layer that catches it.
- **Ship** is how `main` is pushed: typecheck, the unit tier, lint, the integration tier and the coupling rules, on a clean
  checkout of `main`. The mechanics checks fail whenever a check fails. Claude runs it (`npx tsx tests/ship.ts --no-push`)
  whenever it has not passed in a day and pushes only on the owner's say. Known vulnerabilities are listed, never a block.
- **Each step runs only what a change reaches** since the nearest commit that step passed on; a step whose last run failed, or
  that no ancestor passed, runs in full, and a suite runs in full until it keeps a proof of what it ran. A change to the
  repository's own configuration places only the steps that read it.
- **A gate run carries on past a failure** and ends with every failure in one list; it stops early only where the rest would mean
  nothing. The soak runs the merge lane's steps a commit has not passed itself first, through ship's own step runner.
- **The soak runs in a memory group of its own, started by a small process outside it that records how it ended**
  (`tests/lib/own-group.ts`, `tests/soak-recorder.ts`), however it is started. That process loads all it needs before the soak
  starts and does no other work. Without the memory watchdog, or where the computer cannot make a group, the soak says so, keeps
  it on the commit's record and runs; it refuses only when a systemd that is there fails.
- **A release** is cut only from a commit that shipped and soaked completely, so what people run has passed every gate. GitHub
  builds, attests and publishes the image; nothing from GitHub runs on root, and no CI repeats ship.
- The pre-push hook refuses `main` without a ship record and a tag Koala did not sign.
- **The rehearsal updates root from a root known to run**: for a release no root can run, it stands in the last candidate it
  passed, or a commit named, and refuses to guess.
- **A dev or test image is built only when what its build reads changed**: a commit's image is found by the key of those files
  and reused under the commit's tag, and a build says whether it built or reused. The Dockerfile downloads before it copies the
  source, so a source change downloads nothing. Every build goes through `builtImage` (`tests/lib/app-image.ts`), which removes
  the cached steps it replaced.
- **Ship, the rehearsal and the soak end with the sweep, passed or failed** (`npm run images:sweep` by hand, `-- --dry-run` to
  only see it): images Koala built here, cached steps of its Dockerfile a newer build replaced, what the dev registry holds that
  nothing pulls, VM disks a newer one replaced and what gone test runs left. It never takes a downloaded image, a pull-through
  cache or another project's build cache.
- **What Koala did not write is built apart, tested alone and pinned**. Its image is built only by the dependency image workflow
  from a signed tag, its own test runs against the pinned digest, and nothing that checks Koala, root included, builds it.
- **Every version, checksum and chart repository is edited in the pins file alone**. Every installer checks a checksum before it
  runs.
- **Each instance's updates are its owner's**: automatic by default, or a picked release. A release root rolled back from is
  withdrawn. An instance never moves below its data.
- **Root never moves below its data either.** A change to stored data that an earlier release cannot run is named in
  `apps/backend/src/platform/one-way-changes.json` and given a check of whether a database has it
  (`apps/backend/src/scripts/can-go-back.ts`); a name is never removed. Before any code is swapped, the release root holds
  is asked about the release it would move to, and a no refuses the move, or a failed update's rollback, with the reason.
  An index an earlier release makes under Mongo's default name is never made with other options under that name.
- **An upgrade drops no request**: it drains on events. Koala starting never applies or restarts a person's app whose running pod
  already carries what its sign-in needs.
