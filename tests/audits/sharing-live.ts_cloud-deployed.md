# Audit: sharing-live.ts, cloud-deployed (2026-12-28 02:10 and 02:24 UTC)

## What failed
- 02:10: giving the new Nextcloud an address was refused: "Nextcloud is not installed".
- 02:24: signing in said "Could not reach the OpenID Connect provider".

## Why
- 02:10, the product's: the pod had no readiness check, so Koala called it running 6 seconds after its container started, while it was still installing. Every
  app whose Deployment declared none had the same fault.
- 02:24, the dev stack's: curl takes every `.localhost` name for its own machine and never asks DNS, so Nextcloud looked for dev's root inside its own pod. A real
  root has a public name and is not affected. Signing in to a Nextcloud deployed by hand on a dev stack still fails this way.

## Fix
- 6171ff38c: in `AppDeployment` a container that declares a TCP port and no check of its own is ready once that port takes connections. A deploy looks every 5 seconds
  for the first two minutes, then every 30.
- 29202ec94: the suite forwards dev's root port on loopback inside its Nextcloud's pod.
