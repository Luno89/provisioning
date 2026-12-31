# Collaborators: inviting people to a project (done, but for step 5, which was left for later)

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built as written:** steps 1 and 2, inviting, joining, signing in and removing (`7995af6ed`, `2f336f400`, 2026-12-19).
- **Built through the login plan, in a wider form:** step 3, what a collaborator may do, is now a role the owner can edit per project
  (`7a7461f08`), and step 4, landing in the project's apps, follows what is shared with the person (`0f9c23b4d`), both 2026-12-20. Where
  this plan says one fixed collaborator permission, `docs/plans/koala-login.md` is what holds. Since the redesign, People is a tab of
  the project and root's list of projects is Shared with you.
- **Not built:** step 5, a collaborator's own Koala cloning the project's repository.
- **The open questions at the end are answered:** the owner took all the recommendations (register, `collaborators`).
- **Live:** `collaborators-live` last passed on 2026-12-28 and failed on 2026-12-30, after the redesign merged.

Step 0 of bringing back project sharing, without the hub. The register's decision is `collaborators` in
`tests/alignment/decisions.ts`; `sharing` now says the hub stays archived and points here. This was the change list for the owner's
sign-off before code (CLAUDE.md rule 6), and reads as it was then.

The owner, 2026-12-18: "lets start working on features, I want to be able to invite people to projects, so if I make a custom odoo project I want to invite the owner to the project and have them be able to message and see progress", then "I think the colaborator role is the most important right now, you can audit what was done before and see how that was going", and on the design: "Yeah I think your recomendations and first pass are exactly what I was looking for".
Their answers the same minute: "Collaborator only (Recommended)", "Yes, my default model (Recommended)", "Yes, the project's apps (Recommended)".

How this list was made: flow maps from `npm run flows` on d5bc00ca0 (sign-in, chat, plan-adopted, project-removed,
sign-out-everywhere, app-sign-in, account-removed, files-store), `npm run refs` on every symbol named under "Symbols traced", and
reading the archived files at `820b83d15^`. Line numbers are on d5bc00ca0.

## The model in one paragraph

A collaborator is a root account. Root keeps who is on which project of which Koala (`projectMembers`, one record per person,
Koala and project) and the invites that lead there. When a collaborator signs in to the owner's Koala, root's `koala_claims` name
each project of that Koala they are on: `{ role: 'collaborator', project }`. The Koala holds nothing about them but what the claim
says. Every project-scoped request on the Koala goes through one resolver, `projectReach(principal, projectId)`, which answers the
project, its owner and how the person reaches it (owner or collaborator), from the permissions table. Work done there is the
owner's data (their records, their repository, their model, their machine), done with the asker's principal: the run's grant,
its run token and its tool checks are the collaborator's, scoped to the project. Removal is one event at root, delivered to the
Koala through the back-channel it already hears.

## Symbols traced

| Symbol | Tool | What it found |
| --- | --- | --- |
| `signInRefusal` (instances/lib/oidc.ts:305) | refs | RootProvider.ts:472 (`loadExistingGrant`), RootProvider.ts:503 (`resultFor`), oidc.test.ts:14-24 |
| `claimsFor` (oidc.ts:357) | refs | RootProvider.ts:163 (run token), :387 (id token claims), :569 (owner token); root-sign-in-behaviour.ts:594-690 |
| `claimsShaped` (oidc.ts:362) | refs | RootSignIn.ts:145 (browser sign-in), :288 and :312 (run tokens); oidc.test.ts:44-48 (asserts the old `shared` claim is refused) |
| `authorize` / `allowed` (platform/lib/permissions.ts) | refs | 70 and 169 references; project ones: index.ts:439, projects/routes/projects.ts:85, :115, :190, :230, engine/lib/tool-access.ts:165, infrastructure/routes/logs.ts:21, machines/wiring/sockets.ts:159, ProjectRemovalService.ts:97, ProjectRepoService.ts:117, and the frontend test double apps/frontend/src/test/backend/projects.ts:188 |
| `requireAllowed` (platform/middleware/auth.ts:37) | refs | 4 references, none project-scoped |
| `serviceToken` / `rootTokenOf` | refs | the Koala's calls to root: index.ts:156, :161, :186, :188, :243, :401, :420 |
| `userRoom` (engine-host/temporal/stream-worker.ts:18) | refs | 25 references; every socket event of a project goes to the owner's room only (stream-worker.ts:33, :37, :43) |
| `RootSignIn` | refs | wiring/sign-in.ts:59, :74, :88, :94-96; RunBearers.ts:6 |
| `projectInviteRefusal` (accounts/lib/project-invite-limits.ts:24) | archive ledger, then refs | no caller today; no test file of its own |
| interface gaps in the maps | flows `gaps` | the chat and plan-adopted maps stop at `AgentRunWorkflow.ts:316/351/429` (Temporal) and `sandbox.ts:85/89`; the run's tool path past them is read by hand in `engine-host/tools/tool-runtime.ts` and `nodes/tool-nodes.ts` |

