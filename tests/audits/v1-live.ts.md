# Audit: v1-live.ts (2026-11-14)

## What failed
v1-live, the v1 story end to end on the dev stack and this computer's 3090s, failed every run from 2026-11-13 until it first
passed on 2026-11-14 (62726b50d). Each run failed at a different, later step, and each failure had its own cause in the code or in
the suite. None was timing.

## The causes, each fixed
1. **The signed-out page**: the socket opened before anyone signed in and answered 400, and the signed-out `/api/auth/me` 401 was
   counted as a page error. The socket is made with `autoConnect: false` and connected once someone is signed in (6cb3b2227);
   the browser suites share one page watcher that expects only that 401 (980d8db73).
2. **My Machines' GPU line read after leaving the page** (a suite bug, 43068724c).
3. **The suite deleted the owner's project channel** (2026-11-13): `/#/chat` reopened the owner's latest chat, the suite chatted
   there and deleted every conversation it chatted in, and it retired the memories of every `memory-*` run since it began. The
   channel was restored from Mongo's oplog with the owner's yes. Now every suite on the dev instance records only what it made
   (`tests/lib/made-here.ts`): v1-live opens a New chat of its own, takes its id from the response that made it, removes only that,
   forgets only its own runs and its chat's keeper runs, and ends by checking the owner's conversations and default model are as
   they were (dc4c0e86d, 84f686009). gpu-live, app-sign-in-live, odoo-release-live and checks-live got the same guard.
4. **The NVIDIA device plugin crash-looped under CDI alone** ("Driver Not Loaded"), so the node advertised no GPU, and readying
   said ready because the old plugin still advertised them. The plugin runs under k3s's nvidia runtime while apps' pods get GPUs
   by CDI, the join installs the full toolkit, and readying waits for the applied plugin's own rollout (7a6f732c5).
5. **An unhandled wait crashed the run past its clean-up**, leaving its vLLM deployed and the owner's default on it: a
   `waitForResponse` started before a click that never sent its request rejected while nothing awaited it. Each click is now awaited
   together with the response it causes (84f686009); the owner's default and deployments were put back by hand.
6. **vLLM v0.32.0 refused every Koala chat turn**: `"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser`.
   vLLM was deployed without tool calling by default. Tool calling is now on by default with the parser chosen from the model's
   family, and a model served without it cannot be made the default and is refused before a turn reaches it (23d41b936).
7. **The model's window could not hold Koala's chat opening**: at 4096 and then 16384 tokens vLLM refused the prompt itself. The
   model call now leads with the window, what the turn needs and the fix (fa1ad9fcc); the suite serves Qwen2.5-0.5B-Instruct's full 32768. That Koala's opening is over 16k tokens is
   open for the owner (`~/.claude/plans/decisions-2026-11-14-open.md`).

## On the first fresh dev stack (2026-11-15)
The first runs after `dev:reset`, as a new owner on a new root, failed three times, each on something a stranger's first Koala
would hit:
8. **This computer showed offline on My Machines, its agent never told where its Koala was.** The install finished while root
   restarted under its watcher, and the machine told root `ready` once, with no second try, so root kept the instance installing
   until a self-upgrade check-in reported it ready. That check-in, in turn, changed the status without telling the person's
   machines, who were told only when an instance connects to root. The machine now tells root each state until root hears it,
   waiting out a lost connection or a 5xx on the layer's backoff (0706d8b6c), and root tells the owner's machines whenever a
   report changes the instance's status (cbe2ab1d0).
9. **A fresh owner is asked for a first model**, and that dialog, whose rows name the machine, covered My Machines; the suite's
   card locator matched it. The suite now sees the dialog and puts it off, as a person deploying their first model does (056a3e471).
10. **Every vLLM app showed "Down: it does not answer" while it answered.** Its probe asked `/`, where vLLM serves nothing, and the
    fresh stack's Prometheus read the probe (the old stack's never had, so the page showed the record's state). The probe asks
    `/health`, as its readiness does (056a3e471). TabbyAPI's has asked `/health` since 6802236e6.

