import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import { createDisposableVm, type DisposableVm } from './lib/disposable-vm.js';
import { ACP_STUB, HOLD_SESSION, chatsOnTheMachine, type Api } from './lib/machine-chat.js';
import { ownerOnInstance, startSplitStack, type SplitStack } from './lib/split-stack.js';
import type { Waiting } from '@koala/provision';
import { until, waiting } from './lib/until.js';
import { containerNotRunning } from './lib/dead-states.js';

const NAME = `machine-live-${Date.now().toString(36)}`;
const REPO = fileURLToPath(new URL('..', import.meta.url));
const BEFORE_SELF_UPDATE = '4e711811ab8aee66c622007b538453c1e8bf26d7';
const AGENT_DIR = '~/.local/share/koala/machine';
const NODE_ON_VM = '~/.local/share/koala/node-v22.23.4/bin/node';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const loopback = (ports: number[]) => `#!/bin/sh
sysctl -qw net.ipv4.conf.all.route_localnet=1
for port in ${ports.join(' ')}; do
  iptables -t nat -C OUTPUT -o lo -d 127.0.0.1 -p tcp --dport $port -j DNAT --to-destination 10.0.2.2:$port 2>/dev/null || \\
    iptables -t nat -A OUTPUT -o lo -d 127.0.0.1 -p tcp --dport $port -j DNAT --to-destination 10.0.2.2:$port
done
iptables -t nat -C POSTROUTING -d 10.0.2.2 -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -d 10.0.2.2 -j MASQUERADE
`;

const LOOPBACK_UNIT = `[Unit]
Description=This computer's Koala at the VM's localhost
Before=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/koala-loopback
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
`;

interface Agent { id: string; state: string; source: string; version?: string; reason?: string }
interface AgentUpdate { state: string; current: string; running?: string; reason?: string; busyWith?: string[] }
interface Machine { id: string; name: string; online: boolean; connectedAt?: string; os?: string; agents: Agent[]; agentUpdate?: AgentUpdate }

