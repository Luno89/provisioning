---
paths:
  - "apps/backend/src/accounts/**"
  - "apps/backend/src/platform/**"
  - "apps/backend/src/projects/**"
  - "apps/backend/src/instances/**"
  - "apps/frontend/src/features/accounts/**"
  - "apps/frontend/src/features/platform/**"
  - "apps/frontend/src/features/projects/**"
  - "apps/frontend/src/features/instances/**"
  - "apps/backend/src/files/**"
  - "apps/backend/src/extensions/**"
  - "apps/backend/src/workflows/*Removal*"
---

## Security and accounts

- **Accounts live on root**. An instance makes no accounts and signs people in only through root's OpenID provider. The first
  account needs the setup code; every later sign-up needs an invite and confirms its email before it is an account. Nothing tells
  a stranger whether an address has an account.
- **Who may do what is decided in one place**, the permissions table, which every route, socket handler, service and tool call
  asks, and the browser asks the same answers. A person is a set of claims (operator, instance owner, collaborator on a project),
  never an `isAdmin` shortcut. Adding a permission is a row in the table and a call where the action happens. A page and an
  agent's tool that show or do the same thing name the same row of what it asks (`PROJECT_ASKS`), never an action each.
- **An email on a Koala is what root last said.** Whoever root says has it now takes it; the earlier holder's record stays, with
  no current email until root says theirs.
- **Every signed token says what it is for**, and a session ends on the server when signed out. Revocation is one event: signing
  out everywhere, a password or two-factor change, an account's removal, or a person's removal from a project ends that person's
  sessions, connections and runs' grants at once (for a project, those on its Koala and its grants), on root and on every client.
- **Risky changes ask for proof**: turning two-factor on or off, changing the password and removing the account take a current
  code or the password. Wrong passwords and codes lock per account, never the person out of their own browser, and the person is
  told once.
- **What a person must be able to find out later is one `SecurityEvents.record` call** where it happens, on root, with the change
  it is about inside that call: both are written or neither. It keeps the event for a year and queues the email, which no
  notification choice turns off, and which is retried until sent or refused. What already happened and cannot be undone (a lock)
  goes to `SecurityHappenings.happened`, which keeps it on root's disk until it is written down. A failure is never only logged.
- **An owner sees a collaborator's sign-ins to their Koala for that year**, also once the person is taken off it, and every
  notice about it says so.
- **Limits** are per address and count only failures where a person succeeds and a guess fails. An address on the open internet
  may have only so many requests open at once, a cap that adapts, in place of an idle timeout, which would be a deadline.
- **Nothing next door can act as you**: people's addresses are under a registered domain of their own, never root's; cookies are
  `__Host-` over https; a cross-site write is refused.
- **What Koala fetches for a person stays on the open internet**: no private, loopback, mesh or metadata address, at connect time
  and on every redirect. A lab may reach loopback.
- **Temporal answers only what Koala's own processes sign**, each token for one role on one namespace, over TLS to a CA of the
  install's own. A machine reaches Temporal only through the machine gateway, which serves only its own queue.
- **An instance's internal services answer only its own pods.** On a person's machine nothing of the instance answers on the
  machine's network address; NodePorts answer on loopback and the mesh only.
- **Secrets never reach a model or a Deployment.** An app's passwords and tokens are in a Secret it reads by reference. An app's
  sign-in is generated per deploy and shown only on asking. Stored secrets are sealed with the data key, and every key comes from
  the role's settings, never a literal.
- **A pattern a model, the keeper or a person writes runs on RE2**, so it cannot freeze the engine.
- **Signing in with Google, GitHub or an organisation's own OpenID provider** happens only on root, each provider one description
  and one client. A provider joins an existing account only by a verified email the account confirmed. There is no pretend
  provider; tests run a real one on loopback.

## Account and project removal

- Removing an account removes everything it owns, the account last. On root and an instance, an account is root's.
- Every collection says how account removal removes it; a test fails on one that does not.
- Removal and project deletion **mark** what they remove at once, refuse new work for it, cancel what runs and kill its programs
  at once, and say deleted only when nothing is left. No timer is waited on.
- Workflows are stopped by cancelling, never terminating, so a run hands its claimed work back.
