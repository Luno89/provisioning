# One Koala login: managed people and shareable apps

A plan for the owner's sign-off before code (CLAUDE.md rule 6). Nothing below is built. The register's entry is `koala-login`
in `tests/alignment/decisions.ts`, holding the owner's words of 2026-12-20: "It should be a real login, and we'll need to be able to manage users. The odoo and others should all be using the koala login right? so there should be a full claims and auth flow?",
then "I think odoo login should be implemented and tested already but we need to be able to manage users. things like audiobook library thing and some stuff like that should also be able to be sharable",
and on how: "don't build a god damn thing like that again without doing an audit of what is there and without it fitting in with the big picture of the project".

It builds on decisions already in the register, read in full: `oauth-token-lifecycle`, `apps-sign-in-through-root`,
`app-sign-in-generic`, `app-sign-in-odoo-first`, `collaborators`, `sharing`, `pool`, and the approved
`docs/plans/collaborators.md` (steps 1 and 2 built and merged, `2f336f400` and before; steps 3 and 4 not built).

## How this was made

On `291f0feea` (main), in the worktree `plan/koala-login`:
- **flows**: `npm run flows -- --out <scratch>/flows`. Read: `sign-in` (13 files), `app-sign-in` (323), `invite-collaborator` (158),
  `join-project` (4), `remove-collaborator` (147), `sign-out-everywhere` (67), `project-removed` (165), `account-removed` (174),
  `expose-app` (57), `post-in-channel` (273). Every ending meets its flow; no flow has a missing link. Gaps in `app-sign-in` are
  the known Temporal and interface stops (`AgentRunWorkflow.ts:316/351/429`, `sandbox.ts:85/89`, `deletion-telling.ts:44`).
- **refs** (`npm run refs`, one symbol at a time), 53 symbols, listed in "Symbols traced" with what each found.
- **said** (`npm run said`): "manage users", "sharable", "real login", "audiobook", "roles", "role", "client", "admin", "share",
  "user", "permission", "library", "audiobookshelf", "nextcloud", "oidc", "claims", "sso", "groups", "audit big picture". This
  computer's transcripts start on 2026-12-18 (145 things said); older words are only in the register.
- **read**: the files the refs and maps pointed to, at the lines cited. "read" below means the line was opened after a tool named
  the file. The LSP tool was not available in this session; refs stood in for `findReferences`.
- **web**: each app's own documentation or source for its OpenID Connect support (sources in "Apps, one by one").

## What is there today (the audit)

Each line is a fact on `291f0feea` with the tool that found it. "Earlier audit" marks a point the brief carried from a read
without tools; each was checked.

### Signing in to a person's Koala
1. Root is the one OpenID provider (oidc-provider), and `koala_claims` carry `person`, `operator`, `instance-owner`, `space-of`,
   `collaborator {project}` (`platform/lib/permissions.ts:5-10`, read; `claimsShaped` `instances/lib/oidc.ts:366`, refs).
2. Root signs a collaborator in to the owner's Koala with one `collaborator` claim per project there; `projectsAt`
   (`RootProvider.ts:137-141`) answers only for `instance` clients, and returns nothing to an `app-sso` client (refs:
   `RootProvider.projectsAt` read at `:394`, `:479`, `:510`). Confirmed.
3. A Koala admits its owner or anyone root names a collaborator (`admittedTo`, `oidc.ts:374`, read from
   `RootSignIn.ts:151`; refs). Nobody else, so a person with only an app shared could not get past the Koala's sign-in.
4. Claims reach a signed-in Koala session only through the refresh grant when its access token ends: `CLAIMS_SECONDS = 20 * 60`
   (`oidc.ts:24`), `RootSignIn.fresh` (`RootSignIn.ts:203`) from `platform/middleware/auth.ts:155` (refs). Confirmed: being
   added to a project reaches a signed-in person at the next refresh, up to 20 minutes.
5. Root tells a Koala that its people changed with the bare event `project-people:changed`
   (`engine-host/temporal/stream-worker.ts:47-49`, refs on `PROJECT_PEOPLE_CHANGED`); the Koala only tells its owner's screen
   (`index.ts:191`, refs). It does not refresh the added person's session or rooms. Confirmed.
6. A socket joins its project rooms once, at connection (`machines/wiring/sockets.ts:168-170`, refs on `collaboratingOn`).
   Confirmed: a new project's room is joined only on reconnect.
7. Removal is pushed at once: `ProjectPeople.remove` (`accounts/services/ProjectPeople.ts:156`) → `RootProvider.removedFromProject`
   (`RootProvider.ts:702`, wired at `instances/wiring/instances.ts:281`, refs) → a back-channel logout token with `koala_project`
   (`logoutClaims`, `oidc.ts:391`) → `RootSignIn.backchannel` (`RootSignIn.ts:234-262`) ends the person's sessions there and
   revokes their grants. Confirmed.
8. A non-owner on a Koala reaches only the routes `COLLABORATOR_REACHES` lists (`projects/lib/collaborator-reaches.ts:3-25`),
   applied by `projectsOnly` at `index.ts:370` (refs). Every new surface a non-owner uses has to be added there, beside its
   permissions row: it is a second list of what a non-owner may do, kept as the route guard the collaborators plan asked for.

### The run token
9. A run's token is always the owner's: `RootSignIn.runToken(runId, space)` sends `subject_token: this.settings.owner`
   (`RootSignIn.ts:269-279`), called from `RunTokens.current` with the run only, never its person (`RunTokens.ts:84`; refs on
   `RootSignIn.runToken` and `RunTokenRoot`), and root refuses any other subject (`RootProvider.ts:161`). Confirmed. So since
   collaborators step 2 (`07c7897ff`) a collaborator's run holds a grant narrowed to their project but a token carrying the
   owner's `operator` and `instance-owner` claims, against the reading of `oauth-token-lifecycle`, that a run acts for
   the person with its own token.

