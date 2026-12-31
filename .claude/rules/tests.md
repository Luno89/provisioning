---
paths:
  - "tests/**"
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "**/*.bats"
  - "**/testing/**"
---

## Tests

- **Layers, each with its own command, cheapest first; each runs only once the one below passed**:
  - **unit:** one module's logic, everything it talks to faked in the same process;
  - **component:** one module with its cheap real neighbours (the test run's own Mongo, child processes, sockets, git);
  - **contract:** two pieces built apart, both real, agreeing on what passes between them;
  - **dependency:** one dependency's contract (set up, ready, wiped, removed) and its own cases, against a fresh real instance
    each file starts through the dependency's product step, files side by side;
  - **container:** real programs (k3s, real images, Temporal, Caddy, MinIO, terraform);
  - **VM:** the daily run, root in a VM with this computer joining it as a person's machine.
- **What failed last time runs alone first**: no long run starts anything long while a test file that failed on this branch has not
  passed on the code checked out.
- **One suite run by hand runs alone**: `npm run test:<name>-live` runs on the commit checked out whatever the layers below did
  there, says which have not passed, and its pass counts toward no ship, soak or release. A suite a gate starts is still held to
  every lower layer having run on the commit.
- **A fault is caught at the cheapest layer that can catch it**, and its test lives there, nowhere higher.
- **The real thing, once, with a simulated workload**. No stand-in images. How long a real thing lives is decided per layer, not
  by a rule.
- **Each test's part of the world is its own**, touching nothing another test can see, though a layer may share one real thing. A
  failure only in a full run is the setup's fault.
- **A build or a run leaves behind only what Koala still uses or would have to download again**. Whatever new thing it makes and
  keeps on this computer gets its part in the one sweep (`tests/lib/leftovers-sweep.ts`), and its room is checked before, on the
  filesystem it really lands on.
- **A test calls nothing outside this computer below the live suites**: a program's own reporting and version checks are switched
  off, a download is kept in the account's own `~/.cache/koala` by its pinned version and checksum, and the few calls that prove an
  outside service are named with why in `tests/tiers/outside-list.ts`.
- **A run boots VMs only where their memory is there**, with swap not counted and what the VMs already running have yet to take
  taken off: each round, each suite run alone and each VM is refused first, naming the figures and the largest users. A VM
  short of room only because of the VMs of its own test run's other files waits until one of them ends. What a VM is given is
  named in `tests/lib/vm-memory.ts`, and a suite's total is their sum.
- **No test runs on this computer itself what can ask for its password**: it brings its own stand-in first on PATH, or runs it
  in a container, a sandbox or a VM. Every layer below the live suites refuses such a command before it starts, naming it.
- **A fake is held to the real thing by one contract suite** run against both. A mock only says what was called, never how
  something behaves.
- **One implementation per dependency, used by production and tests alike**. A test reaches Mongo, Temporal, a cluster, a process
  or git through Koala's own adapter, with only what lies under it injected; it never keeps a copy of its own. When a test needs
  something the adapter can't do yet, the adapter is extended, never written again beside it.
- **A workflow's decisions are pure functions tested at unit; its Temporal calls are proven on the real Temporal dev server**, in
  few, balanced scenarios.
- **No test waits on a clock.** A test that waits ends the moment what it waits for can never come, and says why.
- **Tests and production run one version of each dependency**, read from the pins file.
- **A live suite that needs a model declares it, and runs after the suite that provisions the shared model**.
- **A live suite never hinges on what a model says**: an agent's part in it is played by a scripted model, everything else real;
  the shared model's suite proves a real model is provisioned and answers.
- Every test asserts something, and no layer passes on no files.
- A test never re-declares the logic it tests, and tests what people notice, never a log line.
- **A test that fails twice**: failures are recorded for gates and live suites always, and twice since its last audit blocks a
  release and a commit's soaked mark, never a merge, until the audit and its code fix are committed. Never a rerun, a longer limit
  or fewer workers.
- **Coupling** judges three kinds of call, each by its own proof, and judges only the implementation, never test code nor the
  provider bindings CDKTF generates. Its plan of what a change reruns follows test code too, by import, by the paths it names and
  by vitest config. A test that reads the whole checkout is named in `tests/coupling/whole-checkout.ts` and always runs at ship,
  until the links it checks are imports. A worker's run (`npm run test:reached`) is planned from the kept proofs of what each test
  file ran, and from the graph only for code no proof has run, always saying which; it never counts for ship. It asks the same judge as ship about the changed functions after each layer and
  stops at a refusal no test still to run could clear. The three kinds:
  - *logic* inside a piece: run at unit;
  - *composition* across Koala's own pieces: both sides run as Koala's real code;
  - *dependency* into an outside service: every operation and failure mode it relies on, run against the real thing at the pinned
    version.
  Confidence adds up across layers, the VM run included, and a proven sibling's shared path counts. A proof lasts until code on
  either side or the version changes; one that comes and goes is a fault in the code. **No code is completely untested**: new or
  changed code no test runs is refused, and the rest is ranked by risk. Changed code only a live or VM suite ever proved is
  listed, not refused, at merge, and the soak proves it again. Baselines only shrink.
