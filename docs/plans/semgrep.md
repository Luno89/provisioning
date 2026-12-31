# Scanning Koala's own code for vulnerabilities: Semgrep

A plan for the owner's sign-off before code (CLAUDE.md rule 6). Written before anything was fixed or built. The owner's words, 2026-12-20:
"we should start running some of the vunerability scans like semgrep". The decision it sits beside is `vulnerabilities-never-block`
in the register (owner, 2026-11-09: "thats a guideline it shouldn't block anything"), which today covers osv-scanner over
`package-lock.json` in ship (`tests/ship.ts:48-51`, `tests/lib/gate-runs.ts:86-91`, `osv-scanner.toml`).

## Where it stands, 2026-12-30

On main at `2444fcdc8`:

- **Built:** `npm run scan:code` scans the last commit with the pinned Semgrep image and the pinned rules, and the instance chart as it
  renders (`1f12a24ac`, merged in `1cb3fe569`). It runs with no network, on two processors and 4 GB, in about 4 minutes, and prints
  what `semgrep.toml` does not judge safe. Findings do not make it fail.
- **Decided, not built:** ship runs this scan and reports without blocking (register, `ship-runs-the-code-scan`, 2026-12-28).
  `tests/ship.ts` still runs only the dependency scan. The same decision wants Koala to fix what its security report finds, which has
  no plan yet. Step 5, Trivy, is pinned and run nowhere.
