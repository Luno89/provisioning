# Audit: apps/frontend/src/features/projects/api/projects.integration.test.ts (2026-12-15)

## What failed
Two failures since it was last audited (it had no audit before), each in a run where one shared fault failed many files at once. Each entry has its recorded reason.

- **2026-11-25T01:02:54Z** (2026-11-24 17:02 local), the integration tier:
  - "a project, as the projects pages ask for it > answers 404 to another person for every project route": root's sign-out page asked instead of signing this browser out
  - "a story's and a feature's chat > opens the chat of a story and of a feature, the same one each time": Request failed with status code 401
  - "a story's and a feature's chat > answers 404 for a story that does not exist": expected AxiosError: Request failed with status co… { …(6) } to match object { response: { status: 404, …(1) } }
  - "plan cards > lists a conversation's and a tree's plans": Request failed with status code 401
  - "plan cards > approves a plan, which starts its adoption, and refuses to approve it twice": Request failed with status code 401
  - "plan cards > rejects a plan with the reason the person gave": Request failed with status code 401
  - "plan cards > answers 404 for a plan that is not the person's": expected AxiosError: Request failed with status co… { …(6) } to match object { response: { status: 404, …(1) } }
  - "secrets Koala asks the person for > lists the requests of a conversation and of a tree": Request failed with status code 401
  - "secrets Koala asks the person for > refuses an empty secret before anything is stored": expected AxiosError: Request failed with status co… { …(6) } to match object { response: { status: 400 } }
  - "secrets Koala asks the person for > dismisses a request, after which it cannot be dismissed again": Request failed with status code 401
  - "secrets Koala asks the person for > answers 404 for a request that is not the person's": expected AxiosError: Request failed with status co… { …(6) } to match object { response: { status: 404, …(1) } }
- **2026-12-15T04:03:31Z** (2026-12-14 20:03 local), the integration tier: "this file left 1 program of its own running after its last afterAll, now killed: … mongod-x64-nobara-8.0.38 --port 21134 --dbpath /tmp/koala-tests/…/mongo-integration …". Every case passed; the file's own-processes check found a mongod its process had started.

## The causes

**2026-11-25: the test browser still waited for root's old sign-out page.** e2f8e9517 (2026-11-24 09:58 local) changed root's logout page to submit itself through a script root serves, since root's policy runs no inline script and the old `onload` never ran. The frontend test site's `signedOutAtRoot` (`apps/frontend/src/test/backend/site.ts`), which `signIn` reaches through `signedOutHere` whenever a page already holds a session, still recognised a self-submitting page only by that inline `onload`, so it read root's new page as one that asks and threw. Every case that signs a second person in after the first hit it. The throw came after the instance had ended its own session and before root ended its sign-in in that browser, so the file's later cases ran with no session on the page (401) or, asking to sign in again, were signed straight back in by root, whose redirects ended at the test site's `/`, which serves nothing ("the sign-in stopped at /: 404"). Those later failures are this one cause, not faults of their own. The code under test was right: root's page did sign a real browser out (proven by browser-live after e2f8e9517); the test's model of a browser was stale.

**2026-12-15: a wipe started the layer's Mongo inside the test file.** 59b81a4fb (2026-12-14 18:26 local) made the steps' wipe (`wipeSteps`, `packages/provision/src/steps.ts`) set a step up again once what it took was gone: it ran the step's check and, when that said not ready, its apply. The frontend's integration files share the backend's setup file (`apps/backend/vitest.setup.ts`), whose `afterAll` wipes this file's databases through `wipeSteps([mongoProcessStep(…)], …, { mark: stamp })`. In the test file's process the layer's Mongo is not one it started, so the step's check answered "the test Mongo is not started" and its apply started a mongod on the layer's place (port 21134, `mongo-integration`) as a child of the test file. The own-processes check (`tests/tiers/own-processes.ts`) then found it alive after the last `afterAll`, killed it and failed the file. Nothing the test exercises was involved.

## The fixes
- 12bbd9bbb (2026-11-24 17:19 local): the test browser follows root's sign-out as a browser does: it loads the script the page names and submits the form only when that script is root's own (`LOGOUT_SCRIPT`), and still refuses a page with a button.
- a8ac3a7b1 (2026-12-14 21:01 local): a wipe neither checks nor sets up the step it wipes; it waits until what it took is gone and then runs only what the step names as its own to restore. Unit case "neither checks nor sets up a step it wipes, so a wipe from a process that did not start the step starts nothing" in `packages/provision/src/steps.test.ts` holds it.

## Audited beside them
The file and the test site it uses hold no timer, poll or fixed date: records are dated now, waits end on an answer, and every request is awaited. Its world (database by file stamp, its own site on a free port) is its own. Nothing further was found to fix.

## Watched after
The 18 frontend files of this group, run together at the integration layer on 9c9f93ff0: 18 files, 195 tests passed, no program left running.
