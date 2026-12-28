# Audit: collaborators-live.ts (2026-12-19 09:08 to 2026-12-28 00:47 UTC)

Passed 2026-12-28 00:55 UTC. Its steps that failed twice have audits of their own: `sees-the-project`, `asks-koala`, `lands-in-odoo` and `removed`.

## What failed and why
- 2026-12-19 09:08 twice, 2026-12-20 11:15, 12:22, 12:28 and 12:47, stopped (suite): it waited without end for People's address box. For the runs of 2026-12-20 the
  cause was the prompt to give Koala a model, which covered the page.
- 2026-12-19 20:45, stopped (product): root's page did not send the owner on when their Koala answered again.
- 2026-12-20 11:21, stopped at root's sign-in form, whose page showed no text: not established.
- 2026-12-20 13:36: the owner's Koala restarted while they were signing in, as the ledger's commit of that day says (d3463fcde).
- 2026-12-20 14:20, stopped waiting for the scripted answer: not established.
- 2026-12-20 19:48, stopped (suite): it waited for an address nobody had asked for. A project's app gets one when its owner presses Open app.
- 2026-12-27 21:05, stopped at People's address box with no text on the page: not established. The next run passed that step.
- 2026-12-27 21:10, `launcher` (suite): it read a launcher link as a whole address, and the link is a path of root's.
- 2026-12-28 00:29, stopped after two hours (suite): it removed the person while their page was at root, so the Koala had nobody to refuse.

## Fix
- 7cfacefd5: the suite puts the prompt off as a person does, and a press ends at once naming whatever covers it.
- 014889c99: root tells the owner's pages each time their Koala comes or goes.
- 670016260: the suite's owner presses Open app.
- e8c352592: each wait keeps what the page showed, so a run that stops again can be explained.
- fb643a6e2: the suite follows a launcher link to where it leads.
- 2858340d2: the suite removes someone who has the Koala open.
