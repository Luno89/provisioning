# Hosting root on a server you already have (2026-11-30)

## Why
The owner bought a dedicated server by hand (OVHcloud's VPS plans were out of stock in North America), and Host Koala only follows
servers it buys. The hand-written bootstrap script that replaced it dropped the DNS step, and copying keys and DNS records by hand
is error prone (owner: "copy and pasting and doing the dns entries by hand is error prone"; "I wouldn't make it specific to OVHcloud";
"maybe just a npm script that reads a file we have templated").

## Goals
- `npm run root:host -- <file>` on the dev box hosts root on any server reachable over SSH with sudo, from a templated JSON file
  holding no secrets.
- Everything after the server exists is the same path a bought server takes: DNS records, a signed release, the bootstrap, the
  setup code shown once, reverse DNS, the mail check.

## Non-goals
- Distros other than Ubuntu 24.04 (the bootstrap is apt and ufw throughout); a separate piece of work.
- Reverse DNS on providers other than OVHcloud: the order says how to set it by hand, as it does today.

## Approaches
1. A script calling the step functions in order. A second sequence beside the workflow: two paths for one job.
2. **Chosen:** the script makes a server order of the kind "a server you already have" in dev Koala's own records, puts that order's
   SSH key on the server through the person's own SSH access, and starts the same root-node workflow. The workflow finds the server
   already delivered and keyed, and carries on from SSH. The script follows the order's log in the terminal and prints the setup
   code once. The order shows on Host Koala too.
3. A command run on the server that calls Koala: the dev Koala is behind the person's router, so the server cannot reach it.

## Design
- The file: `scripts/root-node/root-host.example.json` committed; the person's copy `root-host.json` is git-ignored. Fields: `ssh`
  (user@host, the person's own access with sudo), `domain`, `ingressDomain`, `email`, `signIn` (provider ids with their non-secret
  fields). Sign-in secrets are asked for, hidden, and sealed in the order as the page does.
- DNS credentials come from what the person saved under Cloud providers; a zone whose provider has none refuses with what to add.
- A server order gains where it came from: bought from OVHcloud (today's fields) or yours (`host`). An order that is yours has no plan,
  quote or OVHcloud order; it starts at "waiting for SSH".
- Before anything is changed, the script checks the server: SSH answers, sudo works without a password prompt, and the OS is
  Ubuntu 24.04; anything else is refused with why.
- Running the script again with the same file follows the order it made, unless that order ended; a failed order is retried from
  where it stopped.
