import { markFailing } from './lib/failure-evidence.js';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { ACP_STUB, HOLD_SESSION, chatsOnTheMachine } from './lib/machine-chat.js';
import { type DisposableVm } from './lib/disposable-vm.js';
import { handOff, sessionFrom, signedInLanding, type Hop, type Side } from './lib/handoff.js';
import { inVm, labMachineVm, sh } from './lib/lab-root.js';
import { holdsForNext, worldA, type WorldA } from './lib/world-a.js';
import { LAB_DOMAIN } from './lib/release-lab.js';
import { until, waiting } from './lib/until.js';
import { MESH_MACHINE_MB, OTHER_MACHINE_MB } from './lib/vm-memory.js';
import type { Waiting } from '@koala/provision';
import { liveSteps, made, StepsFailed } from './lib/live-steps.js';

const REPO = resolve(new URL('.', import.meta.url).pathname, '..');
const GATEWAY_PORT = 30322;
const MACHINE_LAN = '10.77.0.3';
const OTHER_LAN = '10.77.0.4';
const MESH = `https://mesh.${LAB_DOMAIN}`;
const BEFORE_SELF_UPDATE = '4e711811ab8aee66c622007b538453c1e8bf26d7';
const AGENT_DIR = '~/.local/share/koala/machine';
const NODE_ON_VM = '$(ls -d ~/.local/share/koala/node-v*/bin | head -n1)/node';
const NEWER_AGENT = '1.0.1-mesh-live';

const step = (message: string) => console.log(`\n▶ ${message}`);
const note = (message: string) => console.log(`  ${message}`);

const login = (vm: DisposableVm, command: string, stream = false) => sh(vm, `bash -lc ${JSON.stringify(command)}`, stream);
const reaches = async (vm: DisposableVm, address: string, port: number): Promise<boolean> => (await inVm(vm, `nc -z -w 5 ${address} ${port}`)).code === 0;
const meshIp = async (vm: DisposableVm): Promise<string> => (await login(vm, 'tailscale ip -4 | head -n1')).trim();
const json = <T>(answer: Hop): T => JSON.parse(answer.body) as T;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

interface Agent { id: string; state: string; version?: string; reason?: string }
interface AgentUpdate { state: string; current: string; running?: string; reason?: string; busyWith?: string[] }
interface Machine { id: string; name: string; online: boolean; connectedAt?: string; os?: string; agents: Agent[]; agentsConfined?: boolean; agentsRefused?: string; agentsReach?: { hidden: string[]; writable: string[] }; agentUpdate?: AgentUpdate }

function agentBefore(commit: string): Buffer {
  const at = mkdtempSync(join(tmpdir(), 'mesh-live-agent-'));
  try {
    execFileSync('sh', ['-c', `git -C "${REPO}" archive "${commit}" apps/local-agent | tar -x -C "${at}"`]);
    symlinkSync(join(REPO, 'node_modules'), join(at, 'node_modules'));
    symlinkSync(join(REPO, 'apps/local-agent/node_modules'), join(at, 'apps/local-agent/node_modules'));
    execFileSync(process.execPath, [join(at, 'apps/local-agent/scripts/bundle-machine.mjs'), join(at, 'out')], { stdio: ['ignore', 'ignore', 'inherit'] });
    return readFileSync(join(at, 'out/machine-agent.tgz'));
  } finally {
    rmSync(at, { recursive: true, force: true });
  }
}

let world: WorldA | undefined;
const vms = (): readonly DisposableVm[] => world?.vms ?? [];