### Signing in to apps
10. Root refuses any app sign-in but the app's owner: `signInRefusal` `oidc.ts:309`; `oidc.test.ts:21` asserts a collaborator is
    refused (refs). Confirmed.
11. An app's client carries its Koala, deployment and app type, no project (`appSsoClientMetadata` `oidc.ts:289-303`; `kindOf`
    `RootProvider.ts:64-68`; refs). Confirmed.
12. The edge gate in front of every app that is not public asks `deployment.use`, owner only (`permissions.ts:122`), on a
    deployment resource with no id and no project (`permissions.ts:72`); `EdgeAuthService.useDecision` (`:83`) and `startHandoff`
    (`:150`) pass only `ownerId` (refs). Confirmed. The edge start sends a person who is not signed in to the Koala's own sign-in
    first (`instances/routes/edge-auth.ts:48-53`, read), so the edge only ever admits someone the Koala admits.
13. A deployment's project is `gitappProjectId` (`platform/lib/types.ts:161`), read in 60 places (refs) for releases, secrets,
    MCP servers, monitoring and removal, and by `projectApps` (`projects/lib/project-removal.ts:32-35`), never by authorization.
    Confirmed.
14. The app's owner gets extra claims from `ownerClaimsForAppType` (`infrastructure/lib/sign-in-spec.ts:271`, read at
    `RootProvider.ts:387`, `:484`; refs). Odoo's description has `admin: { setup: true }` (`sign-in-spec.ts:219`), so no claim.
15. Odoo: `docker/odoo/koala-sign-in-setup:101-109` binds only `base.user_admin` to the owner's `sub`;
    `docker/odoo/koala_oidc/models.py:142-147` reads `sub`, `email`, `name` and nothing of `koala_claims`; a sign-in of anyone
    else goes to Odoo's `_auth_oauth_signin`, which makes a user only when Odoo's sign-up allows it. No role maps to an Odoo group.
    It verifies the id_token by hand (`models.py:30-74`), not with a library. Confirmed.
16. Odoo sign-in is proven only for the owner landing as admin (`instances/services/odoo-sign-in.integration.test.ts:275`), at the
    container layer against Odoo 20. `tests/app-sign-in-live.ts` (125 lines) was deleted inside `3639f4ba2`, a commit about
    advisory findings whose message does not mention it (`git show --stat`).
17. `LogoutConfig` (`sign-in-spec.ts:35`) and `AdminBy` (`:30`) are read only in their own type (refs: 3 references each, all
    declarations and the re-export in `infrastructure/index.ts`). `AdminBy.firstUser` and `.setup` are never told apart. No
    `http-setup` adapter exists: `Delivery` is `env | file | exec` (`sign-in-spec.ts:17-20`, refs). Confirmed.
18. `MinioNativeConfig.oidc` (`packages/cdktf-infra/constructs/minio-native.ts:37`) is set only by `app-sso.test.ts:126`; no
    production code passes it (refs). Confirmed.
19. Every app but Odoo is `own-login` (to do or no OIDC), `edge-only` or `not-http` (`sign-in-spec.ts:233-260`, read; refs on
    `BUILT_IN_APP_SIGN_IN`). Confirmed.
20. App sign-in clients hear no back-channel logout: `RootProvider.revoke` gathers every client the person held
    (`oidcForgetAccount`, `RootProvider.ts:695`) and `enqueueLogout` (`:708-721`) drops any client `registration()` (`:266-269`)
    does not know, which is every client but a Koala's. Confirmed. Root does forget the person's app grants and refresh tokens
    there (`:695`), so an app that refreshes is refused; one that keeps its own session is not told.
21. Audiobookshelf, Nextcloud and WordPress each have two deploy paths, a chart and a native construct
    (`packages/cdktf-infra/app-stack.ts:116-142` native, `:369`, `:379`, `:392` chart; refs on `AudiobookshelfApp`,
    `NextcloudApp`, `WordPressApp`). `app-sign-in-odoo-first` left "Pinning and one deploy path for every other app" to do.

### Managing people
22. People are managed per project only: invite, withdraw, remove, the one role `collaborator`
    (`CollaboratorInvite.role`, `types.ts:461-466`; `ProjectPeople` methods `:73-171`, read). Root keeps them in
    `projectMembers` (`ProjectMember`, `types.ts:474-483`; refs: 25 references, all in accounts and `RootProvider`).
23. A person cannot leave a project themselves: root's people routes are `join` and `projectsOn`
    (`accounts/routes/people.ts:28`, `:33`; refs on `ProjectPeople.join`, `ProjectPeople.projectsOn`); removal is the owner's
    (`instances/routes/instances.ts:374`).
24. No view across a Koala's projects, no per-app access. The `operator` grant is written only for the first account
    (`AuthService.ts:181`, `accounts/routes/auth.ts:89`) and by `instances/lib/dev-split.ts:127` (refs on `UserMetadata.roles`).
25. A collaborator cannot read the project's releases: `GET /:id/releases` asks `build` (`releases/routes/releases.ts:17`, read),
    though the approved answer was that a collaborator "sees builds, previews and what is live" (collaborators plan, question 8,
    taken with "Take all recommendations (Recommended)").
26. Board and plan writes are the owner's by `userOf(req).id` (`projects/routes/trees.ts:59`, `:98`, `:104`, `:110`, read), reads
    go through `groveSeenBy(principal)` (`trees.ts:50`); there is no `work` row (`permissions.ts:57`).

