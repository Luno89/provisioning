import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import type { Processes } from '@koala/engine-core/processes';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { BWRAP } from './confinement.js';
import { INSTALLS } from './confinement-problem.js';
import { packageFamilyOf } from './package-family.js';
import { agentSettingsOf, hidesOf, NO_AGENT_SETTINGS, reportAgents, systemDeps, type AgentsReport, type DiscoveryDeps } from './agent-discovery.js';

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

  const never = async (): Promise<never> => { throw new Error('no agent is asked here'); };

  it('starts agents only where bubblewrap really made a sandbox, and otherwise says how this very system gets it', async () => {
    const working = recordingProcesses((run) => (run.args[0] === '--version' ? { stdout: 'bubblewrap 0.11.0\n' } : {}));
    const on = (processes: Processes) => systemDeps('/nowhere', never, undefined, { platform: 'linux', home: '/home/ada', env: {}, processes }).refused();
    expect(await on(working)).toBeUndefined();
    expect(working.ran.map(({ command }) => command)).toEqual([BWRAP, BWRAP]);

    const family = packageFamilyOf(readFileSync('/etc/os-release', 'utf8'));
    const refused = await on(recordingProcesses(() => undefined));
    expect(refused).toContain('bubblewrap is not installed here');
    expect(refused).toContain(family === 'none' ? 'Install your system\'s bubblewrap package' : INSTALLS[family]);
  });

  it('says what of this home an agent never sees, what the person hid among it, and where it may write', () => {
    const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'agent-discovery-unit-')));
    for (const folder of ['.kube', '.npm', 'clients']) mkdirSync(path.join(home, folder));
    const reach = systemDeps('/nowhere', never, undefined, { platform: 'linux', home, env: {}, processes: recordingProcesses(() => undefined) }).reach(['~/clients']);
    expect(reach.hidden).toEqual(expect.arrayContaining(['~/.kube', '~/clients']));
    expect(reach.writable).toEqual(['~/.npm']);
  });
});

describe('what Koala answers when asked for the agents added by hand and how each signs in', () => {
  it('takes the agents it names and the sign-in chosen for each, and fails with Koala\'s reason when it could not read them', () => {
    expect(agentSettingsOf({ manual: [{ id: 'agy', command: '/opt/agy/agy' }], signIns: { antigravity: 'oauth-personal', Bad: 'x', gemini: 3 }, hiddenFolders: ['~/clients'] }))
      .toEqual({ manual: [{ id: 'agy', command: '/opt/agy/agy', args: [] }], signIns: { antigravity: 'oauth-personal' }, hiddenFolders: ['~/clients'] });
    expect(agentSettingsOf({ manual: [{ id: 'mine', command: '/opt/mine', signInFolder: ' ~/.mine ' }, { id: 'other', command: '/opt/other', signInFolder: 3 }], hiddenFolders: [] }).manual)
      .toEqual([{ id: 'mine', command: '/opt/mine', args: [], signInFolder: '~/.mine' }, { id: 'other', command: '/opt/other', args: [] }]);
    expect(agentSettingsOf({ hiddenFolders: [] })).toEqual({ manual: [], signIns: {}, hiddenFolders: [] });
    expect(() => agentSettingsOf({ error: 'the machines collection could not be read' })).toThrow('Koala could not say which agents were added to this machine by hand, how they sign in or which folders are hidden: the machines collection could not be read');
  });

  it('is not taken as hiding nothing when it does not say which folders the person hid', () => {
    for (const hiddenFolders of [undefined, '~/clients', ['~/clients', 3]]) expect(() => agentSettingsOf({ manual: [], signIns: {}, hiddenFolders })).toThrow('Koala did not say which folders of this machine are hidden');
  });
});

describe('what no agent but its own reaches', () => {
  it('is each folder the person hid and each sign-in folder they named for an agent added by hand, leaving out one that agent may not have', () => {
    const mine = (id: string, signInFolder?: string) => ({ id, command: id, args: [], ...(signInFolder ? { signInFolder } : {}) });
    expect(hidesOf({ manual: [mine('mine', '~/.mine'), mine('wide', '~'), mine('system', '/usr'), mine('none')], signIns: {}, hiddenFolders: ['~/clients'] }, {}, '/home/ada')).toEqual(['~/clients', '~/.mine']);
  });
});