## On the second and third fresh dev stacks (2026-11-16)
11. **My Machines showed this computer twice, once offline.** The first `npm run dev` after a reset stopped at the join's first
    sudo prompt, which came minutes after it started and timed out unanswered. Root had already made the machine when the join
    traded its code, and `machine.json`, which running the command again reads to replace that machine, was written only at the
    end, so the second run added a machine beside the ghost. The suite took the first card by name. The join now keeps
    `machine.json` as soon as root answers, so a join stopped at any later step is replaced, never doubled; dev counts this
    computer joined only once the agent's service is installed, and asks for sudo at its start, before anything else, keeping it
    until the join ends (61147cfab).
12. **The owner's default named a model that was gone.** Koala makes someone's first running model their default; destroying it
    (or aborting it, removing its machine, clearing its cluster) deleted the record and left the default naming nothing, so the
    first-model dialog never came back and a chat would fail with "Model not found". gpu-live, run before it, left the dev stack
    so. Every way a deployment's record goes now forgets it as anyone's default (owner, 2026-11-16: "Clear it"), and gpu-live
    checks the default is as it found it. A run after that one failed in its clean-up with "socket hang up": I saved a backend
    file while it ran and the dev backend reloaded under it, which is no fault of the code.

## How it is now built
Each failure pointed at something a person would hit (a page error, a GPU not offered, a model that cannot chat, an obscure 400),
and each fix is in the product with its own unit and integration tests; the suite changes are the guard, the awaited clicks and the
context it serves. It runs on the disposable dev stack as a fresh owner (owner, 2026-11-14: "Disposable, reset each run"), and passed
there on 2026-11-15.

## Since 2026-11-16: three more failures, one cause in the code
1. **2026-11-16 22:24**: after the vLLM half destroyed its app, the app's dashboard stayed open over the page, so TabbyAPI's
   "Deploy an app" could not be clicked. The cause was in the product: a finished destroy never told the browser. Only the
   removed abort sent `resource-destroyed`, so the page's own handler (close that app's log, clear its destroying state, say it
   is gone) never ran on an ordinary destroy. The suite closed the dashboard by hand then (c2ce58db4), which hid it.
