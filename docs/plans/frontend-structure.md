# The web app's redesign: building the whole mockup (done, but for gif search and a passing live run)

This is the build plan.

**Where it stands, 2026-12-30** (main at `2444fcdc8`):

- **Built and merged** on 2026-12-29 (`e8bf58f26`, `fc3b0496f`): steps 1 to 19. The frame (`21a206a6c`, `ec5a968ad`), Apps
  (`7cde04fe4`, `2f3d3ea85`), Machines (`4524ff980`), Settings (`dae609cc3`), Models (`3dad5da56`), Agents (`ec01b2b17`), Chat's page
  (`385aeedc4`), Home (`843ef195c`), root's pages (`066b86f8e`), a project's page (`1c511d0d8`, `64ae8b216`), builds following the role
  (`d61944d84`, `95285b215`), reactions (`2960d0e84`), gifs (`ff20316bf`), unread (`f59db38b4`), who is here (`5c5b84267`), kept and
  search (`55ce4b795`), the board (`53fab4895`), designs (`17f256e0d`) and editing one (`e0e278f32`). The rules it left are in
  `.claude/rules/structure.md`.
- **Added to it:** people upload their own gifs and post them again (`6a5c4d868`; register, `gif-search-and-own-gifs`).
- **Not built:** step 20, gif search. The service agreed on was KLIPY, once its terms were read; they were, and `6a5c4d868` records
  that they allow neither asking through Koala's server nor keeping a chosen gif. What to do instead is the owner's to say.
- **Not as written:** the addresses `/grove`, `/trees` and `/board` still redirect to Projects
  (`apps/frontend/src/shell/router.tsx:223-235`), where this plan drops old addresses.
- **Not proven live:** since it merged, `browser-live`, `v1-live`, `collaborators-live` and `sharing-live` have each run and failed
  (2026-12-30); fixes have merged since, and none of the four has passed yet.

Section 1 describes the web app before the redesign.

The owner, 2026-12-28 16:38: "We should just do the full mock up refactor, I don't see a reason to delay, we also need a marketing landing page for users who are signed out and for seo and marketing reasons". So the whole mockup is built now, before the release. The landing page for signed-out people has its own plan and is not in this one.

The target is `docs/plans/frontend-structure/mockup.html` (open the file in a browser; sample content, with switches for who is looking, phone width, a first visit, points and gif search). Its 60 states are in `docs/plans/frontend-structure/shots/`, each as `desktop-<name>.png` and `phone-<name>.png`. Below, a screenshot is named without that prefix.

## What the owner has decided

- How it began: "I think you should do an audit of the front end as well, Its kinda weird the way its all divided up right now. I'm going to bed but if you can do some real deep research and then sub agent out to fable for a redesign of the how everything works now that would be great."
- A project is a place for its people. The owner: "Hummm I think the colaboration aspect should be more prominent as part of the redesign", then "I think your missing some of the point with having the project have chat context with it" and "looking at the origins of slack and the reasons discord is so previlant would be good".
- Chat features. The owner: "I think some chat features like gifs and reactions are some of the most important espects of work communication, every major chat implementation has them".
- The plan side. The owner: "but some jira like features with epics and some agile concepts would be good as well". No sprints: the owner, "not sure we really need sprints I don't really like them".
- Mockups from Koala. The owner: "I maybe some ui design features as well? kinda like what we're doing now? like enable koala to do show preview mock ups?".
- Voice. The owner: "we can table voice but I wouldn't exclude it outright".
- The menu. The owner: "yeah wipe dev and start the soak, projects above chat". Projects come above Chat.
- Approving a design. The owner: "yeah having a permission that can't approve makes sense but Collaborators should have it and be able to". It is an ability of a project role, and the standard Collaborator role has it.
- Points, direct messages, gif search. Asked about the three together, the owner: "yeah all three sound good". Points are optional per project. Direct messages are tabled. Gif search is off until the owner turns it on and connects a service; pasting or uploading a gif works from the start.
- Builds and roles. The owner: "yeah koala should follow the same permission". Koala and the notices in a room leave builds out for someone whose role cannot see builds.
- The Modules tab on an app. The owner: "me can remove the tab but we should plan to make it real at some point, that seems like a low effort big win". The tab goes now; making modules real is later.
- Tests. The owner: "I'm not sure I have a rule about refactoring tests?". A test updated to hold an agreed new behaviour needs no asking and is named in the step's change list. Deleting a test, dropping an assertion or loosening a check still needs the owner's yes.
- Old addresses. The owner, 2026-12-27: "No we don't have any live users". An address this plan moves gets no redirect.
- Light editing of a mockup with GrapesJS is in the mockup the owner chose to build. The trial notes are at the end.

## 1. The web app before the redesign

Read on `main` at `28a29f256`. Paths are under `apps/frontend/src/` unless they say otherwise.