const gemini: DiscoveryDeps = {
  which: async (command) => (command === 'gemini' ? '/usr/bin/gemini' : undefined),
  exists: async () => false,
  refused: async () => undefined,
  probe: async () => ({ identity: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.61.0' }, signIn: [] }),
  reach: (hides) => ({ hidden: ['~/.ssh', ...hides], writable: ['~/.npm'] }),
};
const REACH = { hidden: ['~/.ssh'], writable: ['~/.npm'] };

async function reported(deps: DiscoveryDeps, notSetUp: () => Promise<string | undefined>): Promise<AgentsReport[]> {
  const told: AgentsReport[] = [];
  await reportAgents(deps, NO_AGENT_SETTINGS, notSetUp, (report) => { told.push(report); });
  return told;
}

describe('a machine reporting its coding agents', () => {
  it('reports the agents it finds, and nothing about setting them up when its last join set them up', async () => {
    const told = await reported(gemini, async () => undefined);
    expect(told.at(-1)).toEqual({ confined: true, reach: REACH, agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })] });
  });

  it('says what of the home is hidden and writable there with what the person hid, and starts every agent with those folders hidden', async () => {
    const asked: (readonly string[] | undefined)[] = [];
    const told: AgentsReport[] = [];
    const settings = { manual: [{ id: 'mine', command: 'gemini', args: [], signInFolder: '~/.mine' }], signIns: { gemini: 'oauth' }, hiddenFolders: ['~/clients'] };
    const found = await reportAgents({ ...gemini, probe: async (launch) => { asked.push(launch.hides); return { identity: { name: 'x' }, signIn: [] }; } }, settings, async () => undefined, (report) => { told.push(report); });
    const hides = ['~/clients', '~/.mine'];
    for (const report of told) expect(report.reach).toEqual({ hidden: ['~/.ssh', ...hides], writable: ['~/.npm'] });
    expect(asked).toEqual([hides, hides]);
    expect(Object.values(found.launches).map((launch) => launch.hides)).toEqual([hides, hides]);
  });

  it('starts none of its agents and says why when it cannot confine them, naming each it would have run', async () => {
    const why = 'bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo dnf install -y bubblewrap';
    const started: string[] = [];
    const launches: unknown[] = [];
    const told: AgentsReport[] = [];
    const settings = { manual: [{ id: 'mine', command: 'gemini', args: [] }], signIns: {}, hiddenFolders: [] };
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
    await reportAgents({ ...gemini, probe: async (launch, agent) => { asked.push([agent, launch]); return { identity: { name: 'mine' }, signIn: [] }; } }, { manual: [{ id: 'mine', command: 'gemini', args: [], signInFolder: '~/.mine' }], signIns: {}, hiddenFolders: [] }, async () => undefined, () => undefined);
    expect(asked).toContainEqual(['mine', { command: '/usr/bin/gemini', args: [], signInFolder: '~/.mine', hides: ['~/.mine'] }]);
    expect(asked).toContainEqual(['gemini', { command: '/usr/bin/gemini', args: ['--acp'], hides: ['~/.mine'] }]);
  });

  it('reports why its last join could not set them up, beside the agents it finds', async () => {
    const told = await reported(gemini, async () => 'Goose was not installed: the download is not the pinned build');
    expect(told.at(-1)).toEqual({ confined: true, reach: REACH, agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })], notSetUp: 'Goose was not installed: the download is not the pinned build' });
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
    await reportAgents(signsIn, { manual: [], signIns: { gemini: 'oauth-personal' }, hiddenFolders: [] }, async () => undefined, (_report, launched) => { launches.push(launched); });
    expect(asked).toEqual([{ command: '/usr/bin/gemini', args: ['--acp'], signIn: 'oauth-personal', hides: [] }]);
    expect(launches.at(-1)).toEqual({ gemini: { command: '/usr/bin/gemini', args: ['--acp'], signIn: 'oauth-personal', hides: [] } });
    const told = await reported(signsIn, async () => undefined);
    expect(told.at(-1)?.agents[0]).toMatchObject({ id: 'gemini', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] });
    expect(asked.at(-1)).toEqual({ command: '/usr/bin/gemini', args: ['--acp'], hides: [] });
  });

  it('reports them as not set up, and why, when it cannot look for them', async () => {
    const broken: DiscoveryDeps = { ...gemini, which: async () => { throw new Error('PATH could not be read'); } };
    expect(await reported(broken, async () => undefined)).toEqual([{ confined: true, reach: REACH, agents: [], notSetUp: 'Koala could not look for the coding agents here: PATH could not be read' }]);
  });
});