Gaps between tools: grep would have missed that `machines/wiring/sockets.ts:147` builds the socket's principal with
`auth.principalFor(user)`, from the instance's own settings, while HTTP requests take it from root's claims
(`platform/middleware/auth.ts:163`); refs on `principalFor` found it. The frontend's copy of `SESSION_PERMISSIONS`
(`apps/frontend/src/features/platform/lib/permissions.ts:6`) lacks `set-up-again`, which the backend's has
(`permissions.ts:203`): a knowing duplicate that drifted.

## The archived work, file by file

From `820b83d15^`. "Restored" means brought back as it was apart from names; "reworked" means its idea returns in a new shape.

| Archived | Now | Why |
| --- | --- | --- |
| `platform/lib/permissions.ts`: `SharedRole`, the `shared` claim, `shared-project` rows, `sharedActionsOf`, `rolePrincipal`, `memberPrincipal` | reworked: one claim `{ role: 'collaborator'; project }`, a `collaborator` who in the `project` rows, no `shared-project` kind | one role, and a project on the owner's Koala is the same record for the owner and the collaborator |
| `hub/services/ProjectInviteService.ts` | reworked into `accounts/services/ProjectPeople.ts` on root | the invite was root's already; the membership moves from the hub to root |
| `hub/lib/project-invite-mail.ts` | restored, with the collaborator line only and the link `/#/join?code=` | no hub `project` parameter |
| `frontend/features/hub/components/RootJoinPage.tsx`, `lib/pending-join.ts` | reworked into `features/accounts/components/JoinProject.tsx`; `pending-join.ts` restored | Continue goes to the owner's Koala through root, not to the hub |
| `instances/lib/oidc.ts` `shared` claim | reworked: `collaborator` claim, `signInRefusal` asks root's memberships | |
| `engine/lib/acting-for.ts` (`memberAsking`, `keptToProblem`, `heldBackFromOthers`) | restored; the wording says collaborator, not shared project | |
| `packages/agent-engine` `ActingFor`, `RunLaunch.actingFor`, `keptTo`; `memory/services/MemoryKeeperService.ts` `keptTo`; `memory/lib/conclusions.ts` `heardOthers` | restored | memory kept within the project, as the design says |
| tool narrowing in `engine-host/nodes/tool-nodes.ts`, `tools/server-tools.ts`, `tools/tool-runtime.ts`, `engine/lib/tool-access.ts` (`forWhom`, `withheldWhy`) | restored, wording reworked | |
| `engine/lib/mcp-servers.ts` `servesProject` | restored | the owner's MCP servers reach a collaborator's run only when they serve the project |
| `engine/lib/run-grants.ts` `sharedProjectId` | reworked: the existing `scope.projectId` (run-grants.ts:11-14), and `revokes` matching a `removed-from-project` revocation by it | |
| `platform/lib/revocations.ts` `removed-from-shared-project`, `endsSessions` | reworked: `removed-from-project` with `projectId`; `endsSessions` not restored (see question 5) | |
| `engine/lib/conversations.ts` `withAuthorNames`; `ChatMessageRow` `authorName` | restored | the channel shows who wrote what |
| `MEMBERS_OFF_MACHINES` (run-starter.ts) | not restored | the owner's answer "Yes, my default model (Recommended)" replaces it |
| `hub/services/HubInstanceWork.ts` scope checks, `HubRelay`, `hub-waiting.ts` | not restored | there is no relay: the collaborator works on the Koala itself; its scope checks become `projectReach` |
| the hub, its sync, its pages, group addresses, `InstanceGroups` | stay archived and untouched | |

