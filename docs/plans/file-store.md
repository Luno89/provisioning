# The file store: moving Koala's own files off MinIO

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built:** step 1. Koala runs the community fork's current release, `docker.io/pgsty/silo:RELEASE.2026-12-16`, by digest
  (`a21f7970b`, `charts/instance/values.yaml:55`), so the missed advisories the text below names are no longer missed. MinIO as an app
  a person deploys is gone (`8d9eb11e5`).
- **Not built:** steps 2 to 7. Koala's files are still on MinIO's fork, reached with the `minio` client
  (`apps/backend/package.json:57`), and there is no Garage anywhere in the repository, so neither of Garage's two conditions has been
  checked.
- **Built another way for now:** Loki still keeps its logs in a MinIO of its own, where step 6 removes it; it is now the same pinned
  fork image (`packages/cdktf-infra/lib/logging-values.ts:75`).
- **Waiting on the owner:** questions 2 to 7 at the end.

A plan for the owner's sign-off before code (CLAUDE.md rule 6). The register's decision is
`file-store-maintained` in `tests/alignment/decisions.ts`, added with this plan (owner, 2026-12-20: "is there an alternative? we
should probably not be using something that isn't maintained"). The decision it changes is `instance-stores` ("every other file
in MinIO"), and CLAUDE.md's "Code is in git; records are in Mongo; every other file is on the instance's own MinIO. There is no
fallback store." MinIO as an app a person deploys is not this plan's: `docs/plans/koala-login.md` (question 6) removes it.

**Question 1 is answered** (owner, 2026-12-20: "yeah lets plan to use Garage as long as its safe and maintained"). Garage is
the store, on the two conditions in "Garage's two conditions" below, each a check with a record, not an assumption.

MinIO's community repository was archived on 2026-04-25 and says "THIS REPOSITORY IS NO LONGER MAINTAINED"
(https://github.com/minio/minio). When this was written Koala ran the community fork, `pgsty/minio:RELEASE.2026-03-14T12-00-00Z`
(`charts/instance/values.yaml:55`), whose image has since been renamed `docker.io/pgsty/silo`; the `pgsty/minio` tags stop at
2026-08-04 (https://hub.docker.com/r/pgsty/minio/tags), so the pin misses the fork's advisories since March, two of them critical
(https://github.com/pgsty/minio/releases).

How this was made: `npm run flows -- --out <scratch>/flows` on 200c3afd3 (its `files` concept lists 189 sites; the flows below
are every flow whose files include the store), `npm run refs` on `minioObjectStore`, `minioClient`, `minioBucketReader`,
`ObjectStore`, `checkBucketKeys`, `minioStep` and `minioHealthUrl`, LSP `findReferences` on `checkBucketKeys` (it answered only
the declaration, the session's server knowing only one project; refs found the seven others), and reading what those found.
Grep was used only for literals: image names, health paths, chart keys and the pins file. Line numbers are on 200c3afd3.

## 1. What Koala asks of its file store today

The short answer: very little. Every file's place, path, version, size, scope, share link and expiry is a record in Mongo; the
store holds only bytes, flat under `files/<id>` in one bucket (`apps/backend/src/files/lib/stored-files.ts:46-48`). Once written,
an id's bytes never change: a replaced file is a new id (`StoredFiles.ts:219-221`). Every read goes through the backend, so the
browser never talks to the store.

### The operations, each with where and how it was found

| S3 operation | Where | Found by |
| --- | --- | --- |
| HeadBucket | `ObjectStore.ts:66` (before the first call of each process), `bucket-keys.ts:33` (backup keys) | refs `minioObjectStore`, `checkBucketKeys` |
| CreateBucket | `ObjectStore.ts:66` | refs `minioObjectStore` |
| PutObject, size known | `ObjectStore.ts:76`, from `StoredFiles.add` (`StoredFiles.ts:228`) | refs `ObjectStore` |
| PutObject, size unknown (minio-js turns it into a multipart upload: create, parts, complete) | same call with `size` undefined; the contract proves it (`object-store-contract.ts:27-33`) | refs, contract read |
| GetObject, whole object (no Range) | `ObjectStore.ts:81`, from `StoredFiles.ts:67`, `:133` | refs `ObjectStore` |
| HeadObject (size only) | `ObjectStore.ts:90`, from `StoredFiles.ts:229` and the commit activity `stored-files-activities.ts:21` | refs `ObjectStore` |
| DeleteObject, one at a time | `ObjectStore.ts:99`, from `stored-files-activities.ts:16` (removal, expiry and the orphan sweep) | refs `ObjectStore` |
| ListObjectsV2, prefix `files/`, recursive, paged | `ObjectStore.ts:103`, from the daily sweep `stored-files-activities.ts:49` | refs `ObjectStore` |
| Content-Type on put, read back on stat | `ObjectStore.ts:76`; `ObjectStore.ts:136-138` (old buckets only) | read |
| Not-found as a code | `NotFound`/`NoSuchKey` (`ObjectStore.ts:29-32`) | read |
| Temporary failures | `SlowDown`, `ServiceUnavailable`, `InternalError`, `RequestTimeout`, `XMinioServerNotInitialized` (`packages/engine-core/src/failures.ts:32`, `:143`) | concept `dependencies` |
| Health | `GET /minio/health/ready` (`platform/lib/dependencies.ts:19`, `:191`; `platform/wiring/dependencies.ts:84`); the chart's readiness `GET /minio/health/ready` (`charts/instance/templates/minio.yaml:49-53`) | refs `minioHealthUrl` |

The S3 client is the `minio` npm package 8.0.7 (`apps/backend/package.json:57`), imported only by `ObjectStore.ts:2`,
`MinioArtifactStore.ts:1` (a type) and `ObjectStore.test.ts`. Its last release was 2026-02-27 and its maker has left open source
(https://github.com/minio/minio-js/releases); its `stream-json` advisory is already listed as known (`osv-scanner.toml:59-67`).

### What Koala does not use

Checked against the concept's own pattern (`tests/coupling/concepts.ts:40`, which names every minio-js method including
`presigned*`, `copyObject`, `removeObjects`) and the refs above: no presigned URLs (downloads, share links and run artifacts are
served by the backend: `routes/files.ts`, `routes/artifacts.ts`, share tokens in Mongo `store.ts#getFileShareByToken`), no
POST policy, no CopyObject or UploadPartCopy, no DeleteObjects, no Range reads, no bucket policy, lifecycle, versioning, CORS,
notifications, tagging, object lock, SSE, conditional reads or writes, or checksums beyond what the client sends by itself.
Expiry of run files and of unfinished uploads is Koala's own daily sweep (`stored-files-activities.ts:33-55`), not a lifecycle
rule. Overwriting asks the person before the upload (`StoredFiles.check`, `StoredFiles.ts:202-210`), not through If-None-Match.

### Who talks to it

- **The instance backend and its engine worker**, both through `storedFilesFor` (`files/wiring/files.ts:43-53`), from
  `index.ts:174` and `worker-engine.ts:141`; settings read once by `minioSettingsFrom` (`files/lib/minio-settings.ts:14-25`) in
  the role's reader (`platform/lib/settings.ts:453`). Both use **MinIO's root user** (`MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`,
  `minio-settings.ts:24`). That is drift today: `oauth-token-lifecycle` lists MinIO among the services that take OAuth through
  client-credentials tokens, and no code does (refs on the store's settings reach no token issuer; only the deployable app's
  `minio-native.ts` has an OIDC option, and only a test sets it).
- **The archive migration** (`archiveOldFilesOnce`, `files/wiring/files.ts:62-82`): once per instance, it reads every MinIO
  *app* a person deployed with that app's root keys (`minioBucketReader(minioClient(...))`, `:73`) and copies its objects into
  the person's Archive. It reaches those apps through `minioReachFrom` (`MinioArtifactStore.ts`).
- **Backup targets on root** (`checkBucketKeys`, `bucket-keys.ts:30-42`, from `RootNodeActivities.ts:26` through
  `BackupTargets`): it checks a person's OVH object-storage keys with the minio-js client. This is not Koala's store, but it
  shares the client.
- **Root's own backup** (`scripts/root-node/backup.sh:47-108`) is restic to an outside S3 bucket. It does not touch an instance's
  store. **An instance's files are backed up by nothing today**; neither are its Mongo and Postgres. Out of this plan's scope,
  named so nobody assumes the swap keeps a backup that does not exist.

### How the chart runs it

- `charts/instance/templates/minio.yaml`: a Service `<name>-minio` on 9000 and a one-replica StatefulSet, console off
  (`MINIO_BROWSER=off`), data on the instance's one volume at `subPath: stores/minio` (`:54-61`).
- Keys: `MINIO_ROOT_USER` (20) and `MINIO_ROOT_PASSWORD` (40) made once and kept in `<name>-keys`
  (`templates/secret-keys.yaml:17-18`); the instance's env names `MINIO_ENDPOINT` and `MINIO_BUCKET`
  (`templates/configmap-env.yaml:26-27`).
- Only the instance's own pods reach it (`templates/networkpolicy.yaml:14`); its memory request is 128Mi (`values.yaml:113-115`);
  the volume's size covers Mongo, Temporal's database and MinIO together (`templates/pvc-data.yaml:17`).
- The image is pinned in `dependencies.pins.json:2300-2329` (entry `minio`, which also pins the deployable app's tag in
  `app-spec.ts:203` and `DeployAppActivity.ts:108`).
- No setup step makes users, policies or the bucket: the backend makes the bucket on first use (`ObjectStore.ts:64-72`).

### A second MinIO nobody chose

Every cluster's monitoring runs Loki with **its chart's bundled MinIO** (`packages/cdktf-infra/lib/logging-values.ts:54-56`,
`object_store: "s3"` at `:13`), listed as the `loki-minio` workload (`infrastructure/lib/platform-services.ts:31`). Its image is
whatever Loki chart 7.3.0 names (`dependencies.pins.json`, entry `loki`); it is not in the pins file on its own. The concept index
missed it (found by grepping the literal), since it is chart values, not a call.

### Tests and dev that start a MinIO today

| What | Where | Layer |
| --- | --- | --- |
| The object store's contract, run against the memory store and the real image | `files/testing/object-store-contract.ts`; `ObjectStore.parts.test.ts` (memory), `ObjectStore.container.test.ts` (real) | unit and container |
| One MinIO shared by the container layer, started through the product step `minioStep` | `apps/backend/vitest.minio-setup.ts`, `files/testing/real-minio.ts:39-61`, `vitest.setups.ts:6` | container, integration |
| The image tests run is read from the chart, so tests and production run one version | `real-minio.ts:21-23` | |
| Stored files on real MinIO | `StoredFiles.integration.test.ts`, `FilesArchive.real-minio.test.ts`, `DependencyStates.integration.test.ts:40-41`, `minio-step.integration.test.ts`, `frontend/src/test/backend/files.ts` | integration |
| Backup keys and restic against MinIO standing in for an outside S3 | `bucket-keys.container.test.ts`, `tests/root-steps/backup.container.test.ts:32-34`, `scripts/root-node/tests/backup.bats:40-44` | container, bats |
| The chart's MinIO on a real k3s | `instances/lib/instance-chart-stores.container.test.ts:22-49` | container |
| Restore drill and release: MinIO as the backup bucket; knocking on the store from outside | `tests/restore-live.ts:26`, `:164`; `tests/release-live.ts:663-666` | VM |
| Split and own stacks run MinIO in a container | `tests/lib/split-stack.ts:95-118`, `tests/lib/own-stack.ts:52-78` | live |
| The guard that a test starts a dependency only through the product's step knows the `minio` program | `tests/tiers/dependency-start.ts:9` | |
| Coupling proofs end when the `minio` package moves | `tests/coupling/versions.ts:8` | |

**There is no dependency-layer suite for MinIO.** The dependency layer (`*.dependency.test.ts`) lives in
`packages/environments/src/<dep>/` for Mongo, Temporal, Caddy and k3s, each a `defineDependency` description
(`packages/environments/src/dependency.ts`) held to `dependencyContract` (`packages/environments/testing/dependency-contract.ts`:
set up, ready, wiped, removed) plus its own cases. MinIO is still a container-layer shared setup in the backend.

### The flows that pass through the store

From the flow maps: `files-store` (store, list, move and remove a file), `files-share` (share by link and open it),
`post-in-channel` (files on a channel message), `chat` (attachments and run artifacts), `plan-adopted`, `project-removed`,
`account-removed`, `remove-app`, `app-sign-in`, `deploy-model`, `change-app-settings`, `ask-app-again`; and through `minioStep`,
`add-machine`, `put-koala-here`, `upgrade-koala`, `invite-collaborator`, `remove-collaborator`. What the person sees in each is
unchanged by this plan, but for two things: the dependency's name under Needs attention ("file storage (MinIO)") and the
messages that say "the instance's MinIO" (`ObjectStore.ts:23`, `StoredFiles.ts:230`, `stored-files-activities.ts:22`,
`extensions/files/manifest.ts:7`), which name the new store; and one upgrade during which the files move (section 4).

## 2. The candidates

Sources are each project's own pages, read on 2026-12-20. Y yes, P partial, N no, ? the docs do not say and the suite must prove it.

| | Garage 2.6.0 | SeaweedFS 4.58 | RustFS 1.1.0 | Ceph RGW (Rook) | pgsty Silo (the fork) |
| --- | --- | --- | --- | --- | --- |
| Latest, cadence | 2026-11-24, monthly; v3 in beta | 2026-12-14, weekly | 2026-12-18; 1.0 on 2026-09-16 | 21.2.1 2026-12-16 | 2026-12-15, every 2-4 weeks |
| Who | Deuxfleurs (non-profit), NLnet funded | one lead maintainer, sponsors, an enterprise edition | RustFS, Inc., with a CLA | Ceph community, IBM/Red Hat | Pigsty, a small team |
| Licence | AGPL-3.0 | Apache-2.0 | Apache-2.0 (CLA) | LGPL | AGPL-3.0, no CLA pledged |
| One node on k3s | one Rust daemon, about 1 GB RAM | `weed server -s3` or `weed mini` (several services in one process) | one binary | N: an OSD wants 4 GiB, a mon 5 GB and 2 cores, and a raw device | as today |
| Keys and bucket | admin API v2 or CLI after start (also imports a given key) | declarative `s3.json` from a file | admin API | `radosgw-admin` | root from env, others by API |
| Scoped credential | per key per bucket | per bucket and prefix | IAM policies | IAM | IAM policies |
| Health | `GET /health` on the admin port | ? no S3 readiness documented | `/health/ready` | ? | `/minio/health/*` |
| Prometheus | Y | Y | N (OTLP only) | Y (mgr) | Y |
| OAuth for the store itself | N | ? | ? | Y (STS web identity) | Y (as MinIO) |
| Reads MinIO's disk format | N | N | P (preview) | N | Y |

Sources: Garage https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/,
https://garagehq.deuxfleurs.fr/documentation/reference-manual/admin-api/,
https://garagehq.deuxfleurs.fr/documentation/cookbook/kubernetes/,
https://garagehq.deuxfleurs.fr/blog/2026-11-webadmin-release/; SeaweedFS https://github.com/seaweedfs/seaweedfs/releases,
https://github.com/seaweedfs/seaweedfs/wiki/Amazon-S3-API, https://github.com/seaweedfs/seaweedfs/wiki/S3-Credentials; RustFS
https://github.com/rustfs/rustfs/releases, https://raw.githubusercontent.com/rustfs/rustfs/main/docs/architecture/s3-compatibility-matrix.md,
https://docs.rustfs.com/operations/status-check, https://docs.rustfs.com/operations/monitoring; Ceph
https://docs.ceph.com/en/latest/start/minimum-hardware/, https://rook.io/docs/rook/latest/Getting-Started/Prerequisites/prerequisites/,
https://docs.ceph.com/en/latest/radosgw/s3/; Silo https://github.com/pgsty/minio (redirects to `pgsty/silo`).

### Against what Koala uses (section 1)

| Koala's operation | Garage | SeaweedFS | RustFS | Ceph RGW | Silo |
| --- | --- | --- | --- | --- | --- |
| HeadBucket, CreateBucket | Y | Y | Y | Y | Y |
| PutObject, GetObject, HeadObject, DeleteObject | Y | Y | Y | Y | Y |
| Multipart for a stream of unknown size | Y | Y | Y (ListParts P) | Y | Y |
| ListObjectsV2 with prefix and continuation | Y | Y | Y | Y | Y |
| Content-Type kept | Y | Y | Y | Y | Y |
| The AWS SDK's default CRC32 checksum, in a streamed trailer | Y in its code, not its docs | ? | ? | P (bug history) | Y |
| Not found as `NoSuchKey`/`NotFound` | ? | ? | ? (DeleteObject may answer 503 on a missing key) | Y | Y |
| A health answer that goes red when its disk is gone | ? | ? | ? | ? | Y |

**Every candidate supports every S3 operation Koala uses.** None lacks one. What docs leave open is behaviour, not operations:
the SDK's default checksum trailer, the error codes Koala reads, and whether the health answer means anything. Those are what the
suite in section 3 proves first. The features some candidates lack (presigned POST, bucket policy, versioning, tagging,
notifications, conditional writes) are ones Koala does not use.

## 3. The plan

### The choice: Garage, while it is safe and maintained

Garage, chosen by the owner on 2026-12-20, on the two conditions below. SeaweedFS is no longer built beside it; it is the
candidate the same suite is pointed at if Garage fails a condition.

### Garage's two conditions

**Safe.** Checked by tests and a review, at the pinned version:
- The S3 suite (next section) passes against the pinned Garage image for every operation and failure mode Koala relies on. Three
  of them the docs do not settle, so the suite proves them first: a put carrying the AWS SDK's default CRC32 checksum in a
  streamed trailer stores exactly the bytes sent; a missing object answers `NoSuchKey` on get and `NotFound` on head, which
  `ObjectStore` reads as missing, not as the store being down; and the health check goes red while Garage's data or metadata
  folder is gone and green again after.
- Its known advisories at the pinned version are reviewed: Garage's own security notices and release notes, and OSV for the
  version (https://osv.dev), each one listed with whether it reaches Koala's use. One that does and is not fixed at a released
  version fails the condition.
- Both run again at every bump of the pin: the suite because a bump reruns it (`tests/coupling/versions.ts`), the review because
  the bump's commit carries it.

**Maintained.** A stated check, recorded with its sources when the pin is taken, beside the pin:
- a release within the last six months, and the pinned version still a supported major (v1 is end of life; 2.x is current);
- more than one person merging changes in the last six months, read from the project's forge (git.deuxfleurs.fr) or its GitHub
  mirror;
- security reports answered: every advisory published in the last year has a fixed release.

The record is a `maintained` field on the pin's entry in `dependencies.pins.json` (the date checked, each finding and its URL),
read by the pins test, which refuses a bump without a fresh one. The answers today, from the research for this plan: 2.6.0 on
2026-11-24 after 2.5.0 on 2026-10-24 (Docker Hub `dxflrs/garage`; https://garagehq.deuxfleurs.fr/blog/2026-11-webadmin-release/),
three named maintainers and NLnet funding (https://garagehq.deuxfleurs.fr/blog/2026-04-performance-reliability/). The advisory
check was not done yet: Garage's forge refused automated reads, so it is done by hand when the pin is taken.

**If Garage fails either.** The step that found it stops there and does not ship Garage. SeaweedFS's description is written and
run through the same S3 suite and the same two checks, and the result goes back to the owner with what Garage failed and what
SeaweedFS passed; nothing switches stores without their answer. An instance already on Garage stays on its pinned version, which
keeps working, until then.

- **Why Garage.** It is the smallest thing that does what Koala asks: one daemon, about 1 GB, a documented health endpoint and
  Prometheus metrics, and an admin API that promises no breaking change within a major. Its governance is the least likely to
  repeat MinIO: a non-profit, public funding, AGPL with a pledge to stay so. What it lacks, Koala does not use. Its key model (a
  key per bucket) is exactly "a credential per process role" for one bucket.
- **What it costs.** Keys and the bucket are not declarative: a setup step calls its admin API (import the keys the chart made,
  make the bucket, allow each key on it, apply the one-node layout). AGPL is fine for an unmodified image Koala runs beside its
  own code; Koala never links it. v3 is in beta and changes its metrics names and metadata engine; the pin holds 2.x and v3 is a
  later bump through the suite and the two conditions. It cannot take OAuth (question 4).
- **Why not the others.** SeaweedFS is the fallback the conditions name (Apache-2.0, weekly releases, declarative keys, broad S3), but it is
  several services in one process, documents no S3 readiness answer, its admin UI and WebDAV bind without a password unless set,
  and it rests on one maintainer. RustFS is three months past 1.0, says some S3 tests still fail, has no Prometheus, and is one
  company with a CLA; it is the only one that reads MinIO's disk, which Koala does not need. Ceph wants a raw disk and gigabytes,
  too invasive for one person's machine. Silo is a stopgap, not an end: one small team keeping an orphaned codebase alive.
- **Now, whatever is chosen:** move the pin to the current `docker.io/pgsty/silo` release (step 1). It is a security update of
  the store people run today, and the same data directory.

### One S3 dependency suite, at the dependency layer

The store moves from a backend container setup to `packages/environments/src/object-store/`, beside Mongo and Temporal:

- **One description for the store**: `defineDependency({ id: 'garage', ... })` (a `seaweedfs` one is written only if Garage fails
  a condition), with its product step: start the pinned image, wait for its own health answer, run its setup (keys, bucket, grants), wipe (remove
  every object a stamp names), remove. The step is the one the chart's setup Job and the tests both run (one implementation per
  dependency).
- **`dependencyContract` holds each description** (set up, ready, wiped, removed), with fresh instances per file, files side by
  side, as Mongo's does.
- **`objectStoreContract` grows into the S3 contract** and runs against each description through Koala's own `s3ObjectStore`
  (the client Koala uses, `@aws-sdk/client-s3` on its defaults), and against `MemoryObjectStore` at unit. Its cases, each a
  thing Koala relies on:
  - the 256 byte values back exactly, and size on head (as today);
  - a stream of unknown size, which goes multipart, including one larger than a part; an empty object;
  - put with the SDK's default checksum trailer, streamed and buffered;
  - a missing id answers `ObjectMissing` on get and nothing on head; removing twice changes nothing;
  - listing pages past one page (more than 1000 keys) under `files/`, and nothing outside it;
  - the bucket made on first use, and a second process making it at once is fine;
  - a key allowed on the bucket works; a key not allowed is refused with a code `failureOf` calls final, and a stopped store
    with one it calls temporary (`packages/engine-core/src/failures.ts`);
  - the health answer is red while the store's data folder is gone, and green again after.
- **The image is pinned once** in `dependencies.pins.json`, built apart by the dependency image workflow only if Koala ever
  builds it (it does not: the maker's signed image, by digest), and the suite reads the digest from the chart, as
  `real-minio.ts:21-23` does today. A bump of the pin reruns the suite (`tests/coupling/versions.ts`).
- The container and integration layers then take the store from this description, not from `real-minio.ts`.

### Moving existing instances' files

Constraints: an upgrade drops no request; an instance never moves below its data; ids are immutable once written, which is what
makes this simple.

1. **Release N** bumps the chart's `dataVersion` (`charts/instance/values.yaml:1`) from 1 to 2, so no instance goes back to a
   release that cannot read the new store. The chart runs the new store beside MinIO, on the same volume at `stores/garage`.
2. A new setup step, `files-move`, before the backend's pods of revision N start (they already wait on setup steps,
   `templates/app.yaml:39-40`): it checks the room first (the bytes MinIO holds against the free space of the volume,
   `files/services/room.ts:4`), then copies every `files/<id>` MinIO holds and the new store lacks, checking each one's size and
   sha256 as it streams. It is Koala's own code (the instance image), not rclone, so no new outside tool is pinned for it. Run
   again, it copies only what is missing.
3. The old pods keep serving from MinIO while the new ones wait; when the new ones are ready the old ones drain. For that drain,
   revision N's store reads an id the new store lacks from MinIO once, copies it, and answers (question 2). That path lives only
   in revision N.
4. When no pod of an older revision is left, the backend runs a once-named migration (`runOnce`) that copies anything still
   missing and records `files-moved`.
5. **Release N+1** removes MinIO from the chart (StatefulSet, Service, keys, network rule) and the read of step 3. Its chart
   refuses to install, saying why, where `files-moved` is not recorded; then the folder `stores/minio` is removed.
6. Bytes MinIO still holds that no record names are not copied; the sweep's orphan pass already removes such bytes.

What the person sees: nothing during the move unless the room check fails; then the upgrade waits and Needs attention says how
much room the move needs and how much is free (question 3).

### The change list, step by step

Each step is its own commit series, each test watched failing first, at the cheapest layer that catches the fault.

**Step 1: the fork's current release (stopgap, today's store).**
- `dependencies.pins.json:2300-2329`: `minio` to `docker.io/pgsty/silo:<current>` by digest; `charts/instance/values.yaml:55`
  through `npm run pins:write`; the app's tag (`app-spec.ts:203`, `DeployAppActivity.ts:108`) unless the login plan has removed
  the app first.
- Tests: the existing container contract and `instance-chart-stores.container.test.ts` on the new digest; no new test (no
  behaviour changes), the proof is the suite passing on the new pin.

**Step 2: Koala's own S3 client.**
- `ObjectStore.ts`: `minioObjectStore` becomes `s3ObjectStore` on `@aws-sdk/client-s3` and `@aws-sdk/lib-storage` (`Upload` for a
  stream of unknown size); `minioClient` becomes `s3Client`; `minioBucketReader` follows if the archive migration stays (question
  5). `bucket-keys.ts` uses the same client. `missing` reads the SDK's error names.
- `apps/backend/package.json`: `minio` removed, the two SDK packages added; `osv-scanner.toml:59-67` entries for `stream-json`
  removed; `tests/coupling/versions.ts:8` and the `files` concept's patterns (`tests/coupling/concepts.ts:40-41`) name the SDK's
  commands.
- Tests: `ObjectStore.test.ts` rewritten against the SDK's command shape (unit), the container contract against today's store,
  `bucket-keys.container.test.ts`. Run against Silo before any store changes, so a fault here is the client's.

**Step 3: the dependency suite.**
- `packages/environments/src/object-store/` (Garage's description, product step, admin setup), registered in
  `DEPENDENCY_MODULES`; `object-store.dependency.test.ts` with `dependencyContract`; `objectStoreContract` moved to
  `packages/environments/testing/` and grown as above; Garage's pins entry with its `maintained` record and advisory review.
- The pins test refuses a Garage pin or bump whose `maintained` record is missing or older than the bump.
- `tests/tiers/dependency-start.ts:9`: Garage's program.
- This step is where the two conditions are first decided. If either fails, the plan stops here and goes back to the owner with
  SeaweedFS run through the same suite and checks; steps 4 to 7 wait for their answer.

**Step 4: the chart and settings.**
- `charts/instance/templates/garage.yaml` (Service, StatefulSet, config from a Secret, `stores/garage`), the setup step's Job
  (keys imported from `<name>-keys`, bucket, grants, layout), `networkpolicy.yaml:14`, `values.yaml` (image, resources),
  `secret-keys.yaml` (one key per process role: backend, worker, and the move's own), `configmap-env.yaml:26-27`.
- Settings: `minioSettingsFrom` becomes the store's reader with the role's own key (no admin key in any process), every writer of
  those settings and their tests (`dev-split.test.ts:96-99`, `split-stack.ts`, `own-stack.ts`, `settings.test.ts`).
- `platform/lib/dependencies.ts:7`, `:19`, `:185-191` and `platform/wiring/dependencies.ts:84`: the dependency's id, name and
  health check; `failures.ts:32`: the store's own temporary codes, proven by the suite.
- Messages naming MinIO (section 1, the flows paragraph).
- Tests: the chart render tests (unit), `instance-chart-stores.container.test.ts` on a real k3s, `release-live.ts:663-666`'s knock
  (VM, the soak).

**Step 5: the move.** The setup step and the once-named catch-up of section "Moving existing instances' files", the `dataVersion`
bump, the read of step 3 behind a type that exists only in this revision. Tests: the move's planning (what to copy, room) as pure
functions at unit; the copy against two real stores at the dependency layer (MinIO from the pinned Silo image as the source);
the chart upgrade from the last release on a real k3s with files written before and during it, at container; the full upgrade
in `upgrade-koala`'s live suite at the soak.

**Step 6: Loki without its MinIO.** `logging-values.ts`: Loki's single binary on its filesystem store, so the cluster's
monitoring runs no object store at all (question 6). Tests: `app-stack.component.test.ts` and the monitoring container test.

**Step 7, release N+1: MinIO removed.** The chart's MinIO, the read of step 3, the `minio` pins entry, `real-minio.ts`,
`vitest.minio-setup.ts`, the `minio` setup name in `vitest.setups.ts`, `minio-step.ts` and its test, `MinioArtifactStore.ts` if
question 5 says so; the backup tests and the restore drill take the new store's image as their stand-in for an outside S3
(`backup.container.test.ts`, `backup.bats`, `restore-live.ts:26`, `:164`, `restore-lab.ts`). CLAUDE.md's "Files and data" line
and `instance-stores` updated through the register.

### Leftovers (removed as proven, named here as the rules ask)

- `minio` npm package and its `osv-scanner.toml` entries (step 2).
- `MinioSettings`, `MINIO_*` settings and env, `minioHealthUrl`, `MINIO_TITLE`, `minioStep`, `real-minio.ts`,
  `vitest.minio-setup.ts`, `testMinioEnv`, `MINIO_TEST_IMAGE`, `chartMinioImage`, `minioRun`, `minioReady` (steps 4 and 7).
- `XMinioServerNotInitialized` in `failures.ts:32` once no MinIO answers Koala.
- The `loki-minio` workload in `platform-services.ts:31` (step 6).
- With the login plan: `MinioReach`, `minioReachFrom`, `minioEndpoint`, `resolveMinioDefaults`, `specStorageFor`,
  `minioStorageFor`, `POOL_MINIO_STORAGE`, `MinioNativeApp`, the `minio` service binding (`service-binding.ts:17`, `:59-64`;
  `binding-type-seeds.ts:16-17`) and the deployment's `minioRoot*` fields (`platform/lib/types.ts:88-90`). Not removed here.

## Open questions for the owner

Searched first: `npm run said -- minio`, `-- files`, `-- alternative`, `-- drop it as an app`, and the register's
`instance-stores`, `oauth-token-lifecycle`, `oauth-wherever-it-can`, `no-silent-fallbacks`.

1. **Which store.** Answered, 2026-12-20: Garage, as long as it is safe and maintained (section "Garage's two conditions").
2. **The read from MinIO during the one upgrade that moves the files.** What the person sees: a file uploaded in the seconds
   while the old Koala drains still opens after the upgrade. Without it, that upload fails and is asked again. It is a second path
   for one job, so it is asked. Recommendation: allow it, in that one revision only, removed by the next release, which refuses to
   install until the move is recorded done.
3. **Room for the move.** The move needs the files' size free on the disk for a while, since MinIO's copy stays until the next
   release. What the person sees when there is not: the upgrade waits, and Needs attention says how much room the move needs and how
   much is free. Recommendation: that, rather than moving file by file and deleting as it goes, which would break the read of
   question 2.
4. **OAuth for the store.** `oauth-token-lifecycle` puts MinIO among the services that take OAuth; no code does it today, and
   Garage cannot. What the person sees: nothing. Recommendation: the store joins the services that get a credential per process
   role, in a Secret, never an admin one (backend, worker and the move each their own key, allowed on the one bucket), and the
   register's reading says so.
5. **The archive migration of MinIO apps.** It reads the MinIO apps people deployed, once per instance, into their Archive. When
   the login plan removes MinIO as an app, what does a person who had one see? Recommendation: keep the migration until the app's
   removal lands, then remove it with the app, since every instance that runs the removal has run it.
6. **Loki's own MinIO.** Every machine's monitoring runs a MinIO inside Loki's chart, at a version no pin names. What the person
   sees: one fewer program on their machine, logs kept as before. Recommendation: Loki keeps its logs on its own volume, without
   an object store.
7. **Apps that want S3.** With MinIO gone as an app, an app that binds to object storage (`service-binding.ts:17`) has nothing to
   bind to. Should an app get a bucket and its own key on the Koala's file store? What the person sees: such apps deploy without
   a second store. Recommendation: not in this plan; answer it with the login plan's question 6.
