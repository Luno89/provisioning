# The Koala CLI: one download, the person's Koala in the terminal

**Where it stands, 2026-12-30** (main at `2444fcdc8`): none of the CLI is on main, which has no `apps/cli`. Steps 1 to 3 are partly
built on the branch `cli/1-fixes` (last commit `a63893380`, 2026-12-27), which no longer merges cleanly: the redesign and the sign-in
work since touch the same files. Steps 4 to 7 are not started, and nothing of it has run on the dev stack. The owner has since settled
where it lives, a program of its own, and asked for it to be audited and to take from the redesign what fits a terminal (register,
`cli-is-its-own-program`, 2026-12-28); neither the audit nor that is done. Only the npm name is still open.

A plan for the owner's sign-off before code (CLAUDE.md rule 6). What is built, and where it departs from the design below, is
under "Built so far"; the rest is not built. The register's entry is `koala-cli`
in `tests/alignment/decisions.ts`, holding the owner's words of 2026-12-23: "Lets plan out a cli for this project, I would like
users to be able to down load a cli and be able to use their koala".

It builds on decisions already in the register, read in full: `apps-sign-in-through-root`, `oauth-token-lifecycle`, `collaborators`,
`koala-login` (the shares model, built through step 4, in part), and the machine's join and its five-minute token (CLAUDE.md,
Machines and Security).

## How this was made

On `9582daebb` (main):
- **said** (`npm run said`): "cli" (1 hit, a "client" answer, not this), "command", "terminal", "device", "headless", "download",
  "install", "cookie", "token store", "browser", "npm". Nothing the owner has settled about a CLI, device flows, or where the CLI
  lives; the owner's words above are the brief.
- **refs** (`npm run refs`) and reads of the files the refs named, cited below. "read" means the line was opened after a tool named
  the file.
- **web**: oidc-provider's device flow and RFC 8628 (the device authorization grant), RFC 8252 (loopback redirects for native and
  installed clients).

## What is there today (the audit)