## Flows, before and after

Each flow names where it starts, every way it ends, and each change with its place. New flow specs go into
`tests/coupling/flows.json` in the slice that builds them.

### 1. Invite (owner, on their Koala)

Starts: Project Settings → People → Invite, `features/projects/api/people.ts#inviteToProject` (new).

Today: there is no People section. `ProjectSettings` (`features/projects/components/Settings/index.tsx:36`) shows auto mode,
the project's settings and Delete.

After: People lists the owner, each collaborator with when they joined, and each invite still waiting with when it expires.
Invite takes an email. Ends:
- sent: the invite shows as waiting, and the invitee gets root's email;
- sent, mail not delivered: the invite shows waiting with why the email did not go and the link to copy (root with no mail);
- refused by the limits: the limit's sentence (`project-invite-limits.ts:36`, `:42`);
- refused because root cannot be reached: the dependency state 'root' with since and why (503), never a guess;
- withdrawn: Withdraw on a waiting invite; its link stops working.

Changes:
- `apps/frontend/src/features/projects/components/Settings/index.tsx:36`: a People section, owner only, from `ProjectPeople.tsx` (new).
- `apps/frontend/src/features/projects/api/people.ts` (new): `listProjectPeople`, `inviteToProject`, `withdrawInvite`, `removeFromProject`.
- `apps/backend/src/projects/routes/people.ts` (new), mounted with the projects routers in `projects/wiring/projects.ts`: authorizes `invite` on the project (owner only), calls one service.
- `apps/backend/src/projects/services/ProjectPeopleAtRoot.ts` (new): the Koala's client for root's people API, over the existing service token (`instances/wiring/sign-in.ts:94` `rootTokenOf`) and the one HTTP client; reports root's state to the 'root' dependency.
- `apps/backend/src/instances/routes/instances.ts:29` (`INSTANCES_OPEN`) and a new `/projects/:projectId/people` GET, POST, DELETE beside `/app-clients` (`:246`-`:338`), checked by `ownerOf(instanceId, credential)` (`InstanceService.ts:435`) as `/mail` is (`:175`).
- `apps/backend/src/accounts/services/ProjectPeople.ts` (new, reworked from the archived `ProjectInviteService`): `invite`, `invitation`, `accept`, `withdraw`, `remove`, `peopleOf`; the only writer of `projectMembers`; calls `projectInviteRefusal` (`accounts/lib/project-invite-limits.ts:24`, its first caller).
- `apps/backend/src/accounts/lib/project-invite-mail.ts` (restored from `hub/lib/project-invite-mail.ts`).
- `apps/backend/src/platform/lib/types.ts:456`: `InviteMetadata.project` becomes `{ instanceId; projectId; name; role: 'collaborator' }`. The hub's old invites (`{ name, role, join }`, left in place by the owner's "Leave them, no migration (Recommended)") are read as no project invite: `invitation` refuses them with 'this invite was for the hub, which is gone'.
- `apps/backend/src/accounts/store.ts`: the `projectMembers` collection and its index (instanceId, projectId, personId).
- `apps/backend/src/accounts/lib/account-removal.ts:99`-`:110` (`ACCOUNT_DATA`): `projectMembers` under `related`, 'its memberships, and the memberships of its Koala's projects'.
- `apps/backend/src/platform/lib/permissions.ts:56`: `project` gains `invite`, owner only.

### 2. Accept and join (the invitee, at root)

Starts: the emailed link, root's `/#/join?code=…`, `features/accounts/api.ts#getInvitation` and `#acceptInvitation` (new).

Today: the link goes nowhere; root has no join page (archived with `RootJoinPage.tsx`).

After: the join page names the project and who invited them. Ends:
- no account: sign up with the invite filled in (`features/accounts/components/Login.tsx:12` already takes `invite`); after the emailed code confirms the address, the membership is recorded, and the page offers 'Open <project>';
- an account, signed in as the invited address: Join, then 'Open <project>';
- signed in as another address: 'This invite is for <address>', and Sign out;
- expired, used or withdrawn: says which, and to ask whoever sent it for a new one;
- the project or its Koala's account was removed meanwhile: says so.

