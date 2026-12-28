# Audit: collaborators-live.ts, asks-koala (2026-12-19 20:40 and 2026-12-20 13:18 UTC)

## What failed
- 2026-12-19: `Cannot read properties of null (reading 'collection')` while the suite looked up the machine's address.
- 2026-12-20: the scripted model was asked something its script has no answer for: the memory keeper's turn on a conversation that had gone quiet.

## Why
Both the suite's.
- 2026-12-19: it read dev's database before opening it.
- 2026-12-20: making the scripted model the owner's default let go the conversations the keeper had been holding while there was no model, and they reached the script.

## Fix
- a02be8da6: the suite opens the database first.
- fb8a9c37f: the scripted model answers the keeper itself, before the script is asked, and counts those turns apart. Anything else the script does not know is still refused.