### What the tools contradicted, or added
- The earlier audit said `enqueueLogout` "silently skips non-instance clients (RootProvider.ts ~708 → registration() ~266)". True,
  and refs add that `RootProvider.revoke` (`:693-700`) is the only path where app clients reach it: project removal
  (`removedFromProject`, `:702-706`) never names an app client at all, so the project's apps are not even attempted.
- The earlier audit did not name `COLLABORATOR_REACHES` (`index.ts:370`), the route list every new non-owner surface extends.
- The earlier audit did not name `appApiClaims` (`RootProvider.ts:562-578`): an app's API client token carries the owner's
  instance claims, so an API caller acts as the owner at the edge. Sharing does not change that.
- `MinioNativeConfig.oidc` is not merely unpassed: its only writer is a test (`app-sso.test.ts:126`).
- The app-sign-in live suite's removal in `3639f4ba2` is true, and that commit's message says nothing of it: an Odoo sign-in in a
  browser has had no live proof since, only the container test.

### Symbols traced (refs, on `291f0feea`)

| Symbol | References | Outside tests |
| --- | --- | --- |
| `signInRefusal` (oidc.ts:305) | 11 | `RootProvider.ts:479`, `:510` |
| `claimsFor` (oidc.ts:359) | 17 | `RootProvider.ts:169`, `:394`, `:576` |
| `appSsoClientMetadata` (oidc.ts:289) | 3 | `RootProvider.ts:335` |
| `admittedTo` (oidc.ts:374) | 7 | `RootSignIn.ts:151` |
| `logoutClaims` (oidc.ts:391) | 9 | `RootProvider.ts:747` |
| `RootProvider.projectsAt` | 4 | `:394`, `:479`, `:510` |
| `RootProvider.enqueueLogout` | 3 | `:698`, `:704` |
| `RootProvider.registration` | 7 | `:709` |
| `RootProvider.exchange` | 2 | `:110` |
| `RootProvider.createAppClient` | 8 | `instances/routes/instances.ts:302` |
| `RootProvider.revoke` | 14 | `index.ts:143` |
| `RootProvider.removedFromProject` | 4 | `instances/wiring/instances.ts:281` |
| `RootSignIn.runToken` | 20 | `RunTokens.ts:84` (through `RunTokenRoot`) |
| `RootSignIn.backchannel` | 14 | `instances/routes/sign-in.ts:96` |
| `RootSignIn.fresh` | 13 | `platform/middleware/auth.ts:155` |
| `RootSignIn.checkAppToken` | 10 | `EdgeAuthService.ts:106` |
| `EdgeAuthService.useDecision` / `.startHandoff` | 3 / 4 | `:111`, `:124` / `edge-auth.ts:54` |
| `EdgeRevocations.userRevokedAt` | 6 | `EdgeAuthService.ts:109`, `:121` |
| `collaboratingOn`, `sessionView`, `claimsOf` | 5, 9, 12 | `sockets.ts:168`; `accounts/routes/auth.ts:53`; `oidc.ts:361-362` |
| `Claim` | 26 | the claim union; every reader changes only where it switches on `role` |
| `LogoutConfig`, `AdminBy`, `Delivery` | 3, 3, 9 | type-only (sign-in-spec.ts) |
| `ownerClaimsForAppType` | 12 | `RootProvider.ts:387`, `:484` |
| `BUILT_IN_APP_SIGN_IN`, `signInSummaryOf` | 11, 9 | `sign-in-spec.ts:263`; `infrastructure/lib/app-sso.ts:13` |
| `AppSignIn.ensure` / `.forProject` / `.revoke` | 14 / 7 / 7 | `AppSignInActivities.ts:50`; `extensions/releases/release-sign-in.ts:11`; `AppSignInActivities.ts:92` |
| `AppOAuthClients.create` | 10 | `infrastructure/routes/deployments.ts:198`, `AppSignIn.ts:116` |
| `RunTokenRoot` | 8 | `RunTokens.ts:22`, `RootSignIn.ts:86` |
| `ProjectPeople.join` / `.remove` / `.projectsOn` | 15 / 5 / 2 | `accounts/routes/people.ts:28`; `instances/routes/instances.ts:374`; `people.ts:33` |
| `ProjectPeopleDeps.changed` | 8 | `ProjectPeople.ts:114`, `:139`, `:147`, `:160`, `:169`; wired `instances/wiring/instances.ts:282` |
| `PROJECT_PEOPLE_CHANGED` | 18 | `stream-worker.ts:44`, `:48-49`; `index.ts:191` |
| `ProjectMember`, `CollaboratorInvite` | 25, 7 | `accounts/store.ts`, `project-people.ts`, `RootProvider.ts:702` |
| `UserMetadata.roles` | 46 | writers `AuthService.ts:181`, `accounts/routes/auth.ts:89`, `instances/lib/dev-split.ts:127` |
| `RevokedBecause` | 36 | run grants, the run workflow's revoke signal, logout tokens |
| `COLLABORATOR_REACHES` | 14 | `index.ts:370`; frontend double `test/backend/site.ts:136` |
| `reachOf`, `ProjectReach` | 11, 29 | files, project channel, projects, releases (`releases.ts`, `project-app.ts`, `customizations.ts`, `client-import.ts`) |
| `projectApps` | 8 | `project-removal.ts:62`, `deleting-refusals.ts:93`, `releases/lib/project-app.ts:25` |
| `DeploymentMetadata.gitappProjectId` | 60 | none in `platform/lib/permissions.ts` or the edge |
| `MinioNativeConfig.oidc` | 8 | none (writer `app-sso.test.ts:126`) |
| `AudiobookshelfApp`, `NextcloudApp`, `WordPressApp` | 7, 5, 7 | `app-stack.ts:392`, `:379`, `:369` |
| `PushOpenWebUiSettingsActivity` | 5 | `worker-cluster.ts:62` |