Changes:
- `apps/frontend/src/features/accounts/components/JoinProject.tsx` (new, reworked from `RootJoinPage.tsx`) and `lib/pending-join.ts` (restored), routed in `shell/router.tsx` as `/join`.
- `apps/backend/src/accounts/routes/auth.ts`: `GET /invitation/:code` (open) and `POST /join` (signed in) calling `ProjectPeople`.
- `apps/backend/src/platform/middleware/auth.ts:247`-`:261` (`claimHeldInvite`, `checkAndConsumeInvite`): a project invite consumed at sign-up also records the membership, in the same claim.
- the owner's People list hears the change: root tells the Koala over the instance connection it already holds (`InstanceSide`, index.ts:186), and the Koala emits to the project's room (flow 4).

### 3. Sign in to the owner's Koala

Starts: 'Open <project>' at root → root's `/api/identity/go?project=<id>` → the Koala's `/api/auth/oidc/start` → root's
interaction → the Koala's callback (`instances/routes/sign-in.ts:27`, `:37`; flow `sign-in`).

Today: root refuses anyone but the owner at three places: `oidc.ts:308` ('this instance belongs to someone else', reached from
`RootProvider.ts:472` and `:503`), and the Koala refuses again at `RootSignIn.ts:147`. `/identity/go` (`identity.ts:36`,
`IdentityService.ts:24`) knows only the person's own Koala.

After: root signs in an account that is on a project of that Koala, with one `collaborator` claim per such project; ends:
- signed in, landing on the project;
- refused: 'you are not on a project of this Koala' (403), unchanged for strangers;
- the Koala is not answering: the offline page (flow 10).

