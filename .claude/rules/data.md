---
paths:
  - "apps/backend/src/files/**"
  - "apps/frontend/src/features/files/**"
  - "apps/backend/src/**/store*.ts"
  - "apps/backend/src/platform/**"
---

## Files and data

- Code is in git; records are in Mongo; every other file is on the instance's own MinIO. There is no fallback store.
- Overwriting a file asks. Room is checked before an upload and the person is told when it would not fit. A drop is one batch, all
  or nothing.
- Share links follow their file and stop when it moves or goes. A person's file is served only in a type Koala judged.
- A conversation is written whole only when it is made. Every later write changes, in one update, only what it owns, so what people
  say or do in the room at that moment stays.
- Mongo is a replica set. A field left undefined is not stored.
- Startup migrations run once, by name.