function agentBefore(commit: string): Buffer {
  const work = mkdtempSync(path.join(os.tmpdir(), 'machine-live-agent-'));
  try {
    execFileSync('sh', ['-c', `git -C "${REPO}" archive "${commit}" apps/local-agent | tar -x -C "${work}"`]);
    symlinkSync(path.join(REPO, 'node_modules'), path.join(work, 'node_modules'));
    symlinkSync(path.join(REPO, 'apps/local-agent/node_modules'), path.join(work, 'apps/local-agent/node_modules'));
    execFileSync(process.execPath, [path.join(work, 'apps/local-agent/scripts/bundle-machine.mjs'), path.join(work, 'out')], { stdio: ['ignore', 'ignore', 'inherit'] });
    return readFileSync(path.join(work, 'out/machine-agent.tgz'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function ssh(vm: DisposableVm, command: string, input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('ssh', [
      '-i', vm.privateKeyPath, '-p', String(vm.port),
      '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'BatchMode=yes', '-o', 'LogLevel=ERROR',
      `${vm.username}@${vm.host}`, `bash -lc ${JSON.stringify(command)}`,
    ], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${command.slice(0, 80)}: ${stderr || err.message}\n${stdout}`));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin!.end(input);
  });
}

const write = (vm: DisposableVm, file: string, content: string, mode = '644', sudo = false) =>
  ssh(vm, `${sudo ? 'sudo ' : ''}mkdir -p "$(dirname ${file})" && cat | ${sudo ? 'sudo ' : ''}tee ${file} >/dev/null && ${sudo ? 'sudo ' : ''}chmod ${mode} ${file}`, content);

async function main(): Promise<void> {
  console.log('[0] root and an instance of this suite\'s own, as separate containers from this commit\'s image, the instance with its engine worker');
  const stack = await startSplitStack({ engine: true });
  let vm: DisposableVm | undefined;
  let passed = false;
  try {
    const session = await ownerOnInstance(stack);
    console.log(`    root ${stack.rootUrl}, the owner's Koala ${stack.instanceUrl} (machines reach its Temporal through ${stack.ports.instanceGateway}), owned by ${stack.owner.email}`);
    await stages(stack, session, (made) => { vm = made; });
    passed = true;
  } finally {
    console.log('[13] removing the VM, root and the instance');
    if (!passed) {
      for (const side of ['root', 'instance'] as const) console.log(`    ${side} said, last:\n${(await stack.logs(side, 40)).split('\n').map((line) => `      ${line}`).join('\n')}`);
    }
    await vm?.destroy();
    console.log('    the VM is gone');
    await stack.stop();
    console.log('    their containers, databases and namespace are gone');
  }
}

async function stages(stack: SplitStack, session: string, madeVm: (vm: DisposableVm) => void): Promise<void> {
  let vm: DisposableVm | undefined;
  const http = axios.create({ baseURL: `${stack.instanceUrl}/api`, proxy: false, timeout: 0, validateStatus: () => true, headers: { Cookie: session } });
  const machines = async (): Promise<Machine[]> => (await http.get('/mesh/local-agents')).data;
  const mine = async (): Promise<Machine | undefined> => (await machines()).find((machine) => machine.name === NAME);
  const gone = async (): Promise<string | undefined> => (await vm?.gone()) ?? (await containerNotRunning(stack.names.containers.root)) ?? (await containerNotRunning(stack.names.containers.instance));
  const updateFailed = async (): Promise<string | undefined> => {
    const found = await mine();
    return found?.agentUpdate?.state === 'failed' ? `the agent's update failed${found.agentUpdate.reason ? `: ${found.agentUpdate.reason}` : ''}` : undefined;
  };
  const goneOr = (more: () => Promise<string | undefined>) => async (): Promise<string | undefined> => (await gone()) ?? more();
  const projectOf = async (deviceId: string): Promise<{ id: string } | undefined> => {
    const { db, close } = await stack.instanceDb();
    try {
      return (await db.collection('projects').findOne({ 'executionTarget.kind': 'local-device', 'executionTarget.deviceId': deviceId })) as { id: string } | null ?? undefined;
    } finally {
      await close();
    }
  };

  const served = async (): Promise<string> => String((await http.get('/machines/agent.tgz.sha256')).data).trim().split(/\s+/)[0]!;
  const onVm = async (command: string): Promise<string> => (await ssh(vm!, command)).trim();
  const agentOnVm = async () => ({
    bundle: await onVm(`cat ${AGENT_DIR}/bundle.sha256 2>/dev/null || echo none`),
    pid: await onVm('systemctl --user show -p MainPID --value koala-machine'),
    active: await onVm('systemctl --user is-active koala-machine || true'),
  });
  const updateIs = (state: string, seen?: Set<string>, running?: string) => async (): Promise<Machine | Waiting> => {
    const found = await mine();
    if (found?.agentUpdate) seen?.add(found.agentUpdate.state);
    if (found?.online && found.agentUpdate?.state === state && (running === undefined || found.agentUpdate.running === running)) return found;
    return waiting(!found ? `${NAME} is not listed` : `${NAME} is ${found.online ? 'online' : 'offline'}, its agent update is ${found.agentUpdate ? `${found.agentUpdate.state}, running ${found.agentUpdate.running ?? 'unknown'}` : 'not reported'}`);
  };

  {
    console.log(`[1] a fresh Ubuntu machine with nothing of Koala's on it: ${NAME}`);
    vm = await createDisposableVm(NAME, { memoryMB: 2048, cpus: 2, diskGB: 10, reboots: true });
    madeVm(vm);

    console.log('[2] it has no Node.js, a coding agent that speaks ACP (gemini), and Claude Code and Codex without their adapters; root, its Koala and its Koala\'s gateway are at its localhost');
    await ssh(vm, 'mkdir -p ~/agents');
    await ssh(vm, `printf '%s\\n' 'export PATH="$HOME/agents:$PATH"' >> ~/.profile`);
    await write(vm, '~/agents/gemini', ACP_STUB, '755');
    await write(vm, '~/agents/claude', '#!/bin/sh\necho "claude 2.0.0"\n', '755');
    await write(vm, '~/agents/codex', '#!/bin/sh\necho "codex-cli 0.50.0"\n', '755');
    await write(vm, '/usr/local/sbin/koala-loopback', loopback([stack.ports.root, stack.ports.instance, stack.ports.instanceGateway]), '755', true);
    await write(vm, '/etc/systemd/system/koala-loopback.service', LOOPBACK_UNIT, '644', true);
    await ssh(vm, 'sudo systemctl daemon-reload && sudo systemctl enable --now koala-loopback.service');
    assert.equal((await ssh(vm, 'command -v node || echo none')).trim(), 'none', 'the VM came with Node.js, so the join is not shown to bring its own');
    assert.match(await ssh(vm, `command -v gemini && curl -fsS -o /dev/null -w "%{http_code}" http://localhost:${stack.ports.root}/machine.sh`), /200$/);

    console.log('[3] the command from My Machines, made by root, joins the machine to the account at root, brings Koala\'s own Node.js, lists the agents it found without installing an adapter (--adapters none), starts it as a service, and keeps it starting with the machine; root names the owner\'s Koala, which mirrors the machine');
    const made = await http.post('/mesh/local-agents/join-code', {});
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const command = (made.data as { command: string }).command;
    assert.equal(command.replace(/\S+$/, ''), `curl -fsSL http://localhost:${stack.ports.root}/machine.sh | sh -s -- `);
    const installed = (await ssh(vm, `${command} --yes --adapters none --no-cluster`)).replace(/\x1b\[[0-9;]*m/g, '');
    console.log(installed.split('\n').filter((line) => line.trim()).map((line) => `    ${line.trim()}`).join('\n'));
    assert.match(installed, /Node\.js v22\.23\.4 of Koala's own/);
    assert.match(installed, /running as the koala-machine service/);
    assert.match(installed, /it starts when this machine starts, without you logging in/);
    assert.equal((await ssh(vm, 'stat -c %a ~/.config/koala/machine.json')).trim(), '600');
    assert.doesNotMatch(installed, /KOALA_DEVICE_TOKEN|"token"/);
    assert.match(installed, /✓ Gemini CLI \(Stub Agent\) 1\.2\.3/);
    assert.match(installed, /Install Claude Code, Codex, Goose later with Install adapter on My Machines\./);

    const joined = await until('the machine connecting', async () => {
      const found = await mine();
      return found?.online && found.agents.some((agent) => agent.state !== 'checking') && found.agents.length >= 4 ? found : waiting(!found ? `${NAME} is not listed` : `${found.online ? 'online' : 'offline'}, agents: ${found.agents.map((agent) => `${agent.id} ${agent.state}`).join(', ') || 'none'}`);
    }, gone);
    assert.equal(joined.os, 'Linux x86_64');
    assert.deepEqual(joined.agents.map((agent) => [agent.id, agent.state]).sort(), [['claude', 'needs-adapter'], ['codex', 'needs-adapter'], ['gemini', 'ready'], ['goose', 'needs-adapter']]);
    assert.equal(joined.agents.find((agent) => agent.id === 'gemini')?.version, '1.2.3');
    console.log('    connected: gemini ready (1.2.3, confirmed over ACP), claude and codex need their adapters, and Goose is offered');
    const first = await served();
    assert.equal((await agentOnVm()).bundle, first, 'the install did not record the bundle it installed');
    const upToDate = await until('My Machines saying its agent is up to date', updateIs('current'), goneOr(updateFailed));
    assert.deepEqual(upToDate.agentUpdate, { state: 'current', current: first, running: first });
    console.log(`    its agent is ${first.slice(0, 12)}, the bundle Koala serves, and My Machines says it is up to date`);

    console.log('[4] after the machine restarts, nobody logs in, and it connects again on its own');
    const before = joined.connectedAt;
    await ssh(vm, 'sudo systemctl reboot').catch(() => undefined);
    await until('the machine going offline', async () => { const found = await mine(); return found?.online ? waiting(`${NAME} is still online`) : true; }, gone);
    const back = await until('the machine coming back', async () => {
      const found = await mine();
      return found?.online && found.connectedAt !== before ? found : waiting(!found ? `${NAME} is not listed` : `${found.online ? 'online' : 'offline'}, connected at ${found.connectedAt}`);
    }, gone);
    console.log(`    back at ${back.connectedAt}, with nobody signed in`);

    console.log('[5] Install adapter installs Claude Code\'s ACP adapter, the build dependencies.pins.json pins, on the machine, which then finds it');
    const answer = await http.post(`/mesh/local-agents/${back.id}/agents/claude/install`, {});
    assert.equal(answer.status, 200, JSON.stringify(answer.data));
    assert.equal((answer.data as { ok: boolean; output: string }).ok, true, (answer.data as { output: string }).output);
    const claude = await until<Agent>('claude being looked at again', async () => {
      const agent = (await mine())?.agents.find((candidate) => candidate.id === 'claude');
      return agent && agent.state !== 'needs-adapter' && agent.state !== 'checking' ? agent : waiting(`claude is ${agent?.state ?? 'not listed'}`);
    }, gone);
    assert.equal(claude.state, 'ready', `the adapter installed but ${claude.state}: ${claude.reason ?? ''}`);
    console.log(`    claude ready through its adapter${claude.version ? ` (${claude.version})` : ''}`);

    console.log(`[6] an agent from before machines joined through root (${BEFORE_SELF_UPDATE.slice(0, 9)}) cannot reach the Koala: it says to run the command again, and My Machines shows the machine offline`);
    const old = agentBefore(BEFORE_SELF_UPDATE);
    await ssh(vm, 'cat > /tmp/old-agent.tgz', old.toString('base64'));
    await onVm(`systemctl --user stop koala-machine && rm -rf ${AGENT_DIR} && mkdir -p ${AGENT_DIR} && base64 -d /tmp/old-agent.tgz | tar -xz -C ${AGENT_DIR} && cd ${AGENT_DIR} && PATH="$(dirname ${NODE_ON_VM}):$PATH" npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error >/dev/null && systemctl --user start koala-machine`);
    const tooOld = await until('My Machines showing the machine offline', async () => { const found = await mine(); return found?.online === false ? found : waiting(!found ? `${NAME} is not listed` : `${NAME} is still online`); }, gone);
    const oldSaid = await until('the old agent saying what to do', async () => {
      const log = await onVm('journalctl --user -u koala-machine --no-pager -o cat -n 40 2>/dev/null || true');
      return /run the command from My Machines/.test(log) ? log : waiting(`the last journal line is '${(log.trim().split('\n').pop() ?? '').slice(0, 200)}'`);
    }, gone);
    assert.equal((await agentOnVm()).bundle, 'none');
    console.log(`    offline; it said: ${oldSaid.split('\n').find((line) => /run the command from My Machines/.test(line))?.trim()}`);

    console.log('[7] running the command again with --yes installs Codex\'s adapter from the script, and replaces the machine rather than adding a second');
    const remade = await http.post('/mesh/local-agents/join-code', {});
    assert.equal(remade.status, 201, JSON.stringify(remade.data));
    const again = (await ssh(vm, `${(remade.data as { command: string }).command} --yes --no-cluster`)).replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(again, /✓ Codex[^\n]*, through @agentclientprotocol\/codex-acp/, again);
    const rejoined = await until('the machine connecting again', async () => {
      const found = (await machines()).filter((machine) => machine.name === NAME);
      return found.length === 1 && found[0]!.online && found[0]!.connectedAt !== tooOld.connectedAt ? found[0]! : waiting(`${found.length} machines named ${NAME}${found[0] ? `, ${found[0].online ? 'online' : 'offline'}, connected at ${found[0].connectedAt}` : ''}`);
    }, gone);
    assert.equal(rejoined.id, back.id);
    const codex = await until<Agent>('codex showing ready', async () => { const codexNow = (await mine())?.agents.find((agent) => agent.id === 'codex'); return codexNow?.state === 'ready' ? codexNow : waiting(`codex is ${codexNow?.state ?? 'not listed'}`); }, gone);
    console.log(`    codex ready through its adapter${codex.version ? ` (${codex.version})` : ''}; still one machine, ${rejoined.id}`);
    assert.deepEqual((await until('its agent up to date again', updateIs('current'), goneOr(updateFailed))).agentUpdate, { state: 'current', current: first, running: first });
    console.log('    the command installed the current agent in place of the old one, and it is up to date');

    console.log('[8] Koala names a bundle its download does not match: the agent refuses it, keeps running as it is, and My Machines says why');
    const installedNow = await agentOnVm();
    const named = 'f'.repeat(64);
    await stack.exec('instance', `printf '%s  machine-agent.tgz\\n' ${named} > /app/apps/backend/data/machine-agent/machine-agent.tgz.sha256`);
    await onVm('systemctl --user restart koala-machine');
    const refused = await until('My Machines saying the update failed', updateIs('failed'), gone);
    assert.equal(refused.agentUpdate?.current, named);
    assert.equal(refused.agentUpdate?.running, first);
    assert.match(refused.agentUpdate?.reason ?? '', /the agent Koala sent is not the one it named \(its sha256 is [0-9a-f]{12}, Koala named f{12}\)/);
    const kept = await agentOnVm();
    assert.equal(kept.bundle, first, 'the refused update changed the installed agent');
    assert.notEqual(kept.pid, installedNow.pid, 'the agent was not restarted to connect again');
    await sleep(10_000);
    const settled = await agentOnVm();
    assert.equal(settled.active, 'active');
    assert.equal(settled.pid, kept.pid, 'the agent stopped after refusing the update');
    assert.equal(await onVm(`test -e ${AGENT_DIR}.next && echo left || echo clean`), 'clean');
    console.log(`    "${refused.agentUpdate?.reason}"; the agent stays ${first.slice(0, 12)}, still running as pid ${kept.pid}`);

    console.log('[9] a chat turn on the machine holds a session open on gemini when Koala is updated and serves a newer agent: the agent keeps the session and waits, and My Machines says what it waits for');
    const held = await http.post('/conversations', { title: 'A session held through an update' });
    assert.ok(held.status < 300, JSON.stringify(held.data));
    const heldId = (held.data as { id: string }).id;
    const gemini = `machine:${rejoined.id}:gemini`;
    assert.equal((await http.patch(`/conversations/${heldId}`, { modelId: gemini })).status, 200);
    const holding = await http.post('/engine/runs', { agent: 'koala', message: `${HOLD_SESSION}, please.`, conversationId: heldId, modelId: gemini });
    assert.equal(holding.status, 201, JSON.stringify(holding.data));
    const heldRun = (holding.data as { runId: string }).runId;
    await until('the session holding on the machine', async () => { const held = await onVm('test -e ~/koala-held && echo held || echo not'); return held === 'held' ? true : waiting(`the hold marker says ${held}`); }, gone);
    await stack.exec('instance', 'sed -i \'s/"version": "1.0.0"/"version": "1.0.1-machine-live"/\' /app/apps/local-agent/package.json');
    await stack.restart('instance');
    const newer = await served();
    assert.notEqual(newer, first);
    const seen = new Set<string>();
    const holdingUp = await until('My Machines saying the newer agent waits for the session', updateIs('waiting', seen), goneOr(updateFailed));
    assert.equal(holdingUp.agentUpdate?.current, newer);
    assert.ok(holdingUp.agentUpdate?.busyWith?.includes('a session of gemini'), JSON.stringify(holdingUp.agentUpdate));
    await sleep(10_000);
    assert.equal((await mine())?.agentUpdate?.state, 'waiting');
    assert.equal((await agentOnVm()).bundle, first, 'the agent updated while a session was open');
    console.log(`    waiting, busy with ${holdingUp.agentUpdate?.busyWith?.join(', ')}; still ${first.slice(0, 12)}`);

    console.log('[10] the run is terminated, so it never closes its own session: Koala hears it closed and tells the machine, which closes the session, stops taking work, finds itself idle, updates itself and comes back as its service on the newer agent, up to date');
    await stack.terminate(heldRun, 'machine-live ends the run without its ending');
    const updated = await until('the machine on the newer agent', updateIs('current', seen, newer), goneOr(updateFailed));
    assert.deepEqual(updated.agentUpdate, { state: 'current', current: newer, running: newer });
    const after = await agentOnVm();
    assert.equal(after.bundle, newer);
    assert.equal(after.active, 'active');
    assert.notEqual(after.pid, kept.pid, 'the service is still the process that ran before the update');
    assert.equal(await onVm(`cat ${AGENT_DIR}.previous/bundle.sha256`), first, 'the agent before the update was not kept to go back to');
    const version = JSON.parse(await onVm(`${NODE_ON_VM} ${AGENT_DIR}/agent.mjs version`)) as { bundle: string; version: string };
    assert.deepEqual(version, { bundle: newer, version: '1.0.1-machine-live' });
    assert.equal(await onVm(`test -e ${AGENT_DIR}.next && echo left || echo clean`), 'clean');
    console.log(`    states seen: ${[...seen].join(' → ')}; now ${newer.slice(0, 12)} (1.0.1-machine-live) as pid ${after.pid}, the one before kept in ${AGENT_DIR}.previous`);
    const journal = await onVm('journalctl --user -u koala-machine --no-pager -o cat 2>/dev/null | grep -E "ended, so its|updating this machine|is in place" || true');
    if (journal) console.log(journal.split('\n').map((line) => `      ${line}`).join('\n'));
    assert.equal((await http.delete(`/conversations/${heldId}`)).status < 300, true);

    console.log('[11] a chat on its gemini runs on the updated agent: the large message reaches it through the encrypted, offloaded payloads, and the next turn continues the session');
    const api: Api = async (method, path, body) => {
      const answer = await http.request({ method, url: path, ...(body === undefined ? {} : { data: body }) });
      return { status: answer.status, data: answer.data };
    };
    const said = await chatsOnTheMachine(api, rejoined.id);
    console.log(said.map((line) => `    ${line}`).join('\n'));

    console.log('[12] removing it on My Machines removes it at root, which tells the machine: its agent stops, deletes its token and its service, and the Koala forgets it and deletes the project it was added with');
    const project = await projectOf(rejoined.id);
    assert.ok(project, 'the machine was added without a project');
    assert.equal((await http.delete(`/mesh/local-agents/${rejoined.id}`)).status, 200);
    const stopped = await until('the agent stopping', async () => {
      const state = (await ssh(vm!, 'systemctl --user is-active koala-machine; test -e ~/.config/koala/machine.json && echo token-kept || echo token-gone; test -e ~/.config/systemd/user/koala-machine.service && echo unit-kept || echo unit-gone').catch((err: { stdout?: string }) => err.stdout ?? '')).trim();
      return /^(inactive|failed|unknown)/.test(state) ? state : waiting(`the agent says '${state.split('\n').join(', ').slice(0, 200)}'`);
    }, gone);
    assert.match(stopped, /token-gone/, stopped);
    assert.match(stopped, /unit-gone/, stopped);
    await until('its project deleted', async () => { const left = await projectOf(rejoined.id); return left ? waiting(`project ${left.id} is still there`) : true; }, gone);
    assert.equal(await mine(), undefined, 'it is still listed');
    console.log(`    ${stopped.split('\n').join(', ')}; its project and listing gone`);

    console.log('machine live — PASS');
  }
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