- **The frame** (`shell/Sidebar.tsx`, `shell/RootLayout.tsx`). A fixed 240 px sidebar with no phone layout. It is titled `NO WRINKLES`, `Platform Operations`. Its entries: Koala (the chat, with recent chats listed under it), Projects (with up to six plans listed under it), Studio (six entries always open: Agents, Tools, Procedures, Tree Types, Extensions, Models), Infrastructure (with a count of what is running), My Machines, Cloud providers, Settings. At the foot: `Projects you're on` and `Log Out`. `shared/components/` has no page header, card or button.
- **Landing** (`shell/ShellRoutes.tsx`). `/` sends an owner to `/chat` and a collaborator to `/projects`. There is no Home page.
- **Chat** `/chat`, `/chat/:id` (`features/engine/components/ChatPage.tsx`, `Chat/`). Talking to Koala. A first visit is covered by a dialog, `Give Koala a model to think with` (`features/models/components/FirstModel.tsx`).
- **Projects** `/projects` (`features/projects/components/Projects.tsx`, `ProjectList.tsx`). Two buttons, New Tree and New Project, each with its own dialog. A project's page has four tabs for its owner (Board, Releases, Files, Settings) and two for a collaborator (Board, Files). The channel is a panel beside the board, opened by a `Channel` button on the strip. There are two address families, `/projects/tree/:id…` and `/projects/project/:id…`. People and roles are inside the project's Settings.
- **Studio** `/studio/…` (`features/engine/components/Studio/`, `features/projects/components/TreeTypes/`, `features/models/components/ModelsView.tsx`). Editors for agents, tools, procedures, tree types and extensions, and the Models page at `/studio/models`.
- **Infrastructure** `/infrastructure` (`features/infrastructure/components/Overview.tsx`). One long page: Needs attention, Apps, Clusters, Running, Model traffic, background work, Setting Koala up, Koala's own numbers, Alerts set, Alert history. An app has a health page at `/infrastructure/app/:id` and a separate Manage dialog (`AppDashboard/`, 1102 lines) that still has the Modules tab. Adding an app is the `Deployment Wizard` dialog (`AppDeployWizard/`, 790 lines). A cluster has a page at `/infrastructure/cluster/:id`. There is no Apps page: `/apps` only sends to this page.
- **My Machines** `/mesh` (`features/machines/components/MyMachines.tsx`). The person's computers, the command to add one, each machine's coding agents and downloaded models. A machine has no page of its own.
- **Cloud providers** `/accounts` (`features/infrastructure/components/CloudAccounts.tsx`). Keys for Hugging Face, OVHcloud, Cloudflare and Porkbun.
- **Settings** `/settings` (`shell/SettingsView.tsx`). One column, no sections: account, password, two-step sign-in, sessions, addresses, updates, people, notifications, files, Google Drive, delete account.
- **Pages with no menu entry**: `/temporal` (titled Temporal Workflows), `/host-koala`, `/vps-catalog`, and about fifteen old addresses that only redirect.
- **Root's pages** (`features/accounts/components/Login.tsx`, `ForgotPassword.tsx`, `JoinProject.tsx`, `Launcher.tsx`, `features/instances/components/NoInstance.tsx`, `RootAdmin.tsx`). Sign-in, joining, `Shared with you`, the page that names your Koala, and the operator's pages. They have their own look.

Already fixed on `main` in `d6b4f6093`, so not work here: the green `System Online` line, the notices that pointed at a Monitoring page, and where signing out lands.

## 2. The target

**The menu** (every desktop screenshot). Koala and whose Koala it is at the top. Then Home (with a count of what needs you), Projects (each project listed under it by name, with its unread count), Chat, Apps, Models, Machines; below a line, Agents and Settings. The person's email and `Sign out` at the foot.

**On a phone** (every `phone-` screenshot; `more`, `desktop-phone-switch`). Under 760 px the sidebar becomes a bar across the bottom: Home, Projects, Chat, Apps, More. More lists Models, Machines, Agents, Settings and Sign out. A slim bar at the top carries the koala and whose Koala it is. Page headers stack, two columns become one, a row's buttons drop under its text. In a project the rooms become a row that scrolls sideways.

**One look.** One page header (one link back, a title, one sentence, at most one green button). One card. Green for the main action, a quiet outline for the rest, a red outline only for removing. Pages are at most 1100 px wide, 760 px for reading and forms. State is a dot and a word: green running, amber waiting, red not answering, grey off.

| Page or state | What the person sees | Screenshots |
| --- | --- | --- |
| Home | A box to ask Koala. Needs you. Recent talk in your projects. Running now. Short lists of apps, projects and machines, and the model Koala thinks with. | `home` |
| Home, first visit | Three steps: your machine is added, give Koala a model, say hello or add an app. | `home-first-visit` |
| Everything that ran | Every job Koala started, newest first. | `activity` |
| Chat | Talk with Koala that is not about one project. History and New chat in the header. Three starters. Which model answers. | `chat` |
| Projects | Each project with its kind, how its work stands, who is on it, the last thing said and its unread count. One New project button. Deleted projects. | `projects` |
| New project | One form: name, what it is, who to invite, the first message in `# general`. | `project-new` |
| A project, Talk | Rooms on the left: `# general`, a room for each story under its epic, other chats. The talk in the middle, with reactions, a gif, cards to approve, notices, who is typing. On the right: who is here now, how far the work is, what Koala kept from the talk. | `project`, `project-top`, `project-story`, `project-review` |
| Gifs | The GIF button: upload or paste always; a search box only when gif search is turned on. | `project-gif-off`, `project-gif-on` |
| A design | Koala posts two mockups in a story's room. Open shows one in a locked frame, at desktop or phone width. Edit lets a person move a block and change text, colour and spacing, then save a new version. Approving makes it the story's design. | `project-design`, `project-design-open`, `project-design-phone`, `project-design-edit`, `project-design-approved` |
| A project, Board | Three views. Board: columns of story cards, each with its epic and points. Backlog: now and done, then what is next in the order it will be worked, with a box to add a story. Epics: each with its progress. Points can be off. | `project-board`, `project-backlog`, `project-epics`, and each with `-points-off`; `project-story-points-off` |
| A project, Releases, Files | Live now and the waiting preview. Code, files people added, mockups Koala made. | `project-releases`, `project-files` |
| A project, People | People with roles and whether they are here. Roles as cards listing what each may do, `Approve designs` among them. The agents on the project. | `project-people` |
| A project, Settings | Roles (a link to People), points on or off, models and where work runs, how it is released, gifs (a link to Settings), delete. | `project-settings`, `project-settings-points-off` |
| A collaborator | Only Projects in the menu. Tabs: Talk, Board, Files, People. Their own role as a card. They can approve a design. | `collaborator-projects`, `collaborator-project`, `collaborator-people`, `collaborator-design`, `collaborator-design-approved`, `collaborator-gif-off` |
| A role without approving or builds | The mockup's Reviewer: no Approve button, no build or release notices, no Open the app, no box to add a story. | `reviewer-projects`, `reviewer-project`, `reviewer-project-top`, `reviewer-backlog`, `reviewer-design`, `reviewer-design-approved`, `reviewer-people` |
| Apps | A tile per app with its state, where it runs and Open. | `apps` |
| Add an app | The catalogue as tiles in three groups. | `app-new` |
| An app | Tabs: Overview, People, Settings, Logs, Details. | `app`, `app-people`, `app-details` |
| Models | Koala thinks with; running on your machines; from subscriptions on your machines; providers; downloaded, not running. Run a model. | `models` |
| Machines | A card per machine with its load. Add a machine. Rent a server. | `machines`, `machine-add` |
| A machine | Tabs: Overview, Coding agents, Downloaded models, Details. | `machine`, `machine-agents`, `machine-details` |
| Agents | Tabs: Agents, Tools, Procedures, Project types, Extensions. Runs on its own. | `agents` |
| Settings | Sections: You, This Koala, People, Connections, Alerts, Files and backups. Gif search is a row under Connections. | `settings`, `settings-koala`, `settings-connections`, `settings-connections-gifs-on` |
| Someone with only a shared app | Root's Shared with you page in the same look. | `shared-app-only` |