- **Fixed since the first scan:** M1, M2, M3, L4 and L7 (`security/semgrep-mediums` and the release's chart check); then L1's paths,
  L2, L3, L5 and L6 with the scan.
- **Open:** L8, 86 findings, done in one piece after the release (question 3, answered: register, `container-hardening-after-release`).
- **Gone:** the placeholder modules of L1. The Modules tab and the code behind it were removed (`72084e02e`; question 4, answered:
  register, `modules-tab-removed-until-real`).
- **Settled by what was built:** question 1, the Semgrep image is what runs; question 2, test files are left out and the scan says so.
  Neither was answered by the owner.
- **Corrected:** Semgrep's own ignore list leaves out more than minified and vendored files. It leaves out all of `tests/`, the
  scripts' tests, `apps/frontend/src/test` and `vendor/`, and the scan now says so each time. Read once on their own, those
  folders gave 111 results, 110 of them in `tests/`, and none has been judged.
- **An entry names the lines the rule matched**, trimmed, by the first 16 characters of their sha256. `run-as-non-root` matches only
  the word `spec:`, so one entry for it covers every pod in its file.
- **An entry that matches nothing any more** is printed for removal. No test fails on it, though step 3 below asks for one: an
  edit to a judged line would then block a merge, against `vulnerabilities-never-block`.

## How this was made

- **Commit scanned:** `2454de07e` (main), exported with `git archive` so the scan saw exactly the committed tree.
- **Tool:** Semgrep CE 1.188.0, the official image `semgrep/semgrep:1.188.0-nonroot@sha256:04b2b602cba39cfa1fefc2b860cab08cbed0037ac665cbdeaad4b2da9e0c1368`,
  run through docker as the person (`--user $(id -u):$(id -g)`), `--network none`, `--metrics=off --disable-version-check --oss-only`.
  1.188.0 is the newest release past the 14-day cooling-off Koala applies to every dependency (`COOLING_OFF_DAYS`); 1.189.0 and
  1.190.0 were younger. The image's `nonroot` variant runs as an unprivileged user.
  - **Why the image and not a binary:** Semgrep CE has no standalone binary. It ships as the image or as a Python wheel, and the
    image is what Koala's pin rule already knows how to hold (`pinnedImage`, by digest).
  - **Cross-check:** the scan was repeated with Opengrep 1.30.2, the community fork of Semgrep CE, which is already pinned as a
    ci-tool binary and used nowhere. With the same rules it found 503 results against Semgrep's 501. Of the distinct
    rule-and-line pairs, 441 are shared, Semgrep alone has 1 (`detect-redos` at `scenario.ts:456`) and Opengrep alone has 3
    (`html-in-template-string` at `mechanics.ts:786`, `odoo/export.ts:151` and `land-branch.integration.test.ts:56`).
- **Rules:** `semgrep/semgrep-rules` at commit `8eb1ac1eaf0926a8b0434a68552f74edcda40db4` (2026-12-05).
  - **How they are pinned:** the tarball is fetched by `scripts/ci-tools.sh semgrep-rules` and checked against its sha256
    `8ed3ded7…c8fd8c2`. No rule is fetched from the registry at scan time.
  - **Why they are not vendored:** the rules are under the Semgrep Rules License v1.0, which allows using them but not passing
    them on, so they are never committed to Koala's repository.
- **Rule set:** every `security` folder under `javascript`, `typescript`, `bash`, `dockerfile`, `yaml` (kubernetes,
  docker-compose, github-actions, argo, openapi), `python`, `html` and `json`, plus `generic/secrets` and
  `problem-based-packs/insecure-transport`: 73 folders.
  - These are the registry packs' security rules, `audit` included.
  - Left out: the `correctness`, `best-practice`, `portability` and `maintainability` folders. A first run that included them
    gave 2681 results, mostly `jsx-not-internationalized` (1390) and `missing-template-string-indicator` (631), none of them a
    vulnerability.
- **Excluded from the scan:**
  - `node_modules` and `.ci-tools`;
  - `packages/cdktf-infra/.gen` (the CDKTF provider bindings; the owner kept them out of coupling: "I don't think those should
    count");
  - `*.map`;
  - the repository's own `.semgrepignore` defaults, which skipped 87 files (minified and vendored files and the like).
- **Helm templates:** the templates in `charts/instance/templates/` are not YAML until rendered. Semgrep could not parse them
  (11 syntax warnings), so the instance chart was rendered with `bin/helm template` and placeholder required values, then
  scanned with `yaml/kubernetes` separately. Its 53 results are triaged below as "rendered chart".
- **Not parsed:** one file timed out (`apps/backend/src/activities/CheckRunActivities.ts`). 15 files parsed only partly, mostly
  TypeScript syntax newer than Semgrep's parser.
- **Triage:**
  - Every result was traced to where its value comes from: by reading the code, with `npm run refs` where a caller was needed.
  - Three helpers did the large `audit` groups in parallel against a written brief and the threat model in CLAUDE.md "Security
    and accounts".
  - The true positives were then re-read at their lines before being written here.
  - No fix was made, and nothing was proven live: every exploit path below is read from the code, not exercised.

## Counts

| | Rows | True positive | False positive | Needs the owner |
|---|---|---|---|---|
| Repository scan | 501 | 110 (0 high, 23 medium, 87 low) | 391 | 0 |
| Rendered instance chart | 53 | 38 (low) | 15 | 0 |

Many rows are the same fault seen at several lines (a value flagged where it is joined, then where it is read). The 148 true
positive rows are **11 distinct issues**: 3 medium and 8 low.

## True positives, by severity

Severity, as used here:
- **high:** unauthenticated, or one person reaching another's data or machine;
- **medium:** a signed-in person, a collaborator or a model escaping its scope;
- **low:** defence in depth, where a trusted party must misbehave first, or where the party gains nothing they don't already hold.

### Medium

**M1. A release copies a project's chart to wherever its tree says** (`path-join-resolve-traversal`,
`detect-non-literal-fs-filename`).
- **Rows:** `apps/backend/src/extensions/releases/slot-cluster.ts:117` (x2), `:118` (x4) and `:119` (x4).
- **What the code does:** the files listed from the project's Gitea tree are filtered only by
  `startsWith('deploy/chart/')`. Each one then goes through `path.join(chart, path.relative('deploy/chart', file))`, then
  `fs.mkdir` and `fs.writeFile`.
- **The attack:**
  1. A collaborator, or an agent whose work is merged, pushes a commit whose tree under `deploy/chart` holds an entry named
     `..`, built with git plumbing and pushed raw.
  2. The owner releases that commit.
  3. The release worker writes content the repository chose outside its scratch folder, anywhere the worker can write: the
     instance's data folder, or its own code.
- **What it would take:** this is code execution in the worker that holds the instance's keys, starting from a collaborator's
  push.
- **Not confirmed:** whether the pinned Gitea accepts a `..` tree entry on push. Nothing in the repository sets
  `receive.fsckObjects` for it. If Gitea refuses the entry, this drops to low.

**M2. A model's file tools on a person's machine follow symlinks out of the workspace** (`detect-non-literal-fs-filename`).
- **Rows:** `apps/local-agent/src/sandbox-handlers.ts:77` (x2), `:86` (x2), `:87` (x2) and `:103` (x2), and
  `apps/local-agent/src/local-fs-driver.ts:63`, `:68`, `:69` and `:73`.
- **What the code does:** `resolveInRoot` (`sandbox-handlers.ts:29-37`) and `scopedPath` (`packages/engine-core/src/scope.ts`)
  keep a path inside the root by its spelling alone. Nothing calls `realpath` or `lstat`, or opens with `O_NOFOLLOW`.
- **The attack:**
  1. Someone who can put files in the checkout commits a symlink. That is a collaborator pushing to the project, or an earlier
     command. Examples: `notes.md -> ~/.ssh/id_ed25519`, or a folder `cfg -> ~`.
  2. The agent's `read_file`, `write_file` or `list_dir` call reaches the machine through `sandbox:*`
     (`apps/local-agent/src/agent-work.ts:158-184`).
  3. The call reads the person's secrets into the model's context, where the collaborator can see them in the chat, or
     overwrites files such as `~/.bashrc` or `authorized_keys` as the person.
- **Why medium:** every call on a machine asks first, but the question shows only the innocent path inside the workspace.
  The triage helper called this low. It is medium here because the one who plants the link is a collaborator acting outside
  their project.

**M3. A procedure's `matches()` runs a model's or a person's pattern on V8** (`detect-non-literal-regexp`).
- **Row:** `packages/agent-engine/src/procedure/expr.ts:129`.
- **What the code does:** `new RegExp(String(second)).test(first)`.
- **Who chooses the pattern:** a procedure's author, which is the person or the agent-builder model through
  `request_procedure_change`. It can also come at run time from `inputs` or `value`, which can be an earlier model step's
  output.
- **What it breaks:** the condition node runs in the workflow (`nodes/control.ts:36,56`), so a pattern such as `(a+)+$` freezes
  the Temporal workflow worker and every workflow on it.
- **Rule it breaks:** CLAUDE.md, "A pattern a model, the keeper or a person writes runs on RE2".
  `apps/backend/src/platform/lib/linear-patterns.ts` already offers RE2JS.

### Low

**L1. Module names and app types reach the backend's filesystem unchecked**
(`path-join-resolve-traversal`, `detect-non-literal-fs-filename`, `html-in-template-string`).
- **Rows:** `apps/backend/src/infrastructure/services/BuilderService.ts:31`, `:38`, `:44`, `:48`, `:59` (x2), `:82` (x2),
  `:83`, `:89`, `:90`, `:94` (x2), `:97` (x3), `:99`, `:100`, `:101`, `:102` (x2) and `:104` (x2).
- **Module names:** `PATCH /api/deployments/:id/modules` (`routes/deployments.ts:221-225`) checks only that each name is a
  string. A name with `../` then:
  - has `cp -r` copy any file the backend can read into the app's image build context (line 84);
  - creates folders and files anywhere it can write (lines 89-104);
  - is written raw into a Python manifest, a PHP header and an XML file.
- **App type:** `dep.appType` is free text from the deploy request. It steers which `validate.py` is run, but only one inside
  a folder ending `-custom-plugins`.
- **Who can do it:** only the deployment's owner, through `runnable`, whose `getById` takes the owner's id.
- **Side note:** the branch that writes "mock extensions for clean installation" (lines 86-104) fabricates placeholder modules
  when there is no custom-module repository. That looks like a rule 1 half-implementation; question 4 below.

**L2. `GET /api/modules?appType=` lists folders the request points at** (`path-join-resolve-traversal`,
`detect-non-literal-fs-filename`).
- **Rows:** `apps/backend/src/infrastructure/services/GitModuleService.ts:86`, `:94`, `:95`, `:101` (x2), `:103`, `:117` (x2) and
  `:119`.
- **What the code does:** `path.join(PROJECT_ROOT, '..', `${appType}-custom-plugins`)` with `appType` from the query.
- **Who can do it:** any signed-in person, collaborators included.
- **What they get:** subfolder names and manifest fields, only of folders whose name ends `-custom-plugins`. An array-valued
  `appType` also makes the route answer 500.

**L3. A modules update's log goes where the app's name says** (`path-join-resolve-traversal`,
`detect-non-literal-fs-filename`).
- **Rows:** `apps/backend/src/infrastructure/services/InfrastructureService.ts:96` and `:201` (x2).
- **What the code does:** `AppService.ts:67` passes `getLogPath(`${dep.name}-update-modules`)`, and the app name is free text.
- **What it allows:** a name such as `../../x` makes the log a new file anywhere the backend can write. The suffix is fixed,
  so no existing file is overwritten.
- **Fix:** name the log by the app's id, as `AppJobs.logPathFor` does.

**L4. A tree type's release globs run on V8** (`detect-non-literal-regexp`).
- **Row:** `apps/backend/src/releases/lib/release-paths.ts:13`.
- **What the code does:** a person's `releaseWhen` glob made of many `*` becomes `^[^/]*[^/]*…x$`, which backtracks
  polynomially on every changed path.
- **What it costs:** the person's own release decision hangs. It is the same RE2 rule as M3.

**L5. Odoo export writes xmlids into Python `eval` unescaped** (`html-in-template-string`).
- **Row:** `apps/backend/src/extensions/odoo/export.ts:73`.
- **What the code does:** `ref('${ref}')` uses an `ir_model_data` name read from the person's Odoo.
- **Who could exploit it:** only an Odoo administrator can plant an xmlid with a quote, and that person can already run code in
  that Odoo.

**L6. AES-GCM accepts a short authentication tag** (`gcm-no-tag-length`).
- **Row:** `packages/engine-core/src/payload-codec.ts:52`.
- **What the code does:** `open()` takes whatever tag length the sealed value carries, and Node accepts tags of 4 to 16 bytes
  when `authTagLength` is not given. This path decrypts both stored secrets and every Temporal payload.
- **What it allows:** anyone able to put sealed values where Koala reads them, and to watch whether decryption succeeds, needs
  about 2^32 tries to forge a value with a 4-byte tag instead of 2^128.
- **Fix:** give `{ authTagLength: 16 }`, or refuse a tag that is not 32 hex characters.
- **The flagged twin is safe:** `apps/backend/src/platform/lib/key-rotation.ts:23` is already safe, because its `UNVERSIONED`
  pattern requires a 32-hex tag.

**L7. `delete_file` of `.` or an empty path removes the whole workspace** (`detect-non-literal-fs-filename`).
- **Row:** `apps/local-agent/src/local-fs-driver.ts:80`.
- **What the code does:** `scopedPath` returns `.` for those paths, and `rm({ recursive, force })` then wipes the scope,
  `.git` included.
- **Why low:** it stays inside the workspace, and the call asks first.

**L8. Containers run without a security context** (`allow-privilege-escalation-no-securitycontext`, `run-as-non-root`,
`writable-filesystem-container`, `no-new-privileges`, `writable-filesystem-service`).
- **Rows:** no pod or container in these sets `runAsNonRoot`, `allowPrivilegeEscalation: false`, dropped capabilities or a
  read-only root filesystem.
  - **The instance chart (rendered):** 38 rows. `app.yaml` (backend, edge, worker-engine, worker-cluster, worker-host,
    forward), `cronjob-self-upgrade.yaml`, `job-setup.yaml` (seed, temporal-setup), `minio.yaml`, `mongo.yaml` and
    `temporal.yaml` (temporal, postgres), each with `allow-privilege-escalation-no-securitycontext`,
    `writable-filesystem-container` and `run-as-non-root` (the last once per pod).
  - **`k8s/` manifests:** `allow-privilege-escalation-no-securitycontext` at `k8s/crawl4ai/crawl4ai.yaml:24`,
    `k8s/koala-egress/egress-proxy.yaml:61`, `k8s/qdrant/qdrant.yaml:37`, `k8s/quickwit/quickwit.yaml:37`,
    `k8s/searxng/searxng.yaml:42`, `k8s/tei/tei.yaml:37` and `k8s/verdaccio/verdaccio.yaml:74`. `run-as-non-root` at
    `crawl4ai.yaml:22`, `egress-proxy.yaml:52`, `qdrant.yaml:35`, `quickwit.yaml:35`, `searxng.yaml:40` and `tei.yaml:35`.
    `writable-filesystem-container` at the same seven containers.
  - **Root's compose files:** `no-new-privileges` and `writable-filesystem-service` at `docker-compose.caddy.yml:8`,
    `docker-compose.exporters.yml:4` and `:20`, `docker-compose.headscale.yml:6`, `docker-compose.mailpit.yml:4`,
    `docker-compose.mail.yml:4`, `docker-compose.mongo.yml:5`, `docker-compose.otel.yml:4`, `docker-compose.registry.yml:4`
    and `:17`, and `docker-compose.temporal.yml:4`, `:20`, `:33` and `:51`.
- **Why low:** none of these is a way in by itself. Each makes a compromise of the service worse: the process can gain
  privileges through setuid binaries, and can write its own image's files.
- **Already non-root:** Koala's own image runs as `node` (`Dockerfile:49`). Most of the third-party images run as root, as
  their vendors ship them.
- **Question 3 below:** whether to adopt one hardening baseline.

## False positives

Each line gives the rule, its rows, and why the flagged value is not untrusted.

### Paths (`detect-non-literal-fs-filename`, `path-join-resolve-traversal`): 156 rows

**Operator settings, plus constants.** Data folder, state folder, chart cache, TLS paths, Caddy files.
- `activities/vcluster.ts`: :23, :31, :36, :39, :40, :42, :43 (x2), :44 (x2), :56 and :57.
- `infrastructure/services/InfrastructureService.ts`: :41, :65 (x2), :87, :88, :182 and :183.
- `infrastructure/services/InfisicalService.ts:23`.
- `instances/services/InstanceAddresses.ts:91`.
- `instances/services/InstanceRoutes.ts`: :37, :65, :151, :152 and :154.
- `instances/wiring/instances.ts`: :187 and :202.
- `machines/wiring/machines.ts`: :53 and :64.
- `platform/lib/worker-logger.ts`: :19, :20 and :21 (x4).
- `worker-engine.ts:233`.
- `projects/services/GiteaService.ts:70`.
- `infrastructure/routes/backup.ts:16`.
- `packages/engine-core/src/temporal-tls.ts`: :8 and :15.

**A fresh scratch folder (`withScratch`/`mkdtemp`) plus a constant name.**
- `engine-host/sandboxes/kube.ts`: :49 and :57.
- `engine-host/sandboxes/workspace-documents.ts`: :245, :256, :288, :296, :313, :327, :341, :365 and :383.
- `infrastructure/lib/ssh-keypair.ts`: :13, :16 and :17.
- `infrastructure/services/InfrastructureService.ts`: :141, :156 and :157.
- `projects/services/GiteaService.ts:474`.
- `extensions/releases/slot-cluster.ts:113` (x2). The release name is `[a-z0-9-]` (`projects.ts:18`).

**Log paths Koala made itself** (`logDir/<time>-<random>-<mark>.log`: `AppJobs.ts:265`, `TemporalBridge.ts:821`,
`worker-engine.ts:455`), carried in Koala's own signed and encrypted workflow arguments or records.
- `activities/cluster-monitoring.ts:63`.
- `activities/DestroyAppActivity.ts:30`.
- `activities/DownloadModelActivity.ts:84`.
- `activities/RunPipelineActivity.ts`: :31 and :155.
- `infrastructure/routes/logs.ts:33` (x2). Each record is fetched behind its permission check first.
- `infrastructure/services/AppJobs.ts:265`.
- `infrastructure/services/InfrastructureService.ts`: :134 and :168.
- `machines/wiring/sockets.ts`: :190 (x2), :193 (x2) and :194 (x2). The room is authorized first, at `sockets.ts:146-158`.
- `worker-engine.ts:455`.

**Terraform stack names.** `app-<the owner's machine name>-<8 hex>`, or a platform constant.
- `infrastructure/services/InfrastructureService.ts`: :43 (x2), :44 (x2), :45 (x4), :46 (x4), :47 (x2), :144, :145, :148 (x2),
  :169 and :178 (x2).

**Names Koala sanitised.**
- `infrastructure/services/AppExposureService.ts`: :147, :152 (x2), :153 (x2) and :158 (x2). The namespace is Koala-made,
  `[a-z0-9-]` plus an id tag, and a requested namespace is stripped on every path.
- `instances/services/InstanceRoutes.ts`: :156 (x3), :161 (x3) and :166 (x3). These are readdir names, or an instance name held
  to `^[a-z][a-z0-9]{2,19}$`.
- `instances/wiring/instances.ts:213` (x2). An image tag held to `^[A-Za-z0-9._-]{1,128}$` that names an existing file.

**The guard itself, or a delete that does not follow links.**
- `apps/local-agent/src/sandbox-handlers.ts:33` (x2): the containment check.
- `apps/local-agent/src/sandbox-handlers.ts:120` (x2): `unlink` removes the link, not its target.
- `apps/local-agent/src/local-fs-driver.ts`: :45 (x2) and :48 (x2). `scopedPath` refuses `..` and absolute paths. The symlink
  problem is M2.

**Test code** (fixtures and the test's own temporary folders).
- `engine-host/sandboxes/workspace-documents.integration.test.ts`: :55, :64, :69, :76, :85 (x2), :102 (x2), :172 (x4),
  :352 (x4), :400 and :407 (x2).
- `engine-host/sandboxes/cluster-backend.integration.test.ts:64`.
- `projects/lib/tree-type-sources.test.ts`: :10, :11 (x2) and :12.
- `workflows/AgentRunWorkflow.integration.test.ts`: :988 and :989.
- `activities/vcluster.test.ts:38`.
- `extensions/releases/slot-cluster.test.ts`: :146, :147, :148 and :155.

### HTML in strings (`html-in-template-string`): 48 rows

**Values that are escaped, or not HTML at all.**
- `infrastructure/lib/sign-in-failed-page.ts`: :5, :7 and :8, all through `escaped()`.
- `platform/lib/sign-in-pages.ts:4`, through `escaped()`, which covers `& < > " '`.
- `extensions/odoo/export.ts`: :62, :80, :83, :84, :86, :87 and :100. These are `escapeAttr`/`escapeText`, Odoo identifiers,
  numbers and booleans, or the view's own well-formed arch, written to module XML and not served.
- `infrastructure/routes/clusters.ts:67`. It is served unescaped, but the values are the `PROXY_SERVICES` constant and a
  localhost URL Koala made.
- `instances/lib/oidc.ts:470`: the logout form the OpenID library generates.

**Plain text: a message, a terminal, an SMTP header, a model's text or a TypeScript declaration.**
- `engine-host/tools/mcp-tools.ts:111`.
- `instances/lib/dependency-findings.ts:172`.
- `instances/lib/instance-reach.ts:63`.
- `platform/lib/mail.ts:55`.
- `platform/wiring/root-services.ts:110`.
- `projects/lib/plan-proposals.ts:177`.
- `apps/frontend/src/features/accounts/components/InstanceAddresses.tsx`: :11 and :12 (React text).
- `apps/local-agent/src/join/agent-path.ts:35`.
- `apps/local-agent/src/join/args.ts:54`.
- `apps/local-agent/src/join/steps/service.ts:32`: the person's own plist, made of their own paths.
- `packages/agent-engine/src/procedure/builder/declarations.ts`: :53, :66, :73, :124, :130, :131, :137, :138, :143, :145 and
  :146.
- `packages/engine-core/src/temporal-tls.ts:9`.
- `packages/environments/src/run.ts:111`.
- `eval/level2/stories.ts:36`: an eval fixture.

**Test code.**
- `platform/lib/vps-catalog/interserver-adapter.test.ts`: :6, :7, :8, :9 and :14.
- `instances/lib/oidc.test.ts:190`.
- `apps/local-agent/src/join/join.integration.test.ts`: :415 and :425.
- `packages/environments/testing/world.integration.test.ts`: :501 and :573.

### Patterns (`detect-non-literal-regexp`, `detect-redos`): 34 rows

**The pattern is a constant, or built from constants; only the input varies, and the regex is linear.**
- `engine/lib/hidden-text.ts:44`.
- `eval/level2/score.ts:93`, whose parts are escaped.
- `infrastructure/lib/server-orders.ts:415`.
- `infrastructure/lib/vps-catalog/adapters.ts:369`.
- `infrastructure/services/GitModuleService.ts`: :152 and :158.
- `platform/lib/key-rotation.ts:81`.
- `projects/lib/plan-proposals.ts:21`.
- `apps/local-agent/src/join/steps/nvidia.ts:21`.
- `scripts/pins-write.mjs:16`: patterns from the pins file.

**Flagged as ReDoS, but unambiguous.** Each repeated group starts or ends in a separator its own class excludes, or the length
is capped by a lookahead.
- `eval/level2/scenario.ts`: :408 and :456.
- `infrastructure/lib/egress-proxy.ts:28`.
- `infrastructure/lib/egress-rules.ts:40`.
- `infrastructure/lib/model-server-start.ts`: :89 and :91.
- `infrastructure/lib/root-sign-in.ts:25`.
- `infrastructure/lib/upstream-target.ts:11`.
- `projects/lib/tree-types.ts:130`.
- `apps/frontend/src/features/infrastructure/hooks/useServerOrders.ts:43`.
- `packages/agent-engine/src/procedure/host-operations.ts:30`.
- `packages/environments/src/registry.ts:46`.

**Test code.**
- `instances/testing/root-sign-in-behaviour.ts:313`.
- `platform/lib/root-secrets.test.ts:20`.
- `platform/services/MailService.integration.test.ts:59`.
- `platform/testing/smtp-sink.ts:14`.
- `AppDeployWizard/index.test.tsx`: :177 and :178.
- `packages/cdktf-infra/constructs/app-shapes.test.ts:30`.
- `packages/engine-core/testing/kept.integration.test.ts:20`.
- `packages/environments/src/k3s/k3s.dependency.test.ts:37`.
- `packages/environments/testing/k3s-container.ts:43`.
- `packages/environments/testing/temporal-contract.ts:31` (x2).

### Dynamic methods (`unsafe-dynamic-method`): 17 rows

**The method name comes from Koala's own settings, constants or types, or is a fixed symbol.**
- `accounts/services/sign-in/SignInProviders.ts:96`: the operator's configured providers.
- `index.ts:372`: `JSON_LIMITS` keys.
- `infrastructure/lib/running.ts:123`: a workflow type Koala registered itself.
- `instances/lib/dependency-findings.ts:158`: not a call at all.
- `instances/lib/instance-watch.ts:12`: constant event names.
- `instances/services/RootPresence.ts:59`: a trusted instance socket. A `__proto__` event only throws in its own listener.
- `machines/services/MachineGitService.ts`: :43 and :83 (`Symbol.asyncIterator`).
- `apps/frontend/src/features/engine/lib/agent-groups.ts:36`: a typed enum.
- `apps/local-agent/src/agent-install.ts:39`: `'zip' | 'tar'`.
- `packages/agent-engine/src/procedure/nodes/control.ts:92`: validated against `BUILT_IN_REDUCERS`.
- `engine-host/nodes/host-op-nodes.ts:8`: the name comes from procedure settings, but a prototype name reaches only built-ins
  that gain nothing. An own-property check would be tidier.

**Test code.**
- `activities/CheckRunActivities.test.ts:46`.
- `extensions/grove/testing/grove-world.ts:291`.
- `machines/routes/local-agents.integration.test.ts:78`.
- `machines/services/MachineTemporalGateway.integration.test.ts:174`.
- `workflows/testing/workflow-api.ts:80`.

### Version ranges (`package-dependencies-check`): 68 rows

- **Where:** every `^` range in the eight `package.json` files: `apps/backend` (18), `apps/frontend` (23),
  `apps/local-agent` (7), the root (6), `packages/agent-engine` (4), `packages/cdktf-infra` (6), `packages/context-engine`
  (2) and `packages/engine-core` (2).
- **Why they are false positives:** installs come from `package-lock.json` through `npm ci`, with integrity hashes, and
  osv-scanner already watches that lockfile.

### Secrets in tests and checksums (`generic-api-key`, `detected-mailgun-api-key`, `aws-access-token`, `detected-google-gcm-service-account`, `private-key`): 32 rows

**Test fixtures.** Example strings and dummy keys: `AKIAIOSFODNN7EXAMPLE` is AWS's documented example key, and the rest
include `hf_abcdefghijklmnopqrstuvwxyz`, `data-key-0123456789abcdef…` and `'-----BEGIN PRIVATE KEY-----'` alone.
- `platform/lib/crypto.test.ts`: :11, :18, :21 and :66.
- `infrastructure/services/ServerOrderRecoveryKit.test.ts`: :11, :68, :70, :71 and :95.
- `models/routes/llm-credentials.integration.test.ts:8`.
- `models/routes/llm-credentials-radiance.integration.test.ts:9`.
- `models/testing/llm-credentials-behaviour.ts:13`.
- `files/testing/store-contract.ts`: :8 and :140.
- `infrastructure/lib/platform-provision.test.ts:68`.
- `infrastructure/lib/server-orders.test.ts:14` (x2).
- `infrastructure/services/CredentialService.integration.test.ts:38`.
- `infrastructure/services/CredentialService.test.ts`: :37 and :49.
- `instances/lib/instance-routes.test.ts:95`.
- `instances/lib/machine-access.test.ts:15`.
- `platform/lib/key-rotation.test.ts`: :60, :61 and :93.
- `apps/local-agent/src/join/join.test.ts:95`.
- `apps/frontend/src/features/infrastructure/api/credentials.integration.test.ts:49`.
- `apps/frontend/src/features/monitoring/api/notifications.integration.test.ts:29`.
- `packages/cdktf-infra/constructs/platform-services.test.ts:263`.

**Published sha256 checksums of signing keys, not secrets.**
- `apps/local-agent/src/join/pins.ts:9`.
- `scripts/lib/system-setup.sh`: :5 and :6.

### The rest: 36 rows

**Transport and crypto.**
- `bypass-tls-verification`, `instances/services/InstanceRoutes.ts:25`: the probe reads only the certificate's names from
  this computer's own Caddy, to see whether it was issued, and sends nothing over the connection.
- `bypass-tls-verification`, `socket-caddy.test.ts:118`: test code.
- `gcm-no-tag-length`, `platform/lib/key-rotation.ts:23`: the tag length is already held to 16 bytes (see L6).
- `hardcoded-hmac-key`, `engine/lib/poisoning.ts:253`: an HMAC used as a stable id for a signal, not for authentication.
- `hardcoded-hmac-key`, `platform/lib/auth.test.ts`: :63 and :76, test code.

**Express.**
- `direct-response-write`, `checks/routes/checks.ts:32`: event-stream frames Koala builds for its own scripted check model,
  behind the check's key.
- `express-data-exfiltration`, `infrastructure/routes/deployments.ts:266`: a patch the server computed.
- `express-data-exfiltration`, `instances/routes/oidc-provider.ts:15`: it overwrites the forwarded headers with the
  configured issuer, which is a defence.
- `express-data-exfiltration`, `MetricsService.integration.test.ts:62`: test code.
- `express-res-sendfile`, `instances/routes/instances.ts:95`: `chartFile` holds the tag to `IMAGE_TAG` and to an existing
  file.
- `raw-html-format`, `platform/services/MetricsService.ts:31`: a metrics route label.
- `remote-property-injection`, `extensions/odoo/export.ts:230`: Odoo field names on a plain object that is only serialised.
- `unsafe-formatstring`, `scripts/failed-step.ts:2`: a log line.

**Browser.**
- `js-open-redirect-from-function`, `apps/frontend/src/features/accounts/components/Login.tsx:145` (x2): `resume` is held to
  `^/oidc/interaction/[A-Za-z0-9_-]+$` (`platform/lib/resume.ts`) and prefixed with the site's own base.

**Object paths.**
- `prototype-pollution-loop`, `platform/lib/json-shapes.ts:9`, `procedure/expr.ts:102` and `procedure/template.ts:18`: these
  read along a path and never assign.
- `incomplete-sanitization`, `instances/services/InstanceRoutes.ts:194`: a single wildcard label replaced on purpose.
- `incomplete-sanitization`, `AgentRunWorkflow.integration.test.ts:1844`: test code.

**Shell, Python and images.**
- `ifs-tampering`, `scripts/lib/system-setup.sh`: :38 and :58. These are `local IFS` in a function.
- `python-logger-credential-disclosure`, `docker/odoo/koala_oidc/models.py:126`: it logs a status code only.
- `missing-user-entrypoint`, `docker/mail/Dockerfile:5`: Postfix's master must start as root, and it drops to `postfix`.
  OpenDKIM runs as `opendkim` (`UserID` in the entrypoint).

**Tests.**
- `detect-child-process`, `workspace-documents.integration.test.ts:33`.
- `react-insecure-request`, `packages/engine-core/testing/http.test.ts:12`.
- `unknown-value-with-script-tag`, `instances/lib/oidc.test.ts:191` (x2).

**Device plugins and Verdaccio.**
- **NVIDIA and AMD:** these are the vendors' manifests, and they need the host's devices.
  - `privileged-container` and `allow-privilege-escalation` at `k8s/gpu-device-plugin/amd.yaml:26-27`.
  - `run-as-non-root` at `amd.yaml:14` and `nvidia.yaml:16`.
  - `writable-filesystem-container` at `amd.yaml:24` and `nvidia.yaml:25`.
- **Verdaccio:** `run-as-non-root-security-context-pod-level`, `k8s/verdaccio/verdaccio.yaml:69`. The pod already sets
  `runAsUser: 10001`.

**Rendered chart: 15 rows.** `secrets-in-config-file` at `secret-keys.yaml` (12 keys) and `secret-temporal-tls.yaml` (3). These
are values the chart generates into Secrets at install, which is how secrets reach a pod by reference.

## Proposal: wiring it in

1. **A `semgrep` step in ship, listed beside osv-scanner and never blocking** (`vulnerabilities-never-block`).
   - **What it prints:** after "known vulnerabilities in the packages", ship prints "findings in Koala's own code (Semgrep)":
     each finding not yet triaged as rule, file:line and message, then a count of those triaged.
   - **What it reads:** the repository at the commit, with the exclusions above, plus the instance chart rendered the way
     `tests/coupling/chart-trace.ts` already renders it.
   - **The rules:** the 73 security folders, from the `semgrep-rules` pin fetched by `scripts/ci-tools.sh`.
   - **How it runs:** with no network, so a scan never asks the registry and sends nothing.
   - **What it adds:** a full run took about 4 minutes here at `-j 8`, so the step scans only the files a commit changed since
     the step last passed, like every ship step, and runs in full when the rules or the engine change.
2. **The engine:** question 1. Either the Semgrep CE image by digest, run through docker as the person, or Opengrep's pinned
   binary through `scripts/ci-tools.sh`, the way osv-scanner and gitleaks run. Both read these rules, and they agreed on all
   but 4 of 445 lines.
3. **A false positive is recorded in one place, `semgrep.toml`**, read the way `osv-scanner.toml` is.
   - **What an entry holds:** the rule id, the file, a hash of the matched code (not its line number, which moves) and a
     `reason` saying specifically why it is safe, as in the triage above.
   - **Why not inline:** a `nosemgrep` comment is not offered, because CLAUDE.md allows no code comments.
   - **When an entry goes:** when its code changes, the hash stops matching and the finding is shown again, so a
     suppression never outlives what it judged.
   - **Seeding it:** this plan's 406 false positives seed the file. The step's own test holds that every entry still matches
     something, so dead entries are removed.
4. **A true positive is fixed one per commit, test first**, at the cheapest layer that proves it. Each fix leaves its finding
   gone from the scan.
   - **Unit:** most of these. L1-L4 are validation at a route or a pure function; M3 and L4 move onto RE2 through
     `linear-patterns.ts` (moving `linear-patterns` where agent-engine can import it is part of M3); L6 is a refused short
     tag.
   - **Component:** M1 and M2, with real git and a real filesystem holding a symlink and a `..` tree entry.
   - **Suggested order:** M2, M1, M3, then the lows. L8 is its own plan if the owner wants it (question 3).
5. **Trivy**, pinned at 0.75.0 and fetched by `scripts/ci-tools.sh` but run nowhere today.
   - **Ship:** `trivy config` over `charts/`, `k8s/`, the Dockerfiles and the compose files. Its misconfiguration checks
     render Helm itself, and they are wider than Semgrep's Kubernetes rules (capabilities, host namespaces, image pull policy,
     resource limits). Listed, never blocking, with its checks bundle pinned by digest and given offline. It would replace
     the rendered-chart part of step 1 rather than sit beside it, so one tool owns misconfiguration.
   - **The soak:** `trivy image` over every image pinned by digest in the pins file, for known vulnerabilities in what Koala
     did not write. It needs its vulnerability database, which changes daily and is fetched at run time, and some images
     are very large (vLLM). It never blocks.
   - **Not secrets:** Trivy's secret scan is not proposed. Gitleaks already holds every commit main adds (`tests/ship.ts:44-47`),
     and two secret scanners would be two paths for one job.

## Questions for the owner (as put on 2026-12-20; the first section says what became of each)

1. **Which engine.**
   - **Semgrep CE:** the one you named. It is maintained by Semgrep Inc., which has been moving features from CE into its paid
     product. It is the image only, so ship would need docker.
   - **Opengrep:** the community fork, LGPL, maintained by a group of security companies, with releases monthly. It is one
     pinned binary already in the pins file, run like osv-scanner.
   - **Same rules, same results:** both read the same pinned rules and found the same results here, 445 lines with 4 apart.
   - **Recommendation:** Opengrep, because it needs no docker in the merge lane and matches how every other scanner runs. The
     Semgrep image is pinned on this branch either way, since it did this scan.
2. **Test files: scan them, or leave them out?** Every row in a test file here was a false positive: fixtures, dummy keys, test
   folders.
   - **Leaving them out** removes about 100 rows of noise, but a real key pasted into a test would only be caught by Gitleaks.
   - **Recommendation:** leave out `*.test.ts`, `testing/` and `tests/`, and say so in the step's output.
3. **One container hardening baseline (L8).** The baseline would be `allowPrivilegeEscalation: false`, all capabilities
   dropped, `runAsNonRoot` where the image allows it, a read-only root filesystem with writable volumes where needed, and
   `no-new-privileges` on root's compose services.
   - **The cost:** each third-party image has to be proven in it (Mongo, Postgres, Temporal and MinIO chown their data
     folders at start).
   - **The question:** is this worth its own plan now, or later?
4. **The "mock extensions" branch in `BuilderService.ts:86-104`.** It writes placeholder modules ("Mock module for testing",
   author "Local Test") into a real image when no custom-module repository exists. That looks like a half-implementation
   CLAUDE.md rule 1 names.
   - **The question:** remove it with L1's fix, or does it serve something?