### Signing in
1. Root is the one OpenID provider, and a client's kind is one of `instance | machine | machine-metrics | root-web | app-api |
   app-sso` (`instances/lib/oidc.ts:46`, read). There is no client for a terminal on a person's own computer.
2. `root-web` is the model for a well-known client of root's own: a named client id, its own key, one redirect at
   `/api/auth/oidc/callback` (`oidc.ts:137`, `:193-204`; `CALLBACK_PATH` `oidc.ts:17`, read). A machine is a client of root's keyed
   by the machine's id with `koala_owner` (`oidc.ts:228-233`, read).
3. The instance's browser sign-in is root's authorization code flow with PKCE: it builds root's authorization url
   (`instances/services/RootSignIn.ts:127-143`, read), takes the code back at its own callback (`:107-109`), stores the person's
   tokens encrypted at rest (`:154-164`), and upserts the person's record on first sign-in (`:189-197`, read).
4. Root answers sign-in interactions at `${OIDC_PATH}/interaction` (`oidc.ts:14`; `RootProvider.ts:503`, grep). The only registered
   non-standard grant is the token exchange for runs (`RootProvider.ts:132`, grep). **The device authorization grant is not
   registered** (grep on `device` in `RootProvider.ts`: no hits).
5. Admission to an instance is one check, `admittedTo` (owner or a share) (`oidc.ts:444`, read).

### Who may act without a browser cookie
6. **Root already issues audience-limited resource tokens per client kind**: an app-api client takes tokens only for its own app, a
   machine or metrics client takes a five-minute token for its owner's Koala alone, anyone else is told `root serves no such
   resource` (`RootProvider.ts:139-158`, read; `MACHINE_TOKEN_SECONDS = 5 * 60` `oidc.ts:40`, read).
7. A Koala checks a machine's token against root's public keys, its own audience and the time
   (`instances/services/RootSignIn.ts:343-345`; `instances/lib/machine-access.ts:45`, read).
8. **The instance's API already takes a bearer token through one hook**: `createAuth`'s `bearer` (`platform/middleware/auth.ts:32`,
   `:206-216`, read) is wired to `runBearersFor` (`apps/backend/src/index.ts:372`; `instances/wiring/sign-in.ts:89-93`, read), and
   `RunBearers` checks the run token, the run's grant, and maps it to a principal (`instances/services/RunBearers.ts:15-33`, read).
   A bearer that is not a live run token is refused.
9. **Sockets do not yet take a bearer**: `sessionOf` reads the cookie session only (`auth.ts:182-185`, read), and sockets sign in
   through `sessionOf` (`platform/middleware/socket-sign-in.ts:47-57`, read). Rooms are authorized per join by the permissions
   table (`machines/wiring/sockets.ts:146`, grep).
10. Root's API is the cookie session of `root-web`; its open routes are named per role (`open-routes.ts`, read; `AUTH_OPEN`
    `accounts/routes/auth.ts:41`, grep). Root's `createAuth` takes the same `bearer` hook (`index.ts:372`), so a bearer path on
    root's API is the same wiring as on an instance.
11. A run token is exchanged only for someone **live signed in to the Koala** (`RootProvider.ts:184`, `:207`, read) — the pattern
    the CLI's token follows, with admission by share in place of a live run.
12. **Revocation is one event.** Signing out everywhere, a password or two-factor change, an account's removal, or a person's
    removal from a project ends the person's sessions at once: root forgets the person's grants for every client it knows
    (`RootProvider.ts:762`, grep; the koala-login audit, items 20 and 7) and sends the Koala a back-channel logout token, which
    ends the sessions, revokes the runs' grants, and is refused again at the edge by `EdgeRevocations.userRevokedAt` (the
    koala-login audit, item 12). A thing signed in with a snapshot of claims is refused against the person's latest revocation —
    the edge does exactly this today for apps; the CLI's token gets the same one comparison.
13. The permissions table is the one place that decides what a principal may do, and a non-owner reaches an instance's routes only
    through `COLLABORATOR_REACHES` (the koala-login audit, item 8; `projects/lib/collaborator-reaches.ts`). A CLI that holds a
    person's claims is held to the same two lists, with no row of its own.

### What a person's Koala offers (the surface the CLI mirrors)
14. Deploys are the instance's API: list, catalogue, pods, helm status, diagnostics
    (`apps/frontend/src/features/infrastructure/api/deployments.ts:32-84`, grep).
15. Models are listed and defaulted on the instance (`apps/frontend/src/features/models/api.ts:336`, `:360`, grep). Chat with a
    model is a conversation and a turn on the engine (`tests/v1-live.ts:160`, `:269-300`, grep: `GET /api/conversations`, a turn
    started in the chat, the answer streamed); turns are readable as a log from an index (`apps/frontend/src/features/engine/api/turns.ts:7-11`, grep).
16. Projects are listed and created on the instance (`apps/frontend/src/features/projects/api/projects.ts:14-17`, grep), and a
    project's people are invited there (the collaborators plan, steps 1 and 2 built).
17. Files live on the instance's own MinIO behind its API, with the overwrite ask and the size check (CLAUDE.md, Files and data;
    the `files` area, `open-routes.ts`' `SHARE_OPEN`).
18. The machine agent is what a program on a person's machine already looks like: it reads its settings from
    `~/.config/koala/machine.json` with `KOALA_ROOT_URL` as the one override, its root url named at the join
    (`apps/local-agent/src/machine-config.ts:24-32`, read), dials out to root (`root-link.ts:44`, grep), and is a bundle the
    machine checks by sha256 when it updates itself (CLAUDE.md, Machines).

### Distribution
19. A release is cut only from a commit that shipped and soaked; GitHub builds and publishes the image; every version and checksum
    is edited in `dependencies.pins.json` alone, and every installer checks a checksum before it runs (CLAUDE.md, Releases).
    Who may sign is pinned in the installer and `verify-release.sh`. A CLI binary published the same way is a new artifact of the
    same pipeline, not a new trust path.

## The model in one paragraph

A person downloads the Koala CLI — an npm package or a single checked binary from a signed release — and runs `koala login`. The
CLI is a **public client of root** named once in root's code, like `root-web`: it signs the person in with PKCE, through a browser
on the same machine (a loopback redirect) or through root's page with a user code when there is no browser. Root gives it the
person's root token, and the CLI keeps it, with its refresh, in `~/.config/koala/cli.json`. With that token the CLI talks to
root's API — what Koalas and projects the person is on, their machines and reports — and asks root for a **five-minute token for
one of the person's Koalas**, audience the Koala's own client, claims the person's own, refused for anyone root would not let in.
The Koala checks that token the way it checks a machine's, through the one bearer hook it already has for run tokens, and the
CLI's requests, sockets and rooms are held to the same permissions table and the same collaborator list the browser is. When
root ends the person's sign-in, the CLI's grant is forgotten at root, its Koala tokens are refused at once against the
person's revocation, and its live sockets are ended by the back-channel logout that already travels. The CLI is a client of
Koala's existing APIs, nothing more: it makes no clusters, runs no workflows and holds no agent — that stays with the machine's
agent — and it reaches a Koala only through the Koala's own address, the same one the browser uses.

## The design

### 1. The client and its tokens

| Token | Issued to | Carries | Decided by |
| --- | --- | --- | --- |
| CLI root token (`koala-cli` client, code + PKCE or device, refresh) | the CLI on the person's computer | the person's claims as root keeps them (`person`; `operator` for the operator), `koala_claims` | root's API through root's bearer hook |
| CLI Koala token (requested with the `resource` of the Koala's client, five minutes, no own refresh) | the CLI, for one Koala | the person's claims for that Koala (owner or their shares), audience the Koala's client id, scope `koala:cli` | the instance's bearer hook, then the permissions table and `COLLABORATOR_REACHES` as for a browser |
| Run token | the run, unchanged | the asker's claims | unchanged |

- **The client**: `koala-cli`, kind `cli`, added to `ClientKind` and `KNOWN_KINDS` (`oidc.ts:46` and `RootProvider.ts:67`). It is
  public — no key, no secret in the bundle — PKCE required, grant types `authorization_code`, `refresh_token` and the device
  authorization grant. Its loopback redirect is `http://127.0.0.1` with the port the CLI chose, as RFC 8252 allows; its device
  authorization endpoint is root's own. A lab root differs only by address, the way a machine's does (audit 18).