The flow maps did not list `COLLABORATOR_REACHES` on any flow's files (it is a route guard mounted in the bootstrap); refs found it.

## The model in one paragraph

Root is the one login for a person's Koala and every app it deploys. Root keeps who may reach what on each Koala as **shares**:
one record per person and thing, the thing a project or an app, each with a role. Every token root issues says what it is for
and carries the claims those shares give: the Koala's session token, each app's id_token, and a run's token for the person who
asked. Each receiver decides from the claims alone: the Koala's permissions table, the edge in front of every app, and the app
itself through the role claim its sign-in description names. A change in someone's access is one event at root: a narrowing
(removed, an app unshared, a role lowered) goes out as the back-channel logout root already sends, to the Koala and to each app
that hears one; a widening (added, shared, a role raised) is told to the Koala over the connection root already holds, and the
Koala renews that person's sessions through the refresh grant at once. The owner manages everyone in one People page on their
Koala; a person sees everything shared with them at root and may leave it.

## The design

### 1. Tokens and claims

| Token | Issued to | Carries | Decided by |
| --- | --- | --- | --- |
| Koala session (`instance` client, code + PKCE, refresh) | the Koala's backend | `koala_claims`: `person`; `operator` + `instance-owner` for the owner; `collaborator {project}` per project share; **new** `app {app, as}` per app shared on its own | the permissions table on the Koala, sockets, the edge |
| App id_token (`app-sso` client) | the app | `sub`, `email`, `name`, `koala_claims` as above, and **new**: the app's role claim from its description (`groups: ["admin"]`, `immich_role: "admin"`, …) | root decides whether to issue it; the app reads its role claim |
| Run token (token exchange, 5 min, refresh) | the run on the Koala | the **asker's** claims as they were when the run started, `koala_run`, `act` = the Koala | tool calls on the Koala; ends with the run or on revocation |
| App API token (client credentials) | an outside caller | the owner's claims (unchanged) | the edge |
| Logout token (back-channel) | the Koala; **new**: each app that hears one | `sub`, `koala_why`, `koala_project` or **new** `koala_app`, `koala_left` | the receiver ends sessions and grants |

New claim: `{ role: 'app'; app: string; as: 'user' | 'admin' }` (an app shared on its own). A collaborator on a project reaches its
apps through the `collaborator` claim and the deployment's project; no second claim.

Root decides an app sign-in from the shares: the owner, someone with an `app` share on that deployment, or a collaborator on the
project the app's client names. The role it signs in with is the highest of: owner → admin; app share → its `as`; collaborator on
the app's project → user.

### 2. A change in access, end to end

