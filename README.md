# Koala

Your own Koala on your own machines. Join a computer to your account, and Koala runs on it: deploy a model server on its GPUs (vLLM
or TabbyAPI) and chat with your own model, deploy apps (Odoo, WordPress, Nextcloud, Audiobookshelf, Open WebUI and more), and hand
software work to agents that plan it, build it in a sandbox and have it judged before it counts.

Machines join over a WireGuard mesh (Headscale), dialling outward, so a computer behind your home NAT needs no port forwarding and no
dynamic DNS.

## How it fits together

- **Root** holds accounts and signs everyone in, runs the mesh, routes each person's addresses through its Caddy and sends mail.
- **A machine** is one of your computers, added to your account at root with one command. It is exactly one Kubernetes cluster:
  native k3s, which can use its GPUs, or k3d in Docker without them. It starts when something runs on it and stops when idle. Its
  agent also runs coding agents you have there (Claude Code, Codex, Gemini, Antigravity, Goose).
- **Your Koala** (an instance) is a set of pods on one of your machines, signed in through root.
- **Sharing:** you can invite people to a project, or share one app with them. They sign in through root and reach only what you
  shared. The old hub is archived; `docs/archive-ledger.md` says where its code is.
- **The pool** (trying Koala on Koala's servers) is tabled until the hosted version is out; `docs/archive-ledger.md` says where its code is.

| Part | What |
|---|---|
| `apps/backend` | The API, its Temporal workers and the agent engine's host; one program that runs as root or an instance |
| `apps/frontend` | React; the same app serves root and an instance |
| `apps/local-agent` | The machine agent: joins a machine, runs its k3s and coding agents, updates itself |
| `packages/agent-engine`, `engine-core`, `context-engine`, `harness-types` | Procedures, tools, model calls and the shapes they share |
| `packages/cdktf-infra` | Terraform stacks for each app |
| `charts/instance` | The Helm chart that is a person's Koala |
| `scripts/root-node` | Standing up and updating a hosted root (see `docs/runbook.md`) |

## Running it on your computer

Linux with Docker, Node.js 20+ and, for models, an NVIDIA or AMD GPU with its driver.

```bash
npm run setup                     # as yourself (bash scripts/setup.sh before Node.js is here): what this computer lacks, then binaries, packages, Terraform bindings, the platform keys
npm run dev                       # root; the first time, this computer joins as a machine and Koala installs on it
```

On Linux (the Fedora and RedHat families, Debian and Ubuntu), `npm run setup` first checks, as you, what this computer lacks
(curl, Node.js, Docker Engine from Docker's own repository and its group, firewalld's trust of the pods, inotify instances, QEMU,
xorriso and ssh for the VM suites, `/dev/kvm`), shows the exact commands it will run as root and why, and then asks sudo for your
password once for them. A computer that has everything is never asked.

The first `npm run dev` asks for your password once, for the join: k3s and, with an NVIDIA GPU, NVIDIA's container toolkit. Then
sign in at http://koala.localhost:5175; your Koala is at http://dev.localhost:5173.

The dev stack is disposable: `npm run dev:reset` removes this computer as a machine and everything dev made, and the next
`npm run dev` starts it fresh. It keeps what would have to be downloaded again, the image caches k3s pulls through and the
downloaded models, and says so before it wipes. Everything hot-reloads, and a reload stops whatever that process was running.

## Tests and shipping

```bash
npm run test:unit          # typecheck and every unit test, nothing outside the process
npm run test:integration   # the real dependencies on this computer: Mongo, Temporal, k3s in Docker
npm run test:v1-live       # v1 end to end in a browser, on this computer's GPUs
npm run ship               # a fresh dev stack, every gate, then push main
npm run images:sweep       # remove what builds and tests left that Koala no longer uses (ship does this at its end)
npm run release            # the release gates on a shipped commit, then a signed tag
```

Each long run first reruns, alone, the test files that failed last time on this branch, and stops there if one still fails. It
says a failure, or a file or layer much slower than usual, the moment it happens, with the command that runs that file alone.
`-- --stop-at-first-failure` ends it at the first failure, which it also does by itself when it started with failures on record.

How the work is done here (the rules, the decisions and the structure) is in `CLAUDE.md`.
