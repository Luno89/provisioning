import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { manualAnswerOf, reportAgents, systemDeps, type AgentsReport, type DiscoveryDeps } from './agent-discovery.js';

describe('where a machine looks for its coding agents', () => {
  it('looks only in the folders it is given, not the PATH it runs with, and asks each agent in its folder', async () => {
    const probed: string[] = [];
    const deps = systemDeps('/home/bo/koala', async (launch, cwd) => {
      probed.push(`${launch.command} in ${cwd}`);
      return { identity: { name: 'node' }, signIn: [] };
    }, `/koala-test-nowhere:${path.dirname(process.execPath)}`);
    expect(await deps.which('sh')).toBeUndefined();
    expect(await deps.which(path.basename(process.execPath))).toBe(process.execPath);
    await deps.probe({ command: process.execPath, args: [] });
    expect(probed).toEqual([`${process.execPath} in /home/bo/koala`]);
  });
});

describe('what Koala answers when asked for the agents added by hand', () => {
  it('takes the agents it names, and fails with Koala\'s reason when it could not read them', () => {
    expect(manualAnswerOf([{ id: 'agy', command: '/opt/agy/agy' }])).toEqual([{ id: 'agy', command: '/opt/agy/agy', args: [] }]);
    expect(() => manualAnswerOf({ error: 'the machines collection could not be read' })).toThrow('Koala could not say which agents were added to this machine by hand: the machines collection could not be read');
  });
});

const gemini: DiscoveryDeps = {
  which: async (command) => (command === 'gemini' ? '/usr/bin/gemini' : undefined),
  exists: async () => false,
  probe: async () => ({ identity: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.61.0' }, signIn: [] }),
};

async function reported(deps: DiscoveryDeps, notSetUp: () => Promise<string | undefined>): Promise<AgentsReport[]> {
  const told: AgentsReport[] = [];
  await reportAgents(deps, [], notSetUp, (report) => { told.push(report); });
  return told;
}

describe('a machine reporting its coding agents', () => {
  it('reports the agents it finds, and nothing about setting them up when its last join set them up', async () => {
    const told = await reported(gemini, async () => undefined);
    expect(told.at(-1)).toEqual({ agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })] });
  });

  it('reports why its last join could not set them up, beside the agents it finds', async () => {
    const told = await reported(gemini, async () => 'Goose was not installed: the download is not the pinned build');
    expect(told.at(-1)).toEqual({ agents: [expect.objectContaining({ id: 'gemini', state: 'ready' }), expect.objectContaining({ id: 'goose', state: 'needs-adapter' })], notSetUp: 'Goose was not installed: the download is not the pinned build' });
  });

  it('reports why a coding agent opened no session alongside its ready state', async () => {
    const noSession: DiscoveryDeps = {
      ...gemini,
      probe: async () => ({
        identity: { name: 'gemini-cli', title: 'Gemini CLI', version: '0.61.0' },
        signIn: ['Log in with Google'],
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

  it('reports them as not set up, and why, when it cannot look for them', async () => {
    const broken: DiscoveryDeps = { ...gemini, which: async () => { throw new Error('PATH could not be read'); } };
    expect(await reported(broken, async () => undefined)).toEqual([{ agents: [], notSetUp: 'Koala could not look for the coding agents here: PATH could not be read' }]);
  });
});
