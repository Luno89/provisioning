# Audit: root-metrics-live.ts (2026-12-03 11:47 and 2026-12-05 15:59 UTC)

## What failed
Both runs stopped at the suite's first step: "these ports are taken, so this suite cannot run beside what holds them: 127.0.0.1:5005". It last passed on 2026-11-06.

## The cause
The suite's. It stood root's Mongo, Postgres, registry, exporters and collectors up as stand-ins on this computer's ports. The dev stack's registry container (nowrinkles-registry-writer) publishes 127.0.0.1:5005, and the release always runs with the dev stack up, so the suite could never run inside a release. The suite refused rather than collided, which was right, but nothing made its world its own.

## The fix
The owner, 2026-12-05: "Yep we can move those too". The suite runs on the lab world: root on a disposable AlmaLinux VM bootstrapped by the real bootstrap.sh, whose root-telemetry.sh makes the monitoring accounts, starts the exporters and points root's host collector at its cluster's collector. The suite checks those real ones, runs the real backup.sh, and uses none of this computer's ports. Every assertion is kept; mail is up first, since root's real mail server listens, and the suite stops it to see it down.

## The runs on the lab world
- 2026-12-05: passed, every step, in 11.3 minutes, on root's real exporters, collectors and backup.sh inside the VM.

## What is left
Whether the coupling rules count the runs of root-telemetry.sh and backup.sh inside the VM, as they counted the old excerpt runs, is checked at the next ship.