| Change | Root | The Koala | The person's browser and sockets | Runs | The app |
| --- | --- | --- | --- | --- | --- |
| added to a project, an app shared, a role raised | writes the share; tells the Koala `access:changed {people}` over the instance connection | renews each named person's held sessions through the refresh grant now (`RootSignIn.fresh` forced), rewrites their claims, moves their live sockets into the new rooms, emits `session:changed` to them | refetches `/me`; the new project or app shows without signing in again | unchanged (claims as at start) | role applies at their next sign-in to the app |
| removed from a project or app, a role lowered, the person leaves | removes the share; queues a logout token for the Koala (today's path, with `koala_app` for an app) and, new, for the app's client when its description names a back-channel path; forgets their grants on the app clients concerned | ends their sessions there (today's path); revokes their live run grants scoped to it; root signs them back in with what is left (register: "Removal from one project ends the person's sessions on that Koala at once and root signs them back in with what is left") | the edge refuses their next request to that app at once, because the edge reads the session root ended | revoked with a handover note (today's path for projects; new for apps) | apps with back-channel logout end the session at once; the others keep their own session until it ends, behind an edge that already refuses |
| the Koala is off | the logout token waits in `logoutDeliveries` (today); the widening is read at the next sign-in | | | | |

This stays inside the standard flows the register asks for: back-channel logout for every narrowing, the refresh grant for every
widening, token exchange for runs.

### 3. Roles

Proposed set (question 1):
- **Project: Collaborator**, the one role decided ("Collaborator only (Recommended)"). Nothing new.
- **App: Can use, or Admin**. Each app's description maps these into the app's own roles. The owner is always the app's admin. A
  collaborator on a project can use its apps ("Yes, the project's apps (Recommended)"); the owner may make one of them admin of
  one app.
- **The Koala itself**: the owner only. No co-owner in this plan.

Trade-offs: two app roles cover every app found below (Audiobookshelf has a third, guest; Kavita has finer roles and library
access). Finer roles per app (Kavita's libraries, Audiobookshelf's guest, Odoo's portal user) would come as extra values in the
app's description, not as Koala roles, so the People page stays two words per app.

### 4. Managing people (what the owner sees)

- **People** in the owner's Koala settings: everyone with a share on this Koala, one row per person: their projects (Collaborator)
  and their apps (Can use / Admin), invites still waiting; Invite (an email and what to share: projects and apps, with the app
  role), change an app's role, remove from one thing, Remove from everything here. Each change shows at once on every open People
  view (the existing `project-people:changed` path, renamed `people:changed`).
- **Project settings → People** (built) becomes this list narrowed to the project; **an app's page → People** is the same list
  narrowed to the app, for apps without a project (Audiobookshelf).
- **At root, "Projects you're on"** becomes **"Shared with you"**: projects and apps, by owner, offline when the Koala is off (as
  today), each with Open and **Leave**. Leaving is the removal path, said as "left".

### 5. Sharing an app

Through its project, or on its own. Either way the share is root's record; the edge, root's app client and the app take it from
the claims:
- **the edge**: the deployment resource gains `id` and `projectId`; `deployment.use` and `see` become owner, collaborator on its
  project, or an `app` claim on it.
- **root's app client**: gains `koala_project` when its deployment belongs to a project (from `gitappProjectId`), and is updated if
  that changes; `signInRefusal` reads the shares.
- **the app**: the description gains a `roles` mapping (replacing `AdminBy` and `ownerClaimsForAppType`): the claim name and the
  values for `admin` and `user`; root adds that claim to the id_token. Each app is configured to create the user at first
  sign-in and to read the claim at every sign-in.

A person with only an app shared signs in to the owner's Koala (the edge's start goes through it) and sees only Shared with you
there (question 2 asks whether the app's address should skip that page).

### 6. Apps, one by one

Sources are each app's documentation or source, read on 2026-12-19. "Adapter" is the delivery adapter of `app-sign-in-generic`.

| App | OIDC | Configured by → adapter | Role from a claim | Back-channel logout | Order |
| --- | --- | --- | --- | --- | --- |
| Odoo 20 | built (pinned `koala_oidc`) | env + exec (built) | none today; add: claim → `base.group_user` (Can use) / `base.group_system` (Admin), set at each sign-in, user made at first sign-in | no | 0 (finish) |
| Audiobookshelf | native ([guide](https://www.audiobookshelf.org/guides/oidc_authentication/)) | web UI only (`authOpenID*` settings, [OidcAuthStrategy.js](https://raw.githubusercontent.com/advplyr/audiobookshelf/master/server/auth/OidcAuthStrategy.js)) → **new `http-setup` adapter** through its admin API | group claim must list `admin`/`user`/`guest`, re-synced each sign-in; Auto Register | not found; RP logout only | 1 (named by the owner) |
| Open WebUI | native ([SSO](https://docs.openwebui.com/features/authentication-access/auth/sso/)) | env → env adapter | `ENABLE_OAUTH_ROLE_MANAGEMENT`, `OAUTH_ROLES_CLAIM`, `OAUTH_ADMIN_ROLES`; `ENABLE_PASSWORD_AUTH=false` | yes, `ENABLE_OAUTH_BACKCHANNEL_LOGOUT`, `/oauth/backchannel-logout` | 2 |
| Immich | native ([oauth](https://docs.immich.app/administration/oauth/), [config file](https://docs.immich.app/install/config-file/)) | config file (`IMMICH_CONFIG_FILE`) → file adapter | `roleClaim` (`immich_role` = `admin`), each sign-in | yes, `/api/oauth/backchannel-logout` | 3 |
| Nextcloud | `user_oidc` app ([README](https://github.com/nextcloud/user_oidc)) | `occ user_oidc:provider …` → exec adapter; the app pinned | `--group-provisioning` from `groups`; whether `admin` makes an admin is undocumented, proven by its contract test | yes, `/index.php/apps/user_oidc/backchannel-logout/<provider>` | 4 |
| Kavita | native since 0.8.8 ([wiki](https://wiki.kavitareader.com/guides/admin-settings/open-id-connect/)) | web UI / `appsettings.json` → http-setup | roles claim: `Login` required, `Admin`, `library-<name>` | not found | 5 |
| WordPress | plugin `openid-connect-generic` 3.12.1 ([plugin](https://wordpress.org/plugins/daggerhart-openid-connect-generic/)) | admin settings → exec (wp-cli) | none built in; a pinned must-use plugin of Koala's maps the claim through the plugin's hooks | not found | 6 |
| Papra | native, Better Auth ([guide](https://docs.papra.app/guides/setup-custom-oauth2-providers/)) | env `AUTH_PROVIDERS_CUSTOMS` → env adapter | none (first user is admin) | not found | 7 |
| Home Assistant | HACS `hass-oidc-auth` only ([repo](https://github.com/christiaangoossens/hass-oidc-auth)) | YAML → file adapter | roles only when the user is made | not found | 8 (low) |
| MinIO (as an app) | native, but the community repository is archived since 2026-04-25 and its console lost administration ([repo](https://github.com/minio/minio)) | env | policies from a claim | not found | question 6 |
| Jellyfin | none in core; the SSO plugin `9p4/jellyfin-plugin-sso` is archived ([repo](https://github.com/9p4/jellyfin-plugin-sso)) | — | — | — | no OIDC |
| Navidrome | none; header auth only ([docs](https://www.navidrome.org/docs/usage/integration/authentication/)), which `apps-sign-in-through-root` rules out | — | — | — | no OIDC |
| Plex | none; every user is a plex.tv account | — | — | — | no OIDC |

Each app's slice is: its image pinned and one deploy path (removing the chart or the native construct, item 21), its sign-in
description with `roles` and `logout`, the adapter if new, a dependency-layer contract test that signs the owner in as admin and a
shared person in as a user against the real pinned app, and the app's line in the routing live suite.

**Apps without OIDC** (Jellyfin, Navidrome, Plex): sharing lets the person past Koala's edge; inside, they use an account of the
app's own. Koala says so where the owner shares it and on the person's Shared with you line (question 4).

### 7. The run token for the person who asked

`RunTokenRoot.runToken(runId, personId, space)`: `RunTokens.current` passes the grant's principal; `RootSignIn.runToken` sends
that person as the subject; `RootProvider.exchange` takes the owner or anyone with a share on this Koala who has a live sign-in
there, and stores `claimsFor(user, kind, shares)` as the run's claims. The token type stays Koala's own (the subject named by id,
vouched for by the Koala's client authentication and the person's live sign-in), as today.

## Flows, before and after

### sign-in (`features/platform/api.ts#signIn`)
- Today: the owner or a collaborator gets in; anyone else lands on root's Projects you're on, told the Koala did not let them in
  (decision `collaborators`). Ends: signed in (`users` record, session cookie); refused.
- After: also someone with only an app shared, who lands on "Shared with you" on the Koala. Ends: signed in with their claims;
  refused for a stranger, unchanged.
- Changes: `oidc.ts:359-362` `claimsFor` adds `app` claims; `oidc.ts:374-375` `admittedTo` admits an `app` claim;
  `RootProvider.ts:137-141` `projectsAt` becomes `sharesAt` (projects and apps); `platform/lib/permissions.ts:5-10` the claim,
  `:240-257` `SessionProject` gains apps; `index.ts:370` the shared-only shell; frontend shell and router as in collaborators step 1.

### app-sign-in (`features/infrastructure/api/deployments.ts#deployApp`)
- Today: ends "Apps shows the app running with its sign-in applied, or the sign-in step that failed and why"; "The person lands in
  the app as its admin with no second login" for the owner only.
- After: adds "Someone the app is shared with lands in it as themselves, with the role they were given"; and "someone it is not
  shared with is refused at the edge" (unchanged words of the edge).
- Changes: `sign-in-spec.ts:30-45` `roles` and `logout` replace `AdminBy`, read; `sign-in-spec.ts:271-275` `ownerClaimsForAppType`
  goes; `RootProvider.ts:378-399` `findAccount` adds the role claim for whoever signs in; `:474-489` `loadExistingGrant` and
  `:508-518` `resultFor` grant the role claim; `oidc.ts:305-311` `signInRefusal` reads shares for `app-sso`;
  `oidc.ts:289-303` and `RootProvider.ts:593-626` `createAppClient` carry `koala_project`; `AppSignIn.ts:98-152` `ensure` passes
  the project, and the deployment's project change updates the client; `docker/odoo/koala_oidc/models.py:95-153` maps the claim
  to groups and makes the user; `koala-sign-in-setup:101-109` stays for the owner.

### invite-collaborator (`features/projects/api/people.ts#inviteToProject`) → becomes **invite** on the People page
- Today: ends "The project's People list the invite waiting, or say why root refused it"; "Whoever opens the emailed link sees who
  invited them to what, or why the invite ended".
- After: the same endings, for an invite naming projects and apps with roles.
- Changes: `types.ts:461-466` `CollaboratorInvite` → a share invite `{ instanceId, to: project | app, name, role }`;
  `ProjectPeople.ts:90-118` `invite`; `accounts/lib/project-people.ts` (`collaboratorInviteOf`, `peopleView`); the Koala route
  `projects/routes/people.ts` and a Koala-wide `people` route; `instances/routes/instances.ts` root side.

### join-project (`features/accounts/api.ts#joinProject`)
- Today: ends "Root lists the project they are on, open or offline since when"; "The owner's People list them". The joined person,
  if already signed in to that Koala for another project, waits up to 20 minutes for the claim (audit 4).
- After: ends as today plus "their open Koala shows the new project at once" (flow 2 above).
- Changes: `stream-worker.ts:47-49` sends the people changed; `index.ts:191` the Koala's handler renews their sessions
  (`RootSignIn.fresh`, `BrowserSessions`) and rejoins sockets (`machines/wiring/sockets.ts:166-170`).

### remove-collaborator (`people.ts#removeFromProject`, `#withdrawInvite`) → **remove** (any share), plus **leave**
- Today: ends "Their sessions on the owner's Koala end at once, and a Koala forgets whoever is on none of its projects"; "The People
  list no longer lists them or the invite".
- After: the same for an app share, plus "the app's own session ends where the app hears back-channel logout", and leave.
- Changes: `RootProvider.ts:702-721` `removedFromProject` → `removedFrom(share)`, enqueueing for the app clients concerned;
  `RootProvider.ts:266-269` `registration` → a delivery address for instance clients and for app clients whose description has a
  back-channel path; `platform/lib/revocations.ts:1-3` `removed-from-app`; `oidc.ts:377-403` `koala_app`; `RootSignIn.ts:244-260`
  reads it; `engine/lib/run-grants.ts` revokes grants scoped to the app.

### sign-out-everywhere, account-removed, project-removed
- Today: sign-out everywhere ends "Every other session is ended" and "The person's app addresses refuse them at the edge"; account
  and project removal end as listed by the maps.
- After: each also reaches the apps that hear back-channel logout (`RootProvider.ts:693-700` stops dropping app clients); project
  removal ends the project's app shares with its collaborators (`ProjectPeople.projectDeleted`, `:164-171`).

### expose-app (`deployments.ts#exposeDeployment`)
- Unchanged ends; `AppSignIn.syncHosts` already updates the client's hosts. Sharing reads the exposure only through the edge.

### post-in-channel (the run token)
- Today: ends "Everyone on the project sees Koala's run live, and the one who asked answers what it asks"; the run's token is the
  owner's (audit 9).
- After: the same ends; the token is the asker's. Changes: `RunTokens.ts:12-16`, `:84`; `RootSignIn.ts:269-279`;
  `RootProvider.ts:148-177`.

### New flows (specs for `tests/coupling/flows.json`, added in the slice that builds each)

```json
{ "name": "share-app", "title": "The owner shares an app with someone, or changes their role on it",
  "entries": ["apps/frontend/src/features/accounts/api/koala-people.ts#shareApp", "apps/frontend/src/features/accounts/api/koala-people.ts#setAppRole"],
  "concepts": ["store", "calls-out"],
  "endings": [
    { "title": "People lists them on the app with their role, or says why root refused", "entries": ["apps/frontend/src/features/accounts/api/koala-people.ts#listKoalaPeople"] },
    { "title": "Their open Koala shows the app at once, and they land in it with that role", "entries": ["apps/backend/src/instances/services/RootSignIn.ts#RootSignIn.fresh"] } ] }
{ "name": "koala-people", "title": "The owner sees everyone who reaches their Koala and what each reaches",
  "entries": ["apps/frontend/src/features/accounts/api/koala-people.ts#listKoalaPeople"],
  "concepts": ["store", "calls-out", "dependencies"],
  "endings": [ { "title": "People lists each person with their projects, apps and roles, invites waiting, or root's state when it cannot be reached", "entries": ["apps/frontend/src/features/accounts/api/koala-people.ts#listKoalaPeople"] } ] }
{ "name": "leave-share", "title": "Someone leaves a project or app shared with them",
  "entries": ["apps/frontend/src/features/accounts/api.ts#leaveShare"],
  "concepts": ["store", "calls-out"],
  "endings": [
    { "title": "Shared with you no longer lists it", "entries": ["apps/frontend/src/features/accounts/api.ts#listProjectsOn"] },
    { "title": "Their sessions there end at once, and the owner's People list no longer lists them", "entries": ["apps/backend/src/instances/services/RootSignIn.ts#RootSignIn.backchannel"] } ] }
```

`remove-collaborator` and `invite-collaborator` keep their names and entries, their endings widened as above.

## Steps, each shippable alone, in order

Every step: red first at the cheapest layer, then the change; drift before; the live suite named at the end of the step.

**1. The run token is the asker's** (closes audit 9).
- Changes: `engine/services/RunTokens.ts:12-16` (`RunTokenRoot.runToken` takes the person), `:84`; `instances/services/RootSignIn.ts:269-279`;
  `instances/services/RootProvider.ts:148-177` (`exchange`: owner or a share there with a live sign-in; claims from the shares);
  test doubles `engine/testing/run-tokens-behaviour.ts:21`, `:114` (refs).
- Tests: unit `RunTokens` asks for the grant's person (`run-tokens-behaviour.ts`); contract `instances/testing/root-sign-in-behaviour.ts`:
  a collaborator's run token carries their claims, a stranger's and a signed-out collaborator's are refused, the owner's unchanged
  (`:650-796` extended). Live: `collaborators-live` asserts the run's token subject through the run's record.

**2. A widening reaches the Koala at once.**
- Changes: `engine-host/temporal/stream-worker.ts:47-49` (people named), `instances/lib/instance-watch.ts:9`, `index.ts:191`,
  `platform/services/BrowserSessions.ts` (renew a person's sessions), `instances/services/RootSignIn.ts:203-223`,
  `machines/wiring/sockets.ts:162-170` (rooms recomputed on renewal), frontend `session:changed` refetching `getMe`.
- Tests: unit the room set from claims; component `BrowserSessions` renewing on the test run's Mongo with a fake root answering
  the refresh; contract root and a Koala built apart: a person on project A, added to B, has B's claim on the next request with no
  sign-in (`root-sign-in-behaviour.ts`); `machines/wiring/project-rooms.integration.test.ts` extended: the socket hears B's room.
  Live: `collaborators-live` adds a second project while signed in and sees it without signing in again.

**3. Collaborators step 3: the board, plans and releases read.**
- Changes: `platform/lib/permissions.ts:57`, `:129-140` a `work` row (owner, collaborator); board and plan writes take
  `projectReach` with `work` (`projects/routes/trees.ts:58-169`, `plans.ts:30-36`, `leaves.ts:32-58`, `branches.ts:27-33`; exact
  `userOf` sites from refs on each when the step starts); `releases/routes/releases.ts:17` asks `see`;
  `projects/lib/collaborator-reaches.ts:3-25` adds those routes; the grove runs start with the asker's principal (step 1's token).
- Tests: unit the `work` row for owner, collaborator, collaborator elsewhere, stranger (`permissions.test.ts`); component the
  board and plan routes as a collaborator (`trees.integration.test.ts`, `plans.integration.test.ts`); live: in `collaborators-live`
  the collaborator moves a story, approves a plan, and sees the releases list.

**4. Collaborators step 4: the project's apps, Odoo first.**
- Changes: `permissions.ts:55`, `:72`, `:119-124` (deployment `id`, `projectId`; `see` and `use` for a collaborator on it);
  `EdgeAuthService.ts:78-86`, `:150`; `machines/wiring/sockets.ts:146-160` (`authorizeRoom` asks the same); `oidc.ts:289-311`;
  `RootProvider.ts:64-68`, `:137-141`, `:378-399`, `:474-518`, `:593-626`; `AppSignIn.ts:98-152`;
  `sign-in-spec.ts:30-45`, `:207-221`, `:271-275` (`roles` for Odoo; `AdminBy`, `ownerClaimsForAppType` removed);
  `docker/odoo/koala_oidc/models.py` (claim → groups, user made, id_token checked with a library);
  `oidc.test.ts:21` changes from "a collaborator is refused an app" to "someone on another project is refused" (owner's yes asked,
  rule 7); `projects/lib/collaborator-reaches.ts` adds the project's apps list.
- Tests: unit `signInRefusal` and the role choice (`oidc.test.ts`), the deployment rows (`permissions.test.ts`), the edge decision
  (`EdgeAuthService.test.ts`); contract the app client with a project signs a collaborator in with `groups: ["user"]`
  (`root-sign-in-behaviour.ts`); dependency/container `odoo-sign-in.integration.test.ts`: a collaborator lands as an internal
  user, not admin, and the owner still as admin; live: in `collaborators-live`, the collaborator lands in the project's Odoo and,
  removed, is refused at the edge.

**5. One People model at root.**
- Changes: `projectMembers` becomes `shares` with `to: project | app` and `role` (`types.ts:461-483`; `accounts/store.ts:58-65`,
  `:184-193`; a startup migration by name); `ProjectPeople` → `People` with `share`, `setRole`, `remove`, `leave`, `peopleOf(instanceId)`;
  `accounts/routes/people.ts` adds Leave; `accounts/lib/account-removal.ts` names `shares`; the Koala's People page
  (`features/accounts/.../KoalaPeople.tsx`, `api/koala-people.ts`), `ProjectPeople.tsx` narrowed from it, root's `ProjectsYoureOn.tsx`
  → "Shared with you" with Leave.
- Tests: unit the view and role rules; component `People` on the test run's Mongo, the migration once; contract the Koala's People
  route against root's; live: `collaborators-live` grows People: invite to two projects, leave one.

**6. Share an app on its own.**
- Changes: the `app` claim (`permissions.ts:5-10`, `:187-189`; `oidc.ts:359-375`); the Koala's shared-only shell; the app page's
  People; `signInRefusal` for an `app` share; `removed-from-app` (`revocations.ts:1-3`, `run-grants.ts`).
- Tests: unit claims and rows; contract the shared person signs in to the Koala and the app, is refused another app; live: a new
  suite `sharing-live` on the gate list (`tests/lib/gates.ts`): the owner shares an app with an invited address, the person lands
  in it, the owner unshares and the next request is refused.

**7. Apps hear back-channel logout.**
- Changes: `RootProvider.ts:266-269`, `:693-721` deliver to app clients whose description has `logout.backChannelPath`
  (`sign-in-spec.ts:35-39` wired); the delivery address from the client's hosts.
- Tests: unit the delivery list; contract a logout token for an app client verified by `jose` the way an app would; dependency:
  with step 8's Open WebUI, its session ends.

**8. App adapters, one app per slice**, in the order of the table: Audiobookshelf (with the `http-setup` adapter), Open WebUI,
Immich, Nextcloud, Kavita, WordPress, Papra, Home Assistant. Each slice as in "Apps, one by one".

## Leftovers to remove (named; removed in the step that replaces them)

- `AdminBy` (`sign-in-spec.ts:30-33`) with `firstUser` and `setup`, and `ownerClaimsForAppType` (`:271-275`; read at
  `RootProvider.ts:387`, `:484`): replaced by `roles` (step 4).
- `RootSignIn.runToken` sending the owner as subject (`RootSignIn.ts:272`) and the owner-only check `RootProvider.ts:161` (step 1).
- `projectsAt`'s instance-only answer (`RootProvider.ts:137-141`) (step 4).
- The bare `project-people:changed` event with no people (`stream-worker.ts:47-49`; `index.ts:191`) (step 2).
- `MinioNativeConfig.oidc` (`minio-native.ts:37-42`, `:68`, `:93-98`) and its only writer `app-sso.test.ts:126`, unless MinIO stays
  an app with an OIDC description (question 6).
- The hand-rolled id_token check in `docker/odoo/koala_oidc/models.py:19-74` (step 4).
- The chart construct or the native construct of Audiobookshelf, Nextcloud and WordPress, whichever is not the one deploy path
  (`app-stack.ts:116-142`, `:369`, `:379`, `:392`; `constructs/audiobookshelf.ts`, `nextcloud.ts`, `wordpress.ts` or their
  `-native` pairs), in each app's step 8 slice.
- `LogoutConfig` is not removed: step 7 reads it.

## Open questions, as the person would see them

Checked first: `npm run said` (the words above) and the register (`collaborators`, `sharing`, `apps-sign-in-through-root`,
`app-sign-in-generic`, `app-sign-in-odoo-first`, `oauth-token-lifecycle`). None of these is answered there.

1. **The roles the owner picks from.** Recommended: People shows Collaborator for a project and Can use or Admin for an app; you
   stay the only owner of your Koala. The other ways: a lighter project role now (the register keeps "Collaborator only" for the
   first pass), or a co-owner who manages your Koala with you.
2. **Opening an app shared on its own.** Recommended: the person opens the app's address, signs in at root, and lands in the app;
   your Koala shows them only "Shared with you" if they open it. The other way sends them through your Koala's page first.
3. **A project's apps for its collaborators.** Recommended: everyone on a project can use its apps, and you can make one of them
   Admin of one app; removing them from the project ends both. The other way: each app shared by hand even inside a project.
4. **Apps with no Koala sign-in (Jellyfin, Navidrome, Plex).** Recommended: sharing lets them past Koala's door, and both you and
   they are told that inside they use an account of the app's own, which you give them there. Later, Koala could make that account
   for them through the app's own admin API (Jellyfin, Navidrome) and show them its password once; Plex only through plex.tv.
5. **Which app signs in through Koala next.** Recommended: Audiobookshelf first (you named it; it needs Koala to set it up through
   its own admin API), then Open WebUI and Immich (settings only), Nextcloud, Kavita, WordPress, Papra, Home Assistant.
6. **MinIO as an app.** Its community edition is archived since 2026-04-25 and its console lost administration. Recommended: stop
   offering MinIO as a deployable app and remove its unused sign-in option. Separate from this plan, the Koala's own file store is
   MinIO too and wants its own look.
7. **A lowered role inside an app that keeps its own session** (Odoo, Audiobookshelf, Kavita, WordPress hear no back-channel
   logout). Recommended: removal is at once everywhere (the edge refuses), and a role lowered from Admin to Can use takes effect in
   the app at the person's next sign-in there, which People says. The other way ends their app session at once through each app's
   own adapter where one exists (Odoo can), app by app.
8. **Someone leaves.** Recommended: Leave on their "Shared with you"; your People list updates live and Needs attention says who
   left what, with no email. The other way emails you.

## Drift

`npm run drift` on this branch after the register entry `koala-login`: 3 findings, B6, I1 and I2, all `missing`, all already
noted; none asked or new, no misquote. `npm run decisions`: 129 decisions, 410 quotes, 49 held word for word to this computer's
transcripts, the three new ones among them.