The mockup does not show: a story's own page beyond its room, an agent's editor, the form after picking an app, Rent a server's prices, root's sign-in and operator pages. Those keep today's inside and take the shared header, card and buttons.

## 3. What exists, what is new, what goes

Backend paths are under `apps/backend/src/`. For each new thing: where it is kept, how it is asked for, what tells open pages, what the person sees, and the tests. Each is built end to end in its own step; none ships as a control the server ignores.

### The frame and the look

- **Exists:** the sidebar, the koala (`shared/components/Koala.tsx`), the bark and leaf colours, `ReadFailed` for a block that could not be read.
- **New, frontend only:** `PageHeader`, `Card`, `Button`, `Tabs`, the state dot and the row list in `shared/components/`. One list of menu entries that draws both the sidebar and the phone's bottom bar. The More page. The top bar on a phone.
- **Goes:** `NO WRINKLES` and `Platform Operations`; `Log Out` becomes `Sign out` beside the person's email; `SIDEBAR_PAGES` in `features/infrastructure/hooks/shell-context.ts` (5 references, by `npm run refs`) once the menu list replaces it.

### Home

- **Exists:** Needs attention, read from the backend by `features/infrastructure/api/infrastructure.ts#getInfrastructure`; what is running, by `features/infrastructure/api/running.ts#getRunning`; approvals waiting, `features/engine/components/PendingApprovals.tsx`; stories waiting for review (`awaitingReview` in `projects/lib/leaves.ts`); the first-model dialog; the list of every job (`TemporalPanel.tsx`).
- **New:** the Home page and `/activity`. An area `home` in both halves.
  - Kept: nothing of its own. It is a view over what other areas keep.
  - Asked: one read, `GET /api/home`, that answers Needs you as one list with a count: what Needs attention holds today, approvals waiting, stories for review, releases waiting, and later designs waiting and messages that name you. Each line says where it leads. Each source that could not be read is named as unread, never left out.
  - Told: the events that already refresh those sources, and one `home-changed` to the person when the count moves, so the menu's count is true on every page.
  - Seen: the page, the count on the menu entry, the first-visit steps in place of the dialog.
  - Tests: unit for how the lines are put together and ordered; integration for the route and for each source failing; component for the page.
- **Recent talk** is new and comes with unread marks (below).
- **Goes:** the first-visit dialog, Infrastructure's Needs attention and Running sections, `/temporal`.

### Chat

- **Exists:** all of it. **New:** History and New chat in the page header in place of the chat list in the sidebar; three starters written for a person; the line saying which model answers, with `change`. **Goes:** the chat list under the sidebar entry.

### Projects, and a project's page

- **Exists:** projects and plans (`projects/routes/projects.ts`, `trees.ts`); a plan is given its project when made (`projects/services/TreeHomeService.ts`), so a plan always has a project and a project may have no plan yet. Deleted projects kept and restored (`DeletedProjects.tsx`). Releases, files, settings, people, roles with chosen abilities (`projects/routes/people.ts`, `Settings/ProjectRoles.tsx`).
- **New:**
  - One address shape: `/projects/:id`, with `/talk/:room`, `/board`, `/releases`, `/files`, `/people`, `/settings`. The project's id is the key. The frontend stops matching a plan to its project by name (`features/projects/lib/tree-project-link.ts` does today).
  - Six tabs for the owner, four for a collaborator. People becomes a tab.
  - The New project page: one form that makes the project, makes its plan of the chosen kind, invites the people listed and posts the first message to `# general` for Koala to answer with a plan. The fourth kind, a folder or repository you already have, is today's New Project dialog. Each part that fails is named on the page; nothing is skipped silently.
  - Inviting someone with a role chosen at the invite. Today `POST /api/projects/:id/people` takes only an email and the role is given afterwards.
  - People for a collaborator. Today `GET /api/projects/:id/people` and `/roles` answer only the owner. New: a member's read of who is on the project, each one's role, and their own role's abilities.
  - On screen a feature is called an epic, and tree, branch and leaf are not shown.
- **Goes:** New Tree and New Project as two buttons and two dialogs; `/projects/tree/…` and `/projects/project/…`; the `Channel` button on the strip; People inside the project's Settings; the sidebar's list of plans (it lists projects).

### Talk: rooms

