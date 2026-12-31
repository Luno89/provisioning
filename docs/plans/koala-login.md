# One Koala login: managed people and shareable apps

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built and merged:** steps 1 to 7 (`37cd54de1`, `213eeb404`, `7a7461f08`, `0f9c23b4d`, `6f19f83ce`), Audiobookshelf, Immich, Nextcloud
  and Navidrome of step 8, step 9 and step 10 (`8d9eb11e5`), between 2026-12-20 and 2026-12-27. `sharing-live` last passed on
  2026-12-28 and failed on 2026-12-30, after the redesign merged.
- **Left out by the owner:** Plex (register, `plex-out-navidrome-in`).
- **Not built:** signing in through root to Open WebUI, Kavita, WordPress, Papra, Home Assistant, Jellyfin and Hermes, which keep their
  own logins behind Koala's edge (`BUILT_IN_APP_SIGN_IN`, `apps/backend/src/infrastructure/lib/sign-in-spec.ts`); the Immich phone app;
  telling the owner that someone left, and letting the owner remove that person's app accounts for good (today that happens only
  when the person's own Koala account is removed); the Koala Home button, pinned by the owner.
- **Built since the notes below:** an owner's Koala links to everything shared with them.
- **Questions at the end:** 10 was built as recommended, an app of a type no longer offered is kept and what is bound to it shows
  under Needs you. 9 and 11 are still the owner's; the code does what the plan says it does unless told otherwise.

A plan for the owner's sign-off before code (CLAUDE.md rule 6). The register's entry is `koala-login`
in `tests/alignment/decisions.ts`, holding the owner's words of 2026-12-20: "It should be a real login, and we'll need to be able to manage users. The odoo and others should all be using the koala login right? so there should be a full claims and auth flow?",
then "I think odoo login should be implemented and tested already but we need to be able to manage users. things like audiobook library thing and some stuff like that should also be able to be sharable",
and on how: "don't build a god damn thing like that again without doing an audit of what is there and without it fitting in with the big picture of the project".

It builds on decisions already in the register, read in full: `oauth-token-lifecycle`, `apps-sign-in-through-root`,
`app-sign-in-generic`, `app-sign-in-odoo-first`, `collaborators`, `sharing`, `pool`, and the approved
`docs/plans/collaborators.md` (steps 1 and 2 built and merged before this plan, `2f336f400`; steps 3 and 4 built by this plan's own
steps 3 and 4).

## How this was made

On `291f0feea` (main), in the worktree `plan/koala-login`:
- **flows**: `npm run flows -- --out <scratch>/flows`. Read: `sign-in` (13 files), `app-sign-in` (323), `invite-collaborator` (158),
  `join-project` (4), `remove-collaborator` (147), `sign-out-everywhere` (67), `project-removed` (165), `account-removed` (174),
  `expose-app` (57), `post-in-channel` (273). Every ending meets its flow; no flow has a missing link. Gaps in `app-sign-in` are
  the known Temporal and interface stops (`AgentRunWorkflow.ts:316/351/429`, `sandbox.ts:85/89`, `deletion-telling.ts:44`).
- **refs** (`npm run refs`, one symbol at a time), 53 symbols listed in "Symbols traced", and on 2026-12-20 the permissions
  table and its callers (`PERMISSIONS`, `ruleFor`, `authorize`, `allowed`, `Actions`, `SessionProject`) for the roles step.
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

## What the owner settled on 2026-12-20

After reading the first version of this plan, the owner answered its first three questions:
- On roles (owner, 2026-12-20): "The projects themselves should have their own roles and permissions, so the deployed instance is like any other application, by default collaborators on a project can get admin on the deployed instance of the project. I really don't understand why your asking this, I asked for user managment, if I invite someone i should be able to change anything I want about their login. Are you just asking about defaults?"
- On an app shared on its own (owner, 2026-12-20): "default for just inviting someone can be listener and any other deployment like that it can just be reader", then "whatever a normal user is, if a default user can manage their own library of music or whatever the applciation they get invited to thats fine".
- On opening shared apps (owner, 2026-12-20): "Humm straight to the app works until they have access to more than one, so we need something that lets them see multiple apps they have access too... kinda like google does with thier suite of applcations like email, and calendar like apps".
- On a button inside each app (owner, 2026-12-20): "can we do something simple like script injection? we might have to maintain and find a place to inject a Koala Home button or something in each app", then "lets skip button injecting for now, we can put a pin in it, lets just do what we talked about up until then".

How this plan reads them. This reading was given to the owner, who did not correct it:
- **The owner controls everything about each person's access.** Each project has its own roles: named, editable sets of the
  project's permissions, one of them the default. The owner can change a role, or one person's permissions, at any time; remove
  a person from one thing or from everything; and end their sessions. A person's own password, two-factor and email stay theirs at
  root (CLAUDE.md, Security: "Risky changes ask for proof").
- **A project's deployed app is an app like any other.** Access to it is an app share, the same as for an app shared on its own.
  By default, someone added to a project gets the app's admin role on each of the project's apps; the owner can change that per
  person.
- **An app shared on its own** gets, by default, the app's normal user role: whatever an ordinary account is in that app (an
  Audiobookshelf user who keeps their own listening, a Kavita reader). Each app's sign-in description names its normal role and its
  admin role. The owner can change it per person.
- **Opening a shared app's address lands straight in the app.** Beside that, a launcher: root's page of everything shared with a
  person becomes a grid of apps and projects across every Koala, grouped by owner, offline ones shown so, each opening straight in
  and signed in. The owner's Koala shows the same launcher in its menu.
- **The in-app Koala Home button is pinned**, not in these steps (see "Later, pinned by the owner").

Later the same morning the owner answered the rest, each taken up where it is cited:
- apps with no OpenID Connect get an account Koala makes (section 6b);
- the app order is one of each kind, Audiobookshelf first (step 8);
- MinIO is dropped as an app to deploy (step 10);
- a narrowing ends the person's session in each app, through an adapter per app built on the established patterns (section 6c);
- leaving or removal sends no email and keeps the app accounts until removed for good (section 6d).

## The model in one paragraph

Root is the one login for a person's Koala and every app it deploys. Root keeps who may reach what on each Koala as **shares**:
one record per person and thing (a project or an app). A project share names one of the project's roles, plus any permissions the
owner added or took away for that person. An app share names one of the app's roles. A project's roles are the project's own data
on the owner's Koala: named sets of the project's permissions. Every token root issues says what it is for and carries the claims
the shares give: the Koala's session token, each app's id_token, and a run's token for the person who asked. Each receiver decides
from the claims: the Koala resolves a project claim through that project's roles; the edge in front of every app reads the app
claim; the app reads the role claim its sign-in description names. A change in someone's access is one event. When it narrows
(removed, a role or permission lowered, an app unshared), root sends the back-channel logout it already sends, to the Koala and to
each app that hears one. When it widens (added, a role raised, an app shared), root tells the Koala over the connection it already
holds, and the Koala renews that person's sessions through the refresh grant at once. A role edited on the Koala is applied there
at once to everyone holding it. The owner manages everyone in one People page on their Koala. A person sees everything shared with
them in one launcher and may leave any of it.

## The design

### 1. Tokens and claims

| Token | Issued to | Carries | Decided by |
| --- | --- | --- | --- |
| Koala session (`instance` client, code + PKCE, refresh) | the Koala's backend | `koala_claims`: `person`; `operator` + `instance-owner` for the owner; per project share `collaborator {project, as, plus?, minus?}`; per app share **new** `app {app, as}` | the permissions table on the Koala, resolving `as` through the project's roles; sockets; the edge |
| App id_token (`app-sso` client) | the app | `sub`, `email`, `name`, `koala_claims`, and **new**: the app's role claim from its description, for the person's app role (for example `groups: ["user"]` or `immich_role: "admin"`) | root decides whether to issue it; the app reads its role claim |
| Run token (token exchange, 5 min, refresh) | the run on the Koala | the **asker's** claims as they were when the run started, `koala_run`, `act` = the Koala | tool calls on the Koala; ends with the run or on revocation |
| App API token (client credentials) | an outside caller | the owner's claims (unchanged) | the edge |
| Logout token (back-channel) | the Koala; **new**: each app that hears one | `sub`, `koala_why`, `koala_project` or **new** `koala_app`, `koala_left` | the receiver ends sessions and grants |

