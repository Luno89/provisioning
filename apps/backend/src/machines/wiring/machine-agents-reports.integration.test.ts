import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server as SocketServer } from 'socket.io';
import { describe, expect, it } from 'vitest';
import { runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { joinArgsOf } from '../../../../local-agent/src/join/args.js';
import { localJoinHost } from '../../../../local-agent/src/join/host.js';
import { joinPins } from '../../../../local-agent/src/join/pins.js';
import { joinRootStep, keepAgentsNotSetUp } from '../../../../local-agent/src/join/steps/join-root.js';
import type { JoinContext } from '../../../../local-agent/src/join/context.js';
import { agentSettingsOf, reportAgents, type DiscoveryDeps } from '../../../../local-agent/src/agent-discovery.js';
import { agentsNotSetUp } from '../../../../local-agent/src/machine-config.js';
import { testKeys } from '../../platform/testing/keys.js';
import { testDatabase } from '../../platform/lib/test-database.js';
import type { MongoDB } from '../../platform/lib/mongo-db.js';
import { runResourceOf } from '../../instances/lib/oidc.js';
import { machineAccessCheckedByServedRoot, machineSignInKey } from '../../instances/testing/registration-code.js';
import { machineClientOf } from '@koala/engine-core/root-client';
import { joiningRoot } from '../testing/joining-root.js';
import { MachineAccounts } from '../services/MachineAccounts.js';
import { machinesRouter } from '../routes/machines.js';
import { wireSockets, type SocketsWiringDeps } from './sockets.js';
import type { MachineService } from '../services/MachineService.js';
import { agentAccess, closedAfterEach, connectedSocket, until, quietAccountSides, onlineMachines, agentSockets } from '../testing/wiring-world.js';

const closers = closedAfterEach();

const keys = testKeys('machine-agents-reports-secret');

const finding = (...commands: string[]): DiscoveryDeps => ({
  which: async (command) => (commands.includes(command) ? `/usr/bin/${command}` : undefined),
  exists: async () => false,
  refused: async () => undefined,
  probe: async (launch) => ({ identity: { name: launch.command, title: launch.command }, signIn: [] }),
  reach: (hides) => ({ hidden: ['~/.ssh', ...hides], writable: ['~/.npm'] }),
});

async function listening(server: http.Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  closers.push(() => new Promise<void>((done) => { server.close(() => done()); }));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function wired(db: MongoDB, machines: SocketsWiringDeps['machines'], machineTokens: SocketsWiringDeps['machineTokens']): Promise<{ io: SocketServer; url: string }> {
  const server = http.createServer();
  const io = new SocketServer(server);
  closers.push(() => new Promise<void>((done) => { void io.close(() => done()); }));
  wireSockets(agentSockets({ io, db, payloadKey: keys.payload, dataKey: keys.data, machines, machineTokens }, 'bo'));
  return { io, url: await listening(server) };
}

const connected = (koalaUrl: string, token: string) => connectedSocket(`${koalaUrl}/agent`, closers, { token });

async function koala() {
  const db: MongoDB = await testDatabase();
  const { app, url: rootUrl, root } = await joiningRoot(db, closers);
  await db.instances.saveInstance({ id: 'inst-1', ownerId: 'bo', url: 'http://inst-1.test', createdAt: 'then', updatedAt: 'then', status: 'ready' });
  const accounts = new MachineAccounts({
    ...quietAccountSides(rootUrl),
    store: db.machines, clients: root.provider,
  });
  app.use(express.json());
  app.use('/api/machines', machinesRouter({ accounts, bundle: { path: async () => '/nowhere', sha256: async () => 'ab'.repeat(32) } }));
  const machines = onlineMachines(db.machines);
  const koalaUrl = (await wired(db, machines, machineAccessCheckedByServedRoot(rootUrl, 'inst-1'))).url;
  return { db, accounts, machines, rootUrl, koalaUrl };
}

async function machineHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), 'koala-agents-reports-'));
  closers.push(() => rm(home, { recursive: true, force: true }));
  return home;
}

