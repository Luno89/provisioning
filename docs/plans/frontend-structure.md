# The web app's structure

A design for the owner's yes. Nothing here is built. The owner, 2026-12-28: "I think you should do an audit of the front end as well, Its kinda weird the way its all divided up right now. I'm going to bed but if you can do some real deep research and then sub agent out to fable for a redesign of the how everything works now that would be great."

Click through it: `docs/plans/frontend-structure/mockup.html` (open the file in a browser; sample content, switches for who is looking and for phone width). Screenshots of it are in `docs/plans/frontend-structure/shots/`.

## Revision, 2026-12-28: a project is a place

Not yet agreed; the mockup's project pages show it. The owner, reviewing the first version: "Hummm I think the colaboration aspect should be more prominent as part of the redesign", then "I think your missing some of the point with having the project have chat context with it" and "looking at the origins of slack and the reasons discord is so previlant would be good".

**What changed in the proposal.** The first version kept a project as a board with a channel beside it. This one makes a project the place where its people, Koala and its work are together, as a Slack workspace or a Discord server is: the talk and the work are one record, the place is always there, and an agent is a member like anyone else. What Koala adds is a member who has read all of it and does the work, so whoever is invited gets a Koala that already knows the project.

- **Talk is a project's first tab.** Rooms on the left: `# general` for everyone, then one room for each story, grouped under its epic, and the other chats about the project. The talk is in the middle. On the right: who is here now (people and agents, with what each agent is working on), how far the work is, and what Koala has kept from the talk.
- **Chat features.** The owner: "I think some chat features like gifs and reactions are some of the most important espects of work communication, every major chat implementation has them". Reactions go on any message, Koala's and build notices included; Koala reads them as context; a reaction is never an approval, which stays the card's button. A pasted or uploaded gif plays in place. Searching for a gif sends what is typed to an outside service, so it is off until the owner connects one. Also: emoji, editing and deleting one's own message, unread marks, who is typing.
- **Voice** is not in this design and not ruled out. The owner: "we can table voice but I wouldn't exclude it outright". The people list is where a voice room would go.
- **The plan.** The owner: "but some jira like features with epics and some agile concepts would be good as well". The Board tab has three views: Board (columns, each card with its epic and points), Backlog (what is being worked and done, then what is next in the order it will be worked) and Epics (each with its progress). An epic is today's feature. There are no sprints and no dates: the owner, "not sure we really need sprints I don't really like them". Koala takes the next story from the top of the backlog when it finishes one.
- **Mockups from Koala.** The owner: "I maybe some ui design features as well? kinda like what we're doing now? like enable koala to do show preview mock ups?". Asked in a story's room, Koala posts click-through mockups there; people react and ask for changes; approving one makes it the story's design, kept with the story and under Files.
- **Light editing of a mockup.** Open shows the mockup in a locked frame that cannot reach the person's session; Edit lets a person move a block, change text, colour and spacing, and save a new version, which the room is told of. The editor proposed is GrapesJS (BSD 3-clause, version 0.23.9 read from its npm package on 2026-12-28), cut down to those four things. Tried outside the repository on a block-style page: a block dragged with the mouse to a new place, a heading retyped and a colour changed, and the page came back as clean HTML with its ids and its phone rule kept. What the trial also showed: its CSS comes back much longer than it went in, and a colour change applies to every element of that class. Not tried: inside Koala's frontend, at phone width, or on a page Koala itself wrote.
- **Around it.** The sidebar lists projects by name with unread marks. Projects' list shows who is on each and the last thing said. Home's "Needs you" includes a question someone asked you. Chat stays for talk that is not about one project. People is a project tab of its own (it was a line in the project's Settings).

**Built today, by reading the code:** one channel per project that people and Koala share (`projects/services/ProjectChannelService.ts`), a chat per story and feature (`projects/routes/item-chats.ts`), other project chats listed as threads, build and release notices into the channel, author names, attachments, people and roles, and memory from shared talk kept to the project (`engine/lib/acting-for.ts`). **New:** the layout, reactions, gifs, edit and delete, unread marks, who is here now, points, an ordered backlog, mockups. None of the new parts has been traced with the change-list tools, and which gif services take new apps has not been checked.

**Sources read:** Slack began as the chat a game team built for itself, adding archive search when they needed to find old messages (sitepoint.com/slack-story-son-glitch). Discord was "built to solve one problem: how to talk with friends while gaming together" (discord.com/company), joined from a link with "no download required" (readlaunched.substack.com/p/-how-discord-dominated-gaming), with "persistent chat rooms" (en.wikipedia.org/wiki/Discord). Where chat as the only record fails: "44%–74% of questions in active Discord communities are repeats of earlier questions" (blog.discourse.org/2025/10/the-cost-of-ephemeral-communication; Discourse sells forum software). Slack's founder's own essay could not be opened.

**Open:** whether Projects now come before Chat in the menu; whether a collaborator may approve a design or only the owner; whether stories keep points now that there are no sprints; direct messages (suggested: tabled like voice). The sections below are the first version and still say "Board, Releases, Files, Settings" for a project; they are rewritten once this revision has a yes.

## To decide from

**What is wrong today.** The sidebar is laid out by how Koala is built (Studio, Infrastructure, My Machines, Cloud providers), so one thing is spread over several places: a computer is a machine on one page, a cluster on another and a place models run on a third; models are in five places; keys for outside services are in four. Apps, and the list of what needs you, have no place of their own: both are sections of one long Infrastructure page, and the first page a person sees is an empty chat. The owner said the same of the catalogue on 2026-11-06: "it existed it just wasn't obvious on the infrastructure page the sections aren't well divided and when there wasn't a app deployed already the whole button wasn't abvoius".

**The recommendation: one place for each thing a person has.** Eight entries, in this order:

| Place | What it is |
| --- | --- |
| **Home** | What needs you, what is running, and a short view of everything you have. A box to ask Koala. On a first visit, the three steps to a working chat. |
| **Chat** | Talking to Koala. |
| **Projects** | What Koala builds with you: plan, board, files, releases, people. |
| **Apps** | Everything running for you, each with one page and an Open button; the catalogue to add another. |
| **Models** | What Koala thinks with: running on your machines, from a subscription on a machine, or from a provider. |
| **Machines** | Your computers, and everything on each one. |
| **Agents** | For changing how Koala works: agents, tools, procedures, project types, extensions. Below a line, because most days nobody goes there. |
| **Settings** | You, this Koala, people, connections (every key in one place), alerts, files and backups. |

Infrastructure, Studio, Cloud providers and the words cluster, instance, mesh, tree, branch, leaf and grove leave the screen. Nothing a person can do today is lost; the table under "Every page's new home" places each one.

**Why not the others.** A chat-first Koala (the conversation is the whole app, pages open beside it) fails the person who has no model yet, hides what is broken, and is a rebuild. Two doors (an everyday side and an admin side) puts machines and models behind the second door, and those are the first two things a new person needs.

**What it costs.** Nine slices, each shipping alone. The first is small and fixes things that are simply wrong today (a green "System Online" that checks nothing, notices pointing at pages that are gone, a phone layout nobody can use). The rest move one place at a time; each also rewrites the tests and the sentences elsewhere in Koala that name the old place.

**Five questions**, each with my answer (details under "Open questions"):

1. Who is Koala mainly for? It decides only whether Projects or Apps comes first. *Suggested: Projects first.*
2. Does a person land on Home or on Chat? *Suggested: Home, with the box to ask Koala at its top.*
3. "Machines" or "Computers"? *Suggested: Machines (your word everywhere already), without "My".*
4. Studio becomes "Agents"? *Suggested: yes.*
5. What goes in before the release? *Suggested: slice 1 only; the rest after.*

---

## 1. The person's model

A person thinks in six things. Each gets one word, used the same way on every page, in every message and in every email.

| The thing | Its word | What it covers |
| --- | --- | --- |
| The assistant they talk to | **Koala**, in a **chat** | Today's "Koala" sidebar entry. |
| Something being built | **Project** | A project with a plan and a project that is a repository are both a project. Inside one: **feature**, **story**, **task** (the board says these already). |
| Something running for them | **App** | What came from the catalogue and what a project released. |
| What Koala thinks with | **Model** | A model running on a machine, a coding agent's subscription, a provider. |
| One of their computers | **Machine** | The machine, what runs on it, its coding agents, its downloaded models. |
| Someone they let in | **Person**, as a **collaborator** on a project or with an app **shared** with them | |

And one name for the whole: **your Koala** ("Dana's Koala").

### Words: what goes, stays, moves out of sight

| Word today | What happens | Why |
| --- | --- | --- |
| NO WRINKLES, Platform Operations, "Infrastructure Aggregator and Node Tool for Homelab Environments" | Goes. The product is Koala. | Every rule, plan and email says Koala; only the sidebar and the sign-in page say otherwise. |
| Infrastructure | Goes. | It names how Koala is built. Its ten sections each get a home below. |
| Studio | Goes; the place is called Agents. | It says nothing about what is inside. |
| Cloud providers | Goes; Settings › Connections. | One of four places keys live today. |
| My Machines | Becomes Machines. | Everything in the app is the person's; "My" on one entry only. |
| Cluster | Out of sight. A machine's page has a Details tab that shows it. | "A machine is exactly one cluster" (CLAUDE.md): one thing needs one word. The page that explains the difference goes with the difference. |
| Instance | Out of sight; "your Koala". | CLAUDE.md already defines an instance as "a person's Koala". |
| Mesh, the `/mesh` address | Out of sight; "your private network" where it must be said. | |
| Tree, branch, leaf, grove | Out of sight; project, feature, story. | The board already says feature and story; the dialogs and addresses say tree. |
| Tree type | Becomes project type. | Follows from the line above. |
| New Tree / New Project | One button, New project, with two ways to start. | Two buttons side by side with nothing saying how they differ. |
| Bench | Becomes "checks", with when they run. | The page already calls what it runs "checks". |
| Memory keeper | Stays as an agent's name; its switch reads "Memory keeping". | |
| Temporal, workflows | Out of sight; "Everything that ran". | |
| Helm, pods, nodes, namespace, workload | Stay, only inside the Details tab of an app or a machine. | They are the truth for someone debugging, and noise for everyone else. |
| Deployment Wizard, Target Cluster, Instance Name, Application Type, Deployment Strategy | Go; "Add an app", "Machine", "Name"; the kind is the tile picked. | |
| Destroy, Confirm Destruction, Abort & Teardown | Become Remove and Stop. | |
| Procedure, hand-off, tool, extension, MCP server | Stay, inside Agents only. | The person who goes there is choosing to learn them. |
| Needs attention | Becomes "Needs you" on Home. | Shorter, and it includes what waits for an answer. |
| Koala, project, app, model, machine, feature, story, task, collaborator, release, channel, board | Stay. | |

## 2. The structure

### Three structures considered

**A. One place for each thing you have (recommended).** The eight places above. Navigation follows the six things a person thinks in, plus Home in front and Settings behind.

- For it: each thing has one page that shows all of it, so the three-pages-for-one-computer problem cannot come back. What is broken is on the first page. It is the smallest change that fixes the audit's findings: every existing page keeps its inside and gets a new address and neighbours. It can be built one place at a time.
- Against it: eight entries is one more than today's seven (though today also shows six Studio entries, thirteen in all). Home is a new page to build and keep honest.

**B. Koala first.** Chat is the whole app. Projects, apps and machines are cards and side panels Koala opens; the sidebar holds chats and little else.

- For it: it matches what Koala is for, and a phone screen suits it.
- Why it lost: a person on a first visit has no model, so the one surface that does everything can do nothing. Something broken at night has nowhere to show except inside a conversation. People look for an app's address in the same spot each time, and a conversation is never the same twice. And it is a rebuild of every page, not a move.

**C. Two doors.** An everyday side (Home, Chat, Projects, Apps) and, behind a switch, an admin side (Machines, Models, Agents, monitoring, Settings). This is what Home Assistant and Open WebUI do.

- For it: the everyday side is four entries.
- Why it lost: Koala's first two steps for a new person are adding a machine and giving Koala a model ("adding a machine is the core product", owner, 2026-11-04), and both would sit behind the second door. Open WebUI's own docs show the cost of the split: Models is on one side and Model Settings on the other. A keeps the good part of C by putting Agents below a line and the Kubernetes view inside Details tabs.

### What outside products show (pages read, not summaries)

- GitLab tested a sidebar organised by its own nine internal stages and dropped it: "not all users were aware of GitLab's 9 DevOps stages" and "the layers of sub-navigation would ultimately make navigation a noisier and more cumbersome experience". Studio and Infrastructure are Koala's internal stages. (gitlab.com/groups/gitlab-org/-/epics/1555)
- Home Assistant 2026.2 made a summary page the default for new installations, renamed add-ons to apps "making Home Assistant more approachable for everyone, especially newcomers", put "redirects in place" for the old word, and "keeps Settings always visible at the bottom". (home-assistant.io/blog/2026/02/04/release-20262)
- Vercel moved its tabs into one sidebar with "unified navigations across both team and project levels" and, on a phone, a "floating bottom bar optimized for one-handed use". (vercel.com/changelog/dashboard-navigation-redesign-rollout)
- Linear, redesigning its sidebar, "set aside navigation" because changing it "felt like an unnecessary risk and would expand the scope", and shipped the visual change behind a switch to a share of workspaces a day. The lesson taken here: look and structure are separate jobs, so slice 1 is look and truth only. (linear.app/now/how-we-redesigned-the-linear-ui)
- Open WebUI separates what a person builds (Workspace) from what an admin controls. (docs.openwebui.com/features)

### The places, in order

1. **Home** `/`. Exists because "what needs me?" and "what is going on?" are the first questions and today have no page. Shows: a box to ask Koala; **Needs you** (everything in today's Needs attention, plus calls waiting for a yes, stories waiting for review, releases waiting); **Running now** with Follow and Stop, and a link to **Everything that ran**; a short list each of apps, projects and machines, and the model Koala thinks with. Its sidebar entry carries the count of what needs you, on every page. On a first visit it shows three steps instead (machine, model, say hello or add an app).
2. **Chat** `/chat`. As today, with History and New chat in the page header. Starter suggestions written for a person, offered only once a model is set.
3. **Projects** `/projects`. The list; one New project button. A project's page keeps today's tabs: Board, Releases, Files, Settings (People, Roles, Models and where work runs, How it is released, Delete), with the channel beside the board.
4. **Apps** `/apps`. A tile per app with its state and Open. An app's page `/apps/:id` has Overview (state, why if something is wrong, address, who can open it, the last day), People, Settings, Logs and Details. **Add an app** `/apps/new` is the catalogue as tiles.
5. **Models** `/models`. Koala thinks with (the default); Running on your machines (with how busy each is); From subscriptions on your machines; Providers; Downloaded, not running. **Run a model** is the page's one main button.
6. **Machines** `/machines`. A card per machine with its state and load; **Add a machine**; Rent a server. A machine's page `/machines/:id` has Overview (load, GPUs, what runs there), Coding agents, Downloaded models and Details.
7. **Agents** `/agents`. Tabs: Agents, Tools, Procedures, Project types, Extensions. Each opens today's editor unchanged. "Runs on its own" (checks and memory keeping, with Pause) sits on the Agents tab.
8. **Settings** `/settings`. Sections down the side: You; This Koala; People; Connections; Alerts; Files and backups.

Sign out and the person's email sit at the foot of the sidebar. The fixed "System Online" goes; a true state is Home's job.

### Every page's new home

Addresses today are from `shell/router.tsx`. "Same" means the page's inside does not change.

| Today | New home |
| --- | --- |
| `/` (sends to chat, or to projects for a collaborator) | Home for an owner; Projects for a collaborator |
| `/chat`, `/chat/:id` | Chat, same addresses |
| `/projects` | Projects |
| `/projects/project/:id`, `/projects/tree/:id` | `/projects/:id`, Board tab |
| `/projects/tree/:id/:branch`, `/projects/tree/:id/:branch/:leaf` | `/projects/:id/feature/:feature`, `/projects/:id/story/:story` |
| `/projects/{project,tree}/:id/files` | `/projects/:id/files` |
| `/projects/{project,tree}/:id/releases` | `/projects/:id/releases` |
| `/projects/{project,tree}/:id/settings` | `/projects/:id/settings` |
| `/studio`, `/studio/agents`, `/studio/agents/:slug`, `/studio/agents/:slug/:part` (prompt, procedure, tools, hand-offs, workspace, settings, memories, checks, coverage, proposed changes, try it) | `/agents`, `/agents/:slug`, `/agents/:slug/:part`; same |
| `/studio/tools`, `/studio/tools/:name`, `/studio/tools/:name/:part` | Agents › Tools, `/agents/tools/…`; same |
| `/studio/mcp-servers…` (no sidebar entry today) | Agents › Tools, as its group "Servers that add tools"; `/agents/tools/servers/…` |
| `/studio/dependencies…` (no sidebar entry today) | Agents › Tools, as its group "What tools need installed"; `/agents/tools/needs/…` |
| `/studio/procedures…` | Agents › Procedures, `/agents/procedures/…`; same |
| `/studio/tree-types…` | Agents › Project types, `/agents/project-types/…`; same |
| `/studio/extensions` | Agents › Extensions |
| `/studio/models` | Models. Its Providers list stays visible there; the keys are kept in Settings › Connections, opened from each row |
| `/infrastructure` › Needs attention | Home › Needs you |
| `/infrastructure` › Apps, `/infrastructure/apps`, `/apps` | Apps |
| `/infrastructure/app/:id` (health page) and the Manage dialog (General, Health, Provisioning, Container Logs, Helm Status, Diagnostics, Modules, Config, Infrastructure) | One page, `/apps/:id`: Overview (General, Health) · People (who it is shared with) · Settings (Config, Modules, address, access for scripts, Remove) · Logs (Provisioning, Container Logs, Diagnostics) · Details (Helm Status, Infrastructure) |
| The "Deployment Wizard" dialog | `/apps/new`: the catalogue as tiles, then name, machine and that app's own choices on a page. Serving a model starts from Models › Run a model |
| `/infrastructure` › Clusters, `/infrastructure/clusters`, `/clusters`, `/services` | Machines (each card shows the health and load the cluster card shows) |
| `/infrastructure/cluster/:id` (workloads, models, platform services and their dashboards, nodes, GPUs, Helm releases, Logs) | `/machines/:id`: Overview and Details |
| `/infrastructure` › Running, `/infrastructure/running`, `/running` | Home › Running now |
| `/infrastructure` › Background work (the bench, its schedule, the memory keeper, Pause) | Agents › "Runs on its own" |
| `/infrastructure` › Model traffic | Models › Running on your machines (each row's requests and queue) |
| `/infrastructure` › Setting Koala up (Set up again) | Settings › This Koala |
| `/infrastructure` › Koala (its own numbers) | Settings › This Koala › Health |
| `/infrastructure` › Alerts set, Alert history | Settings › Alerts |
| `/monitoring`, `/monitoring/:kind/:id` | Dropped as addresses (see "Proposed to drop"); the pages they sent to are Apps and Machines |
| `/temporal` (no sidebar entry today) | Home › Everything that ran, `/activity` |
| `/mesh` (My Machines) | Machines; a machine's coding agents and downloaded models on its page |
| `/accounts` (Cloud providers: Hugging Face, OVHcloud, Cloudflare DNS, Porkbun DNS) | Settings › Connections |
| `/host-koala` (price a server, root's servers; no sidebar entry today) | Machines › Rent a server, `/machines/rent` |
| `/vps-catalog` (no sidebar entry today) | Machines › Rent a server › Prices |
| `/settings` › User Account Details, password, two-step sign-in, Signed-in sessions, other sessions, Delete account | Settings › You |
| `/settings` › addresses, Updates | Settings › This Koala |
| `/settings` › People (who is on which project or app; and, for an operator at root, accounts and invites) | Settings › People |
| `/settings` › Notifications, "When this instance cannot be reached" | Settings › Alerts |
| `/settings` › Files (own files, share links) | Settings › Files and backups |
| `/settings` › Backups, Google Drive | Settings › Files and backups; the Google account itself under Connections |
| The first-visit dialog "Give Koala a model to think with" | Home's first-visit steps; choosing happens on Models |
| The approvals that pop up over any page | Stay where they pop up, and are also listed in Home › Needs you |
| The sidebar's "Projects you're on" link | Foot of the sidebar: "Everything shared with you" |
| Root: sign in, register, forgot password, `/join`, `/projects-on` (Shared with you), the home that shows your machines and names your Koala, `/remove-account` | Same pages and addresses, in Koala's look and words ("your Koala", never "instance") |
| Root, operators: `/admin` (People), `/dependencies`, `/mail`, `/monitoring` | Same four pages under one "Koala admin" frame with the same sidebar pattern: People, Dependencies, Mail, Health |

### Proposed to drop

- **About fifteen old addresses that only redirect**: `/grove`, `/trees`, `/board`, `/engine`, `/evals`, `/memories`, `/tree-types`, `/clusters`, `/apps` (as a redirect), `/services`, `/running`, `/monitoring`, `/monitoring/:kind/:id`, `/studio/:procedureId`, and the addresses this plan replaces (`/mesh`, `/accounts`, `/infrastructure…`, `/studio…`, `/projects/tree/…`, `/projects/project/…`). Why: the owner, 2026-12-27: "No we don't have any live users", so nobody holds a bookmark. Links Koala itself writes (emails, notices, push messages) change in the slice that moves their page.
- **The fixed "System Online" line.** It checks nothing.
- **The page that explains clusters and links to My Machines.** There is nothing left to explain.
- **The Deployment Strategy choice as a step everyone sees.** It is asked only for an app that really has more than one way, under "More choices".

Nothing else goes. If a slice finds a control nobody can reach after its move, that is a fault in the slice.

## 3. Who sees what

**The owner of a Koala** sees all eight places.

**A project collaborator** (this is built today; the audit had not seen it): on the owner's Koala they see Projects only. With one project they land inside it; with several, on the list. Inside a project they have Board (with the channel) and Files; Releases and Settings are the owner's, and say so if an address leads there. Any other address shows the projects they are on, with a line saying why. The plan keeps all of that and changes three things: the sidebar's foot shows who they are, whose Koala this is and "Everything shared with you" (root's list); the project's header offers Open the app when the project has one (the owner's answer, 2026-12-18: "Yes, the project's apps (Recommended)"); on a phone they get the same bottom bar with Projects and Account.

**Someone with only a shared app** never sees a Koala. The app's address takes them through sign-in and into the app. If more than one thing is shared with them they get root's **Shared with you** page, one tile per app or project with Open and Leave, grouped by whose Koala it is, saying so when that Koala is offline. This is the owner's "something that lets them see multiple apps they have access too... kinda like google does with thier suite of applcations". It exists; the plan gives it Koala's look and header. The "Koala Home button" inside each app stays pinned, as the owner left it ("lets skip button injecting for now, we can put a pin in it").

## 4. The main journeys

**First visit to a working chat**
- Before: sign in → an empty chat, covered by a dialog listing every model by name (18 on the dev machine) before anything says what Koala is → pick one or press Later → with no model to pick, the dialog names three ways and sends you to Studio → Models or My Machines → find the way back to chat → the suggestions offered are "Inspect Infrastructure" and "Propose App Spec".
- After: sign in → Home says what Koala is and shows three steps, the first already done (the machine was added before this Koala existed) → Choose a model opens Models → pick one → Home's third step → type in the ask box. Same number of presses; the difference is that every step says where you are and what is next.

**Deploying an app and opening it**
- Before: Infrastructure → find the second of ten sections → Deploy an app → a dialog asks for Instance Name, Target Cluster, Application Type (a drop-down of 21) and Deployment Strategy → a log dialog opens → close it → find the app's row → a small Open link under its name.
- After: Apps → Add an app → pick a tile → name it and pick the machine → you are on the app's page, which follows the setup and shows Open in its header when the app answers. Home lists it under Running now meanwhile.

**Running a model**
- Before: Studio → Models → scroll past the default and the providers to Run a model → machine, model → it then shows in Studio → Models, as an app under Infrastructure and as a download under My Machines.
- After: Models → Run a model → machine, model → it shows under Running on your machines with its progress → "Use for Koala" on its row.

**Adding a computer**
- Before: My Machines → Get the command → run it there → the page follows → afterwards the same computer is also a cluster card under Infrastructure, with a paragraph explaining why.
- After: Machines → Add a machine → run the command → the page follows → the machine's own page shows everything on it.

**Inviting someone to a project**
- Before: Projects → the project → Settings → People → Invite. Or Settings → scroll past the session list → People.
- After: the same path in the project, and the project's header shows how many people are on it and opens People. Settings › People lists everyone across projects and apps. This journey changes least.

**Noticing and fixing something broken**
- Before: nothing on the first page. If a page is open when it happens, a notice says "See Monitoring", a page that is gone. Otherwise: Infrastructure → Needs attention → the line opens a health page → its Manage dialog for logs.
- After: the count beside Home shows on every page → Home › Needs you says what and why in a sentence, with a button to the thing → that page shows the reason at its top, and its Logs tab.

**Asking Koala to build something and following it**
- Before: Koala → ask → approve the plan card → the project appears under Projects → open it for the board. What is running is under Infrastructure; what waits for you pops up over whatever page you are on.
- After: Home's ask box or Chat → approve the plan card → Open the project → the board. Home shows it under Running now, and anything it asks under Needs you, with the same pop-up as today.

## 5. Phone width, and one set of rules

**Phone (under 760 px).** The sidebar becomes a bar across the bottom: Home (with its count), Chat, Projects, Apps, More. More lists Models, Machines, Agents, Settings and Sign out. A slim top bar carries the koala and whose Koala it is. Page headers stack, with the main button full width beneath the title. Two-column pages become one. A row's buttons drop under its text. The board scrolls sideways one column at a time; the channel sits below it. Settings' sections become a row of tabs that scrolls. Tables are not used for lists; rows are, so nothing needs sideways scrolling but the board, tab rows and code.

**One page header.** Where you came from (one link back, only on a page inside another); the title at one size (22 px, 20 on a phone); one sentence under it; at most one green button, on the right.

**One card.** Bark-800 on bark-900, a one-pixel bark-600 border, 10 px corners, 16 px inside. A card that needs you has an amber border; nothing else changes its look. The navy rounded card, the near-black card and the purple-bordered card go.

**Buttons.** Leaf green is the main action: one in a page's header, and one on a line that waits for your answer. Everything else is a quiet outlined button. Red outline only for removing something. Blue leaves the app.

**Width.** Pages are at most 1100 px wide and centred; a page that is only for reading or a form, 760 px. Only Chat, a project's board and an Agents editor use the full width.

**State.** A dot and a word, the same four everywhere: green running, amber waiting or starting, red not answering, grey off.

## 6. The build order

Each slice ships alone and leaves nothing half moved: the page, its addresses, its tests, and every sentence elsewhere that names its place. Before each, the change-list skill runs on its flows (`npm run flows`, `npm run refs`); what is below is from reading the code and the flow list, and from counting plain text, not yet from a per-symbol trace. Sizes: small is days, medium a week or so, large more.

Counted in plain text today: "My Machines" is written in about 50 backend and package files and 20 test files; "Infrastructure" in about 70 and 23; "Studio" in about 20 and 29; "Needs attention" in 6 and 9. A rename is never a frontend-only change.

| # | Slice | Touches | Tests and flow maps | Removes | Size, risk |
| --- | --- | --- | --- | --- | --- |
| 1 | **True and usable.** The brand says Koala. "System Online" goes. Notices stop naming pages that are gone. The sidebar becomes the bottom bar on a phone. The shared page header, card and buttons exist and the shell uses them. | `shell/Sidebar.tsx`, `shell/RootLayout.tsx` (three notices; sign-out goes to the landing page, not `/infrastructure`), `features/infrastructure/lib/opens.ts` (checks open a retired address), `features/accounts/components/Login.tsx`, new `shared/components/` PageHeader, Card, Button | `Sidebar.test.tsx`, `RootLayout.test.tsx`, `App.test.tsx`, `Login` tests; `tests/browser-live.ts` if it reads the brand. No flow's ends change. | The fixed status line; two brand lines | Small. Low. |
| 2 | **Apps.** The Apps page, one page per app, the catalogue page. | `features/infrastructure/components/AppsSection.tsx`, `AppDashboard/` (1101 + 310 lines, split by tab), `AppDeployWizard/` (789 lines), `InfrastructureView.tsx` (its app page), `features/monitoring/components/AppHealth.tsx`, `shell/router.tsx`, the dialogs' state in `RootLayout.tsx` and the shell store | Flows "Deploy TabbyAPI or vLLM", "Change a deployed app's settings", "Remove a deployed app", "Expose an app…", "Deploy an app that signs its person in through root", "Withdraw…" and "Ask again…": their ends say "Apps shows…" and stay true, but every step from the button changes. Component tests of the dashboard and wizard; `v1-live`, `browser-live`, `routing-live`, `sharing-live`, `instance-live` click through them. | The Manage dialog, the Deployment Wizard dialog, Infrastructure's Apps section, `/infrastructure/app/:id` | Large. Highest risk: the two biggest files in the frontend, and the flows the most live suites walk. |
| 3 | **Machines.** A machine's page takes in the cluster page; Rent a server. | `features/machines/components/*`, `features/infrastructure/components/ClustersSection.tsx`, `ClusterPage.tsx`, `ClusterModels.tsx`, `GpuPanel.tsx`, `HostKoala.tsx`, `VpsCatalog.tsx`, `features/monitoring/components/ClusterHealth.tsx`, router; backend sentences that say "My Machines" (machines, activities, engine-core, provision) | Flows "Add a machine at root", "Dismiss a join…", "Choose how a coding agent signs in…", "Put Koala on a machine", "Buy a server…": ends say "My Machines…", reworded to "Machines…" in `tests/coupling/flows.json`. `mesh-live`, `v1-live`, `ovh-live` (by hand). | `/mesh`, Infrastructure's Clusters section and its explaining paragraph, `/host-koala`, `/vps-catalog` as loose pages | Medium. The rename's reach into backend text is the risk. |
| 4 | **Models.** Its own place; traffic on each running model's row. | `features/models/components/ModelsView.tsx`, `RunModel.tsx`, `LocalModels.tsx`, `features/infrastructure/components/ModelTrafficSection.tsx`, router; sentences that say "Studio → Models" (models, engine) | Flow "Make a model the default": its end "Studio → Models shows the default" becomes "Models shows the default". `model-live`, `v1-live`. | `/studio/models`, Infrastructure's Model traffic section | Small to medium. Low. |
| 5 | **Home.** Needs you, Running now, the short lists, the first-visit steps, Everything that ran; a person lands here. | New `features/home/` (frontend only; it reads what `useInfrastructure`, `useRunning`, the project and machine lists already give), `Overview.tsx` (NeedsAttention moves out), `RunningSection.tsx`, `TemporalPanel.tsx`, `features/models/components/FirstModel.tsx`, `features/engine/components/Chat/ChatHero.tsx`, `ShellRoutes.tsx`, Sidebar (the count) | Flows "Chat on a model" and "Deploy TabbyAPI or vLLM": ends "Needs attention shows…" and "Running lists…" reworded. `RootLayout` tests (landing), the FirstModel tests, every live suite that begins by landing on chat. | The first-visit dialog, Infrastructure's Needs attention and Running sections, `/temporal` | Medium. Medium: Home must never show a guess (no silent fallbacks), so each block needs its "could not be read" state. |
| 6 | **Settings.** Sections; Connections; This Koala; Alerts. Infrastructure is now empty and goes. | `shell/SettingsView.tsx`, `features/infrastructure/components/CloudAccounts.tsx`, `GoogleDriveCard.tsx`, `ProvisioningCard.tsx`, `KoalaSection.tsx`, the alert lists in `Overview.tsx`, provider keys in `ModelsView.tsx`, `features/infrastructure/hooks/shell-context.ts` (SIDEBAR_PAGES), router | Flows "Share a file by link…" and "A Koala upgrades itself…" end at Settings and stay true. `SettingsView.test.tsx`, `restore-live`, `hardening-live` where they open Settings. | `/infrastructure` and its page, `/accounts`, the Cloud providers entry | Medium. Low. |
| 7 | **Agents.** One entry with tabs; "Runs on its own" moves in; tree types read project types. | `features/engine/components/Studio/*` (frame and paths only; editors untouched), `StudioFrame`, `features/checks/components/BenchSchedule.tsx`, the background rows of `RunningSection.tsx`, `features/projects/components/TreeTypes/*` (labels), Sidebar, router | `Router.test.tsx`, `Sidebar.test.tsx`, Studio component tests, `checks-live`. No flow's ends name Studio beyond slice 4's. | Six always-open sidebar entries, `/studio…` | Medium. Low; mostly addresses. |
| 8 | **Projects' words.** One New project with two starts; tree, branch and leaf leave the screen; one address shape. | `features/projects/components/Projects.tsx`, `ProjectList.tsx`, `NewTreeDialog.tsx`, `NewProjectDialog.tsx`, `Strip/`, `Settings/index.tsx`, `lib/item-chat-address.ts`, router (11 project routes become 6); sentences agents and notices write that say "tree" | Flows "A chat becomes a project", "A project is deleted", "…works a project's board" (an end says "whether the tree is worked"). `collaborator.integration.test.tsx`, `collaborators-live`, `odoo-release-live`, `release-live`. | `/projects/tree/…` and `/projects/project/…`, the second New button | Medium. Medium: a project and its plan are two records joined partly by name (`lib/tree-project-link.ts`); this slice changes words and addresses only, and must not pretend they are one record. Making them one is a plan of its own. |
| 9 | **Root's pages.** Sign-in, register, join, Shared with you, the page that names your Koala, admin: Koala's look and words. | `features/accounts/components/Login.tsx`, `ForgotPassword.tsx`, `JoinProject.tsx`, `Launcher.tsx`, `features/instances/components/NoInstance.tsx`, `RootAdmin.tsx`, the root branches of `RootLayout.tsx` | Flows "Sign in through root", "Add a machine at root". `root-smoke`, `sharing-live`, `collaborators-live`. | The purple sign-in look; "instance" in what a person reads | Small to medium. Low. |

After slice 6, `RootLayout.tsx` (487 lines: sign-in, where a person belongs, live events, three dialogs and the layout) has lost its dialogs and can be split; that is tidying inside slices 2 and 6, not a slice.

**Before the coming release: slice 1.** Its faults are known to be wrong, and the owner's rule is that everything known to be wrong is fixed before the final ship ("the whole point of the ship is the release", 2026-12-27). **After it: slices 2 to 9, in that order.** They are a change of shape, not a fix; slice 2 alone rewrites the screens most live suites walk, and doing that under a release's gates risks the release for no gain to anyone using it yet. If the release is not close, slice 2 is the one to pull forward: it is the owner's own complaint from 2026-11-06.

## Open questions

1. **Who is Koala mainly for: someone running apps at home, or someone building with agents?** It changes only the order of two entries and of Home's two lists. *Suggested: Projects before Apps.* The owner's v1 is "the GPU machine story" ending in chatting with your own model, the first feature asked for after it was inviting a client to "a custom odoo project", and Koala develops itself as a project. If the answer is the person at home, Apps moves above Projects and nothing else changes.
2. **Land on Home or on Chat?** *Suggested: Home.* Its first thing is the box to ask Koala, so chatting costs no extra step, and it is the only way what is broken gets seen without being looked for.
3. **"Machines" or "Computers"?** *Suggested: Machines.* It is the owner's word ("adding a machine is the core product"), it is written in about 50 backend files and 20 tests already, and the page's first line says "Your computers".
4. **Is "Agents" the right name for what Studio holds?** *Suggested: yes.* The alternative that also works is "Workshop"; "Studio" says the least.
5. **Slice 1 before the release, the rest after?** *Suggested: yes*, as argued above.
6. **Drop every old address rather than redirect it?** *Suggested: yes, now*, since "No we don't have any live users"; from the first release on, a moved address gets a redirect.

## What the mockup shows and does not

Shows: Home (in use and first visit), Chat, Projects, New project, a project (all four tabs), Apps, Add an app, an app (all five tabs), Models, Machines, Add a machine, a machine (all four tabs), Agents (all five tabs), Settings (all six sections), Everything that ran, the collaborator's view, the page for someone with only shared apps, and phone width for each.

Does not show: a story's own page, an agent's editor, the form after picking an app, Rent a server, root's sign-in and admin. Those keep today's inside and take the shared header, card and buttons.

## How this was made, and what was not checked

- Read: the audit of 2026-12-27 and its 26 screenshots; `shell/` (router, Sidebar, RootLayout, SettingsView, ShellRoutes); the Infrastructure page and its sections; the app health page, the Manage dialog and the deploy dialog (by their visible text); My Machines; Models and the first-visit dialog; Projects, the project list, both New dialogs, the project strip, board and settings (by their visible text); root's pages (by their visible text); the collaborator tests' names; the collaborators plan; the decision register.
- Tools: `npm run flows` for the flow list; `npm run refs` for `formatHash` (46 references: addresses are built in a handful of files, which is what makes moving a place tractable); `npm run said` for the owner's words; counts of plain text for place names.
- Corrected in the audit: Infrastructure has ten sections, not eleven. The collaborator's view exists and is tested. The Home Assistant page says nothing of users complaining, and says "The Tools have been moved to the Settings area". The Linear page says the opposite of a navigation change: navigation was set aside as too risky; the 2022 claim is not on it. The Open WebUI address given is a 404; the features page carries the point. Added to it: an app has two surfaces (a health page and a nine-tab dialog); the catalogue is a drop-down in a dialog; a project and a tree are two records with two address families; root's pages are a fifth look; root's admin pages are not in the router; sign-out sends a person to `/infrastructure`; places are named in backend sentences.
- Not checked: the dev app was not opened again for this plan (the audit's screenshots from the same night were used). A project with work on it, a deployed app's page and the deploy dialog were read in code, not seen running. The Agents editors and root's admin pages were not read line by line. No per-symbol trace was run for slices 2 to 9; their file lists are a reading, to be replaced by the change list before each is built. No test was run.