- **The Koala token is asked, not kept**: the CLI holds only its root tokens and asks root for a fresh five-minute Koala token
  when the one it has runs out or is refused. The machine already lives this way with its five-minute token (audit 6, 7), so no
  second refresh token, no clock of the CLI's own. Root's `resourceServerInfo` gains the `cli` branch: the person is admitted to
  that Koala by `admittedTo` (audit 5), else the refusal says whose Koala it is and what the person would need.
- **A snapshot is not a pass.** A Koala token carries the claims as issued; the instance refuses one issued before the person's
  latest revocation, the one comparison the edge already makes for apps (audit 12). Removal, a narrowing, or a sign-out everywhere
  is felt at the CLI's next request, not at the token's expiry.
- **No new permission, no new route guard.** The CLI's principal is a `person` principal with the claims the token carries; the
  permissions table and `COLLABORATOR_REACHES` answer for it as for the browser (audit 13). A collaborator's CLI reaches the same
  routes the collaborator's browser does, and nothing else.

### 2. Signing in

- **With a browser** (the default): `koala login` opens root's sign-in in the browser, with a loopback listener on `127.0.0.1`
  taking the code back. The browser signs the person in to root as usual (password, two-factor, or a provider); nothing of the
  person's credentials passes through the CLI.
- **Without a browser** (`koala login --headless`, or no browser found): the CLI asks root for a device code and prints the code
  and the url; the person signs in at the url on any device and enters the code. Root's page for it is a small addition to root's
  web beside its interaction page (audit 4), and approval is explicit: the page says what is asking and for what.
- **Both end the same way**: root's token for the person, checked (issuer, signature, expiry, who) before it is stored, stored in
  `~/.config/koala/cli.json` — the directory 0700, the file 0600, beside the machine's own config (audit 18). The file holds the
  root url, the person's subject and email, the root tokens, and the per-address Koala tokens. Nothing is ever read from the
  environment except the one override the machine's config already sets the pattern for, `KOALA_ROOT_URL` (audit 18).
