# Audit: hardening-live.ts (2026-12-03, 12:26, 13:00 and 13:04 UTC)

## What failed
- 12:26, exit 130, inside `npm run release` on main. The suite printed "still waiting for an own-machine instance answering through root's Caddy (read ECONNRESET)" from 11:49 and waited 37 minutes. The release was stopped by hand by its pid.
- 13:00, from the release-suites worktree with the suite rebuilt: "an instance whose ROOT_URL is http://app.nowrinkles.dev did not say why". That instance did not refuse plain http. It went on and failed on "its name does not resolve (ENOTFOUND)".
- 13:04: the refusing root started and answered `{"status":"ready"}` where it should have refused.

## The cause
All three were the suite's.
- 12:26: the suite built its world on the dev stack, and asked root's Caddy over a made-up "mesh" network, 100.127.250.0/24. That network is inside Tailscale's range, and this computer now runs Tailscale. The session's audit judged that the likely reason nothing answered. No capture confirmed it, but the rebuilt suite, asking from a container out of Tailscale's way, passed. The wait had no end except an answer, so the run could not fail by itself.
- 13:00 and 13:04: the suite's own stack is a lab, and a lab may use plain http and loopback. The refusing instance and root took the lab setting with it, so they were not the production roles the refusals are about. In the old suite they had been production only by accident, from dev's settings.

## The fix
- The suite builds its own world (f174a505d). It asks root's Caddy from a visitor container on a network of its own, out of Tailscale's way. Each refusal starts from its own root or instance with one setting broken, and nothing is read from dev.
- The refusing root and instance clear CERTIFICATES, so they are production (632917622).
- hardening-live passed at 13:08, its first pass since 2026-11-05.

## What is left
The Tailscale cause of the 12:26 wait was inferred, not observed. Whether the suite's waits now end on a state that can never recover, rather than only on an answer, was not checked in this audit.
