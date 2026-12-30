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
- Work asked for without a project starts at once: the asking is the approval of a plan of one story with one task, adopted and
  run the way every plan is. It is kept under Work without a project from its own records, never from the run log.
- Builds follow the role everywhere a room speaks of them: a preview or release notice is read, and heard by Koala, only for
  someone whose role sees builds, and Koala is told of the last build and what is live only when the one asking may see them.
  A turn that was told of builds, heard of them or used a tool that reads them is about builds from that moment, marked on its
  grant before the first word, and before the call itself is written to its log or told: its answer, its log, its live words and a summary made of it go only to roles that see builds,
  and the others are told in its place that Koala answered about them. A new tool that tells of builds joins `tellsOfBuilds`.
- Every message has an id from when it is written. Whoever may write in a room may react to a message there with one emoji;
  only its author changes or deletes it, a deleted message stays as a line with nothing in it, and each change tells the room.
- How far a person has read a room is a record of theirs, moved only forward and only by them seeing it. What is unread or named
  counts nothing their role may not see, nothing they said and nothing deleted, and is told to their own pages alone.
- A memory kept from a talk records its room, whose words it came from and whether that talk was about builds, taken from the
  messages the run was handed and never guessed. It is read, like a search of the talk, only by someone who may read that room,
  and one about builds only by a role that sees them.
- Who has a project open and who is typing in it is known only from the connections open now, never stored; only when a person was
  last there is kept. Both are told to the project's people alone, and typing only from someone who may write in that room.
- Points are off until someone who works the board turns them on. While they are off no screen, tool or word of Koala's speaks of
  them; an estimate of Koala's is a card like any other change, and touches no sandbox, run or document.
- A design's pages are HTML somebody else wrote: they reach a browser only through the designs route and are shown only in
  `LockedFrame`, or in the editor as `openForEditing` strips and dresses it, never by a file route or as a link of their own. Koala
  builds a story to a design only once someone approved it, and to the version approved: a change by hand is a version beside it.
- A picture from a link is fetched by Koala once, through `publicFetch`, after the room is checked; judged by its own bytes and
  kept with the room's files, so no reader's browser calls the other site. An attached picture is shown in place.
- Whatever is posted in a room that is a gif, or says it is, is judged whole by `gifProblem` before it is kept. A person's own gifs
  are theirs alone, kept apart from the rooms', and posting one again gives the room its own copy.
- A route a collaborator uses is listed in `COLLABORATOR_REACHES`, and its test goes through that guard: without the line they
  are refused before the route is asked.
- A collaborator reaches a project only through the one check the permissions table answers; only its owner changes its settings,
  people, secrets and releases.
- What worked a story is drawn from the copy its run was started with, never from the procedure as saved now. Someone who is not
  the owner gets its steps and where they lead without what is written in them, and only for a run of a project they are on.
- A project kept in a machine's folder says only where its files are; no screen offers or claims where its work runs until Koala
  runs it there. What warns of a removal and what removes read the same list.
- A project's record leaves the server only as its view, where every field says which permission sees it.
- Invites that would make an account are limited per person.
- How a project's builds are released is a procedure its type names. A release that would lose something the person made waits for
  them to see it. The cluster is the truth for which slot is live.