- **`koala logout`** ends the CLI's sign-in at root (the refresh revoked there) and removes the file. Signing out everywhere in
  the browser ends the CLI too (audit 12); the CLI says so at its next request instead of guessing.
- **The device code has no deadline of its own**: it ends when it is approved, or when the person's sign-in at root ends, or
  when root's grant for it lapses; the grant's lifetime is long (a day), not a limit the person is held to.

### 3. What the CLI does (v1)

The commands, each a client of a route the browser already uses (audit 14-17); the Koala acted on is the one `koala use` set,
defaulting to the person's own:

```
koala login [--headless] [--root <url>]    sign in to root
koala logout                               end the CLI's sign-in at root and locally
koala whoami                               who is signed in, and what they reach
koala use [address]                        which Koala the commands act on
koala status                               the Koala's readiness, its machines, apps and models; the CLI's version beside the latest release
koala machines                             the account's machines and their own reports (GPUs, cores, memory, state)
koala apps list | deploy <app> [model…] | stop <app> | open <app> | logs <app>
koala models list | set-default <model>
koala chat [--model <model>] [--id <conversation>] [first words]
koala projects list | create <name>
koala runs list | follow [run]             a project's agent runs, live; the run's asks are asked of the person, and their answers go back
koala files list | get <path> | put <path>
koala invite <email> --project <name>
```

- **Chat** is a conversation and a turn on the engine, the same as the browser's (audit 15): the answer streams to the terminal
  as it comes, and the wait is the run's, not a limit. A chat that is still going can be continued by its id.
- **`runs follow`** joins the run's rooms over the socket the permissions table admits (audit 9, 13), prints what the run does as
  it happens, and surfaces what the run asks — the run asks the person, and the CLI is where the person answers.
- **`files put`** asks before it overwrites, and says the size before the upload (CLAUDE.md, Files and data), the way the browser
  is asked.
- **What the CLI does not do**: it is not the machine's agent — it installs no k3s, runs no workflows, touches no cluster, and
  holds no kubeconfig (CLAUDE.md, Clusters: `ClusterAccess` is the only caller of kubectl and helm, and the CLI is none of it).
  It reaches a Koala only through the Koala's address (root's Caddy), never loopback, even on the machine that hosts the Koala:
  one path for the CLI, the same path the browser takes. Root's operator surface — releases, DNS, mail — is not the CLI's; the
  operator runs the platform in root's web.
- **A Koala that is off is said as off.** Root not answering and the Koala's address not answering are two different states and
  are said as two different things; neither is read as the other (CLAUDE.md, No silent fallbacks).

### 4. Revocation and lifetimes

| Event | What ends, and when |
| --- | --- |
| `koala logout` | the CLI's grant at root at once; the file removed; live sockets closed by the CLI |
| sign out everywhere, a password or two-factor change, the account removed | the CLI's grant forgotten at root (audit 12); the CLI's Koala tokens refused at once against the revocation (section 1); its live sockets ended by the back-channel logout, tracked by their token's id |
| a person removed from a project, or a role or permission narrowed | as above, scoped to what the share gave; the CLI's next request in that project is refused with the row's sentence |
| the five-minute Koala token runs out | the CLI asks root for a fresh one; a refusal is the row above, said with the reason |

The one window that is not at once is a Koala token already in flight when root is unreachable: it lives out its five minutes, the
same accepted window as the machine's token (audit 6).

### 5. The instance's and root's bearer, one path each

- The instance's `bearer` hook becomes a dispatch on the token: a run token (it names its run) goes to `RunBearers` as today
  (audit 8); a `koala:cli` token is checked against root's keys, its audience (this Koala's client id), its time and the person's
  latest revocation (section 1), and the person's record is upserted as the browser's first sign-in does it (`RootSignIn.ts:189-197`),
  so a collaborator who has never opened the web is signed in to the instance the first time their CLI asks.
