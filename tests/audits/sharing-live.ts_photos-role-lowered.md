# Audit: sharing-live.ts, photos-role-lowered (2026-12-28 01:48 and 01:56 UTC)

## What failed
- 01:48: once their session had ended, the open Immich page reported 401s and a module it could not fetch.
- 01:56: coming back after the lowering, the page reported 401s on `/api/users/me`, `/api/users/me/preferences` and `/api/config`.

## Why
- Both reports were the refusals the step asks for, and the suite read them as faults: an open page is refused once its session ends, and Immich asks who it is
  before it signs in again.
- Reading them showed a fault of the product's: a live connection already open outlived the withdrawal, since the edge judges a connection only when it opens.

## Fix
- 7c82c699b: `sessionOver` leaves the page and accepts refusals alone; anything else still fails the step. Pages are held clean before each lowering.
- f22ddcc37: a withdrawal ends the live connections the edge holds, so each is judged again; tested against a real Caddy. In the same commit `returning`
  accepts 401s on the first way back only, and a second visit must be clean.