The `collaborator` claim keeps its name and gains `as` (the project role's id) and the person's own additions and removals. The
Koala resolves the claim to permissions from the project's roles at each decision. So editing a role needs no new token, and
changing one person's role or permissions is a share change at root that travels as in section 2.

New claim: `{ role: 'app'; app: string; as: string }`, where `as` is one of the roles the app's description names.

Root decides an app sign-in from the app shares alone: the owner (always the app's admin role), or someone with an app share on
that deployment. A project's apps are no exception: joining a project makes app shares for its apps (section 5).

### 2. A change in access, end to end

| Change | Root | The Koala | The person's browser and sockets | Runs | The app |
| --- | --- | --- | --- | --- | --- |
| added to a project or app; their role or permissions widened | writes the share; tells the Koala `access:changed {people}` over the instance connection | renews each named person's held sessions through the refresh grant now (`RootSignIn.fresh` forced), rewrites their claims, moves their live sockets into the new rooms, emits `session:changed` to them | refetches `/me`; the new project or app shows without signing in again | unchanged (claims as at start) | the new role applies at their next sign-in to the app |
| removed from a project or app; their role or permissions narrowed; the person leaves | changes or removes the share; queues a logout token for the Koala (today's path, with `koala_app` for an app) and, new, for the app's client when its description names a back-channel path; forgets their grants on the app clients concerned | ends their sessions there (today's path); revokes their live run grants scoped to it; root signs them back in with what is left (register: "Removal from one project ends the person's sessions on that Koala at once and root signs them back in with what is left") | the edge refuses their next request to that app at once, because the edge reads the session root ended | revoked with a handover note (today's path for projects; new for apps) | apps with back-channel logout end the session at once; the others keep their own session until it ends, behind an edge that already refuses |
| a project role edited on the Koala | nothing | applies it at the next decision for everyone holding it; when a permission is taken away, revokes the live run grants of the holders that used it and emits `session:changed` to them | refetches `/me` | narrowed: revoked as above | unchanged (project roles do not reach apps) |
| the Koala is off | the logout token waits in `logoutDeliveries` (today); the widening is read at the next sign-in | | | | |

This stays inside the standard flows the register asks for: back-channel logout for every narrowing, the refresh grant for every
widening, token exchange for runs.

### 3. Roles and permissions

**A project's permissions** are the project rows of the permissions table, today `see`, `message`, `ask`, `propose`, `change`,
`invite`, `build`, `promote`, `see-secrets`, `see-env` (`platform/lib/permissions.ts:57`, `:129-140`), plus `work` (the board,
plans and tasks; collaborators step 3) and `see-builds` (builds, previews and what is live; question 8 of the collaborators plan).
`see` is held by anyone on the project. `change` (rename, settings, delete) and `invite` (People) stay the owner's alone: they
are what make someone the owner (question 9).

**A project's roles** are the project's own records on the owner's Koala: a name and a set of the permissions above, one marked
default. Every project starts with one, `Collaborator`: `see`, `message`, `ask`, `work`, `see-builds`, the default, as decided in
`collaborators`. The owner can rename it, change it, and add roles, for example one that may also `build` and `promote`.

**One person** holds one role on a project, plus permissions the owner added or took away for them alone.

**An app's roles** come from its sign-in description: the app's own normal role and admin role, each with the claim value that
makes it, and any other role the app has (Audiobookshelf's guest, Kavita's finer roles). Defaults: on an app shared on its own,
the app's normal role ("whatever a normal user is"); on a project's app, its admin role ("by default collaborators on a project can
get admin on the deployed instance of the project"). The owner can change either per person.

**The Koala itself** has one owner. Nothing in this plan makes a second.

**The permissions table changes shape.** A project row's `who` becomes `owner` or `member` (anyone holding a `collaborator`
claim on the project). Its permission is then granted only if the resolved role, with the person's additions and removals, lists
the action. The table stays the one place that decides; the project's roles are the data it reads. The deployment rows read the
`app` claim.

### 4. Managing people (what the owner sees)

- **People** in the owner's Koala settings: everyone with a share on this Koala, one row per person. Each row shows their
  projects (role, and any permissions changed for them alone), their apps (the app role), and invites still waiting. The owner
  can Invite (an email, and what to share: projects with a role, apps with an app role, defaults filled in), change a role or one
  person's permissions, remove them from one thing, Remove from everything here, and End their sessions. Each change shows at once
  on every open People view (the existing `project-people:changed` path, renamed `people:changed`).
- **Project settings → Roles**: the project's roles, each a list of permissions with a line saying what each allows; add, rename,
  change, mark default; a role in use cannot be removed until its people hold another.
- **Project settings → People** (built) becomes the People list narrowed to the project. **An app's page → People** is the same
  list narrowed to the app, for apps without a project (Audiobookshelf).
- **Root's launcher.** "Projects you're on" becomes the launcher: a grid of every app and project shared with the person, across
  every Koala, grouped by owner, offline ones shown so (as today). Each tile opens straight in, signed in. Each has Leave. The
  owner's Koala shows the same launcher in its menu. Leaving is the removal path, said as "left".

### 5. Sharing an app

On its own, or as one of a project's apps. Either way the share is root's record, and the edge, root's app client and the app take
it from the claims:
- **joining a project** makes an app share for each of the project's apps, with the app's admin role. A project gaining an app
  later gives it to everyone on the project the same way. Removing someone from the project removes the app shares it made. The
  owner may change or remove each one on its own.
- **the edge**: the deployment resource gains `id`; `deployment.use` and `see` become the owner, or an `app` claim on it.
- **root's app client**: `signInRefusal` reads the app shares. The client needs no project.
- **the app**: the description gains `roles` (replacing `AdminBy` and `ownerClaimsForAppType`): the claim name, and for each app
  role its claim value, its normal and admin marked. Root adds the claim for the person's role to the id_token. Each app is set up
  to make the user at first sign-in and to read the claim at every sign-in.
- **opening it**: the app's address goes straight into the app. Not signed in, the edge sends the person through root's sign-in
  and back, with no Koala page between. The launcher lists it with every other.

### 6. Apps, one by one

Sources are each app's documentation or source, read on 2026-12-19. "Adapter" is the delivery adapter of `app-sign-in-generic`.

| App | OIDC | Configured by → adapter | Role from a claim | Back-channel logout | Order |
| --- | --- | --- | --- | --- | --- |
| Odoo 20 | built (pinned `koala_oidc`) | env + exec (built) | none today; add: claim → `base.group_user` (normal) / `base.group_system` (admin), set at each sign-in, user made at first sign-in | no | 0 (finish) |
| Audiobookshelf | native ([guide](https://www.audiobookshelf.org/guides/oidc_authentication/)) | web UI only (`authOpenID*` settings, [OidcAuthStrategy.js](https://raw.githubusercontent.com/advplyr/audiobookshelf/master/server/auth/OidcAuthStrategy.js)) → **new `http-setup` adapter** through its admin API | group claim must list `admin`/`user`/`guest` (normal: `user`, a listener who keeps their own library), re-synced each sign-in; Auto Register | not found; RP logout only | 1 (named by the owner) |
| Open WebUI | native ([SSO](https://docs.openwebui.com/features/authentication-access/auth/sso/)) | env → env adapter | `ENABLE_OAUTH_ROLE_MANAGEMENT`, `OAUTH_ROLES_CLAIM`, `OAUTH_ADMIN_ROLES`; `ENABLE_PASSWORD_AUTH=false` | yes, `ENABLE_OAUTH_BACKCHANNEL_LOGOUT`, `/oauth/backchannel-logout` | 2 |
| Immich | native ([oauth](https://docs.immich.app/administration/oauth/), [config file](https://docs.immich.app/install/config-file/)) | config file (`IMMICH_CONFIG_FILE`) → file adapter | `roleClaim` (`immich_role` = `admin`), each sign-in | yes, `/api/oauth/backchannel-logout` | 3 |
| Nextcloud | `user_oidc` app ([README](https://github.com/nextcloud/user_oidc)) | `occ user_oidc:provider …` → exec adapter; the app pinned | `--group-provisioning` from `groups`; whether `admin` makes an admin is undocumented, proven by its contract test | yes, `/index.php/apps/user_oidc/backchannel-logout/<provider>` | 4 |
| Kavita | native since 0.8.8 ([wiki](https://wiki.kavitareader.com/guides/admin-settings/open-id-connect/)) | web UI / `appsettings.json` → http-setup | roles claim: `Login` required, `Admin`, `library-<name>` (normal: a reader with `Login`) | not found | 5 |
| WordPress | plugin `openid-connect-generic` 3.12.1 ([plugin](https://wordpress.org/plugins/daggerhart-openid-connect-generic/)) | admin settings → exec (wp-cli) | none built in; a pinned must-use plugin of Koala's maps the claim through the plugin's hooks | not found | 6 |
| Papra | native, Better Auth ([guide](https://docs.papra.app/guides/setup-custom-oauth2-providers/)) | env `AUTH_PROVIDERS_CUSTOMS` → env adapter | none (first user is admin) | not found | 7 |
| Home Assistant | HACS `hass-oidc-auth` only ([repo](https://github.com/christiaangoossens/hass-oidc-auth)) | YAML → file adapter | roles only when the user is made | not found | 8 (low) |
| MinIO (as an app) | native, but the community repository is archived since 2026-04-25 and its console lost administration ([repo](https://github.com/minio/minio)) | — | — | — | dropped as an app (step 10) |
| Jellyfin | none in core; the SSO plugin `9p4/jellyfin-plugin-sso` is archived ([repo](https://github.com/9p4/jellyfin-plugin-sso)) | admin API → account adapter (6b) | the account's administrator flag | — | step 9 |
| Navidrome | since 0.66.0 only through a plugin whose README asks for a new maintainer ([repo](https://github.com/navidrome/oidc-plugin)), not used; header auth ([docs](https://www.navidrome.org/docs/usage/integration/authentication/)) is ruled out by `apps-sign-in-through-root` | admin API → account adapter (6b) | the account's admin flag (`role` admin or regular) | — | step 9 |
| Plex | none; every user is a plex.tv account | — | — | — | edge only |

Each app's slice is: its image pinned and one deploy path (removing the chart or the native construct, item 21), its sign-in
description with `roles` and `logout`, the adapter if new, a dependency-layer contract test that signs the owner in as admin, a
shared person in with the normal role, and a project member in with the admin role, against the real pinned app, and the app's line in the routing live suite.

### 6b. Apps with no OpenID Connect: Koala makes the account and signs them in

The owner, 2026-12-20: "koala should make the accounts and we should log them in if they passed the login on root, for jellyfin and navidrome we should be able to log them in if we have the passwords right".

For Jellyfin, Navidrome and Hermes, sharing the app makes the person's account in it:
- **The account.** Koala makes it through the app's own admin API as the person first opens the app, with the role the share names.
  The password is generated, sealed with the data key on the person's account row (the one `AppAccounts` keeps and retries), and
  shown to nobody. A role change changes the account at the next opening. A removal ends the sessions, drops the password and leaves
  the account; removal for good deletes it. The edge refuses the person at once either way.
- **Signing in.** After root's sign-in, the edge's callback on the app's own address signs the person in to the app from Koala's
  server and answers with a small page. The page puts the session where the app's web client keeps it, so the person lands signed
  in. Nothing is injected into the app's own pages. When it cannot, the page says why and offers to try again, and they are let no
  further, since an earlier person's session may be in that browser.
- **An app that already has accounts** keeps them and its own login. Koala signs nobody in to it, and its page says so.
- **Where each app keeps its session.**
  - Navidrome: the UI posts `{ username, password }` to `/auth/login` and keeps `token`, `userId`, `username`, `role`,
    `subsonic-salt`, `subsonic-token` and `is-authenticated` in `localStorage`
    ([authProvider.js](https://raw.githubusercontent.com/navidrome/navidrome/master/ui/src/authProvider.js)).
    Seen on the real 0.66.0, 2026-12-27:
    - Koala's server signs in with the stored password and the page carries only the session, so the password never reaches the
      browser. A page that signed in from the browser would have to hold it.
    - Each person's account is kept by its id, never matched by email: the email changes at root, and an account of that name may
      be someone else's.
    - The session ends 48 hours after its last use. Navidrome then shows its own password form, which `ND_HIDEPASSWORDLOGIN` does
      not hide without a sign-in plugin. `ND_UIWELCOMEMESSAGE` puts a "Sign in with Koala" link on it, and one click signs them in.
    - Five sign-ins in 20 seconds are taken from one address, and behind the edge everyone is one address, so
      `ND_AUTHREQUESTLIMIT` has to be raised.
    - Phone music apps cannot pass Koala's sign-in, so they do not work; the app's page says so.
  - Jellyfin: the client keeps its servers, each with `AccessToken` and `UserId`, under `jellyfin_credentials` in the app's
    storage ([credentials.js](https://raw.githubusercontent.com/jellyfin/jellyfin-apiclient-javascript/master/src/credentials.js);
    the key was agreed in [jellyfin-web#361](https://github.com/jellyfin/jellyfin-web/pull/361)). The token comes from
    `POST /Users/AuthenticateByName`. That the web client's storage is the browser's `localStorage` is read from the client
    library, not seen in jellyfin-web's own source. Jellyfin's contract test proves it before the step is called done.
  - Hermes: read from its own source when its slice starts.
- **In the engine** this is a new kind of sign-in description, `method: 'account'`, whose `accounts.admit` is `at-hand-over`. Its
  data names the app's API and adapter, its roles, its settings and the note its page shows. Adding another such app is a
  description and an adapter with `takeOver`, `handOver`, `endSessions`, `disable` and `removeForGood`.
- **Rejected:** Navidrome's reverse-proxy header login (`ExtAuth.UserHeader`, default `Remote-User`,
  [docs](https://www.navidrome.org/docs/usage/integration/authentication/)). The register's `apps-sign-in-through-root` ("yes turn
  it off, use oidc where apps support it") means no app signs a person in from a trusted header.
- **Plex** keeps only Koala's edge in front of it. Its accounts are plex.tv accounts that Koala cannot make, and the app's page
  says so where the owner shares it.

### 6c. Ending sessions and managing accounts in each app

The owner, 2026-12-20: "yeah should be able to invalidate their session right? we might have to maintain adapters for each app, hopefully the odoo implementation wasn't super hardcoded to that particular inplementation, we should research patterns on how to implement this".

**The rule.** Any narrowing ends the person's session in each app it touches, at once: a role lowered, a removal, an unshare, or
someone leaving. Their next request signs them in again with what they have now. Where an app does not take its role from the
claims at each sign-in, Koala also sets the role in the app itself.

**Established patterns** (researched 2026-12-20; sources cited):
- **OpenID Connect Back-Channel Logout 1.0**
  ([spec](https://openid.net/specs/openid-connect-backchannel-1_0.html)): the provider posts a signed logout token, with `sub`
  and/or `sid`, to the app, server to server. Of our apps, Immich, Nextcloud's `user_oidc` and Open WebUI hear it. Root already
  sends it to Koalas (step 7 widens it to apps).
- **Front-Channel Logout 1.0**
  ([spec](https://openid.net/specs/openid-connect-frontchannel-1_0.html)): an iframe in the person's browser. It works only while
  that browser is open, so it cannot enforce a cut. None of our apps documents it, and it is not used.
- **SCIM 2.0** (RFC 7643/7644): create, update, deactivate and delete Users and Groups. Of our apps only Open WebUI has it
  ([docs](https://docs.openwebui.com/features/authentication-access/auth/scim.md)).
- **Shared Signals / CAEP** `session-revoked` ([spec](https://openid.net/specs/openid-caep-1_0-03.html)): no self-hosted app
  among ours consumes it. Not built on.
- **How identity providers do it.**
  - Keycloak and Zitadel: back-channel logout per client.
    - Keycloak's outbound provisioning is third-party extensions
      ([Stalwart's notes](https://stalw.art/docs/auth/scim/providers/keycloak/)).
    - Zitadel's is webhooks you write
      ([Actions v2](https://zitadel.com/docs/apis/actionsv2/introduction)).
  - Authentik: an application per provider (OAuth2, proxy/forward-auth for apps without SSO, outbound SCIM). Its docs call
    back-channel logout "the only way" to end an app session when an admin removes a person
    ([docs](https://docs.goauthentik.io/add-secure-apps/providers/oauth2/backchannel-logout)).
  - Authelia: forward-auth, so the session lives at the proxy
    ([roadmap](https://authelia.com/roadmap/active/openid-connect-1.0-provider)).
  - Okta: SCIM, and, for apps without it, connectors built as data with small typed operations
    ([lifecycle management](https://developer.okta.com/docs/guides/oin-lifecycle-mgmt-overview),
    [Integration Builder](https://www.okta.com/blog/product-innovation/okta-integration-builder-ga/)). This is the closest
    precedent for this design.

**The adapter model.** Each app's sign-in description gains `accounts`, its capabilities as data, each taken from the first that
the app speaks:
1. `endSessions`:
   - back-channel logout, with `sub` so every session of the person ends;
   - else a typed per-app operation;
   - else `edge` (the app's session cannot be cut, so Koala's edge, which refuses at once, is the only cut, and People says so).
2. `provision` (make, set role, remove):
   - SCIM;
   - else a typed per-app operation through the app's admin API or command;
   - else `at-sign-in`: the app makes the account from the claims and re-reads the role each time.

A typed operation is a small function of the engine's own (`provision(person, role)`, `setRole`, `deprovision`, `endSessions`).
The app's description names it and gives the operation's data: paths, commands, the role mapping. It runs through the existing
delivery adapters' runners (`exec` in the app's container through `ClusterAccess`, or HTTP to the app's in-cluster address with its
admin credential from the app's Secret).

Each app has one contract test against its real pinned image, at the dependency layer, that drives every capability it declares:
- a person made with the normal role signs in;
- raised to admin, they see admin at the next request;
- lowered again, their open session ends and they come back as normal;
- removed, they are refused and their account is gone or disabled.

**Odoo today, audited** (refs on `renderSignInBundle` 10, `execDeliveryAdapter` 3, `builtInSignInOf` 22,
`AppSignIn.applyAfterReady` 7, `AppSignIn.forProject` 7):
- **Already generic, kept:**
  - the description as data (`sign-in-spec.ts:41-45`);
  - the env, file and exec delivery adapters with a registry (`:117-168`);
  - `renderSignInBundle` (`:170`, read only by `AppSignIn.ts:150`);
  - `AppSignIn.ensure` makes one client per deployment and the values (`AppSignIn.ts:98-152`), with nothing Odoo-specific;
  - after-ready commands run by `AppSignInActivities.ts:72` for a deployed app, and by `extensions/releases/release-sign-in.ts:11`
    through `forProject` for a project's releases.
- **Odoo-specific in the engine, to become generic:**
  - `AppSignIn.projectDeployment` finds a project's app by the first OIDC description (`AppSignIn.ts:177`). It becomes the
    project's apps through `projectApps`.
  - The owner is the only person the values know (`KOALA_OWNER_*`, `sign-in-spec.ts:8-10`, `AppSignIn.ts:146-148`), and `admin:
    { setup: true }` (`:218`) means the setup script binds the owner. The owner becomes one share among others (the owner's own
    share, admin), provisioned by the same `provision` operation. The `KOALA_OWNER_*` values go.
  - `AdminBy` (`:30-33`) and `ownerClaimsForAppType` (`:271`) become the `roles` mapping (section 3).
- **Genuinely per-app, kept in Odoo's image:**
  - `docker/odoo/koala_oidc` (PKCE code flow added to `auth_oauth`; `controllers.py` and `models.py`);
  - the provider record and `web.base.url` in `koala-sign-in-setup`, which is Odoo's own configuration.
- **Odoo-specific and wrong, to change:**
  - `koala-sign-in-setup` binds `base.user_admin` to the owner by hand (`:101-109`). That becomes `provision` for the owner.
  - `models.py` hand-checks the id_token (`:30-74`); it becomes a library.
  - `models.py` ignores roles (`:142-147`), and Odoo's `auth_oauth` never maps groups from claims
    ([res_users.py](https://github.com/odoo/odoo/blob/18.0/addons/auth_oauth/models/res_users.py)). So the role is pushed by
    `setRole`.
- **Odoo on the model:**
  - `provision`/`setRole`/`deprovision`: a typed operation that runs `odoo shell` in the app's container (the runner the exec
    adapter already uses), writing `res.users` with the groups the role maps to, linked by `oauth_uid` = the person's subject,
    and `active` false on removal.
  - `endSessions`: Odoo's session token is derived from the user's id, login, password and active state
    (`_get_session_token_fields`), and Odoo 18 adds `res.device._revoke()`
    ([res_device.py](https://github.com/odoo/odoo/blob/18.0/odoo/addons/base/models/res_device.py)). Koala pins Odoo 20
    (`docker/odoo/Dockerfile:1`); which of the two the operation uses is settled by the contract test against that image.

**Per app, in the owner's order:**

| App | endSessions | provision | Role at each sign-in | Sources |
| --- | --- | --- | --- | --- |
| Odoo (collaborators step 4) | typed: `res.device` revoke or session token | typed: `odoo shell` on `res.users` | no: pushed by `setRole` | [res_users.py](https://github.com/odoo/odoo/blob/18.0/addons/auth_oauth/models/res_users.py) |
| Audiobookshelf (8a) | typed: deactivate, re-activate, or `PATCH /api/users/:id`. Every request reloads the user and refuses an inactive one. Whether its one-hour tokens can be cut sooner is checked in its contract test | at sign-in: the group claim picks admin, user or guest each time; plus typed `DELETE /api/users/:id` on removal | yes | [OidcAuthStrategy.js](https://github.com/advplyr/audiobookshelf/blob/master/server/auth/OidcAuthStrategy.js), [ApiRouter.js](https://github.com/advplyr/audiobookshelf/blob/master/server/routers/ApiRouter.js) |
| Immich (8b) | back-channel logout, `/api/oauth/backchannel-logout` | at sign-in (`immich_role`); typed `DELETE /api/admin/users/{id}` on removal | yes, synchronised at later sign-ins | [docs](https://docs.immich.app/administration/oauth) |
| Nextcloud (8c) | back-channel logout, `/index.php/apps/user_oidc/backchannel-logout/{provider}`; typed `occ user:auth-tokens:delete` for app passwords | at sign-in (groups); typed OCS provisioning API `/ocs/v1.php/cloud/users` for role and removal, since refreshing groups at each sign-in is not documented | not stated: pushed | [user_oidc README](https://github.com/nextcloud/user_oidc/blob/main/README.md), [occ users](https://docs.nextcloud.com/server/stable/admin_manual/occ_users.html) |
| Navidrome (8d) | typed: change the account's password, which ends its browser sessions, and take back its app keys, which a password change leaves working; the Koala sign-in page gives a new password at the next sign-in | typed: its admin REST API, `/api/user`; the command asks for passwords on a terminal | n/a: Koala owns the account | [authentication](https://navidrome.org/docs/usage/integration/authentication/), [jellyfin-api](https://www.navidrome.org/docs/developers/jellyfin-api/) |
| Plex (8e) | `edge` only | none: plex.tv accounts | n/a | — |

Later apps take the same table: Open WebUI has back-channel logout and SCIM
([sso](https://docs.openwebui.com/features/authentication-access/auth/sso.md)), so it needs no typed operation. Jellyfin is typed:
`DELETE /Devices` ends sessions
([DevicesController.cs](https://github.com/jellyfin/jellyfin/blob/master/Jellyfin.Api/Controllers/DevicesController.cs)), and
its user endpoints are confirmed against its pinned image's OpenAPI when its slice starts.

Some claims above were not confirmed from a primary source:
- that an Immich admin may delete another person's session;
- what Audiobookshelf's `invalidateJwtSessionsForUser` is called by;
- Jellyfin's user endpoints.
Each is a line of that app's contract test, not an assumption of the design.

### 6d. Someone leaves or is removed: access ends, their app accounts are kept until removed for good

The owner, 2026-12-20: "don't need an email, yeah kept until remove for good".

- **The same for both.** Whether the owner removes someone from a share or the person leaves it, access ends at once: their
  sessions on the Koala, the edge, their runs' grants, and their sessions in each app (section 6c).
- **How the owner hears of it.** Their People page updates live, and the Koala's Needs attention says who left what. No email is
  sent.
- **Their accounts in apps are disabled, not deleted.** An app account Koala made for the person is disabled with its data kept.
  People keeps listing the person as removed, with **Remove for good**. Only that explicit action deletes the app accounts Koala
  made. Asked again later, the person's account in the app is enabled and they find their data.
- **Disabling, per app** (each checked in the app's contract test):

| App | Disable | Remove for good | Source |
| --- | --- | --- | --- |
| Odoo | `res.users` `active` false (this also ends its sessions, since the session token covers `active`) | unlink the user. If Odoo refuses because records refer to it, the account stays inactive and People says so | [res_users.py](https://github.com/odoo/odoo/blob/18.0/addons/auth_oauth/models/res_users.py) |
| Audiobookshelf | `PATCH /api/users/:id` `isActive` false | `DELETE /api/users/:id` | [UserController.js](https://github.com/advplyr/audiobookshelf/blob/master/server/controllers/UserController.js) |
| Immich | no disable flag found | `DELETE /api/admin/users/:id`, which can be undone by `POST /api/admin/users/:id/restore` | [user-admin.controller.ts](https://github.com/immich-app/immich/blob/main/server/src/controllers/user-admin.controller.ts) |
| Nextcloud | `PUT /ocs/v1.php/cloud/users/{userid}/disable` | `DELETE /ocs/v1.php/cloud/users/{userid}` | [user provisioning API](https://docs.nextcloud.com/server/stable/admin_manual/configuration_user/instruction_set_for_users.html) |
| Navidrome | no disable flag: a password nobody holds, and its app keys taken back | `DELETE /api/user/:id` | seen on the real 0.66.0 |
| Plex | none: Koala makes no Plex account | none | — |

- **Where an app has no disable**, the plan does not guess. It names the substitute per app, and People shows it beside the
  person:
  - **Immich:** removal is Immich's own soft delete, undone by its restore route. How long Immich keeps a soft-deleted user
    before purging it is Immich's setting; the contract test reads it, and People says it.
  - **Navidrome:** Koala holds the account's password, so disabling is setting a new password that nobody holds. Navidrome
    stops its tokens on a password change, so this also ends the sessions; its app keys go on working, so Koala takes those back
    too. The account and its data stay.
- Audiobookshelf's `isActive` false does not end its tokens by itself (`UserController.js`: sessions are invalidated only on a
  username or password change). Its `endSessions` therefore runs alongside disabling, as section 6c says.

### 7. The run token for the person who asked

`RunTokenRoot.runToken(runId, personId, space)`: `RunTokens.current` passes the grant's principal; `RootSignIn.runToken` sends
that person as the subject; `RootProvider.exchange` takes the owner or anyone with a share on this Koala who has a live sign-in
there, and stores `claimsFor(user, kind, shares)` as the run's claims. The token type stays Koala's own (the subject named by id,
vouched for by the Koala's client authentication and the person's live sign-in), as today.

## Flows, before and after

### sign-in (`features/platform/api.ts#signIn`)
- Today: the owner or a collaborator gets in; anyone else lands on root's Projects you're on, told the Koala did not let them in
  (decision `collaborators`). Ends: signed in (`users` record, session cookie); refused.
- After: someone with only an app shared signs in through the edge and lands in the app, never on a Koala page; someone on a
  project lands on it. Ends: signed in with their claims; refused for a stranger, unchanged.
- Changes: `oidc.ts:359-362` `claimsFor` adds `app` claims; `oidc.ts:374-375` `admittedTo` admits an `app` claim;
  `RootProvider.ts:137-141` `projectsAt` becomes `sharesAt` (projects and apps); `platform/lib/permissions.ts:5-10` the claim,
  `:240-257` `SessionProject` gains the resolved actions; `instances/routes/edge-auth.ts:48-57` sends an app-only person on to the app.

### app-sign-in (`features/infrastructure/api/deployments.ts#deployApp`)
- Today: ends "Apps shows the app running with its sign-in applied, or the sign-in step that failed and why"; "The person lands in
  the app as its admin with no second login" for the owner only.
- After: adds "Someone the app is shared with, or someone on its project, lands in it as themselves with the role they were
  given (by default the normal role on its own, the admin role through a project)"; someone without a share is refused at the edge.
- Changes: `sign-in-spec.ts:30-45` `roles` and `logout` replace `AdminBy`, read; `sign-in-spec.ts:271-275` `ownerClaimsForAppType`
  goes; `RootProvider.ts:378-399` `findAccount` adds the role claim for whoever signs in; `:474-489` `loadExistingGrant` and
  `:508-518` `resultFor` grant the role claim; `oidc.ts:305-311` `signInRefusal` reads shares for `app-sso`;
  joining a project makes app shares for its apps (`projectApps`, `project-removal.ts:32-35`), so app clients need no project;
  `docker/odoo/koala_oidc/models.py:95-153` maps the claim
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
- After: the same for an app share and for leave, plus "their session in each app ends at once and the app accounts Koala made
  are disabled, data kept, until the owner removes them for good" (sections 6c, 6d).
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

### Apps are exposed through an instance's edge (expose-app, the address an app is told)
Found by collaborators-live: Odoo sent a collaborator to `http://<ns>.apps.local/auth_oauth/signin`, which root refused, because
the edge rewrote the request's host to a made-up name every app is routed by.
- Before: each app construct makes an Ingress `app` on `<namespace>.apps.local` to its web Service
  (`packages/cdktf-infra/lib/app-ingress.ts` `createAppIngress`, through `exposeApp`); the Odoo release chart makes its own on
  `host` and `previewHost` (`releases/lib/odoo-chart-template.ts`, set by `releasePlace` and `helmSets`). The edge's site for an
  exposed app proxies to the machine's Traefik with `header_up Host <namespace>.apps.local` (`instances/lib/edge-addresses.ts`
  `edgeSite`, called from `AppExposureService.placeLocal`/`placePublic`), so an app that builds links from the request sends the
  person to an address nothing answers. Nextcloud trusts `<namespace>.apps.local` (`nextcloud-native.ts`). Ends: Apps shows the
  address; the app answers there; its own links and sign-in point elsewhere.
- After: the edge passes the person's host unchanged. Exposure owns one Ingress per exposed app, `exposed`, and one for an Odoo
  project's preview, `exposed-preview`, in the app's namespace, on exactly the addresses the person was given (on this computer and
  public, flat and nested), applied through `ClusterAccess` when an app is exposed, re-placed, or its access changes, and removed
  when it is taken away. A construct names its web Service and port in a ConfigMap `koala-web` (`exposeApp`) and makes no Ingress;
  the Odoo chart names its `-live` Service, and a `-preview` Service on the idle slot while a preview waits, the same way, and takes
  `preview` in place of `host` and `previewHost`. Nextcloud trusts the addresses it is exposed at, re-synced as sign-in hosts are.
  `.apps.local` is gone. Ends: Apps shows the address; the app answers there and is told it, so its links and sign-in return there.
- Changes: `AppExposureService.upstream`, `placeLocal`, `placePublic`, `unexposeLocal`, `unexposePublic`, `syncExposedApps`;
  `edgeSite`; `createAppIngress` and `exposeApp` with each construct that calls them; `ODOO_CHART_FILES`, `releasePlace`, `helmSets`,
  `slotStateFrom`, `SlotAdapter.sets`, the release handlers' `apply`, `ReleaseRunInput` and its persona schemas, `OdooRelease.host`
  and `previewHost` with `OdooReleaseService` and the frontend's `Release`; `nextcloud-native.ts`; `tests/mesh-live.ts` and
  `tests/odoo-release-live.ts`.
- An app deployed before this keeps answering through an upgrade. The first time it is placed (every exposed app is, when the
  upgraded Koala starts, and a machine that was off when it is next placed), Koala makes its `exposed` route, tells the app its new
  address, writes the `koala-web` it lacks from the Ingress `app` it was deployed with, and only then changes the edge's site. If
  any of that fails, the edge keeps the site it had and the old route still answers. The app's next deploy, settings change or
  resize replaces that `koala-web` with the stack's own and removes the Ingress `app`.
- Nextcloud and WordPress remember their address: a Nextcloud from before this is told each address it is given, and a WordPress
  whose stored address is `<namespace>.apps.local` is moved to the one it is exposed at. What a WordPress post links to in its own
  text is left as the person wrote it.
- A project made before this keeps the old chart in its own repository. A release lays Koala's `web.yaml` over it when its
  `ingress.yaml` is as Koala wrote it, and refuses, before touching the cluster, when the project changed that file.
- An app applied again, or a release that goes to preview, goes live or ends, is placed again, so a web Service that changed is
  followed at once.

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
{ "name": "project-roles", "title": "The owner edits a project's roles, or one person's permissions",
  "entries": ["apps/frontend/src/features/projects/api/roles.ts#saveProjectRole", "apps/frontend/src/features/accounts/api/koala-people.ts#setPermissions"],
  "concepts": ["store", "calls-out"],
  "endings": [
    { "title": "Roles and People show the change, or why it was refused", "entries": ["apps/frontend/src/features/projects/api/roles.ts#listProjectRoles"] },
    { "title": "Everyone it narrows is refused at their next request with the row's sentence, and their runs that relied on it are revoked", "entries": ["apps/backend/src/projects/lib/project-reach.ts#reachOf"] } ] }
{ "name": "app-account-sign-in", "title": "Someone opens a shared app that has no OpenID Connect",
  "entries": ["apps/backend/src/instances/routes/edge-auth.ts#edgeAuthRouter"],
  "concepts": ["calls-out", "store"],
  "endings": [ { "title": "They land in the app signed in to the account Koala made, or see why the account could not be made", "entries": ["apps/frontend/src/features/infrastructure/api/deployments.ts#listDeployments"] } ] }
{ "name": "leave-share", "title": "Someone leaves a project or app shared with them",
  "entries": ["apps/frontend/src/features/accounts/api.ts#leaveShare"],
  "concepts": ["store", "calls-out"],
  "endings": [
    { "title": "The launcher no longer lists it", "entries": ["apps/frontend/src/features/accounts/api.ts#listProjectsOn"] },
    { "title": "Their sessions there and in its apps end at once, and their app accounts are disabled with their data kept", "entries": ["apps/backend/src/instances/services/RootSignIn.ts#RootSignIn.backchannel"] },
    { "title": "The owner's People shows them left, and Needs attention says who left what", "entries": ["apps/frontend/src/features/accounts/api/koala-people.ts#listKoalaPeople"] } ] }
```

`remove-collaborator` and `invite-collaborator` keep their names and entries, their endings widened as above.

## Steps, each shippable alone, in order

Every step: red first at the cheapest layer, then the change; drift before; the live suite named at the end of the step.
The callers of the permissions table come from refs (`PERMISSIONS` 9, `ruleFor` 6, `authorize` 67, `allowed` 176, `Actions` 26
references). The project-scoped ones are: `projects/lib/project-reach.ts:19-21`, `projects/routes/people.ts:31-33`,
`projects/routes/projects.ts:91`, `:96` (`PROJECT_ACTIONS`, `:44`, sent to the browser as `can`), `:120` (`BUILD_ACTIONS`, `:43`),
`engine/lib/conversations.ts:172`, `engine/lib/tool-access.ts:183` (and its `Actions['project']` access list `:12-15`),
`engine/routes/turns.ts:38`, `infrastructure/routes/logs.ts:21`, `machines/wiring/sockets.ts:156`, `projects/lib/grove-view.ts:19`,
`projects/services/ProjectRemovalService.ts:97` and `ProjectRepoService.ts:117`, and `platform/middleware/projects-only.ts:24`.
All of them ask `authorize`/`allowed` with a project resource. So the editable roles change what the table resolves, not those
call sites. The exceptions: the four project-scoped sites that build the resource without `id` (`logs.ts:21`, `sockets.ts:156`,
`ProjectRemovalService.ts:97`, `ProjectRepoService.ts:117`) are owner-only by construction today, and get the project's id.

**1. The run token is the asker's** (closes audit 9).
- Changes: `engine/services/RunTokens.ts:12-16` (`RunTokenRoot.runToken` takes the person), `:84`; `instances/services/RootSignIn.ts:269-279`;
  `instances/services/RootProvider.ts:148-177` (`exchange`: owner or someone with a share there and a live sign-in; claims from the
  shares); test doubles `engine/testing/run-tokens-behaviour.ts:21`, `:114` (refs).
- Tests: unit `RunTokens` asks for the grant's person (`run-tokens-behaviour.ts`). Contract
  `instances/testing/root-sign-in-behaviour.ts` (`:650-796` extended): a collaborator's run token carries their claims; a
  stranger's and a signed-out collaborator's are refused; the owner's is unchanged. Live: `collaborators-live` checks the run
  token's subject through the run's record.
- Built (`eb6cbec41`). Its live check cannot hold as written: a channel run never mints a run token. Refs on
  `RunTokens.bearerFor` and `RunTokens.bearerForRun` (2026-12-20) find one caller outside tests, the checks API
  (`worker-engine.ts:490`), so only a check's run carries its bearer today, and no step below has a collaborator's run call the
  Koala with one. The live proof moves to the first step that does; until one is planned (a machine agent working a
  collaborator's run through Koala's tools is the likely one), the contract suite is the proof.

**2. A widening reaches the Koala at once.**
- Changes: `engine-host/temporal/stream-worker.ts:47-49` (people named), `instances/lib/instance-watch.ts:9`, `index.ts:191`,
  `platform/services/BrowserSessions.ts` (renew a person's sessions), `instances/services/RootSignIn.ts:203-223`,
  `machines/wiring/sockets.ts:162-170` (rooms recomputed on renewal), frontend `session:changed` refetching `getMe`.
- Tests:
  - unit: the room set from claims;
  - component: `BrowserSessions` renewing on the test run's Mongo, with a fake root answering the refresh;
  - contract: root and a Koala built apart; a person on project A, added to B, has B's claim on the next request with no new
    sign-in (`root-sign-in-behaviour.ts`);
  - `machines/wiring/project-rooms.integration.test.ts` extended: the socket hears B's room;
  - live: `collaborators-live` adds a second project while signed in and sees it without signing in again.
- Built on `login/2-widening`. Root names the people to the Koala with `project-people:changed`; the Koala renews each one's
  held sessions through `RootSignIn.renew` (the refresh grant `fresh` already used, now also asked before the token runs out),
  ends a session root no longer lets in, keeps one on its last claims while root cannot answer, moves the session's sockets
  into the rooms the new claims give and tells them `session:changed`.
  - One renewal per session at a time, in every process: a renewal claims the session in Mongo by the refresh token it
    holds, and a request or root's word that loses reads the winner's renewal instead of spending a used token (which made
    root end the grant). A holder that dies mid-renewal leaves its claim; that session keeps its claims, never renewed, until
    the person signs in again. Nothing frees the claim yet: no clock may, and the backend keeps no record of its live
    processes.
  - A message from root this Koala cannot read shows root as refused under Needs attention. A renewal root could not answer
    leaves the person on the claims they had, root shown down, and is asked again the moment root answers; one the sessions'
    store could not read shows Mongo down and is asked again when Mongo answers. The browser asks who is signed in through
    the shared backoff, and a refusal shows the page's "could not tell who is signed in" notice with Try again.
  - Open: the flow map cannot show join-project's new ending: the map stops at the injected `ProjectPeopleDeps.changed`, so
    it never reaches root's tell, the renewal or the socket. The ending is not in `tests/coupling/flows.json` until the map
    follows injected calls.

**3. Project roles and permissions** (the owner's user management; it carries collaborators step 3).
- Changes:
  - `platform/lib/permissions.ts`:
    - `:57` and `:129-140`: the project actions gain `work` and `see-builds`; their rows' `who` becomes `owner` or `member`;
    - `:80` (`Who`) and `:187-189` (`satisfies`): a member holds an action when the project role resolved from their claim, with
      their own additions and removals, lists it;
    - `:5-10`: the claim gains `as`, `plus`, `minus`;
    - `:240-257`: `SessionProject` carries the resolved actions.
    The table reads the roles through a resolver the projects area gives it, so `permissions.ts` stays pure.
  - The project's roles: `projects/store.ts` gains the roles of each project, with `Collaborator` made for every existing
    project by a startup migration by name.
  - Routes and screens: `projects/routes/` gains a roles route (owner, `change`); `features/projects/components/Settings` gains
    Roles.
  - `projects/routes/projects.ts:43-44`: `PROJECT_ACTIONS`/`BUILD_ACTIONS` list the new actions. The frontend copy
    `apps/frontend/src/features/platform/lib/permissions.ts` follows it (a knowing duplicate).
  - Board, plan and release routes ask the reach with their action:
    - `projects/routes/trees.ts:58-169`, `plans.ts:30-36`, `leaves.ts:32-58`, `branches.ts:27-33` ask `work`. These write by
      `userOf(req).id` today (`trees.ts:59`, `:98`, `:104`, `:110`); the exact sites come from refs on each when the step starts.
    - `releases/routes/releases.ts:17` asks `see-builds`.
  - `projects/lib/collaborator-reaches.ts:3-25` adds those routes.
  - The four sites that build a project resource without `id` (above) pass it.
  - `engine/lib/tool-access.ts:183`: tools are offered by the resolved actions.
  - Root's side: the share's role and the person's additions and removals (step 5's record; until then, the `projectMembers`
    record gains them).
- Tests:
  - unit: every project action for the owner, a member whose role lists it, a member whose role does not, a member with it
    added, a member with it removed, a member of another project, and a stranger (`permissions.test.ts`, its loop at `:102`
    over `PERMISSIONS`); the role resolution; `tool-access.test.ts:32`, `:54`;
  - component: the roles route and the migration on the test run's Mongo; the board and plan routes as a member with and without
    `work` (`trees.integration.test.ts`, `plans.integration.test.ts`);
  - contract: a role edited on the Koala narrows a signed-in member at the next request and revokes their run;
  - live: in `collaborators-live`, the owner removes `work` from Collaborator, and the member's next board move is refused with
    the row's sentence; given back, it works; the member sees the releases list.

**4. Apps by share, Odoo first** (collaborators step 4).
- Changes:
  - The edge and its readers:
    - `permissions.ts:55`, `:72`, `:119-124`: the deployment resource gains `id`; `see` and `use` are the owner or an `app` claim
      on it;
    - `EdgeAuthService.ts:78-86`, `:150`;
    - `machines/wiring/sockets.ts:146-160` (`authorizeRoom` asks the same).
  - Root:
    - `oidc.ts:305-311` `signInRefusal` reads app shares; `oidc.ts:359-375` the `app` claim;
    - `RootProvider.ts:137-141` (`projectsAt` → `sharesAt`), `:378-399`, `:474-518` (the role claim in the id_token);
    - joining a project makes an app share with the admin role for each of its apps (`projectApps`,
      `project-removal.ts:32-35`), and a project's new app does the same for its members.
  - The sign-in description: `sign-in-spec.ts:30-45`, `:207-221`, `:271-275` (`roles` for Odoo; `AdminBy` and
    `ownerClaimsForAppType` removed).
  - Odoo: `docker/odoo/koala_oidc/models.py` (id_token checked with a library); Odoo's `provision`, `setRole`, `deprovision` and
    `endSessions` typed operations (section 6c), with the owner provisioned like anyone else; `AppSignIn.projectDeployment`
    (`AppSignIn.ts:177`) through `projectApps`.
  - `oidc.test.ts:21` changes from "a collaborator is refused an app" to "someone without a share on the app is refused". The
    owner's yes is asked first (rule 7).
- Tests:
  - unit: `signInRefusal` and the role claim (`oidc.test.ts`), the deployment rows (`permissions.test.ts`), the edge decision
    (`EdgeAuthService.test.ts`);
  - contract: a project member is signed in to the project's app with the admin role's claim, and someone with the normal role
    with its claim (`root-sign-in-behaviour.ts`);
  - container: `odoo-sign-in.integration.test.ts` signs in a member as admin by default, one changed to normal as an internal
    user, and the owner as admin; lowered while signed in, the member's open session ends and comes back as an internal user;
    removed, the account is inactive;
  - live: in `collaborators-live`, the collaborator lands in the project's Odoo as admin, and once removed is refused at the edge.
- Built on `login/4-apps-by-share`, in part:
  - Root learns which project an app is on from the Koala: the app's sign-in client carries the project, sent when the
    client is made and on every sign-in sync after. So the app client does have a project, against "app clients need no
    project" above: root keeps no record of a project's apps, and until step 5's shares exist this is how root knows them.
    Root derives each project member's app share from it (the app's admin role), so a removal from the project ends the
    share with no second record to keep in step.
  - The description's role mapping is `appRoles` (the permissions lint keeps `.roles` for a person's stored roles). Root
    puts the role claim in the id_token under the `profile` scope: a claim outside every scope never reached the id_token,
    which is also why `ownerClaimsForAppType` had never worked for an app that named claims.
  - Odoo makes the account at the first sign-in from the id_token's role claim and sets its groups at every sign-in (the
    `at-sign-in` capability of section 6c), in Koala's own addon. The owner stays bound to `base.user_admin` by the setup
    script, so `KOALA_OWNER_*` stay.
  - The description's `accounts` says how a person's sessions in the app end and how their account there is disabled:
    a command in the app's own container (`AccountCommand`), or `edge` and `none` where the app has no way. Odoo's are
    `koala-account end-sessions <subject>` and `koala-account disable <subject>`, a script in Koala's Odoo image that
    calls the addon through `odoo shell`. Ending sessions deletes every session in Odoo's session store that belongs to
    the person's account (Odoo's `res.device` log is written only at a session's first request after sign-in, so revoking
    by it would miss a session that has made none). Disabling sets `active` false, the data kept; the next sign-in sets it
    back. The Koala runs them through one path: a listener on its revocations (`AppSignIn.revoked`) works out what each
    app gets (`accountWorkFor`), and runs the command in every running pod of the app that has the container
    (`execInAppPods`, through `ClusterAccess`), so both slots of a project's release hear it. Removed from a project:
    disabled and sessions ended in that project's apps. Account removed: the same in every app, but never the app owner's
    own account. Signed out everywhere, or a password or two-factor change: sessions ended in every app. A project role
    narrowed: nothing in the apps (project roles do not reach apps). An app that cannot be reached fails the revocation
    with its name and why, so root keeps the logout token and delivers it again.
  - `setRole` is not built, and needs no command for Odoo: the role comes from the claim at every sign-in, so a lowered
    role is the role at the next sign-in plus ending the open session. Nothing lowers an app role before step 5's shares,
    so the "lowered while signed in" line of the container test waits for step 5.
  - The addon checks root's id_token with PyJWT (signature, issuer, audience, expiry, issued-at, subject; the nonce by
    hand, which PyJWT does not know), pinned in `dependencies.pins.json` as kind `pypi` and installed by pip from
    `docker/odoo/requirements.txt` with `--require-hashes`.
  - `AppSignIn.projectDeployment` through `projectApps` is not built.
  - The image change was built apart on `image/odoo-accounts` (`ecfb80d90`, `docker/odoo` folder `84ec12a2b2f4`) and
    released the way every image of Koala's own is:
    1. The signed tag `image-odoo-20.0-84ec12a2b2f4` (signed with `koala-release-2`) on that commit. The suffix is the
       first 12 characters of `git rev-parse <commit>:docker/odoo`; the workflow refuses any other.
    2. Pushing it ran the **Dependency image** workflow (`.github/workflows/dependency-image.yml`), which checked the
       signature, built `docker/odoo`, published `ghcr.io/luno89/nowrinkles/odoo:20.0-84ec12a2b2f4` at
       `sha256:d4f8d483a2d849bbda8d82be77d520c9ddf3a179127f50f9aefa9f14f977f368`, attested it, and printed that digest under
       "What to pin".
    3. The `ghcr.io/luno89/nowrinkles/odoo` pin in `dependencies.pins.json` names that version and digest, and
       `npm run pins:write` wrote them into `packages/cdktf-infra/constructs/odoo-native.ts` and
       `apps/backend/src/projects/lib/project-templates.ts`.
    4. Against that pinned image, pulled by digest, `odoo-sign-in.integration.test.ts` passes all 7, and `pins.test.ts`
       passes. The soak's `collaborators-live`, whose `lands-in-odoo` step runs on it, is next.
  - The image refuses a sign-in whose id_token names no `koala_role`, so it is pinned together with the root side that
    sends one, never ahead of it.
  - `deployment.see` and the sockets' deployment rooms stay the owner's: an app share lets someone into the app, not its
    logs and status on the Koala.

**5. One People model, and the launcher.**
- Changes:
  - Root's record: `projectMembers` becomes `shares` with `to: project | app`, `role`, `plus`, `minus` (`types.ts:461-483`;
    `accounts/store.ts:58-65`, `:184-193`; a startup migration by name).
  - `ProjectPeople` → `People`, with `share`, `setRole`, `setPermissions`, `remove`, `removeEverywhere`, `removeForGood`,
    `endSessions`, `leave` and `peopleOf(instanceId)`; Needs attention says who left what (section 6d).
  - `accounts/routes/people.ts` adds Leave; `accounts/lib/account-removal.ts` names `shares`.
  - The Koala's People page (`features/accounts/.../KoalaPeople.tsx`, `api/koala-people.ts`), with `ProjectPeople.tsx` narrowed
    from it.
  - Root's `ProjectsYoureOn.tsx` becomes the launcher grid, and the owner's Koala menu shows it.
- Tests:
  - unit: the view and the defaults;
  - component: `People` on the test run's Mongo; the migration runs once;
  - contract: the Koala's People route against root's;
  - live: `collaborators-live` grows People: invite to two projects, change one person's permissions, the person leaves one, and
    the launcher lists what is left.
- Built on `login/5-people-shares`, merged 2026-12-20 (`6f19f83ce`):
  - `shares` holds one record per person and thing shared, keyed by Koala, thing and person; `to` is only a project
    until step 6 stores app shares, so a project's app is listed from its sign-in client (step 4), with the role it gives.
    The `project-members-become-shares` migration moves the old records once and empties `projectMembers`.
  - `People` has `everyoneOn`, `sharedWith`, `removeEverywhere` (one email naming what they lost) and `leave` (no email,
    section 6d). The Koala's People sit in Settings behind the `manage-people` permission, reached at `/api/koala-people`
    on the Koala and `/api/instances/people` on root. Inviting picks one project; the role is given after joining.
  - Root's page is the launcher: every project and app shared, grouped by the owner's Koala, each with Leave for a
    project; with exactly one thing and no Koala of one's own it goes straight there.
  - Not built here: `removeForGood` and `endSessions` (no app account is kept yet), a person's role on an app, Needs
    attention saying who left what, and the launcher in the owner's Koala menu (the Koala does not know root's page).

**6. Share an app on its own.**
- Changes:
  - the app page's People, with the app's normal role as the default (`roles` in the description);
  - the edge's start sends a person who has only an app straight back to the app after root's sign-in;
  - `removed-from-app` (`revocations.ts:1-3`, `run-grants.ts`).
- Tests:
  - unit: the claims and rows;
  - contract: the shared person signs in to the app and is refused another;
  - live: a new suite `sharing-live` on the gate list (`tests/lib/gates.ts`). The owner shares an app with an invited address;
    the person opens its address and lands in it; the owner unshares, and the next request is refused.
- Built on `login/6-app-shares`, merged 2026-12-20 (`6f19f83ce`):
  - A share's `to` is a project or an app; an app's share carries its role (`as`). An invite to an app is its own `app` field
    beside `project`, so stored invites need no migration; both are read through one shape.
  - The owner shares from the app's page (People, the app's normal role picked by default) and changes the role or removes it
    on the Koala's People, which list direct app shares with their role and app invites waiting. The Koala's People still
    invite to projects only.
  - An app share the owner made wins over the admin role a project gives on the same app.
  - The edge needed no change: an `app` claim already lets the person through (step 4). A person who holds only apps and comes
    to the Koala with no app to go back to is sent to root's launcher, which sends them straight to the one app.
  - Removing an app share is `removed-from-app`: their sign-in to that app ends and the Koala forgets them if nothing else is
    shared. No run is scoped to an app, so no run grant is revoked by it. A role change on an app sends no logout: the edge
    reads only that the claim is there, and ending app sessions is step 7.
  - Deleting an app removes its shares and invites at root.
  - `sharing-live` was written here and first run later; it last passed on 2026-12-28.

**7. Ending sessions and managing accounts in apps** (section 6c): back-channel logout to apps, and the `accounts` capabilities with
their typed operations; each app's operations land in its own slice (Odoo in step 4, the rest in step 8).
- Changes: `RootProvider.ts:266-269` and `:693-721` deliver to app clients whose description has `logout.backChannelPath`
  (`sign-in-spec.ts:35-39`, wired); the delivery address comes from the client's hosts.
- Tests: unit the delivery list; contract a logout token for an app client, verified by `jose` the way an app would; dependency:
  with Open WebUI's slice, its session ends.
- Built on `login/7-app-logout`, merged 2026-12-20 (`6f19f83ce`):
  - The description decides, in one place: `accounts.endSessions` is a command in the app's container, `edge`, or
    `{ backChannelPath }`. An app that hears back-channel logout gets no command from the Koala to end sessions, and one
    with a command gets no logout token; `LogoutConfig.backChannelPath`, which nothing read, is gone.
  - The Koala names the path when it registers the app's client and on every sign-in sync after; root keeps the address
    (the client's first address and the path) on the client, as its `backchannel_logout_uri`.
  - Root sends a logout token, signed with the key the app's id_tokens are signed with, to each such app when a share to it
    or its project ends (not to a project's app the person also holds on its own), when their role on it is lowered,
    and to each app they signed in to when they sign out everywhere, change their password or two-factor, or their account
    is removed. It is the queue and the retry the Koala's own logouts already use; oidc-provider's own `backchannelLogout`
    covers only a session root ends itself, which is not how a share narrows.
  - A role lowered on an app is a narrowing (`app-role-lowered`): the Koala ends their sessions there and runs the app's
    command to end sessions (Odoo's `koala-account end-sessions`), and root signs them back in with the lower role. Lowered
    means losing admin, or normal for another role; between two roles that are neither, any change counts as lowered.
    Raising sends nothing.
  - A removal from an app shared on its own disables their account in it and ends its sessions (the same as a project's
    removal); before this, `removed-from-app` ran nothing in the app.
  - The edge lets a POST to the exact back-channel path through with no sign-in, since the app checks root's signature.
  - A logout an app has not taken is listed for the Koala by root (`/api/instances/app-clients/logouts-waiting`) and shown
    under Needs attention to the owner, with whom, why, since when and the last answer; root cannot be asked is said so.
  - Root forgets at once, through oidc-provider's own models, the grant and the tokens an app holds for someone removed
    from it or its project (not an app still shared with them on its own) or whose role on it is lowered, so the app's
    next refresh is refused; signing out everywhere and the other revocations already forgot every grant of theirs.
    Removing an app's client drops the logouts waiting for it.
  - When this step was built no built-in app heard back-channel logout; Immich (8b) and Nextcloud (8c) do now, and Open WebUI
    still has no slice.
  - `sharing-live` gains the lowered role (their open Odoo session ends, they come back as a user, nothing waits under
    Needs attention).

**8. App adapters, one of each kind, Audiobookshelf first** (owner, 2026-12-20: "lets do one of each kind, audiobookshelf first"):
- **8a. Audiobookshelf.** OIDC set up through its own admin API; brings the `http-setup` adapter.
  - Built on `login/8a-audiobookshelf`, merged 2026-12-20 (`e1b2e0ab4`):
    - Pinned at v3.0.0 by digest, its one deploy path the stored spec; its chart and native constructs and the chart's pin are
      gone. v3, not v2.39: v2.39's sign-in through OpenID Connect hands the browser a token that never expires.
    - The `http-setup` adapter is the delivery `api` and an `api` the description names (`adapter`, the Service, its port). Koala
      reaches the app's Service through the cluster proxy, never a script in the pod. At first set-up it makes the app's
      administrator, keeps that password and an API key sealed on the deployment, and turns the app's own password sign-in off
      for root's alone; it refuses an app whose administrator it did not make.
    - Audiobookshelf has no back-channel logout. Ending someone's sessions deactivates their account and changes its password
      there, which refuses their access token and every refresh at once; removal deactivates it and keeps its data.
    - The description's `accounts.admit` says how someone comes back: `api` lets them in again with their current role each
      time the Koala admits them (a sign-in, or a renewal into other claims) before they reach the app; Odoo's is
      `at-sign-in`. A failure shows on the app's page and does not stop the sign-in to the Koala.
    - Audiobookshelf's account is found by the email this Koala knows the person by, since it never shows the `sub`.
    - `sharing-live` gains the Audiobookshelf: shared, they land as a user, removed, their session ends.
- **8b. Immich.** OIDC from settings, through the file adapter (`IMMICH_CONFIG_FILE`).
  - Built on `login/8b-immich`, merged 2026-12-20 (`68fcb0c02`). Immich v3.4.2 (2026-11-18) is pinned by digest, with the database and cache images its
    own compose file names, in one pod and answering only that pod.
  - Set up through Immich's own API, not the file adapter: a config file turns password sign-in off before Koala has an
    administrator, so Koala could hold no key for the typed delete. Koala makes Immich's first administrator, keeps its password
    and an API key sealed on the deployment, then turns sign-in through root on and password sign-in off in Immich's settings.
  - Removed from a share: root's back-channel logout ends every Immich session of theirs (Immich ends them all when the token
    names no `sid`), the edge and root refuse them, and their Immich account stays active with its data. Immich's soft delete
    is not used for this, as Immich purges a soft-deleted user after its own delay, which would not keep the account until
    removed for good.
  - Removed for good (their account removed): Koala deletes their Immich account through `DELETE /api/admin/users/:id` with
    `force`, never the owner's.
  - A lowered role: root's back-channel logout ends their session, and Immich reads `immich_role` again at the next sign-in.
  - An Immich administrator cannot end another person's session (`DELETE /api/sessions/:id` checks the session is the caller's
    own), so the back-channel logout is the only way a session ends.
  - Not built: the Immich phone app (its sign-in returns through `/api/oauth/mobile-redirect`, which root's client for Immich
    does not list).
  - **Immich ML.** Built on `feat/immich-ml`, merged 2026-12-20 (`5aef0ee4a`). Since `4962e17b6` it runs on the CPU unless the
    person picks a GPU (register, `immich-cpu-unless-picked`), which replaces the automatic choice described here. Immich's
    machine learning runs at v3.4.2 in Immich's pod, answering only that pod on loopback, its models on a volume of its own. At
    deploy, the machine's report picks its image once: CUDA on one NVIDIA GPU pods can be given, else ROCm on one AMD card, else
    the CPU. The app's page says which, and why. Known gaps:
    - The report names a GPU but not its architecture (an AMD card's gfx target, an NVIDIA card's compute capability), so a card
      ROCm 7.2 or CUDA 12 does not support still gets the GPU image, and inference fails loudly rather than run on the CPU.
      Closing it means the machine's agent reporting both.
    - A GPU another app already holds is not seen: the decision reads what the machine has, not what is free, so Immich's pod
      waits unscheduled. The model servers share this gap; it is its own step.
    - The choice is made per deploy, and a sync applies the stored one again: a machine that gains or loses a GPU changes
      Immich's machine learning only at its next deploy.
  - Proven at the dependency layer against the pinned images and a real root on loopback. `sharing-live` gains an Immich share.
- **8c. Nextcloud.** OIDC through its `user_oidc` app, pinned, built and tested apart, installed by the exec adapter.
  - Built on `login/8c-nextcloud`, merged 2026-12-27 (`98eddbbe5`, `6ddcbc99a`). Nextcloud runs only through its own construct, on Koala's image built apart from
    `docker/nextcloud` by the dependency image workflow: the pinned Nextcloud 35.0.3 (2026-11-12) with `user_oidc` v8.13.0
    (2026-11-05) unpacked into `/usr/src/koala`, its tarball checked by its sha256 when the image is built. Its MariaDB 11.4.13
    is pinned by digest. The chart path is gone.
  - Nextcloud 35 only (owner, 2026-12-20: "ship 35 only, nobody runs 30"): there is no way up from 30. Nextcloud moves its files up
    only one major version at a time, so Koala leaves any Nextcloud not on its own image, and its files, as they are: a deploy,
    a settings change, a resize or a new sign-in set-up of one is refused saying why and how to move to a new one, and Koala's
    own start leaves it running and says so on its page.
  - It answers at each address the app has now as that address, with its own scheme, and at a name only the cluster knows as
    the app's main one. The set-up writes the whole list of trusted addresses each time, so an address the app lost is refused
    at the next set-up. While the edge rewrites every request to the app's cluster name, someone at a second address is
    answered as the main one; once it passes the real address on, each address keeps its own.
  - Koala's set-up, run with occ in the app's container after it is ready, copies `user_oidc` from the image into
    `custom_apps` when the image holds another build of it than the one placed, and fetches nothing.
  - Departure from section 6c, accepted: every Nextcloud operation is occ in its container, one path, in place of the typed OCS
    provisioning API, so Koala holds no Nextcloud password of its own and removing an account is safe to repeat. The provider
    takes its secret from the container's environment (`--clientsecret-env`), with the person's id as their Nextcloud account
    (`--unique-uid=0`), and Nextcloud sends a person straight to root.
  - Departure from section 6c, accepted: roles come at sign-in from the `groups` claim, which `user_oidc` syncs at every
    sign-in (its group provisioning), so no role is pushed through OCS. Groups the owner makes inside Nextcloud are kept; only
    `admin` follows root.
  - A lowered role or removal from a share: root's back-channel logout ends every Nextcloud session of theirs (it ends them all
    when the token names no `sid`), and `occ user:auth-tokens:delete` deletes their app passwords, which Nextcloud's web server
    may answer from its cache for up to ten seconds more.
  - Departure from the brief, accepted: a person removed from a share keeps an enabled account with its files, and the edge
    and root refuse them. `user_oidc` never enables a disabled account again, so a disabled one could not sign in when shared
    again.
  - Removed for good: `occ user:delete`, never the owner's.
  - Proven at the dependency layer against the pinned images and a real root on loopback. `sharing-live` gains a Nextcloud share.
- **8d. Navidrome.** No OIDC: Koala makes the account, and Koala's sign-in page logs them in (section 6b); brings the account
  adapter and the page. Built and merged 2026-12-27 (`4448d1997`), step 9's parts with it.
- **8e. Plex.** Edge only: its page says its accounts are plex.tv's. Left out of this release (register,
  `plex-out-navidrome-in`).

Each slice is as in section 6, its tests at the dependency layer against the real pinned image, then its line in the routing live
suite. Odoo moves onto the model in step 4. Open WebUI, Kavita, WordPress, Papra, Home Assistant, Jellyfin and Hermes come after
one of each kind, each a description on an adapter that by then exists, in an order to be set then.

**9. The account adapter and the session sign-in page** (section 6b), built inside 8d for Navidrome; this lists its parts.
- Changes: `sign-in-spec.ts` gains `method: 'account'`, the account adapter, the sign-in page served at the edge on the app's
  address (`instances/routes/edge-auth.ts`), and the account's password sealed on its account row; Navidrome's description in 8d,
  Jellyfin's and Hermes's later.
- Tests:
  - unit: the description's validation and the page's handing-on;
  - dependency, per app against its real pinned image: make, re-role and delete an account; log in with the stored password;
  - browser at the dependency layer: a headless browser lands signed in;
  - live: in `sharing-live`, a shared Navidrome.

**10. MinIO stops being an app to deploy** (owner, 2026-12-20: "we can drop it as an app to deploy"). Its parts are in the leftovers below; what happens to a MinIO app someone already runs is question 10.

## Leftovers to remove (named; removed in the step that replaces them)

- `AdminBy` (`sign-in-spec.ts:30-33`) with `firstUser` and `setup`, and `ownerClaimsForAppType` (`:271-275`; read at
  `RootProvider.ts:387`, `:484`): replaced by `roles` (step 4).
- `RootSignIn.runToken` sending the owner as subject (`RootSignIn.ts:272`) and the owner-only check `RootProvider.ts:161` (step 1).
- `projectsAt`'s instance-only answer (`RootProvider.ts:137-141`) (step 4).
- The fixed `collaborator` permissions in the project rows (`permissions.ts:129-140`), replaced by the project's roles (step 3).
- The bare `project-people:changed` event with no people (`stream-worker.ts:47-49`; `index.ts:191`) (step 2).
- MinIO as an app to deploy (step 10). Its parts, all found by refs or, for the `'minio'` literal, by grep:
  - the construct `MinioNativeApp` (`packages/cdktf-infra/constructs/minio-native.ts`, used only at `app-stack.ts:326-327`), with
    `MinioNativeConfig.oidc` (`:37-42`, `:68`, `:93-98`, written only by `app-sso.test.ts:126`);
  - `minio` in the stack's app list (`packages/cdktf-infra/lib/app-stack-plan.ts:2`);
  - the catalogue entry `MINIO_SPEC` (`infrastructure/lib/app-spec.ts:201`, listed at `:595`);
  - `resolveMinioDefaults` (`infrastructure/lib/app-env.ts:59`, called at `infrastructure/services/app-job-args.ts:67`);
  - `specStorageFor` (`infrastructure/lib/app-storage.ts:7`, called at `activities/DeployAppActivity.ts:235`) with
    `POOL_MINIO_STORAGE`;
  - `minio` in `SIGN_IN_APPS` and its line (`infrastructure/lib/app-sign-in.ts:10`, `:21`) and the frontend copy
    (`apps/frontend/src/features/infrastructure/lib/app-sign-in.ts:4`);
  - `minio` in `BUILT_IN_APP_SIGN_IN` (`sign-in-spec.ts:239`);
  - the `s3` binding seed naming the `minio` app type (`infrastructure/lib/binding-type-seeds.ts:15-16`).
  Not touched: Koala's own store, which is the dependency `minio` (`platform/lib/dependencies.ts:7`, `:165`, `:169`;
  `files/services/ObjectStore.ts`; `files/wiring/minio-step.ts`) and the `koala-store` binding
  (`infrastructure/lib/service-binding.ts:58-66`). The once-only move of files from people's own MinIO apps into their Archive
  (`archiveOldFilesOnce`, `files/wiring/files.ts:62-82`, started at `index.ts:285`, reading through `minioReachFrom`,
  `files/services/MinioArtifactStore.ts:20`) reads existing MinIO app deployments; question 10 decides whether it stays.
- The hand-rolled id_token check in `docker/odoo/koala_oidc/models.py:19-74` (step 4).
- The owner-only sign-in values `KOALA_OWNER_SUB`, `KOALA_OWNER_EMAIL`, `KOALA_OWNER_NAME` (`sign-in-spec.ts:8-10`,
  `AppSignIn.ts:146-148`) and the owner binding in `docker/odoo/koala-sign-in-setup:101-109`, replaced by `provision` (step 4).
- The chart construct or the native construct of Audiobookshelf, Nextcloud and WordPress, whichever is not the one deploy path
  (`app-stack.ts:116-142`, `:369`, `:379`, `:392`; `constructs/audiobookshelf.ts`, `nextcloud.ts`, `wordpress.ts` or their
  `-native` pairs), in each app's step 8 slice.
- `LogoutConfig` is not removed: step 7 reads it.

## Answered by the owner on 2026-12-20

- Roles, the defaults, and how a shared app opens: "What the owner settled on 2026-12-20" above.
- Apps with no OpenID Connect: section 6b.
- Which apps next: one of each kind, Audiobookshelf first (step 8).
- MinIO: dropped as an app to deploy (step 10).
- A narrowing ends the person's session in each app at once: section 6c.
- Someone leaves: no email, and their app accounts are kept until removed for good (section 6d).

## Open questions, as the person would see them

Checked first: `npm run said` and the register (`collaborators`, `sharing`, `apps-sign-in-through-root`, `app-sign-in-generic`,
`app-sign-in-odoo-first`, `oauth-token-lifecycle`, `koala-login`). Each says what is there, what the person would see, and what
this plan would do unless told otherwise.

9. **What stays yours alone on a project.**
   - The plan lets you give any project permission to anyone through a role, building and putting builds live included.
   - It keeps two things yours alone: changing the project's settings, renaming or deleting it, and managing its people and roles.
     These are what make you the project's owner.
   - If you want someone else able to invite and manage people on a project, that is a permission of its own, and the plan can add
     it. Tell us if you do.

10. **A MinIO app someone already runs.**
    - What the code does today:
      - Koala lists such an app like any other deployment and keeps its keys (`minioRootUser`, `minioRootPassword`).
      - Other apps may be bound to it as their S3 store (the `s3` binding seed).
      - At its first start after the Archive came in, Koala copied what people kept there into their Archive, once
        (`archiveOldFilesOnce`).
    - The code does not say what happens to it when MinIO stops being offered. Removing the app type would leave its record with
      a type Koala no longer knows how to update, re-sign or remove.
    - Unless you say otherwise, the plan keeps everything needed to see, stop and remove an existing MinIO app, and to run that
      once-only Archive move, until no instance has one. It offers no new MinIO app. Apps bound to a MinIO app are listed on
      the person's Needs attention.
    - You may instead want existing MinIO apps removed outright, with their files moved to the Archive first.

11. **Writing files and running commands in a project's workspace.**
    - What the code does today, since step 3: a role can let someone work on a project's board and plans, and the tools an agent
      uses on their behalf for that work follow the same permission.
    - Writing a file into the project's workspace and running a command there (`write_file`, `run_command`) stay with changing
      the project, which is yours alone. So someone on the project, whatever their role, has an agent that can read and plan
      but not write files or run commands there.
    - Unless you say otherwise, the plan keeps it that way. You may instead want writing and running in the workspace given
      with working on the board, or made a permission of its own that a role can hold.

## Later, pinned by the owner

**Koala's own file store off MinIO.** The owner, on MinIO's unmaintained upstream (2026-12-20): "is there an alternative? we should probably not be using something that isn't maintained". Every Koala keeps its files on its own MinIO (CLAUDE.md, Files and data), pinned at
`pgsty/minio:RELEASE.2026-03-14T12-00-00Z` for the app (`app-spec.ts:203`). Moving the store is a plan of its own, not part of
this one.


A Koala Home button inside each app (owner, 2026-12-20: "lets skip button injecting for now, we can put a pin in it, lets just do what we talked about up until then"). What it would take, for when it comes back:
- the edge rewriting each app's HTML to add a script, which needs a Caddy build with a response-replace module, pinned and tested
  apart like every image Koala did not write;
- the Content-Security-Policy of apps that set a strict one (Nextcloud, Immich, Open WebUI) widened to allow that script, per app;
- a place for the button per app, kept as each app changes;
- a test per app that the button shows and works.

## Drift

`npm run drift` on this branch after the register entry `koala-login` (with the owner's words through 2026-12-20 08:22): 3
findings, B6, I1 and I2, all `missing`, all already noted; none asked or new, no misquote. `npm run decisions`: 129 decisions, 422
quotes, 61 held word for word to this computer's transcripts, the fifteen of `koala-login` among them.