- `sessionOf` takes the same dispatch when no cookie is present (`auth.ts:182-185`), so `requireAuth` and the sockets read one
  answer; a CLI socket connection is tracked in `SessionSockets` by its token's id, so ending a person's sessions ends their CLI's
  open connections with their browser's (audit 12).
- Root's API gets the same one hook: a `koala-cli` token is checked as root's own signature, its client, its time and its claims,
  and maps to the person's principal; the launcher and machines routes the CLI uses are root's existing routes, guarded by the
  table as for root's web.

### 6. The CLI itself

- A new workspace `apps/cli`, TypeScript ESM, Node 22, bundled to one file with esbuild the way the machine's bundle is
  (`apps/local-agent/scripts/bundle-machine.mjs`); its command table, its token store and its checks are plain functions in
  `lib`, tested at unit with everything they talk to faked. Its one HTTP client and its one backoff serve every call, and a
  refusal is printed as the server said it, with the url when the url is the reason.
- Real-time is `socket.io-client`, already a dependency of the machine (audit 18's package list, read).
- Output is plain text, one line per thing; `--json` where a command's answer is a list or a record, for scripts. Nothing the
  person typed is sent anywhere but the API calls (CLAUDE.md, Telemetry).

### 7. Distribution

- **npm and a binary, from the same release**: the release pipeline that builds and publishes the image (audit 19) also builds
  the CLI — the npm tarball and a single binary per platform — checks them, and publishes them with their sha256 and the release's
  signature. Installing is as the person: `npm install -g` or the binary to a directory on the path; no root is ever asked.
- **`koala` says its version** at `koala status`, beside the latest release root's catalogue names, so a new CLI is a download,
  never a silent move. A self-update is pinned out of v1 (section 9).
- The npm name is open question 1; the binary is `koala` either way.

## Flows, before and after

### cli-sign-in (new)
- Ends: "The CLI is signed in to root and says who is signed in and what they reach"; "The CLI is signed out, its grant ended at
  root and its tokens gone locally".
- Specs for `tests/coupling/flows.json`, added in step 1:

```json
{ "name": "cli-sign-in", "title": "The person signs the CLI in to root, or signs it out",
  "entries": ["apps/cli/src/commands/login.ts#login", "apps/cli/src/commands/logout.ts#logout"],
  "concepts": ["store", "calls-out"],
  "endings": [
    { "title": "The CLI is signed in and says who and what they reach, or says why root refused", "entries": ["apps/cli/src/commands/whoami.ts#whoami"] },
    { "title": "The CLI's grant is ended at root and its tokens are gone", "entries": ["apps/backend/src/accounts/routes/auth.ts#signOutEverywhere"] } ] }
{ "name": "cli-koala-token", "title": "The CLI asks root for a token to one of the person's Koalas",
  "entries": ["apps/cli/src/lib/koala-token.ts#request"],
  "concepts": ["calls-out", "store"],
  "endings": [
    { "title": "The CLI acts on the Koala with the person's current claims", "entries": ["apps/backend/src/platform/middleware/auth.ts#requireAuth"] },
    { "title": "Root refuses the token and the CLI says whose Koala it is and what the person would need, or says root could not be reached", "entries": ["apps/backend/src/instances/services/RootProvider.ts#resourceServerInfo"] } ] }
```

### sign-out-everywhere, remove-collaborator, account-removed
- Today: end as the maps say, for the browser and the apps (the koala-login plan, "Flows, before and after").
- After: the same, plus the CLI's grant forgotten at root, its Koala tokens refused at once against the revocation, and its open
  sockets ended by the logout that already travels (section 4).
- Changes: `RootProvider.ts:762` `revoke` knows the `koala-cli` client (the koala-login audit, item 20, found `enqueueLogout`
  drops a client its registration does not know — the CLI is a grant, not a logout recipient, and is forgotten there); the
  instance's bearer dispatch and `sessionOf` (section 5); `SessionSockets` tracking by token id.

### sign-in, app-sign-in, invite-collaborator, join-project
- Unchanged: the browser's flows are not touched by the CLI; a collaborator the owner invited signs the CLI in the same root sign-in
  and reaches the project by the same share.

## Steps, each shippable alone, in order

Every step: red first at the cheapest layer, then the change; `npm run drift` before; the live suite named at the end. A new live
suite `cli-live` joins the gate list (`tests/lib/gates.ts`) in step 1 and grows with each step; it needs a model for its chat step,
so it declares it and runs after the suite that provisions the shared model (CLAUDE.md, Tests).

**1. Root signs the CLI in.**
- Changes: `ClientKind` and `KNOWN_KINDS` (`oidc.ts:46`, `RootProvider.ts:67`) gain `cli`; the well-known `koala-cli` client's
  metadata beside `rootWebMetadata` (`oidc.ts:193`), public, PKCE, its loopback and device grants; the device authorization grant
  in root's provider configuration, with root's web page for the code beside the interaction page (`RootProvider.ts:503`);
  `apps/cli` the workspace (its settings reader, its token store, `login` / `logout` / `whoami`).
- Tests: unit the client's metadata, the settings reader and the token store; contract, root and a CLI built apart, both real:
  loopback sign-in, device sign-in, a refusal said as root said it, a sign-out ending the grant; live, `cli-live` on the dev
  stack: a login both ways, `whoami` saying who, `logout` ending it at root.

**2. The CLI reaches root's API.**
- Changes: root's `createAuth` bearer dispatch for the `koala-cli` token (section 5); the launcher data — the person's Koalas and
  projects, open or offline since when — through the route root's launcher already reads, and the machines list with each
  machine's own report (CLAUDE.md, Machines: the report is the only source); `koala use`, `koala machines`, a full `whoami`.
- Tests: unit the token check; component the bearer on root's express, with a stranger's and an ended grant's tokens refused;
  contract root and CLI apart; live, `cli-live` lists the account's machines with their reports, and `use` sets the person's own
  Koala by default.

**3. The CLI's Koala token, and the instance's bearer dispatch.**
- Changes: `resourceServerInfo`'s `cli` branch (section 1, audit 6, 11); the instance's bearer dispatch and the `sessionOf`
  branch, one path (section 5); the revocation comparison for a token that is a snapshot (section 1); `SessionSockets` tracking
  by token id; the CLI's Koala-token asking (audit 15's `cli-koala-token` flow); `koala status`, `apps list`, `models list`.
