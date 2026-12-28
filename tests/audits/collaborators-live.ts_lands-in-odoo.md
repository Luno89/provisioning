# Audit: collaborators-live.ts, lands-in-odoo (2026-12-20 19:56 and 20:27, 2026-12-21 03:22 UTC)

## What failed
- 19:56: the edge said "Deployment not found" to someone on the project.
- 20:27 and 03:22: root refused Odoo's sign-in with 400, its redirect address being `http://<name>.apps.local/auth_oauth`.

## Why
Both the product's.
- 19:56: a person already signed in kept a session from before the app was theirs, so the edge found no claim to it.
- 20:27 and 03:22: Odoo was told the cluster's inner name in place of the address the person typed. 880d29dea made the machine's Traefik pass the real one on, and the step
  failed the same way after it; why that was not enough on this machine is not established.

## Fix
- 612338a3e: registering an app's sign-in for a project renews the sessions of everyone on it.
- b2f2a90cc: the inner name is gone. Koala routes the address a person types straight to the app. `collaborators-live` passed on 2026-12-28 00:55 UTC, this step included.
