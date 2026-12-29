---
paths:
  - "apps/**/*.ts"
  - "apps/**/*.tsx"
  - "packages/**/*.ts"
---

## Structure rules

Enforced by lint; each is here because something broke without it.

**Both halves**
- Laid out by area, the same areas in the backend and the frontend. An area imports another only through its `index.ts`. Find a
  file by area first.
- Domain shapes are declared once. A deliberate copy across the wire is marked `── DUPLICATED, KNOWINGLY ──` and names the file
  that wins.
- No copied code, in source or tests; the copies there are only shrink, and a deliberate copy is marked `── DUPLICATED, KNOWINGLY
  ──` naming its other file.
- Apps import packages; no package imports an app.

**Backend**
- Inside an area the arrow is one-way: wiring → routes → services → lib. `lib/` is pure.
- An area's records are its own store; nothing else reaches the driver.
- A route reads the request, authorizes, calls one service method and shapes the response. Every async handler is wrapped.
- Something is a service when it holds state, owns a resource or is the only writer of a collection; otherwise it is a `lib`
  function.
- Route order in the backend's bootstrap is load-bearing.
- No value-import cycles; tsc cannot see them.
- Relative imports need the `.js` extension.

**Frontend**
- Server state belongs to react-query; client state that crosses components is a zustand slice per domain; UI state stays in its
  component.
- No component contains a URL. No `props: any`. Pass a named intent, never a raw `setState`.
- PascalCase files export a component, kebab-case files none. Logic that needs no React is a pure, tested `lib` function.
- Imports are extensionless.
- The sidebar, the phone's bar and More are drawn from the one list in `shell/menu.ts`. A place gets its entry there in the step that
  builds its page, never before.
- Agents is one entry with five tabs beneath `/agents`; which tab an address is on comes from `features/engine/lib/agents-tabs.ts`
  alone. The checks and memory keeping are paused there, under Runs on its own, and nowhere else.
- A page outside the menu (sign-in, an invite, Shared with you, the page that names your Koala, root's admin) is drawn in
  `shared/components/Standalone.tsx`, with its form parts from `standalone-look.ts`; none brings a look of its own.
- Chats are listed in one place, History on the Chat page; the sidebar lists none. A chat about a story opens at its story.
- A provider's key is entered only under Settings › Connections; Models lists what answers and links there. A machine's downloaded
  models are listed once, on its Downloaded models tab.
- A page takes its header, card, buttons, rows and tabs from `shared/components/`: green for its one main action, a quiet outline
  for the rest, a red outline only for removing.
- What waits on the person or is broken is listed once, on Home under Needs you, from the one read `GET /api/home`; the backend
  orders the lines and says where each leads, and each source it could not read is named, never shown as nothing. What runs is
  listed and stopped once, on Home under Running now. No other page lists either, and the menu's count is that read's.
- An owner lands on Home, a collaborator on Projects. A new source of something that needs the person is a line kind in
  `home/lib/needs-you.ts`, never a page or a dialog of its own.

**TypeScript**: `verbatimModuleSyntax`, `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess` are on. Typecheck is necessary
and not sufficient: run the suite and hit the route.

One-time setup: `git config core.hooksPath .githooks`.