async function main(): Promise<void> {
  world = await worldA('mesh-live', REPO, step);
  const { k3s, root, asOwner, keep, gone, headscale, stamp: STAMP, atKoala, koala: placed } = world;
  const OTHER_USER = `mesh-live-other-${STAMP}`;
  const instanceVm = placed.vm;
  let madeMeshIp: string | undefined;
  let madeEnv: Record<string, string> | undefined;
  let madeCookie: string | undefined;
  let madeMachineVm: DisposableVm | undefined;
  let madeInstalled: string | undefined;
  let madeDeviceId: string | undefined;
  let madeJoined: Machine | undefined;
  let madeFirst: string | undefined;
  let madeBack: Machine | undefined;
  let madeTooOld: Machine | undefined;
  let madeMachine: Machine | undefined;
  let madeKept: { bundle: string; pid: string; active: string } | undefined;
  let madeHeld: { heldId: string; heldRun: string; newer: string; seen: Set<string> } | undefined;
  let madeTemporal: ((args: string) => Promise<string>) | undefined;
  let madeMachineMeshIp: string | undefined;
  let madeBooks: string | undefined;
  let madeBooksNamespace: string | undefined;
  let madeNotes: string | undefined;
  const onKoala: Side = (path, init = {}) => atKoala(path, { ...init, cookie: made(madeCookie, 'the owner\'s session on their Koala') });
  const machineVmOf = () => made(madeMachineVm, 'the owner\'s second machine');
  const machines = async (): Promise<Machine[]> => json<Machine[]>(await onKoala('/api/mesh/local-agents'));
  const mine = async (): Promise<Machine | undefined> => (await machines()).find((entry) => entry.id === made(madeDeviceId, 'the second machine\'s id'));
  const served = async (): Promise<string> => (await onKoala('/api/machines/agent.tgz.sha256')).body.trim().split(/\s+/)[0]!;
  const onMachine = async (commandOnMachine: string): Promise<string> => (await login(machineVmOf(), commandOnMachine)).trim();
  const agentOnMachine = async () => ({
    bundle: await onMachine(`cat ${AGENT_DIR}/bundle.sha256 2>/dev/null || echo none`),
    pid: await onMachine('systemctl --user show -p MainPID --value koala-machine'),
    active: await onMachine('systemctl --user is-active koala-machine || true'),
  });
  const updateFailed = async (): Promise<string | undefined> => {
    const found = await mine();
    return found?.agentUpdate?.state === 'failed' ? `the agent's update failed${found.agentUpdate.reason ? `: ${found.agentUpdate.reason}` : ''}` : undefined;
  };
  const goneOr = (more: () => Promise<string | undefined>) => async (): Promise<string | undefined> => (await gone()) ?? more();
  const updateIs = (state: string, seen?: Set<string>, running?: string) => async (): Promise<Machine | Waiting> => {
    const found = await mine();
    if (found?.agentUpdate) seen?.add(found.agentUpdate.state);
    if (found?.online && found.agentUpdate?.state === state && (running === undefined || found.agentUpdate.running === running)) return found;
    return waiting(!found ? 'the machine is not listed' : `the machine is ${found.online ? 'online' : 'offline'}, its agent update is ${found.agentUpdate ? `${found.agentUpdate.state}, running ${found.agentUpdate.running ?? 'unknown'}` : 'not reported'}`);
  };
  const backend = (inPod: string) => sh(instanceVm, 'sudo k3s kubectl -n nowrinkles exec -i deploy/instance-backend -- sh', false, `${inPod}\n`);
  const clusterIdOf = () => `machine-${made(madeMachine, 'the machine as it joined again').id}`;
  const clusterOf = async () => json<Array<{ id: string; status: string; machineId?: string }>>(await onKoala('/api/clusters')).find((entry) => entry.id === clusterIdOf());
  const kubectlOnMachine = (args: string) => login(machineVmOf(), `k3s kubectl --kubeconfig /etc/rancher/k3s/k3s.yaml ${args}`);
  const deployOn = async (name: string) => {
    const answer = await onKoala('/api/deployments', { method: 'POST', body: { name, clusterId: clusterIdOf(), appType: 'audiobookshelf', strategy: 'native' } });
    assert.equal(answer.status, 202, answer.body);
    return json<{ id: string }>(answer).id;
  };
  const appOf = async (id: string) => json<Array<{ id: string; status: string; namespace?: string }>>(await onKoala('/api/deployments')).find((entry) => entry.id === id);
  const running = (id: string) => until(`${id} running on the machine`, async () => {
    const found = await appOf(id);
    return found?.status === 'running' ? found : waiting(found ? `it is ${found.status}` : 'it is not listed');
  }, async () => (await gone()) ?? ((await appOf(id))?.status === 'failed' ? `${id} failed to deploy on the machine` : undefined));
  const steps = liveSteps('mesh-live', { whenFailed: whatWasThereSaid });

  steps.dependent('koala-placed', 'the owner\'s Koala, put on a machine of theirs by root\'s machine command: it joined the mesh, installed k3s and helm, and its agent installed Koala there', async () => {
  assert.match(placed.joined, /helm v[0-9.]+ installed/, 'the join brought no helm');
  assert.doesNotMatch(await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get deploy instance-worker-host -o yaml'), /docker\.sock/, 'Koala\'s host worker mounts the machine\'s Docker');
  const instanceMeshIp = await meshIp(instanceVm);
  const envOf = JSON.parse(await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get configmap instance-env -o jsonpath="{.data}"')) as Record<string, string>;
  assert.equal(envOf.MACHINE_TEMPORAL_ADDRESS, `${instanceMeshIp}:${GATEWAY_PORT}`);
  assert.equal(envOf.MESH_LOGIN_SERVER, MESH);
  note(`the owner's Koala is ${instanceMeshIp} on the mesh, its machine gateway on :${GATEWAY_PORT}`);
  madeMeshIp = instanceMeshIp;
  madeEnv = envOf;
  });

  steps.dependent('sign-in', 'the owner signs in to their Koala through root', async () => {
  const { exchange } = await handOff(asOwner, atKoala, '/api/identity/go');
  assert.ok(signedInLanding(exchange), `the owner's Koala did not sign them in: ${exchange.status} ${exchange.body.slice(0, 300)}`);
  madeCookie = sessionFrom(exchange.setCookies) ?? '';
  });

  steps.dependent('second-machine-joins', 'a second machine of the owner\'s, with no Node.js, a coding agent that speaks ACP (gemini), and Claude Code and Codex without their adapters, runs the command from their Koala\'s Machines: it joins the mesh, brings Koala\'s own Node.js, lists the agents it found without installing an adapter (--adapters none), and runs as a service that starts with the machine', async () => {
  const machineVm = await labMachineVm(`mesh-mach-${STAMP}`, root, { memoryMB: MESH_MACHINE_MB, diskGB: 20, address: MACHINE_LAN, keep, reboots: true });
  madeMachineVm = machineVm;
  await login(machineVm, 'mkdir -p ~/.aws && echo made-up-cloud-key > ~/.aws/credentials && echo made-up-note > ~/notes.txt');
  await login(machineVm, `mkdir -p ~/agents && printf '%s\\n' 'export PATH="$HOME/agents:$PATH"' >> ~/.profile`);
  for (const [file, content] of [['gemini', ACP_STUB], ['claude', '#!/bin/sh\necho "claude 2.0.0"\n'], ['codex', '#!/bin/sh\necho "codex-cli 0.50.0"\n']] as const) {
    await login(machineVm, `echo ${Buffer.from(content).toString('base64')} | base64 -d > ~/agents/${file} && chmod 755 ~/agents/${file}`);
  }
  assert.equal((await login(machineVm, 'command -v node || echo none')).trim(), 'none', 'the machine came with Node.js, so the join is not shown to bring its own');
  const joinCode = await onKoala('/api/mesh/local-agents/join-code', { method: 'POST', body: {} });
  assert.equal(joinCode.status, 201, joinCode.body);
  const { command } = json<{ command: string }>(joinCode);
  const installed = (await login(machineVm, `${command} --yes --adapters none --k3s-mirror ${k3s.url}`, true)).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(installed, /on the private network as 100\./);
  assert.match(installed, /Node\.js v[0-9.]+ of Koala's own/);
  assert.match(installed, /running as the koala-machine service/);
  assert.match(installed, /it starts when this machine starts, without you logging in/);
  assert.doesNotMatch(installed, /KOALA_DEVICE_TOKEN|"token"/);
  assert.match(installed, /✓ Gemini CLI \(Stub Agent\) 1\.2\.3/);
  assert.match(installed, /Install Claude Code, Codex, Goose later with Install adapter on Machines\./);
  assert.equal((await login(machineVm, 'stat -c %a ~/.config/koala/machine.json')).trim(), '600');
  const settings = JSON.parse(await login(machineVm, 'cat ~/.config/koala/machine.json')) as { deviceId: string };
  madeInstalled = installed;
  madeDeviceId = settings.deviceId;
  });

  steps.dependent('agents-found', 'the machine shows on the owner\'s Koala with the agents it found: gemini ready, confirmed over ACP; Claude Code and Codex needing their adapters; Goose offered; its agent the bundle Koala serves, up to date', async () => {
  const joined = await until('the machine connecting to the owner\'s Koala', async () => {
    const found = await mine();
    return found?.online && found.agents.length >= 4 && found.agents.every((agent) => agent.state !== 'checking') ? found : waiting(found ? `${found.online ? 'online' : 'offline'}, agents ${found.agents.map((agent) => `${agent.id} ${agent.state}`).join(', ') || 'none'}` : 'it is not listed');
  }, gone);
  assert.equal(joined.os, 'Linux x86_64');
  assert.deepEqual(joined.agents.map((agent) => [agent.id, agent.state]).sort(), [['claude', 'needs-adapter'], ['codex', 'needs-adapter'], ['gemini', 'ready'], ['goose', 'needs-adapter']]);
  assert.equal(joined.agents.find((agent) => agent.id === 'gemini')?.version, '1.2.3');
  const first = await served();
  assert.equal((await agentOnMachine()).bundle, first, 'the join did not record the bundle it installed');
  assert.deepEqual((await until('Machines saying its agent is up to date', updateIs('current'), goneOr(updateFailed))).agentUpdate, { state: 'current', current: first, running: first });
  note(`its agent is ${first.slice(0, 12)}, the bundle its Koala serves`);
  madeJoined = joined;
  madeFirst = first;
  });

  steps.independent('agents-in-bubblewrap', 'the machine\'s agent, started by Koala, sees its own sign-in folder and an ordinary file of the home, which it cannot change, and neither the cluster\'s settings, sudo\'s rules, the machine\'s sockets, a cloud key in the home nor Koala\'s own settings, and can gain no privileges; Machines says it runs in bubblewrap and what is hidden', async () => {
  const joined = made(madeJoined, 'the machine as it first connected');
  assert.equal(joined.agentsRefused, undefined);
  assert.equal(joined.agentsConfined, true, 'the machine did not say it confines its agents');
  assert.equal(await onMachine('ls -d /etc/rancher /etc/sudoers /run ~/.aws/credentials ~/.config/koala/machine.json | wc -l'), '5', 'the machine lacks a place the agent must not see, so its not seeing it would prove nothing');
  assert.deepEqual(JSON.parse(await onMachine('cat ~/.gemini/reached.json')), { places: ['notes.txt', '.gemini'], wroteNotes: 'EROFS', noNewPrivs: true });
  assert.equal(await onMachine('cat ~/notes.txt'), 'made-up-note');
  for (const hidden of ['~/.aws', '~/.config/koala']) assert.ok(joined.agentsReach?.hidden.includes(hidden), `Machines does not say ${hidden} is hidden: ${joined.agentsReach?.hidden.join(', ')}`);
  });

  steps.dependent('restart', 'after the machine restarts, nobody logs in, and it connects again on its own', async () => {
  const joined = made(madeJoined, 'the machine as it first connected');
  await inVm(machineVmOf(), 'sudo systemctl reboot');
  await until('the machine going offline', async () => ((await mine())?.online ? waiting('it is still online') : true), gone);
  const back = await until('the machine coming back', async () => {
    const found = await mine();
    return found?.online && found.connectedAt !== joined.connectedAt ? found : waiting(found ? `${found.online ? 'online' : 'offline'}, connected at ${found.connectedAt}` : 'it is not listed');
  }, gone);
  note(`back at ${back.connectedAt}, with nobody signed in`);
  madeBack = back;
  });

  steps.independent('claude-adapter', 'Install adapter installs Claude Code\'s ACP adapter, the build dependencies.pins.json pins, on the machine, which then finds it', async () => {
  const back = made(madeBack, 'the machine as it came back');
  const adapter = await onKoala(`/api/mesh/local-agents/${back.id}/agents/claude/install`, { method: 'POST', body: {} });
  assert.equal(adapter.status, 200, adapter.body);
  assert.equal(json<{ ok: boolean; output: string }>(adapter).ok, true, json<{ output: string }>(adapter).output);
  const claude = await until<Agent>('claude being looked at again', async () => {
    const agent = (await mine())?.agents.find((candidate) => candidate.id === 'claude');
    return agent && agent.state !== 'needs-adapter' && agent.state !== 'checking' ? agent : waiting(`claude is ${agent?.state ?? 'not listed'}`);
  }, gone);
  assert.equal(claude.state, 'ready', `the adapter installed but ${claude.state}: ${claude.reason ?? ''}`);
  });

  steps.dependent('old-agent-refused', `an agent from before machines joined through root (${BEFORE_SELF_UPDATE.slice(0, 9)}) cannot reach the Koala: it says to run the command again, and Machines shows the machine offline`, async () => {
  await inVm(machineVmOf(), 'cat > /tmp/old-agent.tgz', false, agentBefore(BEFORE_SELF_UPDATE).toString('base64'));
  await onMachine(`systemctl --user stop koala-machine && rm -rf ${AGENT_DIR} && mkdir -p ${AGENT_DIR} && base64 -d /tmp/old-agent.tgz | tar -xz -C ${AGENT_DIR} && cd ${AGENT_DIR} && PATH="$(dirname ${NODE_ON_VM}):$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null && systemctl --user start koala-machine`);
  const tooOld = await until('Machines showing the machine offline', async () => { const found = await mine(); return found?.online === false ? found : waiting(found ? 'it is still online' : 'it is not listed'); }, gone);
  const oldSaid = await until('the old agent saying what to do', async () => {
    const log = await onMachine('journalctl --user -u koala-machine --no-pager -o cat -n 40 2>/dev/null || true');
    return /run the command from Machines/.test(log) ? log : waiting(`the last journal line is '${(log.trim().split('\n').pop() ?? '').slice(0, 200)}'`);
  }, gone);
  assert.equal((await agentOnMachine()).bundle, 'none');
  note(`offline; it said: ${oldSaid.split('\n').find((line) => /run the command from Machines/.test(line))?.trim()}`);
  madeTooOld = tooOld;
  });

  steps.dependent('join-again', 'running the command again with --yes installs Codex\'s adapter, replaces the machine rather than adding a second, and puts the current agent in place of the old one', async () => {
  const back = made(madeBack, 'the machine as it came back');
  const tooOld = made(madeTooOld, 'the machine as the old agent left it');
  const first = made(madeFirst, 'the bundle the machine first ran');
  const remade = await onKoala('/api/mesh/local-agents/join-code', { method: 'POST', body: {} });
  assert.equal(remade.status, 201, remade.body);
  const again = (await login(machineVmOf(), `${json<{ command: string }>(remade).command} --yes --k3s-mirror ${k3s.url}`, true)).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(again, /✓ Codex[^\n]*, through @agentclientprotocol\/codex-acp/, again);
  const machine = await until('the machine connecting again', async () => {
    const found = (await machines()).filter((entry) => entry.name === back.name);
    return found.length === 1 && found[0]!.online && found[0]!.connectedAt !== tooOld.connectedAt ? found[0]! : waiting(`${found.length} machines named ${back.name}${found[0] ? `, ${found[0].online ? 'online' : 'offline'}` : ''}`);
  }, gone);
  assert.equal(machine.id, back.id);
  const codex = await until<Agent>('codex showing ready', async () => { const now = (await mine())?.agents.find((agent) => agent.id === 'codex'); return now?.state === 'ready' ? now : waiting(`codex is ${now?.state ?? 'not listed'}`); }, gone);
  assert.deepEqual((await until('its agent up to date again', updateIs('current'), goneOr(updateFailed))).agentUpdate, { state: 'current', current: first, running: first });
  note(`codex ready through its adapter${codex.version ? ` (${codex.version})` : ''}; still one machine, ${machine.id}`);
  madeMachine = machine;
  });

  steps.dependent('mismatched-bundle-refused', 'Koala names a bundle its download does not match: the agent refuses it, keeps running as it is, and Machines says why', async () => {
  const first = made(madeFirst, 'the bundle the machine first ran');
  const before = await agentOnMachine();
  const named = 'f'.repeat(64);
  await backend(`printf '%s  machine-agent.tgz\\n' ${named} > "$DATA_DIR/machine-agent/machine-agent.tgz.sha256"`);
  await onMachine('systemctl --user restart koala-machine');
  const refused = await until('Machines saying the update failed', updateIs('failed'), gone);
  assert.equal(refused.agentUpdate?.current, named);
  assert.equal(refused.agentUpdate?.running, first);
  assert.match(refused.agentUpdate?.reason ?? '', /the agent Koala sent is not the one it named \(its sha256 is [0-9a-f]{12}, Koala named f{12}\)/);
  const kept = await agentOnMachine();
  assert.equal(kept.bundle, first, 'the refused update changed the installed agent');
  assert.notEqual(kept.pid, before.pid, 'the agent was not restarted to connect again');
  await sleep(10_000);
  const settled = await agentOnMachine();
  assert.equal(settled.active, 'active');
  assert.equal(settled.pid, kept.pid, 'the agent stopped after refusing the update');
  assert.equal(await onMachine(`test -e ${AGENT_DIR}.next && echo left || echo clean`), 'clean');
  note(`"${refused.agentUpdate?.reason}"; the agent stays ${first.slice(0, 12)}, still pid ${kept.pid}`);
  madeKept = kept;
  });

  steps.dependent('session-holds-update', 'a chat turn holds a session open on the machine\'s gemini when its Koala comes to serve a newer agent, which it names to the machine when the machine connects again: the agent keeps the session and waits, and Machines says what it waits for', async () => {
  const machine = made(madeMachine, 'the machine as it joined again');
  const first = made(madeFirst, 'the bundle the machine first ran');
  const held = await onKoala('/api/conversations', { method: 'POST', body: { title: 'A session held through an update' } });
  assert.ok(held.status < 300, held.body);
  const heldId = json<{ id: string }>(held).id;
  const gemini = `machine:${machine.id}:gemini`;
  assert.equal((await onKoala(`/api/conversations/${heldId}`, { method: 'PATCH', body: { modelId: gemini } })).status, 200);
  const holding = await onKoala('/api/engine/runs', { method: 'POST', body: { agent: 'koala', message: `${HOLD_SESSION}, please.`, conversationId: heldId, modelId: gemini } });
  assert.equal(holding.status, 201, holding.body);
  const heldRun = json<{ runId: string }>(holding).runId;
  await until('the session holding on the machine', async () => { const marker = await onMachine('test -e ~/.gemini/koala-held && echo held || echo not'); return marker === 'held' ? true : waiting(`the hold marker says ${marker}`); }, gone);
  await backend(`sed -i 's/"version": "1.0.0"/"version": "${NEWER_AGENT}"/' /app/apps/local-agent/package.json && node /app/apps/local-agent/scripts/bundle-machine.mjs "$DATA_DIR/machine-agent" >/dev/null`);
  const newer = await served();
  assert.notEqual(newer, first);
  const koalaAt = new URL((await onMachine('journalctl --user -u koala-machine --no-pager -o cat | grep -o "connected to its Koala at [^ ]*" | tail -n1')).replace('connected to its Koala at ', ''));
  const koalaIp = (await onMachine(`getent ahostsv4 ${koalaAt.hostname} | head -n1 | cut -d' ' -f1`)) || koalaAt.hostname;
  const cut = `-p tcp -d ${koalaIp} --dport ${koalaAt.port || (koalaAt.protocol === 'https:' ? '443' : '80')} -j REJECT --reject-with tcp-reset`;
  await onMachine(`sudo iptables -I OUTPUT ${cut}`);
  await until('the Koala seeing the machine\'s connection gone', async () => ((await mine())?.online ? waiting('it is still online') : true), gone);
  await onMachine(`sudo iptables -D OUTPUT ${cut}`);
  const seen = new Set<string>();
  const holdingUp = await until('Machines saying the newer agent waits for the session', updateIs('waiting', seen), goneOr(updateFailed));
  assert.equal(holdingUp.agentUpdate?.current, newer);
  assert.ok(holdingUp.agentUpdate?.busyWith?.includes('a session of gemini'), JSON.stringify(holdingUp.agentUpdate));
  await sleep(10_000);
  assert.equal((await mine())?.agentUpdate?.state, 'waiting');
  assert.equal((await agentOnMachine()).bundle, first, 'the agent updated while a session was open');
  note(`waiting, busy with ${holdingUp.agentUpdate?.busyWith?.join(', ')}; still ${first.slice(0, 12)}`);
  madeHeld = { heldId, heldRun, newer, seen };
  });

  steps.dependent('updates-when-idle', 'the run is terminated, so it never closes its own session: the Koala hears it closed and tells the machine, which closes the session, finds itself idle, updates itself and comes back as its service on the newer agent, up to date', async () => {
  const { heldId, heldRun, newer, seen } = made(madeHeld, 'the session held through the update');
  const envOf = made(madeEnv, 'the Koala\'s settings');
  const kept = made(madeKept, 'the agent as it kept running');
  const first = made(madeFirst, 'the bundle the machine first ran');
  const temporalPod = (await sh(instanceVm, 'sudo k3s kubectl -n nowrinkles get pod -l app.kubernetes.io/component=temporal -o jsonpath="{.items[0].metadata.name}"')).trim();
  const adminTools = (await sh(instanceVm, `sudo k3s kubectl -n nowrinkles get pod ${temporalPod} -o jsonpath="{.spec.initContainers[?(@.name=='temporal-schema')].image}"`)).trim();
  assert.match(adminTools, /^temporalio\/admin-tools:[\w.]+@sha256:[0-9a-f]{64}$/, `the Koala's Temporal pod names no pinned admin tools: ${adminTools}`);
  const temporal = (args: string) => sh(instanceVm, `sudo k3s kubectl -n nowrinkles debug ${temporalPod} --quiet --attach --image=${adminTools} --target=temporal -- temporal ${args} --address 127.0.0.1:7236 --namespace ${envOf.TEMPORAL_NAMESPACE} 2>&1`);
  await temporal(`workflow terminate --workflow-id ${heldRun} --reason "mesh-live ends the run without its ending"`);
  const updated = await until('the machine on the newer agent', updateIs('current', seen, newer), goneOr(updateFailed));
  assert.deepEqual(updated.agentUpdate, { state: 'current', current: newer, running: newer });
  const after = await agentOnMachine();
  assert.equal(after.bundle, newer);
  assert.equal(after.active, 'active');
  assert.notEqual(after.pid, kept.pid, 'the service is still the process that ran before the update');
  assert.equal(await onMachine(`cat ${AGENT_DIR}.previous/bundle.sha256`), first, 'the agent before the update was not kept to go back to');
  assert.deepEqual(JSON.parse(await onMachine(`${NODE_ON_VM} ${AGENT_DIR}/agent.mjs version`)), { bundle: newer, version: NEWER_AGENT });
  assert.equal(await onMachine(`test -e ${AGENT_DIR}.next && echo left || echo clean`), 'clean');
  assert.ok((await onKoala(`/api/conversations/${heldId}`, { method: 'DELETE' })).status < 300);
  note(`states seen: ${[...seen].join(' → ')}; now ${newer.slice(0, 12)} (${NEWER_AGENT}) as pid ${after.pid}, the one before kept in ${AGENT_DIR}.previous`);
  madeTemporal = temporal;
  madeMachineMeshIp = await meshIp(machineVmOf());
  });

  steps.independent('worker-through-gateway', 'the machine\'s worker reaches the Koala\'s Temporal through the gateway on the mesh, never Temporal itself', async () => {
  const machineVm = machineVmOf();
  const machine = made(madeMachine, 'the machine as it joined again');
  const instanceMeshIp = made(madeMeshIp, 'the Koala\'s mesh address');
  const machineMeshIp = made(madeMachineMeshIp, 'the machine\'s mesh address');
  const temporal = made(madeTemporal, 'the way to ask the Koala\'s Temporal');
  assert.equal(await reaches(machineVm, instanceMeshIp, 7233), false, 'the machine reaches the Koala\'s Temporal itself');
  await until('the machine\'s worker polling through the gateway', async () => {
    const text = await login(machineVm, 'journalctl --user -u koala-machine --no-pager');
    return text.includes(`engine worker polling device-${machine.id} at ${instanceMeshIp}:${GATEWAY_PORT}`) ? true : waiting(`the journal's last line: ${text.trim().split('\n').at(-1)?.slice(0, 200) ?? ''}`);
  }, gone);
  const pollers = await until('the Koala\'s Temporal seeing the machine\'s worker', async () => {
    const described = await temporal(`task-queue describe --task-queue device-${machine.id} --task-queue-type activity`);
    return described.includes(`mesh-mach-${STAMP}`) ? described : waiting(`the task queue lists: ${described.trim().slice(0, 200)}`);
  }, gone);
  note(`${machineMeshIp} polls device-${machine.id} through ${instanceMeshIp}:${GATEWAY_PORT}; the Koala's Temporal lists it:\n    ${pollers.trim().split('\n').join('\n    ')}`);
  });

  steps.independent('chat-on-machine', 'a chat on the machine\'s agent runs on the updated agent, through the Koala\'s Temporal over the mesh with the Koala\'s payload key: the large message reaches it offloaded, and the next turn continues the session', async () => {
  const machine = made(madeMachine, 'the machine as it joined again');
  const said = await chatsOnTheMachine(async (method, path, body) => {
    const answer = await onKoala(`/api${path}`, { method, ...(body === undefined ? {} : { body }) });
    return { status: answer.status, data: answer.body ? JSON.parse(answer.body) as unknown : undefined };
  }, machine.id);
  note(said.join('\n  '));
  });

  steps.independent('k3s-stopped', 'the join installed k3s on the machine, stopped, and the Koala keeps its cluster as stopped until something runs on it', async () => {
  const machine = made(madeMachine, 'the machine as it joined again');
  const installed = made(madeInstalled, 'what the join said');
  const clusterId = clusterIdOf();
  assert.match(installed, /k3s v[0-9.]+\+k3s[0-9]+ installed, stopped until Koala has work here/);
  assert.match(await login(machineVmOf(), 'systemctl is-active k3s || true'), /inactive|unknown/);
  assert.deepEqual(await until('the Koala recording the machine\'s cluster', async () => {
    const found = await clusterOf();
    return found ? { machineId: found.machineId, status: found.status } : waiting(`no ${clusterId} yet`);
  }, gone), { machineId: machine.id, status: 'stopped' });
  });

  steps.dependent('app-on-machine', 'an app deployed to the machine\'s cluster starts its k3s, runs there, and its ingress answers over the mesh where the Koala\'s edge reaches it', async () => {
  const machineMeshIp = made(madeMachineMeshIp, 'the machine\'s mesh address');
  const books = await deployOn('books');
  madeBooks = books;
  const booksApp = await running(books);
  assert.equal((await clusterOf())?.status, 'healthy');
  assert.match(await login(machineVmOf(), 'systemctl is-active k3s'), /^active/);
  const pods = await kubectlOnMachine(`get pods -n ${booksApp.namespace} -o jsonpath="{.items[*].status.phase}"`);
  assert.match(pods, /Running/, `the app's pods on the machine are ${pods}`);
  const nodePort = (await kubectlOnMachine('get service -n traefik traefik -o jsonpath="{.spec.ports[?(@.name==\'web\')].nodePort}"')).trim();
  assert.match(nodePort, /^\d+$/, 'the machine\'s cluster has no ingress for the edge to reach');
  const exposed = await onKoala(`/api/deployments/${books}/expose`, { method: 'POST', body: { mode: 'local' } });
  assert.equal(exposed.status, 200, exposed.body);
  const address = new URL(json<{ localExposureUrl: string }>(exposed).localExposureUrl).hostname;
  const viaMesh = await until(`books answering as ${address} over the mesh`, async () => {
    const answered = (await sh(instanceVm, `curl -s -o /dev/null -w "%{http_code}" -H "Host: ${address}" http://${machineMeshIp}:${nodePort}/`)).trim();
    return Number(answered) > 0 && Number(answered) < 400 ? answered : waiting(`it answered ${answered}`);
  }, gone);
  assert.equal(await reaches(instanceVm, machineMeshIp, 6443), true, 'the Koala does not reach the machine\'s cluster over the mesh');
  note(`books runs in ${booksApp.namespace} on ${machineMeshIp}, answering ${viaMesh} through its ingress on :${nodePort}`);
  madeBooksNamespace = booksApp.namespace;
  });

  steps.independent('collectors-and-alerts', 'the machine keeps only collectors, sending to the Koala\'s Prometheus, which reads books and alerts when it stops answering', async () => {
  const books = made(madeBooks, 'books\' deployment');
  const booksApp = { namespace: made(madeBooksNamespace, 'books\' namespace') };
  const clusterId = clusterIdOf();
  const monitoringPods = await kubectlOnMachine('get pods -n monitoring -o name');
  assert.match(monitoringPods, /prom-agent/, `the machine runs no Prometheus agent: ${monitoringPods}`);
  assert.doesNotMatch(monitoringPods, /grafana|alertmanager|pod\/prometheus-/, `the machine runs a monitoring stack of its own: ${monitoringPods}`);
  const health = await until('the Koala reading books from what the machine sends', async () => {
    const view = json<{ app: { state: string; numbers: { probed?: number; up?: number; podsRunning?: number } } }>(await onKoala(`/api/monitoring/apps/${books}`));
    return view.app.numbers.probed && view.app.numbers.up === 1 && view.app.numbers.podsRunning ? view.app : waiting(`state ${view.app.state}, probed ${view.app.numbers.probed ?? 'unmeasured'}, up ${view.app.numbers.up ?? 'unmeasured'}, pods running ${view.app.numbers.podsRunning ?? 'unmeasured'}`);
  }, gone);
  const firingOnMachine = async () => json<{ firing: Array<{ clusterId: string; name: string; about: { kind: string; deploymentId?: string } }> }>(await onKoala('/api/monitoring/alerts')).firing
    .filter((alert) => alert.clusterId === clusterId && alert.about.kind === 'app' && alert.about.deploymentId === books);
  await kubectlOnMachine(`scale deployment --all -n ${booksApp.namespace} --replicas=0`);
  const fired = await until('an alert on the Koala about books, stopped on the machine', async () => {
    const alerts = await firingOnMachine();
    return alerts.length ? alerts : waiting('nothing firing on the machine');
  }, gone);
  await kubectlOnMachine(`scale deployment --all -n ${booksApp.namespace} --replicas=1`);
  await until('the alert about books resolving once it answers again', async () => { const firing = await firingOnMachine(); return firing.length ? waiting(`${firing.length} still firing`) : true; }, gone);
  await running(books);
  note(`books read on the Koala as ${health.state} (${JSON.stringify(health.numbers)}); stopped, ${fired.map((alert) => alert.name).join(', ')} fired for it and resolved once it answered`);
  });

  steps.dependent('offline-deploy-waits', 'with the machine offline, a deploy waits and Home says so under Needs you; when it connects again the app deploys', async () => {
  const machine = made(madeMachine, 'the machine as it joined again');
  await login(machineVmOf(), 'systemctl --user stop koala-machine');
  await until('the Koala seeing the machine offline', async () => {
    const found = json<{ id: string; online: boolean }[]>(await onKoala('/api/mesh/local-agents')).find((entry) => entry.id === machine.id);
    return found?.online === false ? true : waiting(found ? 'it is still online' : 'it is not listed');
  }, gone);
  const notes = await deployOn('notes');
  madeNotes = notes;
  const attention = await until('Home\'s Needs you naming the offline machine', async () => {
    const home = json<{ needsYou: { lines: Array<{ kind: string; opens?: { kind: string; id?: string }; item?: { subject: { id: string }; state: string; reasons: string[] } }>; unread: Array<{ what: string; why: string }> } }>(await onKoala('/api/home'));
    const health = home.needsYou.lines.flatMap((line) => (line.kind === 'health' && line.item ? [{ ...line.item, opens: line.opens }] : []));
    const found = health.find((entry) => entry.subject.id === notes && entry.reasons.some((reason) => reason.includes('offline')));
    if (!found) return waiting(`Needs you names ${health.map((entry) => `${entry.subject.id}: ${entry.reasons.join('; ')}`).join(' | ').slice(0, 200) || 'nothing'}${home.needsYou.unread.length ? `, and could not read ${home.needsYou.unread.map((unread) => `${unread.what} (${unread.why})`).join('; ')}` : ''}`);
    assert.deepEqual(found.opens, { kind: 'app', id: notes }, 'the line does not lead to the app that waits');
    return found;
  }, gone);
  note(`${attention.state}: ${attention.reasons.join('; ')}`);
  await login(machineVmOf(), 'systemctl --user start koala-machine');
  await running(notes);
  });

  steps.dependent('destroy-stops-k3s', 'destroying the apps stops k3s once nothing is left on it', async () => {
  const books = made(madeBooks, 'books\' deployment');
  const notes = made(madeNotes, 'notes\' deployment');
  const machineMeshIp = made(madeMachineMeshIp, 'the machine\'s mesh address');
  for (const id of [books, notes]) {
    const destroyed = await onKoala(`/api/deployments/${id}`, { method: 'DELETE' });
    assert.ok(destroyed.status < 300, destroyed.body);
  }
  await until('both apps gone', async () => { const left = [await appOf(books), await appOf(notes)].filter((app) => app !== undefined); return left.length ? waiting(left.map((app) => `${app.id}: ${app.status}`).join(', ')) : true; }, gone);
  await until('k3s stopped on the machine', async () => { const state = (await login(machineVmOf(), 'systemctl is-active k3s || true')).trim(); return /inactive|failed/.test(state) ? true : waiting(`k3s is ${state}`); }, gone);
  assert.equal((await clusterOf())?.status, 'stopped');
  assert.equal(await reaches(instanceVm, machineMeshIp, 6443), false, 'the machine\'s cluster still answers after it was stopped');
  note('k3s is stopped and the machine\'s cluster shows stopped');
  });

  steps.dependent('kept-apart', 'someone else\'s machine on the same mesh reaches neither of the owner\'s, and neither of the owner\'s reaches it', async () => {
  const machineVm = machineVmOf();
  const instanceMeshIp = made(madeMeshIp, 'the Koala\'s mesh address');
  const machineMeshIp = made(madeMachineMeshIp, 'the machine\'s mesh address');
  await headscale(`users create ${OTHER_USER}`);
  const otherUser = (JSON.parse(await headscale('users list -o json')) as Array<{ id: number; name: string }>).find((user) => user.name === OTHER_USER);
  assert.ok(otherUser, `headscale did not make ${OTHER_USER}`);
  const otherKey = (JSON.parse(await headscale(`preauthkeys create --user ${otherUser.id} --expiration 1h -o json`)) as { key: string }).key;
  const otherVm = await labMachineVm(`mesh-other-${STAMP}`, root, { memoryMB: OTHER_MACHINE_MB, diskGB: 10, address: OTHER_LAN, keep });
  await login(otherVm, `curl -fsSL https://tailscale.com/install.sh | sh >/dev/null && sudo tailscale up --login-server=${MESH} --authkey=${otherKey} --accept-dns=false`);
  const otherMeshIp = await meshIp(otherVm);
  note(`the other person's machine is ${otherMeshIp}`);
  const matrix: Array<[string, DisposableVm, string, number, boolean]> = [
    ['the owner\'s machine → the owner\'s machine gateway', machineVm, instanceMeshIp, GATEWAY_PORT, true],
    ['the owner\'s machine → the owner\'s Temporal itself', machineVm, instanceMeshIp, 7233, false],
    ['someone else → the owner\'s machine gateway', otherVm, instanceMeshIp, GATEWAY_PORT, false],
    ['someone else → the owner\'s Temporal', otherVm, instanceMeshIp, 7233, false],
    ['someone else → the owner\'s Koala', otherVm, instanceMeshIp, 22, false],
    ['someone else → the owner\'s machine', otherVm, machineMeshIp, 22, false],
    ['the owner\'s machine → someone else', machineVm, otherMeshIp, 22, false],
    ['someone else → the owner\'s machine\'s cluster', otherVm, machineMeshIp, 6443, false],
  ];
  for (const [what, from, address, port, wanted] of matrix) {
    const got = await reaches(from, address, port);
    note(`${got === wanted ? '✓' : '✗'} ${what}: ${got ? 'reached' : 'blocked'}`);
    assert.equal(got, wanted, `${what} was ${got ? 'reached' : 'blocked'}`);
  }
  const otherNodes = (JSON.parse(await headscale('nodes list -o json')) as Array<{ id: number; user?: { id?: number; name?: string } }>).filter((entry) => entry.user?.id === otherUser.id || entry.user?.name === OTHER_USER);
  for (const entry of otherNodes) await headscale(`nodes delete -i ${entry.id} --force`);
  await headscale(`users destroy -i ${otherUser.id} --force`);
  });

  steps.dependent('machine-removed', 'removing the machine on the Koala takes it off the mesh through root, stops its agent, uninstalls its k3s and deletes its token, project and cluster', async () => {
  const machineVm = machineVmOf();
  const machine = made(madeMachine, 'the machine as it joined again');
  const instanceMeshIp = made(madeMeshIp, 'the Koala\'s mesh address');
  const machineMeshIp = made(madeMachineMeshIp, 'the machine\'s mesh address');
  const projectsBefore = json<{ id: string; executionTarget?: { deviceId?: string } }[]>(await onKoala('/api/projects'));
  assert.ok(projectsBefore.some((project) => project.executionTarget?.deviceId === machine.id), 'the machine was added without a project');
  const going = json<{ projects: { id: string }[] }>(await onKoala(`/api/mesh/local-agents/${machine.id}/removal`));
  assert.deepEqual(going.projects.map((project) => project.id).sort(), projectsBefore.filter((project) => project.executionTarget?.deviceId === machine.id).map((project) => project.id).sort(), 'the warning before the removal does not name every project that goes with the machine');
  const removed = await onKoala(`/api/mesh/local-agents/${machine.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200, removed.body);
  await until('the machine\'s node leaving the mesh', async () => {
    const nodes = JSON.parse(await headscale('nodes list -o json')) as Array<{ ip_addresses?: string[] }>;
    return nodes.some((entry) => entry.ip_addresses?.includes(machineMeshIp)) ? waiting(`headscale still lists ${machineMeshIp}`) : true;
  }, gone);
  const stopped = await until('the machine\'s agent stopping', async () => {
    const state = (await login(machineVm, 'systemctl --user is-active koala-machine; test -e ~/.config/koala/machine.json && echo token-kept || echo token-gone; test -e ~/.config/systemd/user/koala-machine.service && echo unit-kept || echo unit-gone')).trim();
    return /^(inactive|failed|unknown)/.test(state) ? state : waiting(state.split('\n').join(', '));
  }, gone);
  assert.match(stopped, /token-gone/, stopped);
  assert.match(stopped, /unit-gone/, stopped);
  const projectsAfter = json<{ id: string; executionTarget?: { deviceId?: string } }[]>(await onKoala('/api/projects'));
  assert.ok(!projectsAfter.some((project) => project.executionTarget?.deviceId === machine.id), 'the machine\'s project is still there');
  const k3sLeft = (await login(machineVm, 'for f in /usr/local/bin/k3s /etc/sudoers.d/koala-k3s /etc/koala/machine-k3s /etc/systemd/system/k3s.service.d/koala-firewall.conf; do sudo test -e $f && echo $f; done; true')).trim();
  assert.equal(k3sLeft, '', `the machine kept ${k3sLeft}`);
  assert.equal(await clusterOf(), undefined, 'the Koala still lists the removed machine\'s cluster');
  await until('the Koala dropping the removed machine from the mesh, so it no longer reaches the machine gateway', async () => ((await reaches(machineVm, instanceMeshIp, GATEWAY_PORT)) ? waiting(`the machine still reaches ${instanceMeshIp}:${GATEWAY_PORT}`) : true), gone);
  note(`${machineMeshIp} is off the mesh, its agent ${stopped.split('\n').join(', ')}, its project gone`);
  });

  steps.dependent('put-back', 'mesh puts back what it changed: the Koala serves the agent bundle it served before, and world A is as the next suite expects', async () => {
  const first = made(madeFirst, 'the bundle the machine first ran');
  await backend(`sed -i 's/"version": "${NEWER_AGENT}"/"version": "1.0.0"/' /app/apps/local-agent/package.json && node /app/apps/local-agent/scripts/bundle-machine.mjs "$DATA_DIR/machine-agent" >/dev/null`);
  assert.equal(await served(), first, 'the Koala does not serve the agent bundle it served before mesh-live put a newer one in its place');
  await holdsForNext(world!, 'mesh-live');
  });

  await steps.run();
  console.log('\nmesh live — PASS');
}

async function whatWasThere(): Promise<void> {
  const [, instanceVm, machineVm] = vms();
  const looks: Array<[DisposableVm | undefined, string, string]> = [
    [instanceVm, 'the Koala\'s pods', 'sudo k3s kubectl get pods -A -o wide'],
    [instanceVm, 'the Koala\'s backend', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-backend --tail=150'],
    [instanceVm, 'the Koala\'s cluster worker', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-worker-cluster --tail=150'],
    [instanceVm, 'the Koala\'s engine worker', 'sudo k3s kubectl -n nowrinkles logs deploy/instance-worker-engine --tail=80'],
    [machineVm, 'the machine\'s agent', 'journalctl --user -u koala-machine --no-pager -n 150'],
    [machineVm, 'the machine\'s k3s', 'systemctl status k3s --no-pager -n 40; sudo k3s kubectl get pods -A 2>&1 | head -40'],
    [machineVm, 'what the machine\'s cluster did', 'sudo k3s kubectl get deploy,rs,quota,limitrange -A 2>&1 | grep -v kube-system | head -40; sudo k3s kubectl get events -A --sort-by=.lastTimestamp 2>&1 | grep -v Normal | tail -40'],
  ];
  for (const [vm, what, command] of looks) {
    if (!vm) continue;
    const seen = await inVm(vm, `bash -lc ${JSON.stringify(`${command} 2>&1 || true`)}`);
    console.error(`\n── ${what} ──\n${seen.out}`);
  }
}

async function whatWasThereSaid(): Promise<void> {
  await whatWasThere().catch((reason: Error) => console.error(`  what the VMs said could not be read: ${reason.message}`));
}

async function teardown(): Promise<void> {
  await world?.teardown();
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    console.error(`\n${signal}: tearing down`);
    void teardown().finally(() => process.exit(130));
  });
}

main()
  .then(async () => { await teardown(); process.exit(0); })
  .catch(async (err) => {
    console.error(err);
    markFailing();
    if (!(err instanceof StepsFailed)) await whatWasThereSaid();
    if (process.argv.includes('--keep')) {
      for (const vm of vms()) console.error(`kept: ssh -i ${vm.privateKeyPath} -p ${vm.port} ${vm.username}@${vm.host}`);
      return;
    }
    await teardown();
    process.exit(1);
  });