2. **2026-11-17 18:13**: the deliberate fault check of the build Koala pins (the wizard's TabbyAPI default put back to `latest`);
   v1-live failed saying "TabbyAPI runs ghcr.io/theroyallab/tabbyapi:latest, not the build Koala pins", as meant. No fault.
3. **2026-11-17 23:18**: the product fix for 1 landed (a2cfc171e: the destroy's end tells its owner's browsers), and the page
   closed the dashboard itself before the suite's hand-close, which then found no button.

**How it is now built**: the destroy workflow's end sends `resource-destroyed` to the owner's browsers (TemporalBridge's settle,
tested in TemporalBridge.test.ts), and v1-live checks the destroyed app's dashboard closes by itself rather than closing it.

# Audit: v1-live.ts (2026-11-24)

## What failed
- 2026-11-23 20:23Z: recorded with no reason beyond its exit code; the suite passed later that day on a fresh stack. What failed is
  not known, and nothing here pretends to know it.
- 2026-11-24 18:38Z: My Machines showed this computer offline, last seen 10:10:52, and the suite stopped there.

## What I found
The machine agent's journal: at 10:01:32, during one of root's restarts (dev restarts root on a saved file), the agent could not
take a token for its Koala from root, connected to its Koala without one, and its Koala refused it ("Unauthorized"). socket.io
does not reconnect a socket the server refused in its middleware; `socket.active` turns false and only `connect()` asks again.
The agent's line said "it asks again as it connects again", but nothing ever connected it again. It reconnected to root four times
after, and root named its Koala each time, which the agent ignored because the address had not changed. It stayed cut off from its
Koala until restarted. A hosted root restarting or upgrading at the wrong moment would do the same to a person's machine.

## The cause
A refusal was taken for a dropped connection, which socket.io retries; a refusal it does not.

## The fix
Each time root names the machine's Koala, as it does on every connect, the agent connects to its Koala again if its Koala refused
it and nothing is trying; that connect asks root for a fresh token first (`connectAgainIfRefused`). Held by a component test with
a real socket.io server that refuses a socket with no token: refused while root gives no token, connected with root's token once
root answers.

# Audit: v1-live.ts again (2026-11-25 03:04, 2026-12-03 15:41 and 15:55 UTC)

## What failed
- 2026-11-25 03:04, run by hand on 7719c9378 against the running dev stack: within 12 seconds, My Machines showed this computer offline. The agent had been offline since that morning.
- 2026-12-03 15:41, from the release-suites worktree, with gpu-live's checks just added: every deploy and chat passed, and both GPU checks too. The last step failed: "of the owner's conversations, channel-71dbac32-… changed while the suite ran".
- 15:55, with browser-live's Infrastructure, Settings and log-out steps added (d756dcd2e): "the page reported problems during Settings". React warned of two children with the same key, an advisory such as `ws@8.21.3|GHSA-…`.

## The cause
- 11-25: the agent on this computer was a bundle from before c6eb0c234. At a moment when root and the Koala restarted together, root could not give the agent a token, so the Koala refused it. That old agent never asked again. An agent updates itself only while connected to its Koala, so the stuck agent could not get the fix. Once it was restarted by hand, it took the newer agent (c443388a5b37), and v1-live passed on 7719c9378.
- 15:41: the changed conversation was the channel of project `files-live-mx7jhfod`. files-live's run at 12:37 had made that project on the same dev stack, and it was never removed (see `files-live.ts.md`). The channel's record was updated at 15:32, while v1-live ran. What wrote to it is not established. v1-live was right to fail: dev's state held work another suite had left.
- 15:55, the product's: an advisory seen in more than one release or instance became one finding per sighting, all with the same key. Settings listed it twice, and React warned. The check moved from browser-live caught it.

## The fix
- 11-25: the fix was already in c6eb0c234. Ship's fresh stack installs that agent from the join, so ship does not meet the old one.
- 15:41: files-live is gone (216085a99), so no suite leaves projects on the dev stack any more.
- 15:55: each advisory is one finding naming every release and instance it was seen in, told once (3639f4ba2). Its unit test was seen failing first, with two findings where there should be one.

## What is left
- v1-live has not passed since 2026-12-03 05:23. No run after 3639f4ba2 is recorded, so the Settings fix and the moved browser-live steps are not yet proven live.
- An agent stuck on an old bundle cannot recover without a restart by hand, because only its Koala offers the update. This was put on the after-hosting list on 11-25.
- The session's own overlap audit found the final "the stack is as the suite found it" check weak: it puts the default model back before it checks.

# Audit: v1-live.ts (2026-12-05 08:05 and 08:14 UTC)

## What failed
- 08:05, in ship on 22806763b, from a fresh dev stack: "the machine's node advertises 0 NVIDIA GPUs to the scheduler, not the two it reports", at the My Machines step, before any app was deployed.
- 08:14, run alone against that same fresh stack, with that check made after the first deploy: every deploy, chat and GPU check passed, and the
  node advertised both GPUs. Then Settings logged React's "two children with the same key", `ws@8.21.3|GHSA-37g9-w4hg-h9qr`.

## The cause
- 08:05, the suite's: the check that the node advertises both GPUs came in on 2026-12-03 (c2c7ec08d) at the My Machines step. Koala applies the
  vendor's device plugin when the first app asks for a GPU, and only then does the node advertise them. The check had passed only against a dev
  stack where GPU apps had already run; v1-live had not passed since it came in. On a fresh stack nothing had asked yet.
- 08:14, the product's: the advisories of the release an instance runs listed one line per finding, keyed and shown by package, version and
  advisory alone. `ws@8.21.3` is in the release in two places, so the person saw the same line twice, under one key. 3639f4ba2 had made each
  advisory one finding per place; the release's list on Settings still dropped the place.

## The fix
- The check is unchanged and made after the first GPU deploy, where Koala promises it (proved at 08:14: "the node advertises 2 NVIDIA GPUs").
- Each release finding carries its own key, and the line says where the package was found, as the dependencies list does, through one shared
  function. Its tests were seen failing first: the backend's for the key, the page's with one advisory in two places of a release.

# Audit: v1-live.ts again (2026-12-07 22:30 and 2026-12-08 02:40 UTC)

## What failed
- 22:30: stopped (143) by hand. The run sat waiting on the dev Koala, which refused connections: this computer's disk had reached 93%, the dev cluster's kubelet went into disk pressure, stopped placing pods and evicted them, and the dev backend, on its way back, crashed on an uncaught "headers already sent" from engine.io.
- 02:40: the TabbyAPI deploy ran and served on its GPU with the pinned build, but the page saw `500 GET /api/models/search` while the wizard searched for the model.

## Why
- 22:30: twelve stopped rehearsal runs had left 513 GB of VM disks behind, as nothing found what a stopped VM run left; and connect-mongo answered a session read a second time with what the socket request threw, so engine.io wrote an error onto a request already answered.
- 02:40: Hugging Face failed the search once (it answered at once again afterwards). Koala reached it with no dependency description: no state, no check, nothing under Needs attention, and a failure it had for now came back to the page as a 500 with nothing logged, against the rule that a caller of a dependency that is down is answered with its state.

## Fix
- 22:30: the VM suites set up their world through the same steps as the tiers, so a stopped run's VMs are removed by the next (88a1aec73); a session is answered once, and what it was read for throwing crashes with that cause (45c756d14, c5f18147b).
- 02:40: Hugging Face is a described dependency of the backend and the cluster worker, with its check; every call to it reports to the process's states, so one that fails for now marks it down, says so in the log and under Needs attention, and the model routes answer 503 naming it, since when and why. The model routes' tests were seen failing first.

## What is left
While Hugging Face is down the page still shows that, and v1-live fails on it, as it should: the suite deploys models from Hugging Face.

# Audit: v1-live.ts (2026-12-12 08:44 and 11:57 UTC)

## What failed
- 08:44: My Machines said "GPUs could not be read: nvidia-smi is installed but does not answer", and no GPU deploy could be offered.
- 11:57: every step through the GPU deploy, the chat and the destroy ran; while destroying, the page saw `502` on `/api/infrastructure`,
  `/api/clusters`, `/api/running`, `/socket.io/` and others, and the suite failed on the page's problems.

## Why
- 08:44, the product's: the owner had swapped this computer's NVIDIA cards for an AMD Radeon AI PRO R9700 ("koala shouldn't only support
  nvidia, it never was"). The machine's report read GPUs only through nvidia-smi, the device plugin, the deploy decision and vLLM's image
  were NVIDIA's alone, so a machine with an AMD card had no GPU Koala could use.
- 11:57, the run's world: main was fast-forwarded during the run. The dev stack runs main's checkout under watchers, so the instance's
  backend reloaded mid-destroy and the instance's web answered 502 until it was back. CLAUDE.md said to wait for a live run to finish
  before saving into main, and nothing held anyone to it: a live suite took no lock, and git had no hook on main. Not a product fault:
  the dev watcher's restart is no upgrade, and upgrades drain as before.

## Fix
- 08:44: AMD GPUs end to end (18e48b920, 33ee4dd86, 69e67cd6a, 05d9dc58e, merged in 2ad32ca95): the report reads each AMD card and the
  resource the device plugin offers it under, the pinned AMD device plugin names resources per product, the deploy decision and the pod
  ask for that resource, vLLM runs its ROCm image, and TabbyAPI on an AMD-only machine is refused naming vLLM. Proven by the 12:03 run on
  the same code: "1 × AMD Radeon AI PRO R9700, 32 GiB each", vLLM on `amd.com/gpu-ai-pro-r9700`, a chat answered.
- 11:57: a live run holds main for as long as it runs. `run-live` takes a shared lock (`tests/tiers/live-hold.ts`), so suites still run
  side by side, and the `reference-transaction` hook in `.githooks` refuses any move of main while it is held, saying why. The kernel
  drops the lock when the run's process ends, so a crashed run holds nothing. Its component test was seen failing first: main refused
  with the reason while a run holds it, other branches moving, main moving again once every run has ended.

# Audit: v1-live.ts (2026-12-14 14:31 and 2026-12-16 09:16 UTC)

## What failed
- 2026-12-14 14:31 UTC (`v1-live-2026-12-14T14-17-56-645Z`): exited with code 130 (SIGINT) during the final `logs-out` step. Sign-in, My Machines, vLLM deploy on AMD R9700, default model, chat, destroy, node GPU advertisement, Infrastructure, and Settings all passed; after clicking `Log Out`, the browser navigated to `http://koala.localhost:5175/?resume=%2Foidc%2Finteraction%2F…` and remained waiting for root's password input or signed-out text until stopped by hand. No screenshot or root log was captured on SIGINT, so why root's interaction page did not settle during that run is not established.
- 2026-12-16 09:16 UTC (`v1-live-2026-12-16T09-11-14-555Z`, step `first-server-deploys`): `v1-mxpwv0ao` (vLLM serving `Qwen/Qwen2.5-0.5B-Instruct` on 1 AMD GPU) deployed, reached running with the pinned ROCm image and `amd.com/gpu-ai-pro-r9700`, and then failed `nothingWentWrong(seen, 'deploying')` because the browser page had recorded `400 POST /api/deployments/plan`. The captured Infrastructure page also showed `Needs attention → Broken: instance-self-upgrade-29956217 — its job failed: it exited with an error`.

## Why
- **2026-12-16 `400 POST /api/deployments/plan` (product)**: entering the deploy wizard's model step while the chosen model was still settling sent `POST /api/deployments/plan` for the backend's default model before the person picked one. Hugging Face refused it, the backend answered 400, and the page showed "Koala could not plan the context that fits" and recorded the failed request.
- **2026-12-16 `Needs attention` stale CronJob failure (product, seen in run diagnostics)**: `ClusterContentsService` read pods without their `Job` history, so an old failed CronJob run (`instance-self-upgrade-29956217`) stayed marked Broken even after later runs of the same CronJob had succeeded.
- **Leftover GPU apps across interrupted/failed runs (suite hygiene)**: a failed or interrupted `v1-live` run (especially if stopped before reading the deploy response) could leave its `v1-*` / `v1t-*` model server holding the GPU for the next run.

## Fix
- `26c7dfe08`: `AppDeployWizard` now debounces `planAskOf(chosen)` (`settledPlanAsk`) and sends a context plan request via `planBodyOf` only once a model is named and the person has stopped typing (`AppDeployWizard/index.test.tsx`, `deployments.integration.test.ts`).
- `797ecfc61`: `ClusterContentsService` reads cluster `Job`s alongside pods, and `clusterWorkloads` (`laterRunsCame`) keeps an older failed run of a CronJob as finished history once a later run of that CronJob exists (`cluster-workloads.test.ts`, `ClusterContentsService.test.ts`).
- `94f2a5219`: `v1-live` destroys any `v1-*` / `v1t-*` model servers an earlier run left on this machine before deploying (`earlier-runs-removed` via `tests/lib/v1-live-apps.ts`, tested in `v1-live-apps.test.ts`), and in `finally` destroys any leftover of its own and reports a destroy failure beside the run's own failure.
- Audited `tests/v1-live.ts`: every `waitForResponse` is paired with or registered before its triggering click, every wait uses `until(...)` with explicit hopeless/ended checks, and cleanup destroys leftover apps and restores the default model. Verified live: `v1-live` passed end to end (including `logs-out`) at `2026-12-16 14:18`.

# Audit: v1-live.ts (2026-12-18 17:44 to 2026-12-28 00:32 UTC)

## What failed and why
- 2026-12-18 17:44, 2026-12-20 06:39 and 09:43, 2026-12-28 00:32: the Koala was not fresh: `v1-live.ts_signs-in.md`.
- 2026-12-18 17:56: nothing answered at dev's address (`ECONNREFUSED`), so the run ended before its first step. Why dev was down is not established.
- 2026-12-20 09:23, stopped by SIGTERM: Koala's backend stopped answering while the first model was deploying. Why is not established.

## Fix
- 3809c844b, for the runs on a Koala that was not fresh.
- Nothing for the other two: neither came back. Passed end to end 2026-12-28 03:17 UTC, both model servers included.
