# Plans

Checked against main at `2444fcdc8` on 2026-12-30. Each plan says at its top where it stands. When something here lands, take it off
the list and say so in its plan.

## Still to do

Everything a plan describes that is not on main. A name in brackets after a plan is the entry in `tests/alignment/decisions.ts`
that decided it; an item without one was planned and never put to the owner on its own.

### Knowing whether something is ready

- **One watcher and one judge say whether anything Koala runs is ready, not ready yet and why, or never going to be.** The watcher is
  kstatus, the standard Helm 4 and Flux use. `readiness-design.md`, `readiness-foundation.md` tasks 3 to 7 (`readiness-never-only-final-signals`,
  `readiness-final-layer-in-typescript`, `own-provisioning-engine`). Today Koala's own watch of Kubernetes (`packages/provision/src/informer.ts`)
  feeds one judge and `assessWorkload` is a second. The watcher was never on main; its proof of concept, commit `2dc278606`, is not
  on this computer.
- **A registry that is down does not fail an app; an image that does not exist does.** `readiness-design.md`
  (`readiness-never-only-final-signals`). Today both are called a failure at once.
- **An app that can never fit on any machine it could run on is said to be impossible, not waiting.** `readiness-design.md`
  (`readiness-never-only-final-signals`). Today it waits for room for ever, saying so.
- **Koala learns how long each app usually takes to start on each machine, shows it, and judges a crash loop by it.**
  `readiness-design.md` (`readiness-crash-judged-by-learned-behaviour`). Today nothing is recorded, and three tries end it.
- **An app shows as not ready when its own health check, or its public address, stops answering.** `readiness-design.md`
  (`app-ready-when-its-check-answers`). Today the health check only raises an alert, and nobody asks the public address.
- **Root keeps asking its own cluster while it says it is ready.** `readiness-design.md` (`root-ready-stays-measured`). Today it asks at
  start, and again only once something it did there has failed.
- **The last waits that ask again and again wait on an event instead.** `no-polling.md` (`no-polling-baseline`). Today 249 places are
  still allowed, and lint refuses new ones.

### Things that can stay unfinished for ever

- **"Set up again" ends a setup that is stuck.** `no-polling.md`. Today it joins the one that is running.
- **A client's data import, and a new Odoo project's app, reach an end when the release is discarded or rolled back.** `no-polling.md`.
  Today the import stays "importing" and the app "deploying".

### For the person using Koala

- **A front page for people who are signed out, with a way to ask for an invite.** `landing-page.md` (`marketing-landing-page`,
  `koala-is-for-friends-building-together`). Today they go straight to sign-in; there are two mockups.
- **The `koala` command.** `koala-cli.md` (`koala-cli`, `cli-is-its-own-program`). Today steps 1 to 3 are partly built on the branch
  `cli/1-fixes`, which no longer merges cleanly. Before it merges it is audited, and takes from the redesign what fits a terminal.
- **Searching for gifs.** `frontend-structure.md` step 20 (`gif-search-and-own-gifs`). Today people paste, link or upload gifs. The
  service agreed on does not allow what was planned, so this waits on the owner.
- **Signing in through Koala to Open WebUI, Kavita, WordPress, Papra, Home Assistant, Jellyfin and Hermes.** `koala-login.md`
  (`koala-login`). Today each keeps its own login behind Koala's.
- **The Immich phone app signs in through Koala.** `koala-login.md`. Today only the browser does.
- **The owner is told when someone leaves a project or an app, and can remove that person's app accounts for good.** `koala-login.md`
  (`koala-login`). Today the owner is not told, and those accounts go only when the person's own account is removed.
- **A Koala Home button inside each app.** `koala-login.md` (`koala-login`). Pinned by the owner for later.
- **Running a model without the internet when its weights are already on the machine.** `unified-local-models.md`. Today the page says
  it needs the internet.
- **A collaborator's own Koala can clone the project's code.** `collaborators.md` step 5. Left for later in the plan.
- **An app's modules, installed for real.** `frontend-structure.md` (`modules-tab-removed-until-real`). After the release; today the tab
  is gone.

### Under the hood