Changes:
- `apps/backend/src/platform/lib/permissions.ts:5`-`:9`: `Claim` gains `{ role: 'collaborator'; project: string }`; `holds` (:42) untouched; `claimsOf` (:26) unchanged (an instance's own claims), the collaborator claims come only from root.
- `apps/backend/src/instances/lib/oidc.ts:305`-`:311`: `signInRefusal(client, accountId, projects)` refuses `instance` and `app-sso` unless owner or on a project the client serves; `:357` `claimsFor(user, client, projects)` adds the claims; `:360`-`:367` `CLAIM_ROLES` and `claimsShaped` accept `collaborator` with a project.
- `apps/backend/src/instances/services/RootProvider.ts:375`-`:389` (`findAccount`), `:466`-`:482` (`loadExistingGrant`), `:501`-`:504` (`resultFor`): read the person's memberships for the client's Koala from `ProjectPeople.peopleOf`.
- `apps/backend/src/instances/services/RootSignIn.ts:147`: removed; the Koala admits whoever root's claims name as its owner or a collaborator (`instance-owner` or a `collaborator` claim), else 'this Koala belongs to someone else'.
- `apps/backend/src/instances/services/RootSignIn.ts:184`-`:192`: the Koala's `users` record is still written for a collaborator, so names and messages resolve. Nothing on the Koala removes it today when that person's account goes (the Koala's removal runs for its owner only), so the back-channel's `account-removed` (flow 9) removes it there, and their messages then show 'a removed account'.
- `apps/backend/src/instances/services/IdentityService.ts:24`-`:30` and `routes/identity.ts:36`-`:44`: `goUrl(user, project?)` goes to the Koala holding that project when the person is on it.
- `apps/backend/src/platform/middleware/auth.ts:163`: unchanged (claims from root); `machines/wiring/sockets.ts:147`: the socket's principal becomes the session's own, as HTTP's is (one principal per session, the model fix).

### 4. The project-only shell (the collaborator, on the owner's Koala)

Starts: every page load, `features/platform/api.ts#getMe`.

Today: a signed-in person on an instance is its owner; the sidebar shows Chat, Projects, Studio, Infrastructure, Settings.

After: a collaborator sees the projects they are on and nothing else: each project's channel, board, progress (runs, releases
as read), files and chats; their account menu and Sign out. Any other address on the Koala shows 'Not found'. Live updates reach
them as they reach the owner.

Changes:
- `apps/backend/src/platform/lib/permissions.ts:77` (`Who`): `collaborator`; `:166`-`:181` (`satisfies`): a `collaborator` claim on `resource.id`. Rows (`:125`-`:133`): `see` and `propose` owner or collaborator; a new `work` (board, trees, leaves, tasks, plans, files) owner or collaborator; `change` (settings, rename, delete), `invite`, `build`, `promote`, `see-secrets`, `see-env` owner only. `:203`-`:222`: the session view gains `projects: { id, role }[]` read from the claims.
- `apps/backend/src/index.ts:437`-`:440` (`getOwnedProject`): removed, replaced by `projectReach(principal, projectId)` in `projects/services/` (one resolver; files, releases, project-channel and projects routers take it).
- `apps/backend/src/projects/routes/projects.ts:85`: the list is the projects the principal reaches; `:115`, `:190`, `:230`: resources carry the project id (most already do).
- Every project-scoped route that uses `userOf(req).id` as the data owner takes the owner from `projectReach` instead: `projects/routes/trees.ts`, `plans.ts`, `leaves.ts`, `branches.ts`, `item-chats.ts`, `project-channel.ts:15`-`:25`, `secret-requests.ts`; `files/routes/project-files.ts`, `files.ts` (project scope); `releases/routes/releases.ts`, `project-app.ts`; `infrastructure/routes/logs.ts:21`. The exact sites per file come from refs on each route's `userOf` when its slice starts.
- Routes that are not about a project refuse a person who is not the Koala's owner in one place: a new `install` action `use` (`instance-owner` or `operator`) asked by one guard mounted before the owner's routers in the bootstrap (route order is load-bearing; CLAUDE.md). Without it, `POST /api/conversations` (`engine/routes/conversations.ts:57`) would let a collaborator make records of their own on the owner's Koala.
- `apps/backend/src/engine-host/temporal/stream-worker.ts:18`, `:32`-`:46` and `infrastructure/services/deployment-told.ts:6`: a `projectRoom(projectId)` beside `userRoom`; project events go to both; `machines/wiring/sockets.ts:169` joins the project rooms the principal's claims name.
- Frontend: `shell/Sidebar.tsx` and `shell/router.tsx` show only the projects routes when the session holds no `instance-owner`; `features/platform/lib/permissions.ts:6` gains `set-up-again` and the projects list (the drift found above).

### 5. A message in the project channel (the collaborator)

Starts: the channel's composer, `features/engine/api/engine.ts` posting with `POST /api/conversations/:id/messages`
(`engine/routes/conversations.ts:86`).

Today: the channel is a conversation owned by the project's owner (`projects/routes/project-channel.ts:20`); every
conversation route finds it through `ownedConversations(userOf(req).id)` (`conversations.ts:31`, `:38`, `:52`, `:103`), so a
collaborator would get 404.

After: a collaborator reads and posts in the channel and in the project's chats; each message shows its author's name; ends:
posted (everyone on the project sees it live), refused because the project is being deleted (the existing deleting refusal,
`projects/wiring/deleting-refusals.ts`).

Changes:
- `apps/backend/src/engine/routes/conversations.ts:31`-`:117`: a conversation is found through `conversationReach(principal, id)`: the person's own, or one of a project they reach (by `projectId`, tree, or channel id).
- `apps/backend/src/engine/lib/conversations.ts:107`, `:136`: the message's author is the person who wrote it, not the conversation's owner; `withAuthorNames` restored.
- `apps/frontend/src/features/engine/components/Chat/ChatMessageRow.tsx`: `authorName` restored.

### 6. Ask Koala (the collaborator)

Starts: Ask in the channel, `features/engine/api/engine.ts#startRun` (`:179`) → `POST /api/engine/runs`
(`engine/routes/engine.ts:205`); flow `chat`.

Today: `engine.ts:223`-`:231` starts the run as `userOf(req).id`; `run-starter.ts:140` makes the grant's principal from the
owner id; the run token is always the owner's (`RootSignIn.ts:258`-`:260`, `RunTokens.ts:84`), and root refuses any other
(`RootProvider.ts:157`).

After: Koala answers the collaborator in the channel, on the owner's default model (the machine's included), with tools narrowed
to the project and memory kept within it; ends as a chat run ends today (the reply, or why it failed; Running lists it; Needs
attention shows a failed run), plus: a tool refused because it reaches beyond the project says so in the run; a run whose asker
was removed from the project is revoked and leaves its handover note.

