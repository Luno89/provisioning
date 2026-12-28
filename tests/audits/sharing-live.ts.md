# Audit: sharing-live.ts (2026-12-27 21:31 to 2026-12-28 02:28 UTC)

The suite was new to most of these apps, so each run got further than the last. Passed end to end 2026-12-28 02:41 UTC on af33aa2c8.

## What failed and why
- 21:31, stopped by hand (product): root's email about a shared app never carried the name the owner gave the app, so the suite waited for it.
- 00:31, `straight-to-it` (suite): it expected the owner's Koala to refuse someone who has only an app. That person is known there, for the app alone.
- 00:43, stopped by hand (product): the owner's Koala left such a person on an empty Projects page instead of sending them on to their app.
- 01:04, stopped by hand (product): a deploy's end saved the app's whole record from the copy read when it began, so sign-in applied meanwhile went back to
  "waiting" with nothing left to finish it.
- 01:13 and 02:28: `sharing-live.ts_role-lowered.md`.
- 01:22 and 01:38: `sharing-live.ts_photos-deployed.md`.
- 01:48 and 01:56: `sharing-live.ts_photos-role-lowered.md`.
- 02:10 and 02:24: `sharing-live.ts_cloud-deployed.md`.

## Fix
- 5d220737b: a shared app is named as its owner named it, in root's emails and launcher.
- c52c17aa7: the suite holds the person to that one app: no project listed, the rest refused.
- 44d48eb18: the owner's Koala sends them on to the app.
- 3c5d5a75a: a job's end and an app's new address write only the fields they decided, and never bring back an app removed meanwhile.