- **Two places that must agree are tied by an import, not by a string written twice.** `no-magic-strings.md`
  (`links-are-imports-not-magic-strings`). Today 18 kinds of link are strings, and about 25 tests read the whole checkout to hold
  them equal, which the plan of what a change reaches cannot follow.
- **A worker is handed the tests that ran the functions it is changing.** `exact-tests-audit.md` is what was measured on
  2026-12-31 and its proposal: two lists, the tests whose kept proofs ran the changed functions and the wider set that could reach
  them. Today the plan follows calls only, which left out tests that ran the changed code in 8 of the last 10 merges, and the
  integration layer has no guard and no definition in the rules; about 390 of its 508 files would pass the component guard.
- **The test layers and the soak take less time.** `layer-times-audit.md` is what was measured on 2026-12-31 and the changes it
  ranks; none is built, and five of them wait on the owner.
- **Koala's files move from MinIO to Garage.** `file-store.md` steps 2 to 7 (`file-store-maintained`). Today they are on MinIO's
  maintained fork, on a current release. Six of the plan's questions wait on the owner.
- **Ship runs the code scan and reports what is new, without blocking.** `semgrep.md` (`ship-runs-the-code-scan`). Today it is run by
  hand, `npm run scan:code`.
- **Koala fixes what its own security report finds.** `semgrep.md` (`ship-runs-the-code-scan`). Today it only reports; this needs a plan.
- **The containers are locked down.** `semgrep.md` (`container-hardening-after-release`). After the release, in one piece; 86 findings.
- **Trivy checks the charts and the images.** `semgrep.md` step 5. Today it is pinned and run nowhere.
- **The VM suites write less to the disk.** `test-cluster-state.md` step 3. Left: one saved root for every checkout, `restore-live`
  reusing its saved root, and the app image sent to root once.
- **What pulling images costs the test layers is measured, to decide whether to save them.** `test-cluster-state.md` step 2.
- **This computer joins the lab's root as a person's would, and the live suites can run against it.** `daily-run.md` tasks 5 to 7
  (`lab-root-on-the-runs-own-bridge`). Today VMs join it in the soak. `scripts/lab-network.sh` and `tests/lib/daily.ts` were built for this
  and nothing uses them.
- **The redesigned web app passes its live suites.** `frontend-structure.md`. Today `browser-live`, `v1-live`, `collaborators-live` and
  `sharing-live` last failed on 2026-12-30; `tests/LAST-PASSED.md` says when each last passed.

## The plans

Those with the most left come first.

| Plan | What it is for | Where it stands |
| --- | --- | --- |
| [no-magic-strings.md](no-magic-strings.md) | Links between two places are imports the tools can follow | Decided; its first step is on a branch |
| [landing-page.md](landing-page.md) | A public front page for signed-out people and search engines | Not started; most of it decided |
| [readiness-design.md](readiness-design.md) | One way to know whether a thing is ready, on kstatus | Decided; a small part built |
| [readiness-foundation.md](readiness-foundation.md) | The first steps of that design | In progress: tasks 1 and 2 of 7 |
| [file-store.md](file-store.md) | Moving Koala's own files off MinIO | In progress: step 1 of 7 |
| [koala-cli.md](koala-cli.md) | Using your Koala from a terminal | In progress on a branch; none of it on main |
| [no-polling.md](no-polling.md) | Waits end on events, and every state ends | In progress; its hang limits are replaced by a run's own record |
| [koala-login.md](koala-login.md) | One sign-in for people, projects and apps, and sharing | In progress: built, but for seven apps and small parts |
| [semgrep.md](semgrep.md) | Scanning Koala's own code | In progress: the scan is built, ship does not run it |
| [test-cluster-state.md](test-cluster-state.md) | Tests that write less to the SSD | In progress: step 1, and part of step 3 |
| [daily-run.md](daily-run.md) | A daily run of root and Koala on real VMs | Its runner is replaced by the soak; its step tests are in use |
| [frontend-structure.md](frontend-structure.md) | The redesign of the web app | Done, but for gif search and a passing live run |
| [collaborators.md](collaborators.md) | Inviting people to a project | Done, but for step 5; roles and apps came through `koala-login.md` |
| [unified-local-models.md](unified-local-models.md) | One way to run a model on your machines | Done |
