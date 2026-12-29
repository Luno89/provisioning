---
paths:
  - "apps/backend/src/projects/**"
  - "apps/backend/src/releases/**"
  - "apps/frontend/src/features/projects/**"
  - "apps/frontend/src/features/releases/**"
---

## Projects and releases

- A project's channel hears what happens to its work. Koala changes work in a chat only through a card the person approves.
- A project's talk is its rooms: `# general`, each story's and epic's chat, and its other chats. A room is a conversation that
  carries its project's id, which is what lets the people on the project reach it; a project has one address, `/projects/:id`.
- Any kind of plan can be a project, made on the one New project page; a kind that produces an answer gets a project with no
  repository, and every project surface says so rather than reading one. A plan with no project is its owner's alone until they
  make it a project, and whoever's role may ask Koala may start a chat in a project.
- A collaborator reaches a project only through the one check the permissions table answers; only its owner changes its settings,
  people, secrets and releases.
- A project's record leaves the server only as its view, where every field says which permission sees it.
- Invites that would make an account are limited per person.
- How a project's builds are released is a procedure its type names. A release that would lose something the person made waits for
  them to see it. The cluster is the truth for which slot is live.