- **Exists:** one conversation of kind `channel` per project (`projects/services/ProjectChannelService.ts`, `projects/routes/project-channel.ts`, which also lists the project's other chats as threads). A chat for each story and feature (`projects/routes/item-chats.ts`, made when first opened). Posting with files (`POST /api/conversations/:id/messages` in `engine/routes/conversations.ts`), asking Koala with `@koala`, and telling open pages of a new message. Authors, notices and how Koala hears a shared talk (`engine/lib/conversations.ts`). Attachments by file id (`engine/lib/attachments.ts`). Build and release notices into the channel (`engine/services/ConversationNoticeService.ts`). Cards to approve a change to the work.
- **New, layout:** the three-column Talk tab. Rooms are today's records under new names: `# general` is the channel, a story's room is its chat, other chats are the threads. A room's header carries the story's epic, state and its buttons (Follow, Stop, See the evidence, Review), which exist on the board today.
- **New, reactions.**
  - Kept: on the message, as emoji with who added each. Every message gets an id when written; today a message's `id` is optional and messages are a list inside their conversation's record, so nothing can point at one.
  - Asked: add and take away a reaction, for anyone who may write in the room.
  - Told: a `message-changed` event to the room.
  - Seen: counts under a message, the person's own marked, a picker. Koala hears reactions as context when it next answers. A reaction is never an approval; the card's button is.
  - Tests: unit for the message change, integration for the route and who may, component for the row, and Koala's hearing of them at unit.
- **New, editing and deleting one's own message.** Kept on the message (edited at; deleted leaves a line saying so). Same event. The author alone may. Koala hears the edited words.
- **New, emoji.** A picker in the composer, frontend only.
- **New, gifs pasted or uploaded.** Uploading exists. New: an image in a message shows in place and a gif plays (today every attachment is a link, `Chat/MessageAttachments.tsx`); a pasted gif is uploaded; a pasted link to a gif is fetched by Koala's server, judged and stored, so readers' browsers never call the other site. Kept as stored files on MinIO, as attachments are. Tests: unit for judging the type and size, integration for the fetch refusing what is not an image, component for the row.
- **New, gif search.**
  - Kept: one setting for the Koala (on or off, which service) and the service's key as a secret.
  - Asked: turning it on and giving the key, by the permission that changes the Koala's settings; a search goes through Koala's server, for anyone who may write in a room; the gif picked is stored like a pasted one.
  - Told: a settings event, so composers show or hide the search box without a reload.
  - Seen: the row under Settings › Connections, the search box in the GIF panel with the line saying where what is typed goes, the row in a project's Settings.
  - Tests: unit, integration with the service faked and held to a contract, and the service itself as a dependency Koala lists and checks. A missing or refused key is a state the person sees.
- **New, unread marks.**
  - Kept: for each person and room, how far they have read. A record of its own.
  - Asked: mark a room read; counts per room and per project. A notice the reader's role may not see is not counted.
  - Told: the message event that exists, plus a `read-changed` event to the person's other pages.
  - Seen: counts beside rooms, beside each project in the menu and on the phone bar, on Projects' rows with the last thing said, Home's Recent talk, the line `Since you were last here` with `Ask Koala to catch me up` (which asks Koala in that room), and a collaborator landing in the room they were last in.
  - Tests: unit for counting, integration for the routes and the permission on notices, component for each place a count shows.
- **New, a message that names you.** `@name` for a person on the project, as `@koala` exists. A message that names you and that you have not read is a line in Home's Needs you.
- **New, who is here now and who is typing.**
  - Kept: who is here is which signed-in pages have the project open, held by the server while they are connected; it is not history. When each person was last in the project is kept.
  - Asked: with the project's people. Told: `here-changed` and `typing` events to the room.
  - Seen: the Here now and Not here lists, the faces in the project's header, the typing line. Koala's line (`working …, task 3 of 5`) comes from the run state that exists.
  - Tests: component tests with real sockets for joining, leaving and a dropped connection; unit for the lists.
- **New, kept from the talk.** Koala's project memory exists (`memory/`, kept to the project by `engine/lib/acting-for.ts`). New: a read of a project's memories for anyone on it; and each memory recording which room and whose words it came from, which it does not today (`memory/lib/memory-store.ts` records runs only). Seen in the right-hand panel.
- **New, searching a project's talk.** A search over the rooms the reader may see, answering messages with their room. Nothing like it exists.
- **Decided, not done:** build notices follow the reader's role. Today a room's messages are sent whole to anyone who may see the room. Koala's tools that read builds already check `see-builds` (`engine/lib/tool-access.ts`); what Koala is told of builds when it answers was not checked.

### The plan: board, backlog, epics, points

- **Exists:** features, stories and tasks (`projects/lib/leaves.ts`); a kept order for stories and features, set by `PUT /api/trees/:id/order` and `/api/branches/:id/order` (`projects/services/GroveOrderService.ts`, `projects/lib/work-order.ts`); Koala taking work in that order; the board (`Board/`), a story's run, tasks and evidence, the review.
- **New:**
  - The Backlog and Epics views beside the Board, and the summary line over all three.
  - Points. Kept: a number on a story, and one switch on the project. Asked: set a story's points and turn the switch, by whoever works the board; `Ask Koala to estimate` is a request to Koala whose answer is a card to approve, as every change Koala makes to the work is. Told: the `grove-changed` event that exists. Seen: on cards, rows, epics and totals, and nowhere when the switch is off. Koala leaves points out of what it says when they are off.
  - Adding a story and making an epic by hand. Today no route makes a story or a feature; only Koala's approved cards do. New routes for whoever works the board.
  - Tests: unit for totals and for points on or off, integration for each route and who may, component for the three views.
- **Goes:** nothing. There are no sprints and no dates.

### Designs: mockups Koala shows

Nothing of this exists. Run artifacts are stored and served by id (`files/services/ArtifactService.ts`, `files/routes/artifacts.ts`), but only to the person who owns them, and a stored HTML file is served as a download, never shown (`files/lib/file-serving.ts`).

- **Kept:** a design record on the project: its story, its options, and for each option its versions. A version is its pages as HTML files on MinIO, who made it and when. The approval: which version, by whom, when. The story records its approved design.
- **Asked:** Koala posts a design with a tool; the message carries it as a card. Reading a design and its pages, for anyone on the project. Approving, for a role with the new `approve-designs` ability. Asking for a change is a message to Koala.
- **The ability.** `approve-designs` joins `PROJECT_ACTIONS` in `platform/lib/permissions.ts`, can be granted to a role, and is in `COLLABORATOR_ROLE` (107 references, nearly all tests that build a project with it). The frontend keeps a knowing copy of the list, held equal by `features/projects/api/people.integration.test.ts`.
- **Told:** the message events for the card; `grove-changed` for the story; the room is told who approved.
- **Seen:** the card with its options; Open, in a frame that runs no script and holds no address on Koala, at desktop or phone width, page by page; the approval card and the pill after it; the role card's line for someone who cannot approve; Files' list of mockups; Home's line that a design waits.
- **Used:** the approved design is given to Koala when it works the story and to the judge when it reads the evidence. Without that, `Koala builds to it` would be a sentence only.
- **Tests:** unit for versions and approval; integration for each route and the permission; component for the card and the viewer; a browser check that the frame cannot reach the session.

### Editing a design

- **New:** the Edit view, with GrapesJS cut down to moving a block, text, colour and spacing. Saving makes a new version by that person, keeps Koala's, and tells the room what changed. Kept, asked and told as a version above. A new package for the frontend, pinned.
- **Tests:** component for the save; the round trip (load, change, save, load) on a page Koala wrote.

### Apps

- **Exists:** everything an app can do: deploy, settings, address, access for scripts, sharing with people (`features/projects/components/AppPeople.tsx`, `AppShare.tsx`), health and the last day (`features/monitoring/components/AppHealth.tsx`), logs, the Helm view, remove; the catalogue (`useAppCatalogue`).
- **New, frontend only:** the Apps page, `/apps/:id` with five tabs, `/apps/new` with the catalogue as tiles and then the chosen app's form as a page. A new area `apps` in the frontend, taken out of `features/infrastructure`.
- **Goes:** the Manage dialog, the Deployment Wizard dialog, Infrastructure's Apps section, `/infrastructure/app/:id`, and the Modules tab with its sample lists and the code behind them, in both halves.

### Models

- **Exists:** the default (`DefaultModelPicker.tsx`), running a model (`RunModel.tsx`), downloaded models (`LocalModels.tsx`), providers, coding agents' models, traffic (`ModelTrafficSection.tsx`).
- **New, frontend only:** `/models` with its five sections; each running model's requests and queue on its row.
- **Goes:** `/studio/models`, Infrastructure's Model traffic section, provider keys on this page (they are kept under Settings › Connections and opened from each row).

### Machines

- **Exists:** the list, adding one, joins that failed, coding agents and how each signs in, downloaded models, the cluster page with its workloads, services, nodes and GPUs (`ClusterPage.tsx`, `features/monitoring/components/ClusterHealth.tsx`), renting a server (`HostKoala.tsx`, `VpsCatalog.tsx`).
- **New, frontend only:** `/machines`, `/machines/add`, `/machines/:id` with four tabs (Details is today's cluster page), `/machines/rent`.
- **Goes:** `/mesh`, Infrastructure's Clusters section and its explaining paragraph, `/infrastructure/cluster/:id`, `/host-koala` and `/vps-catalog` as loose pages, and the name My Machines if question 7 is answered yes.

### Agents

- **Exists:** every editor. **New, frontend only:** one entry with five tabs at `/agents/…`; Runs on its own (the checks' schedule and memory keeping, with Pause), moved from Infrastructure; Tree Types reads Project types. **Goes:** Studio and its six entries, `/studio/…`, Infrastructure's background work section.

### Settings

- **Exists:** every control. **New, frontend only:** six sections at `/settings/:section`; Connections holding every key (model providers, Hugging Face, OVHcloud, Cloudflare, Porkbun, Google Drive); This Koala holding addresses, updates, its own numbers and Set up again; Alerts holding how to be told, the rules and the history. **Goes:** `/accounts` and the Cloud providers entry; Infrastructure's Setting Koala up, Koala and both Alerts sections.

When the last of its sections has moved, the Infrastructure page, its entry and `/infrastructure…` go.

### Root's pages

- **Exists:** all of them. **New, frontend only:** the shared look and Koala's words on sign-in, register, forgot password, join, Shared with you, the page that names your Koala, and one frame for the operator's pages. The sidebar foot's `Projects you're on` reads `Everything shared with you`.

## 4. The build steps

Each step ships whole and true on its own. A menu entry appears in the step that builds its page, never before. Between steps the menu is a mix of new places and today's; that is honest, since every entry opens a real page.

The frame can come first because it is whole without the new pages: the name, the look, and a phone layout that works with today's entries.

| # | Step | Depends on |
| --- | --- | --- |
| 1 | **The frame.** Koala's name, the shared header, card, buttons and tabs, one menu list, the phone bar and More, Sign out. The menu still names today's pages. | nothing |
| 2 | **Apps.** The three pages; the two dialogs and the Modules tab go. | 1 |
| 3 | **Machines.** The four pages; the cluster page becomes Details. | 1, 2 |
| 4 | **Settings in sections**, with Connections, This Koala and Alerts. | 1 |
| 5 | **Models.** | 1, 2, 3, 4 |
| 6 | **Agents.** | 1 |
| 7 | **Chat's page.** | 1 |
| 8 | **Home**, Everything that ran, and landing on Home. Infrastructure is empty and goes. | 2, 3, 4, 5, 6, 7 |
| 9 | **Root's pages.** | 1 |
| 10 | **A project's page.** One address, the tabs, Talk with rooms, People, New project. | 1 |
| 11 | **Builds follow the role**, in rooms and in what Koala says. | nothing (10 to show it on the role card) |
| 12 | **Reactions, editing, deleting, emoji.** Every message gets an id. | 10 |
| 13 | **Gifs pasted or uploaded.** | 10 |
| 14 | **Unread marks**, Recent talk, messages that name you, the last room. | 10, 12; Home's lines need 8 |
| 15 | **Who is here and who is typing.** | 10 |
| 16 | **Kept from the talk, and search.** | 10 |
| 17 | **Board, Backlog, Epics and points.** | 10 |
| 18 | **Designs.** Koala shows, people open and approve. | 10, 12 |
| 19 | **Editing a design.** | 18 |
| 20 | **Gif search.** | 4, 13 |

**What can be built side by side.** After step 1 there are three lines of work that meet in few files:

- **Places:** 2 → 3 → 5 → 8, with 4, 6 and 7 beside them. Each lives in its own feature folder. They all touch three shared files by a few lines each: `shell/router.tsx`, the menu list, and `features/infrastructure/components/Overview.tsx` (each removes its section). Separate workers can build them in worktrees if they are merged one at a time.
- **Root's pages:** 9, beside everything; it touches `features/accounts` and `features/instances` only.
- **A project as a place:** 10 first, alone, since it reshapes `features/projects`. Then 11 (backend), 13, 15, 16 and 17 can go side by side; they share the room's layout by a slot each. 12 → 14 and 12 → 18 → 19 are chains, because they share the message's shape (`engine/lib/conversations.ts`, 36 references to `ConversationMessage`) and the message row.

Steps 8 and 14 meet at Home: whichever lands second adds Recent talk and the line for a message that names you. Step 18 adds its own line to Needs you.

## 5. Each step: flows, tests, live suites, proof

Flow names are from `npm run flows` on `main` (36 flows; the maps are in the scratch folder named at the end). Before each step is built its change list is made with the change-list skill: every flow below end to end, and `npm run refs` on every symbol moved. A flow that does not exist yet gets its spec in `tests/coupling/flows.json` in that step. Tests named here change what they expect; none is deleted unless a step says so.

**1. The frame.**
- Flows: none changes how it ends.
- Tests: `shell/Sidebar.test.tsx`, `RootLayout.test.tsx`, `App.test.tsx`, `tests/lib/watched-page.component.test.ts` (they read the old title or `Log Out`); new component tests for each shared part and for the bar at phone width.
- Live suites: `tests/browser-live.ts` and `tests/v1-live.ts` read `Log Out`.
- Proof: the dev app at desktop and at 390 px, every entry opened, signing out.

**2. Apps.**
- Flows: Deploy TabbyAPI or vLLM; Change a deployed app's settings; Remove a deployed app; Expose an app; Deploy an app that signs its person in through root; Withdraw a job asked of an app; Ask again for a job Temporal refused; The owner shares an app. Their ends say Apps shows it, and stay true; every step from the button changes.
- Tests: `AppDashboard/index.test.tsx`, `AppAccessPanel.test.tsx`, `AppDeployWizard/index.test.tsx`, `steps.test.ts`, `TagPicker.test.tsx`, `InfrastructureView.test.tsx`, `RootLayout.integration.test.tsx` and `App.test.tsx` (the wizard's title). The tests of the Modules tab are removed with it, in both halves; the yes for that is the Modules decision above.
- Live suites: `v1-live` (it presses Manage), `browser-live`, `routing-live`, `sharing-live`, `collaborators-live`, `model-live`, `odoo-release-live`, `hardening-live`, `radiance-agy-live` open `/infrastructure`.
- Proof: deploy an app from a tile, follow it on its page, open it, share it, change a setting, read its logs, remove it.

**3. Machines.**
- Flows: Add a machine at root; Dismiss a join; Choose how a coding agent signs in; Put Koala on a machine; Buy a server; Take over a server. Six ends say `My Machines …` and are reworded in `flows.json`.
- Tests: the tests under `features/machines/` and `features/monitoring/`, `ClusterPage` tests, and every test that says the old name: 13 frontend test files, and backend, package and machine-agent sentences in 33 files with their tests (plain-text counts).
- Live suites: `mesh-live`, `instance-live`, `release-live`, `restore-live`, `radiance-agy-live`, `v1-live`; `ovh-live` by hand.
- Proof: add this computer, watch the join, open the machine's four tabs, choose an agent's sign-in, remove a downloaded model.

**4. Settings.**
- Flows: Share a file by link (its end says Settings lists the share links); A Koala upgrades itself; The owner removes someone from everything; Sign out everywhere; An account is removed.
- Tests: `SettingsView.test.tsx`, `Sidebar.test.tsx`, the credentials and server-order tests that say `Cloud providers` (4 frontend, 6 backend files).
- Live suites: `hardening-live` (reads `Cloud providers`), `collaborators-live`, `sharing-live`, `release-live`, `restore-live` open `/settings` or `/accounts`.
- Proof: each section opened; a key saved and used; an alert rule read; a backup run.

**5. Models.**
- Flows: Make a model the default (its end, `Studio → Models shows the default`, is reworded); Deploy TabbyAPI or vLLM (Run a model).
- Tests: `ModelsView`, `ModelPicker.test.tsx`, `ModelConfigDrawer.test.tsx`, `ModelSelector.test.tsx`, `credentials.integration.test.ts`, `Router.test.tsx`.
- Live suites: `browser-live` and `v1-live` read `Studio → Models`; `model-live`.
- Proof: run a model, make it the default, chat on it, see its traffic on its row.

**6. Agents.**
- Flows: none ends at Studio.
- Tests: `Router.test.tsx`, `Sidebar.test.tsx`, the Studio component tests (28 frontend test files say Studio), `TreeTypes/index.test.tsx`.
- Live suites: `v1-live`, `browser-live`, `collaborators-live` (they read Studio), `checks-live`.
- Proof: each tab, one editor opened and saved, the checks paused and resumed.

**7. Chat's page.**
- Flows: Chat on a model.
- Tests: `Sidebar.test.tsx` (the chat list), `CollapsibleHistoryList.test.tsx`, `ChatSurface.test.tsx`, the hero's tests.
- Live suites: `browser-live`, `v1-live`.
- Proof: a new chat, an old one from History, a starter pressed.

**8. Home.**
- Flows: Chat on a model (two ends: Running lists the run, Needs attention shows a failed run); Deploy TabbyAPI or vLLM (Needs attention shows failed work); The owner shares an app (an app that has not logged someone out shows under Needs attention); Sign in through root (where a person lands). The ends are reworded to Home.
- Tests: `RootLayout.test.tsx` (landing and Needs attention), `InfrastructureView.test.tsx`, `dependency-lines.test.ts`, the first-model tests, `Router.test.tsx`; four backend tests name Needs attention in a sentence.
- Live suites: every suite that starts by landing on chat; `browser-live`, `v1-live`, `mesh-live`, `routing-live`, `sharing-live` read `Needs attention`; `browser-live` and `v1-live` read the first-model dialog's title.
- Proof: a first visit through its three steps; then break an app and see the count and the line, allow a command from Home, stop a run from Home.

**9. Root's pages.**
- Flows: Sign in through root; Someone joins a project; Someone leaves a project or an app; The owner invites someone (the emailed link's page).
- Tests: `Login`, `ForgotPassword`, `JoinProject`, `Launcher`, `NoInstance`, `RootAdmin` tests.
- Live suites: `root-smoke`, `sharing-live`, `collaborators-live`.
- Proof: register, sign in with two steps, join from an invite, open Shared with you with two things shared.

**10. A project's page.**
- Flows: Someone on a project writes in its channel; A chat becomes a project; A project is deleted; Someone whose role holds work works a project's board (an end says the strip says whether the tree is worked); The owner invites someone; gives a role; changes what roles may do; removes someone; Someone joins a project; A push to an Odoo project (Releases shows the preview); Ask again for a build. New flows: make a project from the form; a member reads who is on the project.
- Tests: `Projects.test.tsx`, `ProjectList.test.tsx`, `ProjectStrip.test.tsx`, `NewTreeDialog.test.tsx`, `NewProjectDialog.test.tsx`, `item-chat-address.test.ts`, `tree-project-link.test.ts`, `shell/collaborator.integration.test.tsx`, `Router.test.tsx`, `Sidebar.test.tsx`; backend `projects/routes/people.test.ts` and `project-channel.test.ts` gain cases.
- Live suites: `collaborators-live` (project addresses, Board, the channel, People), `sharing-live`, `release-live`, `odoo-release-live`.
- Proof: make a project from the form with one person invited; both write in `# general`; Koala answers with a plan; approving it gives each story a room; the collaborator sees four tabs and their role.

**11. Builds follow the role.**
- Flows: Someone on a project writes in its channel (who sees what); A push to an Odoo project (its notices).
- Tests: `engine/routes/conversations.test.ts`, `ConversationNoticeService.test.ts`, `acting-for.test.ts`, `tool-access.test.ts` gain cases.
- Live suites: `collaborators-live` gains a role without builds.
- Proof: a person with such a role reads a room after a build and asks Koala how the build went.

**12 to 16. Reactions and edits; gifs; unread; here and typing; kept and search.**
- Flows: Someone on a project writes in its channel, in each. New flows: react to a message; change or delete one's message; read a room; search a project's talk.
- Tests: `engine/lib/conversations.test.ts`, `engine/routes/conversations.test.ts` and `.integration.test.ts`, `attachments.test.ts`, `ChatSurface.test.tsx`, the message row's tests, `useChatAttachments.test.ts`, `Sidebar.test.tsx` and `ProjectList.test.tsx` (unread), `memory/` route tests (the project read); new tests at each layer as section 3 lists.
- Live suites: `collaborators-live` gains two people in one room: a reaction seen by the other, an unread count that clears, a gif that plays, here now.
- Proof: two browsers signed in as two people on one project.

**17. Board, Backlog, Epics, points.**
- Flows: Someone whose role holds work works a project's board; A chat becomes a project. New flows: add a story; set points.
- Tests: `Board/` tests, `Swimlanes`, `leaves.test.ts`, `GroveOrderService.test.ts`, `work-order.test.ts`, `projects/routes/leaves.test.ts` and `branches.test.ts`, the plan tools' tests in `extensions/grove/`.
- Live suites: `collaborators-live` (it reads Board), `v1-live` where it follows a plan.
- Proof: reorder the backlog and watch Koala take the top story; turn points off and see none anywhere, Koala's words included.

**18 and 19. Designs, and editing one.**
- Flows: A project's owner changes what its roles may do; gives someone a role (a new ability). New flows: Koala shows a design; someone approves it; someone saves a new version.
- Tests: `platform/lib/permissions.test.ts` (it lists the abilities and the Collaborator role exactly), `project-roles.test.ts`, `features/projects/api/people.integration.test.ts`, `ProjectRoles` tests, `file-serving.test.ts`; new tests as section 3 lists.
- Live suites: `collaborators-live` gains a design approved by a collaborator and refused to a role without the ability. Koala's part is played by a scripted model, as the tests' rule says.
- Proof: ask Koala for a mockup in a story's room, open it at both widths, edit and save a version, approve it as the collaborator, see the story built with it in hand.

**20. Gif search.**
- Flows: new: turn gif search on; search and send a gif. It is a call out of Koala, so it joins the `calls-out` and `config` concepts.
- Tests: new, as section 3 lists.
- Live suites: none can run it without a real key; `hardening-live` checks the switch is off on a fresh Koala.
- Proof: by hand with a real key, and with it off.

## 6. Open questions

Searched first with `npm run said`; where it found nothing, the question says so.

1. **Where do Agents sit?** Nothing said. *Recommended: as the mockup.* One entry, Agents, below a line with Settings; on a phone under More. Most days nobody goes there.
2. **Does editing a design need its own permission?** Nothing said beyond approving. *Recommended: no.* Whoever may write in the project's rooms may save a new version. Saving changes nothing that is built; approving does, and has its permission.
3. **Can an approval of a design be undone?** Nothing said. *Recommended: yes, until Koala starts the story.* Whoever approved it, or the project's owner, can withdraw it, and the room is told. Once the story is being worked, a change is asked for in the room and needs a new approval.
4. **Is gif search one switch for the whole Koala?** The decision is that it is off until switched on and a service is connected. *Recommended: one switch, under Settings › Connections, as the mockup.* The key and the outside service belong to the Koala. A project's Settings shows the state and links there.
5. **What does the Reviewer role in the mockup mean?** It is only an example of a role someone makes for their project. *Recommended: nothing new is built in.* Collaborator stays the one standard role; others are made by hand, as they can be today.
6. **Where do Infrastructure's remaining sections go?** Nothing said. *Recommended: as the mockup.* Needs attention to Home. Clusters to each machine's Details tab. Running work to Home and Everything that ran. Alerts set and Alert history to Settings › Alerts. Cloud providers to Settings › Connections. Koala's own numbers and Set up again to Settings › This Koala. Background work to Agents.
7. **Does My Machines become Machines?** Nothing said; the mockup says Machines. *Recommended: yes, in step 3, everywhere at once.* The old name is written in 12 frontend files, 33 backend, package and machine-agent files, their tests, five live suites and six flow ends. It is never a frontend-only change.
8. **What does a collaborator see under People?** The mockup shows them everyone, including an invite that has not been taken up, with its email. *Recommended: the people who joined, with their roles; invites waiting are shown only to whoever invites.* It shows less of a third person.

**Small choices this plan makes**, said here so they can be overruled:

- A person lands on Home, and the word is Machines, as the mockup has them.
- On screen a feature is an epic. The records keep their names.
- A message that names you is `@name`, and it needs you until you have read it.
- A pasted link to a gif is fetched and stored by Koala's server.
- A mockup's pages run no script; the viewer moves between pages.
- Koala's estimate of points is a card to approve.
- Old addresses are dropped, not redirected.

## 7. Not in this redesign

- Voice. Tabled; the people list is where a voice room would go.
- Direct messages between people. Tabled.
- Sprints and dates.
- Hardening the containers.
- Making an app's modules real. The tab goes in step 2; real modules are planned for after the release.
- Making a project and its plan one record. This plan joins them by id on screen and leaves the two records.
- The `Koala Home` button inside each app. It stays pinned.
- The landing page for signed-out people: its own plan.

## 8. Sizing

There are no dates. Size says how much there is and where the risk is.

- **Large: 2, Apps.** The two biggest files in the frontend become pages, and they are the screens most live suites walk.
- **Large: 10, a project's page.** It reshapes the whole of `features/projects`: addresses, tabs, the form, People for a collaborator. Everything in the second line of work waits on it.
- **Large: 18, designs.** New from the record to the viewer: a tool for Koala, storage with versions, a permission, a frame that must not reach the session, and the design reaching the worker and the judge.
- **Large: 8, Home.** Many sources, and none may be shown as a guess: each needs its could-not-be-read state, and the count must be true on every page.
- **Medium to large: 14, unread.** A new record and counts in six places, with roles deciding what counts.
- **Medium: 3, Machines** (the rename's reach into backend sentences); **4, Settings**; **5, Models**; **12, reactions and edits** (every message gets an id, which touches how conversations are written); **15, here and typing** (connections that drop); **17, the plan** (three views, new routes, points in Koala's words); **19, editing a design** (a new package, not yet tried inside Koala's frontend, at phone width, or on a page Koala wrote); **20, gif search** (an outside service with a key, and which service takes new apps is not known).
- **Small to medium: 1, the frame** (small in code, but every page is checked at phone width); **6, Agents**; **9, root's pages**; **16, kept and search**.
- **Small: 7, Chat's page; 11, builds follow the role; 13, gifs pasted or uploaded.**

## Sources read for the revision

Slack began as the chat a game team built for itself, adding archive search when they needed to find old messages (sitepoint.com/slack-story-son-glitch). Discord was "built to solve one problem: how to talk with friends while gaming together" (discord.com/company), joined from a link with "no download required" (readlaunched.substack.com/p/-how-discord-dominated-gaming), with "persistent chat rooms" (en.wikipedia.org/wiki/Discord). Where chat as the only record fails: "44%–74% of questions in active Discord communities are repeats of earlier questions" (blog.discourse.org/2025/10/the-cost-of-ephemeral-communication; Discourse sells forum software). Slack's founder's own essay could not be opened.

For the menu: GitLab tested a sidebar laid out by its own nine internal stages and dropped it (gitlab.com/groups/gitlab-org/-/epics/1555). Home Assistant 2026.2 made a summary page the default and renamed add-ons to apps (home-assistant.io/blog/2026/02/04/release-20262). Vercel moved its tabs into one sidebar and, on a phone, a bottom bar (vercel.com/changelog/dashboard-navigation-redesign-rollout). Linear changed its look and its navigation as separate jobs (linear.app/now/how-we-redesigned-the-linear-ui).

## The GrapesJS trial

GrapesJS is BSD 3-clause; version 0.23.9 was read from its npm package on 2026-12-28. Tried outside the repository on a block-style page, cut down to moving, text, colour and spacing: a block dragged with the mouse to a new place, a heading retyped and a colour changed, and the page came back as clean HTML with its ids and its phone rule kept. What the trial also showed: its CSS comes back much longer than it went in, and a colour change applies to every element of that class. Not tried: inside Koala's frontend, at phone width, or on a page Koala itself wrote.

## How this plan was made, and what was not checked

- Read on `main`: the shell (router, Sidebar, ShellRoutes, SettingsView), the Infrastructure page, the project page, and the backend files named in section 3.
- Tools: `npm run flows` (36 flows; maps in `/tmp/claude-1000/s/492818675762/scratchpad/plan-flows`); `npm run refs` for `GRANTABLE_PROJECT_ACTIONS` (11), `COLLABORATOR_ROLE` (107), `ConversationMessage` (36), `noticeMessage` (4), `Leaf` (201), `Branch` (79), `useShellContext` (12), `MyMachines` (12), `ModelsView` (10), `Overview` (4), `LandingRoute` (4), `FirstModel` (8); the frame's change list made earlier (`/tmp/claude-1000/s/492818675762/scratchpad/slice1`); `npm run said` for the open questions. Counts of a name in files are plain-text counts.
- Not checked: the dev app was not opened, and no test was run. No step has its full change list yet; the test lists in section 5 are by reading and by plain text, and are replaced by the change list before each step. What Koala is told of builds when it answers was not read. The frontend's knowing copies of backend types were not listed. Which gif services take new apps was not looked up. GrapesJS was not tried inside the frontend. Whether a design's frame is best given its page as text or by address is left to step 18's change list, with the security rules read first.