Changes:
- `apps/backend/src/engine/routes/engine.ts:223`-`:231`: the run's owner is the conversation's owner (through `conversationReach`), its asker the principal.
- `apps/backend/src/engine-host/registries/run-starter.ts:82`, `:140`-`:152`: `principal` is the asker's, passed in, never rebuilt from the owner id; `projectId` from the reach; `actingFor` restored (`StartRunRequest`).
- `packages/agent-engine` `ActingFor`, `RunLaunch.actingFor`, `keptTo` restored; `engine-host/temporal/contracts.ts` carries them.
- `apps/backend/src/engine/services/RunTokens.ts:84`, `instances/services/RootSignIn.ts:257`-`:267`: the run token is asked for the grant's person; `RootProvider.ts:146`-`:170` (`exchange`): the subject is the owner or a collaborator of this Koala with a live sign-in there, the token's claims theirs.
- `apps/backend/src/engine/lib/tool-access.ts:142`-`:167`: the asker wording restored (`forWhom`), `offerable` unchanged (it already narrows by principal); `engine/lib/acting-for.ts` restored; `engine/lib/mcp-servers.ts` `servesProject` restored.
- `apps/backend/src/memory/services/MemoryKeeperService.ts:170` (`startNow`), `memory/lib/conclusions.ts`: `keptTo` and `heardOthers` restored; a collaborator's run recalls only memories kept to the project.
- `apps/backend/src/engine/routes/engine.ts:261`-`:298` (answer, approve, cancel): the run is the asker's to answer (see question 6).

### 7. Work the board and plans (the collaborator)

Starts: the board's actions (`features/projects/api/grove.ts`), plan approve (`features/projects/api/plans.ts#approvePlan`;
flow `plan-adopted`).

Today: owner only, through the owner-id lookups listed under flow 4.

After: a collaborator moves stories and tasks, comments, approves a plan; the work Koala does for it is merged into the
project as every agent's work is (CLAUDE.md, Machines: merged, never refused; Koala lands branches as Koala,
`projects/services/land-branch.ts:16`). Ends: as for the owner today; refused for settings, secrets, builds and releases with the
row's sentence.

Changes: the `work` row (flow 4) asked at each board and plan route; `AdoptPlanWorkflow` and the grove runs started with the
asker's principal through the same run starter (flow 6).

### 8. Sign in to the project's apps (the collaborator)

Starts: the app's address (Odoo) → its sign-in through root (flow `app-sign-in`, ending 'The person lands in the app').

Today: `oidc.ts:309` refuses all but the app's owner; `EdgeAuthService.ts:83` and `:150` allow `use` of a deployment to its owner
only; root's app client knows its Koala and deployment (`RootProvider.ts:64`-`:68`, `koala_deployment`), not its project.

After: a collaborator lands in the project's app signed in as themselves (Odoo makes them a user, never its admin: the owner's
admin claims are given only to the owner, `RootProvider.ts:380`); other apps of the owner still refuse them.

Changes:
- `apps/backend/src/instances/routes/instances.ts:276` (`POST /app-clients`) and `RootProvider.ts:586` (`createAppClient`): the client carries `projectId` when the deployment belongs to a project; `appSsoClientMetadata` (`oidc.ts:289`) adds `koala_project`.
- `apps/backend/src/projects/lib/project-removal.ts:32`-`:35` (`projectApps`) is the one answer to which deployments are a project's; the deployment resource (`permissions.ts:70`) gains `projectId`, and `use` is owner or collaborator on it.
- `apps/backend/src/instances/services/EdgeAuthService.ts:78`-`:86`, `:150`: the resource names the project.

### 9. Removal and deletion

Starts: People → Remove (`features/projects/api/people.ts#removeFromProject`); Delete project (flow `project-removed`); removing
an account (flow `account-removed`).

Today: nothing to remove. Project deletion tells nobody else (the ledger's note: members were not told when a shared project was
deleted).

