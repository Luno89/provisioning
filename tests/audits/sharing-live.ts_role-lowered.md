# Audit: sharing-live.ts, role-lowered (2026-12-28 01:13, 02:28 and 04:59 UTC)

## What failed
- 01:13: `405 GET /web/session/logout` while the suite signed the person out of Odoo.
- 02:28: once the session had ended, Odoo's page reported `verifyUserErrorHandler failed with "TypeError: Cannot read properties of undefined (reading 'name')"`.
- 04:59: once the session had ended, the page reported `Refused to execute script from '.../web.assets_emoji.min.js' because its MIME type ('text/plain') is not executable`.

## Why
- 01:13, the suite's: this Odoo takes its sign-out by POST only.
- 02:28, the product's: the edge refused the page's request with `{"error": "..."}`. Odoo's `rpc.js` reads any `error` in a JSON body as an error of its own and
  its handler then reads `error.data.name`, which is not there. It shows only when the open page asks something between the session's end and the suite
  leaving the page, which is why runs before it passed.
- 04:59, the suite's: Odoo was fetching one more script as its session ended, the edge refused it with 401 as it should, and the browser says so of a
  script in words the suite did not know for a refusal. Whether a script is on its way at that moment is timing, so runs before it passed.

## Fix
- f38cb8c45: the suite signs out with POST `/web/session/destroy`.
- 22f3970a5: the edge's `/auth` refuses in `text/plain`, which `rpc.js` takes for a lost connection. The route's test failed first. The suite's check is as strict as it was.
- The 02:35 run passed, but the timing does not come up in every run, so the route's test is the proof, not that run.
- 04:59: a script the browser would not run counts as refused only when that same script was answered 401; one served badly still fails the step. The test in
  `tests/lib/watched-page.test.ts` failed first.