- Tests: unit `resourceServerInfo`'s branch (owner admitted, a collaborator admitted, a stranger refused with whose Koala it is),
  the token check and the revocation comparison; contract, root and a Koala built apart: a collaborator's token admitted, a
  stranger's refused, and **a removed collaborator's not-yet-expired token refused at once**; live, `cli-live` acts on the person's
  own Koala over its address, and the same commands from the CLI on the machine that hosts the Koala take the same path.

**4. Apps and files.**
- Changes: `apps deploy | stop | open | logs` and `files list | get | put` on the instance's existing routes (audit 14, 17); the
  overwrite ask and the size before the upload in the CLI (CLAUDE.md, Files and data).
- Tests: component the routes as a CLI principal, owner and collaborator; live, `cli-live` deploys an app, opens it, reads its
  logs, and moves a file in and out, asked before the overwrite.

**5. Chat.**
- Changes: `koala chat` on the engine's conversation and turn routes (audit 15), the answer streamed as it comes, `--model` from
  `models list`, a chat continued by its id.
- Tests: component a turn started and read back as a CLI principal; live, `cli-live` chats with the shared model: the turn runs,
  the answer streams, and what the model said is not what the step hinges on (CLAUDE.md, Tests) — the shared model's suite proves
  a real model answers.

**6. Projects, runs and invites.**
- Changes: `projects list | create`, `runs list | follow` (the run's rooms over the socket, the run's asks surfaced to the person
  and their answers going back, audit 9, 13), `invite` (the collaborators plan, built steps 1 and 2).
- Tests: component the runs and invite routes as a CLI principal; live, `cli-live` creates a project, follows an agent run —
  the agent's part played by a scripted model, everything else real (CLAUDE.md, Tests) — answers what the run asks, and invites a
  collaborator who then signs the CLI in and works the project as their share allows.