After: removing someone, deleting the project, or removing either account ends at once the person's sessions on that Koala,
their live grants scoped to the project (runs revoked, handover notes left) and their app sessions, and root emails them
'You were removed from <project>' or '<project> was deleted'. People shows the change. A deleted project restored within its 90
days comes back without its collaborators; the owner invites again (see question 7).

Changes:
- `apps/backend/src/platform/lib/revocations.ts:1`-`:28`: `removed-from-project` with `projectId`; `REVOKED_SAID` 'they were removed from the project'.
- `apps/backend/src/engine/lib/run-grants.ts:47`-`:50`, `:78`-`:82`: a `removed-from-project` revocation revokes the person's live grants whose `scope.projectId` matches.
- `apps/backend/src/instances/lib/oidc.ts:369`-`:391` and `RootProvider.ts:686`-`:704` (`revoke`): the logout token carries the project; it goes to the Koala's client.
- `apps/backend/src/instances/services/RootSignIn.ts:228`-`:250` (`backchannel`): ends the person's sessions on this Koala and revokes as above.
- `apps/backend/src/projects/services/ProjectRemovalService.ts:107` (`remove`): tells root the project's memberships end, after the mark (the ledger's note: the hub step ran before the mark).
- `apps/backend/src/accounts/services/AccountRemovalService.ts:216`: root removes the person's memberships, and the memberships on the removed person's Koala, telling each collaborator.

### 10. The owner's Koala is offline (the collaborator, at root)

Starts: root's home for a collaborator, `features/instances/api/identity.ts` (`/api/identity/instance` today).

Today: root's home shows a person's own Koala or, with none, sends them to add a machine
(`shell/RootLayout.tsx:120`-`:122`, `:290`-`:292`; `features/instances/components/NoInstance.tsx:71`); a Koala that does not
answer is shown as unreachable since when, from root's reach (`routes/identity.ts:25`).

After: root lists 'Projects you're on': each project, whose Koala it is, and Open; a Koala root cannot reach shows 'The owner's
Koala is offline since <time>; your project is there, and opens when it is back', with no Open. Ends: opened (flow 3), offline
(shown), removed (gone from the list).

Changes:
- `apps/backend/src/instances/routes/identity.ts:23`-`:29`: the answer gains `projects: { instanceId, projectId, name, owner, unreachableSince? }[]` from `ProjectPeople` and the reach root keeps.
- `apps/frontend/src/shell/RootLayout.tsx:120`-`:122`, `:290`-`:292` and `NoInstance.tsx:71`: the list, and where it sits beside the person's own Koala (questions 2 and 3).

## CLAUDE.md, the exact new wording (for sign-off; not edited yet)

- What Koala is, "An instance": "… on one of their machines. It serves one owner, and the collaborators the owner invites to a project, each seeing only the projects they are on; it signs people in only through root."
- The "Sharing a project, and the hub, are tabled" bullet becomes: "**The hub is archived** (owner, 2026-11-20: "archive it like the pool"); `docs/archive-ledger.md` says where its code is. **Collaborators** (owner, 2026-12-18: "I think the colaborator role is the most important right now"): a project's owner invites people by email; root makes their account and signs them in to the owner's own Koala, limited to that project."
- Security, "Who may do what": "A person is a set of claims (operator, instance owner, collaborator on a project), never an `isAdmin` shortcut."
- Security, revocation: "Revocation is one event: signing out everywhere, a password or two-factor change, an account's removal, or a person's removal from a project ends that person's sessions, connections and runs' grants at once (for a project, those on its Koala and its grants), on root and on every client."
- Projects and releases: "Shared projects and their members are tabled with sharing" becomes "A collaborator reaches a project only through the one check the permissions table answers; only its owner changes its settings, people, secrets and releases."
- Monitoring, mail and telemetry: "Root sends its own mail, a project's invites and what it tells collaborators included; an instance sends through root, only to its owner."

## Steps, each shippable alone

