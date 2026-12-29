import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverAgents, manualAgentsFrom, NO_AGENT_SETTINGS, onPath, systemDeps, type DiscoveryDeps, type FoundAgent } from './agent-discovery.js';
import { confined } from './confinement.js';
import { probeAcp } from './acp-session.js';
import { present } from './file-present.js';
import type { AgentScript } from './acp-script-agent.js';

const AGENT = fileURLToPath(new URL('./acp-script-agent.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');
const REPOSITORY = fileURLToPath(new URL('../../..', import.meta.url));

let dir: string;
let bin: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'agent-discovery-'));
  bin = path.join(dir, 'bin');
  await rm(bin, { recursive: true, force: true });
  await import('node:fs/promises').then((fs) => fs.mkdir(bin));
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const executable = async (name: string, body: string) => {
  const file = path.join(bin, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`);
  await chmod(file, 0o755);
  return file;
};

const acpAgent = async (name: string, script: AgentScript) => {
  const scriptPath = path.join(dir, `${name}.json`);
  await writeFile(scriptPath, JSON.stringify(script));
  return executable(name, `exec "${process.execPath}" --import "${TSX}" "${AGENT}" "${scriptPath}"`);
};

const inHome = (place: string) => (place.startsWith('~/') ? path.join(dir, 'home', place.slice(2)) : place);

const deps = (): DiscoveryDeps => ({
  which: (command) => onPath(inHome(command), bin),
  exists: (place) => present(inHome(place)),
  refused: async () => undefined,
  reach: () => ({ hidden: [], writable: [] }),
  probe: (launch, agent) => probeAcp(launch, dir, { agent, confined: (reach) => confined({ ...reach, keeps: [...(reach.keeps ?? []), REPOSITORY] }) }),
});

describe('finding the agents on a machine', () => {
  it('finds nothing in the way of running agents inside bubblewrap where it works', async () => {
    expect(await systemDeps(dir, probeAcp, bin).refused()).toBeUndefined();
  });

  it('confirms an agent by asking it over ACP, and names it as it names itself', async () => {
    await acpAgent('gemini', { name: 'gemini-cli', version: '0.9.1', turns: [] });
    const reports: FoundAgent[][] = [];
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS,(agents) => reports.push(agents));
    expect(found.agents).toEqual([{ id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: path.join(bin, 'gemini'), args: ['--acp'], name: 'gemini-cli', version: '0.9.1', reason: undefined }, expect.objectContaining({ id: 'goose', state: 'needs-adapter' })]);
    expect(found.launches).toEqual({ gemini: { command: path.join(bin, 'gemini'), args: ['--acp'], hides: [] } });
    expect(reports[0]).toMatchObject([{ id: 'gemini', state: 'checking' }, { id: 'goose', state: 'needs-adapter' }]);
  });

  it('hands over how to launch an agent with every report that calls it ready, so a run sent at once finds it', async () => {
    await acpAgent('gemini', { name: 'gemini-cli', version: '0.9.1', turns: [] });
    const reports: { agents: FoundAgent[]; launches: Record<string, unknown> }[] = [];
    await discoverAgents(deps(), NO_AGENT_SETTINGS,(agents, launches) => reports.push({ agents, launches }));
    for (const report of reports) {
      for (const agent of report.agents.filter((entry) => entry.state === 'ready')) expect(report.launches[agent.id], `${agent.id} is ready without a launch`).toBeDefined();
    }
    expect(reports.at(-1)!.agents.some((agent) => agent.state === 'ready')).toBe(true);
  });

  it('reads the models an agent offers by opening a session without prompting it, and reports the one it starts on', async () => {
    await acpAgent('gemini', { name: 'gemini-cli', version: '0.9.1', models: { current: 'flash', available: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'pro', name: 'Gemini 3.8 Pro' }] }, turns: [] });
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents[0]).toMatchObject({ id: 'gemini', state: 'ready', model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'pro', name: 'Gemini 3.8 Pro' }] });
  });

  it('lists the models of an agent that signs in only once the person chose how it signs in', async () => {
    const methods = [{ id: 'oauth-personal', name: 'Log in with Google' }];
    await acpAgent('gemini', { name: 'gemini-cli', version: '0.9.1', signIn: { methods }, models: { current: 'flash', available: [{ id: 'flash', name: 'Gemini 3.8 Flash' }] }, turns: [] });
    const unchosen = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(unchosen.agents[0]).toMatchObject({ id: 'gemini', state: 'ready', signIn: methods });
    expect(unchosen.agents[0]?.noSession).toContain('Authentication required');
    expect(unchosen.agents[0]).not.toHaveProperty('models');
    const chosen = await discoverAgents(deps(), { manual: [], signIns: { gemini: 'oauth-personal' }, hiddenFolders: [] });
    expect(chosen.agents[0]).toMatchObject({ id: 'gemini', state: 'ready', signIn: methods, model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }] });
    expect(chosen.launches.gemini).toEqual({ command: path.join(bin, 'gemini'), args: ['--acp'], signIn: 'oauth-personal', hides: [] });
  });

  it('keeps an agent\'s own reason when it answers ACP initialize but cannot open a session to list models', async () => {
    await acpAgent('gemini', {
      name: 'gemini-cli',
      version: '0.61.0',
      noSession: { code: -32603, message: 'Internal error', data: { details: 'Gemini CLI is no longer supported for individuals; use Antigravity' } },
      turns: [],
    });
    await acpAgent('goose', {
      name: 'goose',
      version: '1.59.2',
      noSession: { code: -32603, message: 'Internal error', data: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      turns: [],
    });
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents).toMatchObject([
      {
        id: 'gemini',
        state: 'ready',
        noSession: 'Gemini CLI is no longer supported for individuals; use Antigravity',
      },
      {
        id: 'goose',
        state: 'ready',
        noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER',
      },
    ]);
    expect(found.agents[0]).not.toHaveProperty('models');
    expect(found.agents[1]).not.toHaveProperty('models');
  });

  it('says a CLI needs its ACP adapter when only the CLI is installed, and offers nothing to run', async () => {
    await executable('claude', 'exit 0');
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents).toEqual([{ id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp', reason: 'Claude Code is installed, but it speaks ACP through @agentclientprotocol/claude-agent-acp, which is not installed' }, { id: 'goose', title: 'Goose', state: 'needs-adapter', source: 'found', adapter: 'Goose', reason: 'Goose is not installed here, and Koala can install it' }]);
    expect(found.launches).toEqual({});
  });

  it('still runs Claude Code through the adapter under its old name, and prefers the current one', async () => {
    await executable('claude', 'exit 0');
    await acpAgent('claude-code-acp', { name: 'claude-code-acp', version: '0.16.2', turns: [] });
    expect((await discoverAgents(deps(), NO_AGENT_SETTINGS)).agents).toMatchObject([{ id: 'claude', state: 'ready', version: '0.16.2' }, { id: 'goose', state: 'needs-adapter' }]);
    await acpAgent('claude-agent-acp', { name: 'claude-agent-acp', version: '0.91.0', turns: [] });
    expect((await discoverAgents(deps(), NO_AGENT_SETTINGS)).agents).toMatchObject([{ id: 'claude', state: 'ready', version: '0.91.0', command: path.join(bin, 'claude-agent-acp') }, { id: 'goose', state: 'needs-adapter' }]);
  });

  it('says Antigravity needs Google\'s ACP server when it is set up here but the server is not installed', async () => {
    await mkdir(path.join(dir, 'home', '.gemini', 'antigravity-acp'), { recursive: true });
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents).toEqual([{ id: 'antigravity', title: 'Antigravity', state: 'needs-adapter', source: 'found', adapter: "Google's Antigravity ACP server", reason: "Antigravity is set up here, but Koala reaches it through Google's Antigravity ACP server, which is not installed" }, { id: 'goose', title: 'Goose', state: 'needs-adapter', source: 'found', adapter: 'Goose', reason: 'Goose is not installed here, and Koala can install it' }]);
    expect(found.launches).toEqual({});
  });

  it('says Antigravity needs Google\'s ACP server when only its agy command is installed', async () => {
    await executable('agy', 'exit 0');
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents[0]).toEqual({ id: 'antigravity', title: 'Antigravity', state: 'needs-adapter', source: 'found', adapter: "Google's Antigravity ACP server", reason: "Antigravity is installed, but it speaks ACP through Google's Antigravity ACP server, which is not installed" });
  });

  it('says Antigravity needs Google\'s ACP server when agy\'s own folder is all that is set up', async () => {
    await mkdir(path.join(dir, 'home', '.gemini', 'antigravity'), { recursive: true });
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents[0]).toMatchObject({ id: 'antigravity', state: 'needs-adapter', reason: "Antigravity is set up here, but Koala reaches it through Google's Antigravity ACP server, which is not installed" });
  });

  it('runs Antigravity from where Install adapter put Google\'s server', async () => {
    const home = path.join(dir, 'home', '.local', 'share', 'koala', 'agents', 'antigravity-acp');
    await mkdir(home, { recursive: true });
    const scriptPath = path.join(dir, 'agy.json');
    await writeFile(scriptPath, JSON.stringify({ name: 'antigravity', version: '1.4.0', turns: [] }));
    await writeFile(path.join(home, 'agy_acp_server.par'), `#!/bin/sh\nexec "${process.execPath}" --import "${TSX}" "${AGENT}" "${scriptPath}"\n`);
    await chmod(path.join(home, 'agy_acp_server.par'), 0o755);
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents).toMatchObject([{ id: 'antigravity', state: 'ready', command: path.join(home, 'agy_acp_server.par') }, { id: 'goose', state: 'needs-adapter' }]);
  });

  it('keeps a program that does not answer as an ACP agent out of what runs, saying why', async () => {
    await executable('goose', 'echo "goose: unknown command acp" >&2; exit 3');
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents[0]).toMatchObject({ id: 'goose', state: 'not-answering' });
    expect(found.agents[0]?.reason).toContain('without answering as an ACP agent');
    expect(found.launches).toEqual({});
  });

  it('runs an agent added by hand in place of a known one, and reports one that is not there', async () => {
    const custom = await acpAgent('my-gemini', { name: 'gemini-cli', version: '1.0.0', turns: [] });
    await acpAgent('gemini', { name: 'gemini-cli', version: '0.9.1', turns: [] });
    const found = await discoverAgents(deps(), { manual: [{ id: 'gemini', title: 'My Gemini', command: custom, args: ['--fast'] }, { id: 'agy', command: '/nowhere/agy_acp_server.par', args: [] }], signIns: {}, hiddenFolders: [] });
    expect(found.agents).toEqual([
      { id: 'goose', title: 'Goose', state: 'needs-adapter', source: 'found', adapter: 'Goose', reason: 'Goose is not installed here, and Koala can install it' },
      expect.objectContaining({ id: 'gemini', title: 'My Gemini', state: 'ready', source: 'by-hand', args: ['--fast'], version: '1.0.0' }),
      expect.objectContaining({ id: 'agy', state: 'not-answering', source: 'by-hand', reason: '/nowhere/agy_acp_server.par is not on this machine' }),
    ]);
    expect(Object.keys(found.launches)).toEqual(['gemini']);
  });

  it('offers only Goose, which Koala installs whole, on a machine with none of them', async () => {
    expect(await discoverAgents(deps(), NO_AGENT_SETTINGS)).toEqual({ agents: [{ id: 'goose', title: 'Goose', state: 'needs-adapter', source: 'found', adapter: 'Goose', reason: 'Goose is not installed here, and Koala can install it' }], launches: {} });
  });

  it('runs Claude Code\'s adapter, Codex\'s adapter and Goose from where Koala installed them', async () => {
    const agents = path.join(dir, 'home', '.local', 'share', 'koala', 'agents');
    const placed = async (file: string, name: string) => {
      await mkdir(path.dirname(path.join(agents, file)), { recursive: true });
      const scriptPath = path.join(dir, `${name}.json`);
      await writeFile(scriptPath, JSON.stringify({ name, version: '1.0.0', turns: [] }));
      await writeFile(path.join(agents, file), `#!/bin/sh\nexec "${process.execPath}" --import "${TSX}" "${AGENT}" "${scriptPath}"\n`);
      await chmod(path.join(agents, file), 0o755);
    };
    await executable('claude', 'exit 0');
    await executable('codex', 'exit 0');
    await placed('claude-agent-acp/claude-agent-acp', 'claude-agent-acp');
    await placed('codex-acp/node_modules/.bin/codex-acp', 'codex-acp');
    await placed('goose/goose', 'goose');
    const found = await discoverAgents(deps(), NO_AGENT_SETTINGS);
    expect(found.agents).toMatchObject([
      { id: 'claude', state: 'ready', command: path.join(agents, 'claude-agent-acp', 'claude-agent-acp') },
      { id: 'codex', state: 'ready', command: path.join(agents, 'codex-acp', 'node_modules', '.bin', 'codex-acp') },
      { id: 'goose', state: 'ready', command: path.join(agents, 'goose', 'goose'), args: ['acp'] },
    ]);
  });
});

describe('agents added by hand', () => {
  it('keeps well-formed entries and drops the rest', () => {
    expect(manualAgentsFrom([
      { id: 'antigravity', title: ' Antigravity ', command: ' /opt/agy/agy_acp_server.par ', args: ['--uid=', 3] },
      { id: 'Bad Id', command: 'x' },
      { id: 'nocommand' },
      'nonsense',
    ])).toEqual([{ id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] }]);
    expect(manualAgentsFrom(undefined)).toEqual([]);
  });
});
