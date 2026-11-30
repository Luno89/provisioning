# Root on a server you already have — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run root:host -- root-host.json` hosts root on a server the person already has, through the same server order and RootNodeWorkflow a bought server uses.

**Architecture:** A server order becomes one of two kinds: bought from OVHcloud (today) or the person's own (`provider: 'own'`, an IPv4 and an SSH user). The script makes an own order in dev Koala's records, puts the order's key on the server through the person's own SSH, starts RootNodeWorkflow through the same starter the route uses, follows the order's log and prints the setup code once.

**Tech Stack:** TypeScript, Temporal, Mongo, OpenSSH, vitest.

**Spec:** `docs/superpowers/specs/2026-11-30-root-host-script-design.md`

## Global Constraints
- No code comments. No silent fallback: every refusal says why and what to do.
- Secrets never on a command line or in the file; sign-in secrets asked hidden and sealed with the data key, as `quote` does.
- Ubuntu 24.04 only; anything else refused naming the OS found.
- No waits on a clock; following the log ends when the workflow ends.
- Failing test first; read exit codes of `npm run test:unit` and `npm run lint` before each commit.

## Review Focus
- The file names a hostname, not an IPv4: refused, since the A records need the address.
- sudo asks for a password: refused before anything changes, saying to allow passwordless sudo for that user or use root.
- Run twice: the second run follows or retries the same order, never makes a second one, never adds the key twice.
- A record already pointing elsewhere: the order says so (today's DNS refusal) and the script shows it, not hangs silently.
- No OVHcloud keys, or an IP OVHcloud does not hold: reverse DNS says how to set it by hand, and the order still ends ready.

---

### Task 1: An order can be the person's own server

**Files:**
- Modify: `apps/backend/src/infrastructure/lib/server-orders.ts` (types, `STATE_SAID` unchanged)
- Modify: `apps/backend/src/infrastructure/services/ServerOrderService.ts` (`own`, `follow`, `setReverseDns`, shared ask checks)
- Modify: `apps/backend/src/infrastructure/store.ts`, `testing/memory-store.ts`, `testing/store-contract.ts` (patch type)
- Modify: `apps/frontend/src/features/infrastructure/api/server-orders.ts`, `components/HostKoala.tsx` (lines 27, 291)
- Test: `ServerOrderService.test.ts`, `server-orders.test.ts`, `HostKoala.test.tsx`

**Interfaces:**
- Produces: `type ServerOrder = ServerOrderCommon & (BoughtServer | OwnServer)`; `BoughtServer = { provider: 'ovh'; subsidiary; planCode; planLabel; datacenter; quote; quotedAt; cartId?; orderId?; boughtAt?; serviceName? }`; `OwnServer = { provider: 'own'; sshUser: string }`. `ServerOrderPatch` = distributive partial omit of `id`/`ownerId`.
- Produces: `ServerOrderService.own(ownerId: string, ask: OwnAsk): Promise<ServerOrderView>` with `OwnAsk = { ip; sshUser; domain; ingressDomain; acmeEmail; domainDns?; ingressDns?; signIn? }`; makes the key pair, seals it, state `waiting-ssh`. Returns an existing own order for the same ip and domain unless it is `ready`, `stopped` or `quote-cancelled`.
- Produces: `serverLabel(order): string` in `lib/server-orders.ts` — "KS-1-B in bhs, from OVHcloud (US)" or "Your server at 40.160.60.57", used by both halves.

- [ ] Tests: `own` refuses a hostname ("give the server's IPv4 address"), a bad domain pair and email as `quote` does; makes an order `waiting-ssh` with `ip`, a sealed key and `hasSshKey`; a second call returns the same order. `follow` on an own order returns `{ delivered: true }` without asking OVHcloud. `setReverseDns` with no OVHcloud keys records `refused` with the by-hand line and returns done. HostKoala shows "Your server at 40.160.60.57".
- [ ] Run, watch them fail; implement; run `npx vitest run` on the three files; pass.
- [ ] `npm run test:unit` and `npm run lint`, exit codes 0; commit.

### Task 2: One starter for the root-node workflow

**Files:**
- Create: `apps/backend/src/infrastructure/wiring/root-node-follower.ts`
- Modify: `apps/backend/src/infrastructure/wiring/infrastructure.ts:87-99` to use it

**Interfaces:**
- Produces: `rootNodeFollower(): Pick<ServerOrderDeps, 'startFollowing' | 'stopFollowing'>`.

- [ ] Move the two closures unchanged; `npm run test:unit` and the existing `ServerOrderService.integration.test.ts` pass; commit.

### Task 3: The script

**Files:**
- Create: `apps/backend/src/scripts/root-host.ts`, `root-host.test.ts`, `root-host.integration.test.ts`
- Create: `scripts/root-node/root-host.example.json`; add `root-host.json` to `.gitignore`
- Modify: root and backend `package.json` (`root:host`), `docs/runbook.md` (a section beside step 1), `CLAUDE.md` (one rule)

**Interfaces:**
- Produces: `rootHostFile(text: string): RootHostAsk | { problem: string }` — `{ ssh: "user@ipv4", domain, ingressDomain, email, signIn?: { google?: { clientId } } }`.
- Produces: `rootHost(argv, deps: { orders; owner; processes: Processes; ask: (prompt) => Promise<string>; log; follow }): Promise<boolean>`, calling `runScriptOverSsh({ host, user }, script, onLine, processes)` with no `privateKey`.
- Preflight script, one SSH call: `sudo -n true` (exit 10 → passwordless-sudo refusal), then `. /etc/os-release; echo "$ID $VERSION_ID"` (anything but `ubuntu 24.04` refused).
- Key: `sudo install -d -m 700 /root/.ssh && sudo touch /root/.ssh/authorized_keys && (sudo grep -qxF "$KEY" /root/.ssh/authorized_keys || echo "$KEY" | sudo tee -a /root/.ssh/authorized_keys >/dev/null)`, the key on stdin.
- Following: watch the order's record (change stream through the store), print new log lines, end when the workflow ends; then `setupCode(owner, id)` printed once.

- [ ] Unit tests: `rootHostFile` refuses a missing field, a hostname, extra secret-looking fields (`clientSecret`); `rootHost` stops at a sudo refusal and at `debian 12` without making an order; a second run reuses the order and does not add the key twice; prints the setup code once.
- [ ] `PersonSsh` is `ssh-session.ts` extended (a target whose `privateKey` is absent uses the person's own agent and `~/.ssh`), not a second SSH runner; its unit test injects `Processes` and checks the arguments. Integration: `rootHost` against the real Mongo store makes one own order and a second run returns it. The SSH steps are proven by the live run below.
- [ ] Unit tier and lint, exit 0; commit.
- [ ] Live: `npm run root:host -- root-host.json` against 40.160.60.57 from the dev stack; root answers at https://app.nowrinkles.dev; the owner signs up with the setup code.