1. **People, invite, join, sign in, see, remove** (flows 1, 2, 3, 4, 9, 10). A collaborator can be invited, join, sign in and
   see the project read-only (channel, board, progress, files) with live updates; removal and deletion end their access and
   tell them; root shows the offline state. CLAUDE.md wording and the `pool` decision change land here.
   Tests: unit: the permissions rows for owner, collaborator on the project, collaborator on another project and stranger
   (`platform/lib/permissions.test.ts`); `projectInviteRefusal` (its first test file); `signInRefusal`, `claimsFor`,
   `claimsShaped` (`oidc.test.ts`, whose `:44` line asserting the `shared` claim is refused changes to the `collaborator`
   claim being read, an owner's yes asked under rule 7); `revokes`. Component: `ProjectPeople` on the test run's Mongo;
   `projectReach`. Contract: root and a Koala built apart (`instances/testing/root-sign-in-behaviour.ts`, the
   `root-clients.contract` suite): an invited account signs in to the Koala with the collaborator claim, a stranger is refused,
   a removal's logout token ends the session. Live: `tests/collaborators-live.ts` (new, on the gate list in
   `tests/lib/gates.ts`, in the shared test world): the owner invites an address in a browser, the invitee joins through
   Mailpit, opens the project and sees the board; the owner removes them and their next request is refused.
2. **Message and ask Koala** (flows 5, 6). Tests: unit `acting-for`, `tool-access` asker wording, memory `keptTo`; component
   `conversationReach`, `RunGrantService` with the asker; contract: the run token exchange for a collaborator; Temporal: one
   `AgentRunWorkflow` scenario on the dev server with an asker; live: the collaborator posts and asks, Koala's part played by
   the scripted model (decision `live-suites-not-on-model-output`).
3. **The board and plans** (flow 7). Tests: the `work` row at unit; the board and plan routes as a collaborator at component;
   live: the collaborator moves a story and approves a plan.
4. **The project's apps** (flow 8). Tests: `signInRefusal` for `app-sso` with a project at unit; the edge decision at unit;
   contract: `odoo-sign-in.integration.test.ts` signs a collaborator in as a user; live: in `collaborators-live`, the
   collaborator lands in the project's Odoo.
5. Later, not in this pass: a collaborator's own Koala cloning the project's repository with a Gitea token.

## Open questions, as the person would see them

1. **Who is on a project, while the owner's Koala is off.** Recommended: root keeps who is on which project, so a collaborator
   still sees their project listed and 'offline' while the owner's machine is off, and invites and removals work then too. The
   other way (the Koala keeps it, root asks it at each sign-in) leaves a collaborator with an empty list whenever the Koala is
   off.
2. **Root's home for a collaborator with no Koala of their own.** The `pool` decision says "Straight to adding a machine
   (Recommended)" for someone with no Koala. Recommended now: their projects first, 'Add a machine' below.
3. **A person with their own Koala who is also someone's collaborator.** Root sends them straight to their own Koala today
   (`RootLayout.tsx:120`). Recommended: an invite link and a 'Projects you're on' link in their Koala's account menu open
   root's list without that jump.
4. **The account limit and telling who has an account.** Today `projectInviteRefusal` refuses an invite only when the address
   has no account and the limit is reached, which tells the inviter that address has no account (against "Nothing tells a
   stranger whether an address has an account"). Recommended: every invite still waiting counts against the limit until it is
   accepted, so the inviter sees the same answer for any address.
5. **Removed from one project of a Koala, still on another there.** Recommended: their sessions on that Koala end at once and
   root signs them straight back in with what is left (one click, no password if their root session lives); the other way
   leaves the removed project reachable until the next token refresh, up to 20 minutes.
6. **Who answers a collaborator's run when it asks before a call** (every call asks on the owner's machine). Recommended: the
   collaborator who asked answers; the owner sees the run in Running and can stop it; the tree's auto mode, the owner's
   setting, applies to their runs and they cannot change it.
7. **Restoring a deleted project.** Recommended: it comes back without its collaborators, and People says to invite them again;
   the other way brings them back silently, which they were told had ended.
8. **Builds and releases.** Recommended: a collaborator sees builds, previews and what is live, and asks for a build or a
   release in the channel; only the owner builds or puts it live.

## Drift

`npm run drift` on this branch after the register change: 3 findings, B6, I1 and I2, all `missing`, all already noted; none
asked or new. This plan adds no misquote finding.
