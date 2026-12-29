import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { agentSettingsOf, NO_AGENT_SETTINGS, reportAgents, systemDeps, type AgentsReport, type DiscoveryDeps } from './agent-discovery.js';

describe('where a machine looks for its coding agents', () => {
  it('looks only in the folders it is given, not the PATH it runs with, and asks each agent as itself in an empty folder of its own, so a check shows it none of the machine\'s work', async () => {
    const folder = path.join(mkdtempSync(path.join(tmpdir(), 'agent-discovery-unit-')), 'koala');
    const probed: { command: string; cwd: string; agent: string | undefined; holds: string[] }[] = [];
    const deps = systemDeps(folder, async (launch, cwd, start) => {
      probed.push({ command: launch.command, cwd, agent: start.agent, holds: readdirSync(cwd) });
      return { identity: { name: 'node' }, signIn: [] };
    }, `/koala-test-nowhere:${path.dirname(process.execPath)}`);
    expect(await deps.which('sh')).toBeUndefined();
    expect(await deps.which(path.basename(process.execPath))).toBe(process.execPath);
    await deps.probe({ command: process.execPath, args: [] }, 'goose');
    expect(probed).toMatchObject([{ command: process.execPath, agent: 'goose', holds: [] }]);
    expect(path.dirname(probed[0]!.cwd)).toBe(folder);
    expect(readdirSync(folder)).toEqual([]);
  });
});

describe('what Koala answers when asked for the agents added by hand and how each signs in', () => {
  it('takes the agents it names and the sign-in chosen for each, and fails with Koala\'s reason when it could not read them', () => {
    expect(agentSettingsOf({ manual: [{ id: 'agy', command: '/opt/agy/agy' }], signIns: { antigravity: 'oauth-personal', Bad: 'x', gemini: 3 } }))
      .toEqual({ manual: [{ id: 'agy', command: '/opt/agy/agy', args: [] }], signIns: { antigravity: 'oauth-personal' } });
    expect(agentSettingsOf({ manual: [{ id: 'mine', command: '/opt/mine', signInFolder: ' ~/.mine ' }, { id: 'other', command: '/opt/other', signInFolder: 3 }] }).manual)
      .toEqual([{ id: 'mine', command: '/opt/mine', args: [], signInFolder: '~/.mine' }, { id: 'other', command: '/opt/other', args: [] }]);
    expect(agentSettingsOf({})).toEqual({ manual: [], signIns: {} });
    expect(() => agentSettingsOf({ error: 'the machines collection could not be read' })).toThrow('Koala could not say which agents were added to this machine by hand or how they sign in: the machines collection could not be read');
  });
});

const gemini: DiscoveryDeps = {
  which: async (command) => (command === 'gemini' ? '/usr/bin/gemini' : undefined),
  exists: async () => false,
  refused: async () => undefined,
  probe: async () => ({ identity: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.61.0' }, signIn: [] }),
};

async function reported(deps: DiscoveryDeps, notSetUp: () => Promise<string | undefined>): Promise<AgentsReport[]> {
  const told: AgentsReport[] = [];
  await reportAgents(deps, NO_AGENT_SETTINGS, notSetUp, (report) => { told.push(report); });
  return told;
}

describe('a machine reporting its coding agents', () => {
  it('reports the agents it finds, and nothing about setting them up when its last join set them up', async () => {
    const told = await reported(gemini, async () => undefined);
    expect(told.at(-1)).toEqual({ confined: true, agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })] });
  });

  it('starts none of its agents and says why when it cannot confine them, naming each it would have run', async () => {
    const why = 'bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo dnf install -y bubblewrap';
    const started: string[] = [];
    const launches: unknown[] = [];
    const told: AgentsReport[] = [];
    const settings = { manual: [{ id: 'mine', command: 'gemini', args: [] }], signIns: {} };
    const found = await reportAgents({ ...gemini, refused: async () => why, probe: async (launch) => { started.push(launch.command); throw new Error('started'); } }, settings, async () => undefined, (report, given) => { told.push(report); launches.push(given); });
    expect(started).toEqual([]);
    expect(told).toEqual([{ refused: why, agents: [
      expect.objectContaining({ id: 'gemini', state: 'refused', reason: why }),
      expect.objectContaining({ id: 'goose', state: 'needs-adapter' }),
      expect.objectContaining({ id: 'mine', state: 'refused', reason: why }),
    ] }]);
    expect(launches).toEqual([{}]);
    expect(found.launches).toEqual({});
  });

  it('gives an agent added by hand the sign-in folder the person named for it', async () => {
    const asked: unknown[] = [];
    await reportAgents({ ...gemini, probe: async (launch, agent) => { asked.push([agent, launch]); return { identity: { name: 'mine' }, signIn: [] }; } }, { manual: [{ id: 'mine', command: 'gemini', args: [], signInFolder: '~/.mine' }], signIns: {} }, async () => undefined, () => undefined);
    expect(asked).toContainEqual(['mine', { command: '/usr/bin/gemini', args: [], signInFolder: '~/.mine' }]);
    expect(asked).toContainEqual(['gemini', { command: '/usr/bin/gemini', args: ['--acp'] }]);
  });

  it('reports why its last join could not set them up, beside the agents it finds', async () => {
    const told = await reported(gemini, async () => 'Goose was not installed: the download is not the pinned build');
    expect(told.at(-1)).toEqual({ confined: true, agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })], notSetUp: 'Goose was not installed: the download is not the pinned build' });
  });

  it('reports why a coding agent opened no session alongside its ready state', async () => {
    const noSession: DiscoveryDeps = {
      ...gemini,
      probe: async () => ({
        identity: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.61.0' },
        signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }],
        noSession: 'Gemini CLI is no longer supported for individuals',
      }),
    };
    const told = await reported(noSession, async () => undefined);
    expect(told.at(-1)?.agents[0]).toMatchObject({
      id: 'gemini',
      state: 'ready',
      noSession: 'Gemini CLI is no longer supported for individuals',
    });
  });

  it('signs each agent in with the method chosen for it, both when asking it and in what runs it, and reports the methods it offers', async () => {
    const asked: unknown[] = [];
    const signsIn: DiscoveryDeps = {
      ...gemini,
      probe: async (launch) => {
        asked.push(launch);
        return { identity: { name: 'gemini-cli', version: '0.61.0' }, signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] };
      },
    };
    const launches: Record<string, unknown>[] = [];
    await reportAgents(signsIn, { manual: [], signIns: { gemini: 'oauth-personal' } }, async () => undefined, (_report, launched) => { launches.push(launched); });
    expect(asked).toEqual([{ command: '/usr/bin/gemini', args: ['--acp'], signIn: 'oauth-personal' }]);
    expect(launches.at(-1)).toEqual({ gemini: { command: '/usr/bin/gemini', args: ['--acp'], signIn: 'oauth-personal' } });
    const told = await reported(signsIn, async () => undefined);
    expect(told.at(-1)?.agents[0]).toMatchObject({ id: 'gemini', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] });
    expect(asked.at(-1)).toEqual({ command: '/usr/bin/gemini', args: ['--acp'] });
  });

  it('reports them as not set up, and why, when it cannot look for them', async () => {
    const broken: DiscoveryDeps = { ...gemini, which: async () => { throw new Error('PATH could not be read'); } };
    expect(await reported(broken, async () => undefined)).toEqual([{ confined: true, agents: [], notSetUp: 'Koala could not look for the coding agents here: PATH could not be read' }]);
  });
});