**7. Distribution.**
- Changes: the release pipeline builds the CLI's npm tarball and per-platform binaries beside the image, checks and signs them
  the way it does the image (audit 19); the install is as the person, no root; `koala status` says the version beside the latest
  release (section 7).
- Tests: the pipeline's own checks for the new artifacts; live, `release-live` proves a CLI from a published release signs in to
  a root from that release and completes `cli-live`'s core against it.

## Built so far (2026-12-27)

What is built is on the branch `cli/1-fixes`, which is not merged: `main` holds this plan and none of the CLI's code.

Steps 1 to 3 are built in part, and none is done: `cli-live` is not written and nothing here has run on the dev stack.

- **Step 1**: `koala login` in a browser and with a code, `logout`, `whoami`. Both ways, root asks the person before the CLI gets
  anything, naming the CLI, every time. The wait ends when they allow it, when they refuse it, or when they press Ctrl-C; a browser
  that was only closed tells the terminal nothing, so the terminal shows the address again and how to stop. Left: `cli-live`.
- **Step 2**: root answers the CLI's token, `koala use`, `koala machines`. Left: each machine's GPUs, cores and memory, which the
  machine reports to its Koala and root does not hold; `cli-live`.
- **Step 3**: the Koala token, the instance's bearer, `status`, `apps list`, `models list`. Left: sockets (`sessionOf` and
  `SessionSockets` for a CLI), which no command before step 6 opens; the machines and the CLI's version beside the latest release
  in `koala status`; `cli-live`.

Where it departs from the design above, for the owner to accept or turn down:

- The flag is `koala login --device`, where section 2 says `--headless`.
- The CLI asks root for a Koala token with its access token, which ends with its sign-in; an id token outlived a sign-out.
- A Koala that is not shared and one that does not exist get one answer, where section 1 says whose Koala it is: whose it is was
  told to anyone who tried its id.
- Someone who holds only an app's share gets no Koala token, as their browser opens the app and never the Koala.
- At root the CLI reaches only the routes its commands read, and never as the operator, where section 1 adds no guard.
- The settings file keeps no Koala token and no Koala address: the token is asked for each command and the address comes from root.
- `koala logout` with root unreachable keeps the sign-in and says so, so it can be run again.

## Leftovers to remove (named; removed in the step that replaces them)

- The direct bearer branch in `requireAuth` (`auth.ts:206-216`) is subsumed by `sessionOf` taking the dispatch (step 3): one
  place answers "who is this request from".
- `runBearersFor`'s wiring (`instances/wiring/sign-in.ts:89-93`) becomes the dispatch's run-token branch (step 3); `RunBearers`
  itself is unchanged.

## Open questions, as the person would see them

Checked first: `npm run said` and the register. Nothing there settles the first. The second was found after this plan was signed
off: "How this was made" says the owner had settled nothing about where the CLI lives, and the register did hold an answer.

1. **The name on npm.**
   - The binary is `koala` either way.
   - Unless you say otherwise, the npm package is `koala-cli` (unscoped); if you have an npm org the releases should publish
     under, it is that org's scope.
2. **Where the CLI lives.** On 2026-11-19, asked "Where should the `koala` CLI live?", the owner answered "In the machine agent's
   program (Recommended)" (register, `koala-develops-itself`). Section 6 here, signed off on 2026-12-23, makes it a program of its
   own, `apps/cli`. **Answered on 2026-12-28:** a program of its own (register, `cli-is-its-own-program`), which is this plan's
   design.

## Later, pinned by the owner

- **The CLI takes over the machine's join command.** Adding a machine is the core product (the register), and the join's one
  command would sit under `koala machines add`; the join is not touched in v1.
- **A self-update for the CLI.** The machine's agent updates itself to the bundle Koala names, checked by sha256 (CLAUDE.md,
  Machines); `koala update` would do the same for the CLI. v1 says its version beside the latest release and leaves the download
  to the person.

## Drift

`npm run drift` on this branch (this plan written, 2026-12-23): 3 findings, B6, I1 and I2, all `missing`, all already noted;
none asked or new, no misquote. The register entry `koala-cli` is added at sign-off, and every new finding for the owner is
asked before code or noted with why.