const settingsEnv = (home: string) => ({ HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') });

async function joined(rootUrl: string, code: string, home: string): Promise<JoinContext> {
  const args = joinArgsOf([code, '--url', rootUrl, '--yes', '--folder', path.join(home, 'koala')]);
  const host = localJoinHost({ env: settingsEnv(home), machineRoot: path.join(home, 'machine'), user: { uid: 1000, name: 'bo', group: 'bo', home }, hostname: 'desk' });
  const ctx: JoinContext = { args, host, commands: { run: async () => { throw new Error('the join step runs no command'); } }, pins: joinPins(undefined), folder: path.join(home, 'koala'), agentDir: path.join(home, 'agent'), node: process.execPath, agentPath: '' };
  await runSteps([joinRootStep(rootUrl)], ctx, memoryReporter());
  return ctx;
}

async function reports(koalaUrl: string, ctx: JoinContext, home: string, deps: DiscoveryDeps): Promise<void> {
  const { rootUrl, deviceId, key } = ctx.joined!;
  const socket = await connected(koalaUrl, await machineClientOf({ rootUrl, deviceId, key }).token(runResourceOf('inst-1')));
  const settings = agentSettingsOf(await socket.emitWithAck('agents:settings', {}));
  await reportAgents(deps, settings, () => agentsNotSetUp(settingsEnv(home)), (report) => { socket.emit('agents:found', report); });
}

describe('a machine whose coding agents its join could not set up', () => {
  it('joins, and My Machines shows its coding agents as not set up and why, from the machine\'s own report, until a join sets them up', async () => {
    const { accounts, machines, rootUrl, koalaUrl } = await koala();
    const home = await machineHome();
    const first = await joined(rootUrl, (await accounts.createJoinCode('bo')).code, home);
    await keepAgentsNotSetUp(first, 'the ACP registry could not be reached');
    await reports(koalaUrl, first, home, finding('gemini'));
    const shown = await until(async () => (await machines.list('bo')).find((machine) => machine.agents[0]?.state === 'ready'));
    expect(shown).toMatchObject({ id: first.joined!.deviceId, agentsNotSetUp: 'the ACP registry could not be reached', agents: [{ id: 'gemini', state: 'ready' }, { id: 'goose', state: 'needs-adapter', reason: 'Goose is not installed here, and Koala can install it' }] });

    const again = await joined(rootUrl, (await accounts.createJoinCode('bo')).code, home);
    await reports(koalaUrl, again, home, finding('gemini', 'goose'));
    const after = await until(async () => (await machines.list('bo')).find((machine) => machine.id === again.joined!.deviceId && machine.agents.length === 2 && machine.agents.every((agent) => agent.state === 'ready')));
    expect(after.agents.map((agent) => agent.id)).toEqual(['gemini', 'goose']);
    expect(after).not.toHaveProperty('agentsNotSetUp');
  });

  it('shows why a machine runs none of its agents, from its own report, and that it runs them inside bubblewrap once it can', async () => {
    const { db, accounts, machines, rootUrl, koalaUrl } = await koala();
    const home = await machineHome();
    const ctx = await joined(rootUrl, (await accounts.createJoinCode('bo')).code, home);
    await reports(koalaUrl, ctx, home, { ...finding('gemini'), refused: async () => 'bubblewrap is not installed here' });
    const refused = await until(async () => (await machines.list('bo')).find((machine) => machine.agentsRefused));
    expect(refused).toMatchObject({ agentsRefused: 'bubblewrap is not installed here', agents: [{ id: 'gemini', state: 'refused' }, { id: 'goose', state: 'needs-adapter' }] });
    await reports(koalaUrl, ctx, home, finding('gemini'));
    const confined = await until(async () => (await machines.list('bo')).find((machine) => machine.agentsConfined && machine.agents[0]?.state === 'ready'));
    expect(confined).not.toHaveProperty('agentsRefused');
    expect(confined.agentsReach).toEqual({ hidden: ['~/.ssh'], writable: ['~/.npm'] });
    await db.machines.updateLocalAgentDevice(ctx.joined!.deviceId, { set: { hiddenFolders: ['~/clients'] } });
    await reports(koalaUrl, ctx, home, finding('gemini'));
    const hiding = await until(async () => (await machines.list('bo')).find((machine) => machine.agentsReach?.hidden.includes('~/clients')));
    expect(hiding).toMatchObject({ hiddenFolders: ['~/clients'], agentsReach: { hidden: ['~/.ssh', '~/clients'], writable: ['~/.npm'] } });
  });

  it('keeps why a coding agent opened no session on the machine, and clears it once a later report names its models', async () => {
    const { accounts, machines, rootUrl, koalaUrl } = await koala();
    const home = await machineHome();
    const joinedMachine = await joined(rootUrl, (await accounts.createJoinCode('bo')).code, home);
    const failedSession: DiscoveryDeps = {
      ...finding(),
      which: async (command) => (command === 'goose' ? '/usr/bin/goose' : undefined),
      exists: async () => false,
      refused: async () => undefined,
      probe: async () => ({
        identity: { name: 'goose', version: '1.59.2' },
        signIn: [{ id: 'goose-provider', name: 'Configure Provider' }],
        noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
      }),
    };
    await reports(koalaUrl, joinedMachine, home, failedSession);
    const before = await until(async () => (await machines.list('bo')).find((machine) => machine.agents[0]?.state === 'ready'));
    expect(before.agents[0]).toMatchObject({
      id: 'goose',
      state: 'ready',
      noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
    });

    const configured: DiscoveryDeps = {
      ...failedSession,
      probe: async () => ({
        identity: { name: 'goose', version: '1.59.2' },
        signIn: [{ id: 'goose-provider', name: 'Configure Provider' }],
        models: { configId: 'model', current: 'sonnet', available: [{ id: 'sonnet', name: 'Claude Sonnet' }] },
      }),
    };
    await reports(koalaUrl, joinedMachine, home, configured);
    const after = await until(async () => (await machines.list('bo')).find((machine) => machine.agents[0]?.models?.length === 1));
    expect(after.agents[0]).not.toHaveProperty('noSession');
  });

  it('hands the machine how the person chose each agent signs in, which the machine signs it in with, and shows the ways it offers', async () => {
    const { db, accounts, machines, rootUrl, koalaUrl } = await koala();
    const home = await machineHome();
    const joinedMachine = await joined(rootUrl, (await accounts.createJoinCode('bo')).code, home);
    const asked: unknown[] = [];
    const signsIn: DiscoveryDeps = {
      ...finding(),
      which: async (command) => (command === 'gemini' ? '/usr/bin/gemini' : undefined),
      exists: async () => false,
      refused: async () => undefined,
      probe: async (launch) => {
        asked.push(launch);
        return { identity: { name: 'gemini-cli' }, signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] };
      },
    };
    await db.machines.updateLocalAgentDevice(joinedMachine.joined!.deviceId, { set: { agentSignIns: { gemini: 'oauth-personal' } } });
    await reports(koalaUrl, joinedMachine, home, signsIn);
    expect(asked).toEqual([{ command: '/usr/bin/gemini', args: ['--acp'], signIn: 'oauth-personal', hides: [] }]);
    const shown = await until(async () => (await machines.list('bo')).find((machine) => machine.agents[0]?.state === 'ready'));
    expect(shown.agentSignIns).toEqual({ gemini: 'oauth-personal' });
    expect(shown.agents[0]).toMatchObject({ id: 'gemini', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] });
  });

  it('records a machine\'s reports in the order it sent them, so an older one never lands over a newer', async () => {
    const db: MongoDB = await testDatabase();
    await db.machines.saveLocalAgentDevice({ id: 'desk', ownerId: 'bo', name: 'desk', rootDir: '/home/bo/koala', createdAt: new Date().toISOString(), signIn: machineSignInKey() });
    const access = await agentAccess(db, { id: 'inst-1', ownerId: 'bo' });
    let releaseFirst: () => void = () => undefined;
    const recorded: unknown[] = [];
    const machines = {
      seen: async () => undefined, recordAgentBundle: async () => undefined, currentBundle: async () => undefined, recordAgentUpdate: async () => undefined, agentSettings: async () => ({ manual: [], signIns: {} }),
      recordAgents: async (_deviceId: string, report: unknown) => {
        recorded.push(report);
        if (recorded.length === 1) await new Promise<void>((done) => { releaseFirst = done; });
      },
    } as unknown as Pick<MachineService, 'seen' | 'recordAgents' | 'agentSettings' |'recordAgentBundle' | 'recordAgentUpdate' | 'currentBundle'>;
    const { io, url } = await wired(db, machines, access.machineTokens);
    let arrived = 0;
    io.of('/agent').on('connection', (socket) => { socket.on('agents:found', () => { arrived += 1; }); });
    const socket = await connected(url, await access.token('desk'));
    socket.emit('agents:found', { agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'checking', source: 'found' }] });
    socket.emit('agents:found', { agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found' }] });
    await until(() => (arrived === 2 ? true : undefined));
    expect(recorded).toHaveLength(1);
    releaseFirst();
    await until(() => (recorded.length === 2 ? true : undefined));
    expect(recorded.map((report) => (report as { agents: { state: string }[] }).agents[0]!.state)).toEqual(['checking', 'ready']);
  });
});
