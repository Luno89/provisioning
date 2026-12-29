import { describe, it, expect } from 'vitest';
import { agentSignInProblem, joinReportingEnded, keyReplacedOf, meshAddress, machineAgentsFrom, machineChoiceProblem, manualAgentsOf, manualAgentsProblem, recordedMachine } from './machines.js';

describe('what a machine reports about its agents', () => {
  it('keeps well-formed agents, trims what is long, and drops the rest', () => {
    const agents = machineAgentsFrom([
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', version: '0.61.0', args: ['--acp', 7], signIn: [], reason: 'x'.repeat(5000) },
      { id: 'gemini', title: 'No state', source: 'found' },
      { id: 'BAD', title: 'x', state: 'ready', source: 'found' },
      { id: 'ok', title: 'Elsewhere', state: 'ready', source: 'somewhere' },
      null,
    ]);
    expect(agents).toEqual([{ id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', version: '0.61.0', args: ['--acp'], reason: 'x'.repeat(1000) }]);
    expect(machineAgentsFrom('nonsense')).toEqual([]);
  });

  it('keeps the ways an agent signs in, each with its id and name, and drops the ones without', () => {
    expect(machineAgentsFrom([{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key' }, 'Log in with Google', { name: 'no id' }] }]))
      .toEqual([{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'gemini-api-key' }] }]);
  });

  it('keeps the models an agent offers and the one it starts on, without ids a choice cannot carry', () => {
    expect(machineAgentsFrom([{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }, { id: 'a:b', name: 'bad' }, { name: 'no id' }] }]))
      .toEqual([{ id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', model: 'flash', models: [{ id: 'flash', name: 'Gemini 3.8 Flash' }] }]);
  });

  it('keeps why an agent opened no session, trimmed, only when it reported no models', () => {
    expect(machineAgentsFrom([
      { id: 'goose', title: 'Goose', state: 'ready', source: 'found', noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', noSession: 'y'.repeat(1500) },
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', models: [{ id: 'flash', name: 'Flash' }], noSession: 'stale' },
    ])).toEqual([
      { id: 'goose', title: 'Goose', state: 'ready', source: 'found', noSession: 'Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER' },
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', noSession: 'y'.repeat(1000) },
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', models: [{ id: 'flash', name: 'Flash' }] },
    ]);
  });
});

describe('agents a person adds by hand', () => {
  it('says what is wrong with an entry', () => {
    expect(manualAgentsProblem('x')).toBe('send the agents as a list');
    expect(manualAgentsProblem([{ id: 'Agy', command: 'x' }])).toMatch(/lowercase letters/);
    expect(manualAgentsProblem([{ id: 'agy', command: 'x', args: [1] }])).toBe("agy's arguments must be words");
    expect(manualAgentsProblem([{ id: 'agy', command: 'x', args: ['--uid='] }])).toBeNull();
  });

  it('keeps them tidy', () => {
    expect(manualAgentsOf([{ id: 'agy', title: '  ', command: ' /opt/agy ' }])).toEqual([{ id: 'agy', command: '/opt/agy', args: [] }]);
    expect(manualAgentsOf([{ id: 'agy' }])).toEqual([]);
  });

  it('keeps the folder an agent signs in from, which it is given on the machine', () => {
    expect(manualAgentsOf([{ id: 'agy', command: '/opt/agy', signInFolder: ' ~/.agy ' }])).toEqual([{ id: 'agy', command: '/opt/agy', args: [], signInFolder: '~/.agy' }]);
    expect(manualAgentsOf([{ id: 'agy', command: '/opt/agy', signInFolder: ' ' }])).toEqual([{ id: 'agy', command: '/opt/agy', args: [] }]);
    expect(manualAgentsProblem([{ id: 'agy', command: 'x', signInFolder: 7 }])).toBe("agy's sign-in folder must be text");
  });
});

describe('choosing how an agent signs in on a machine', () => {
  const agy = { id: 'antigravity', title: 'Antigravity', state: 'ready' as const, source: 'found' as const, signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }] };

  it('takes only a way the agent itself offers', () => {
    expect(agentSignInProblem({ name: 'desk', agents: [agy] }, 'antigravity', 'oauth-personal')).toBeUndefined();
    expect(agentSignInProblem({ name: 'desk', agents: [agy] }, 'antigravity', 'vertex')).toBe('Antigravity on desk does not sign in with vertex (it offers Log in with Google)');
    expect(agentSignInProblem({ name: 'desk', agents: [agy] }, 'antigravity', 7)).toBe('say which way Antigravity signs in');
    expect(agentSignInProblem({ name: 'desk', agents: [{ ...agy, signIn: undefined }] }, 'antigravity', 'oauth-personal')).toBe('Antigravity on desk has no way to sign in to choose from');
    expect(agentSignInProblem({ name: 'desk', agents: [agy] }, 'goose', 'oauth-personal')).toBe('desk has no agent called goose');
  });
});

describe('picking an agent on a machine', () => {
  const machine = { name: 'desk', online: true, agentSignIns: {}, agents: [
    { id: 'antigravity', title: 'Antigravity', state: 'ready' as const, source: 'found' as const },
    { id: 'claude-code', title: 'Claude Code', state: 'needs-adapter' as const, source: 'found' as const, reason: 'its ACP adapter is not installed' },
  ] };

  it('takes a ready agent on a connected machine', () => {
    expect(machineChoiceProblem(machine, 'antigravity')).toBeUndefined();
  });

  it('says why anything else cannot answer', () => {
    expect(machineChoiceProblem(undefined, 'antigravity')).toMatch(/not one of yours/);
    expect(machineChoiceProblem(machine, 'goose')).toBe('desk has no agent called goose');
    expect(machineChoiceProblem(machine, 'claude-code')).toBe('Claude Code on desk is not ready: its ACP adapter is not installed');
    expect(machineChoiceProblem({ ...machine, online: false }, 'antigravity')).toBe('desk is not connected, so Antigravity cannot answer');
    const withModels = { ...machine, agents: machine.agents.map((agent) => ({ ...agent, models: [{ id: 'g38f', name: 'Gemini 3.8 Flash' }] })) };
    expect(machineChoiceProblem(withModels, 'antigravity', { model: 'g38f' })).toBeUndefined();
    expect(machineChoiceProblem(withModels, 'antigravity', { model: 'g9' })).toBe('Antigravity on desk no longer offers the model g9 (it offers Gemini 3.8 Flash); pick another in the model list');
    expect(machineChoiceProblem({ ...machine, online: false }, 'antigravity', { waitsToConnect: true })).toBeUndefined();
  });

  it('judges a machine as it is recorded, with the sign-ins chosen on it, when it is not asked whether it is connected', () => {
    const recorded = { name: 'desk', agents: machine.agents.map((agent) => ({ ...agent, signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }], noSession: 'Authentication required' })) };
    expect(recordedMachine(recorded)).toEqual({ name: 'desk', online: false, agents: recorded.agents, agentSignIns: {} });
    expect(machineChoiceProblem(recordedMachine(recorded), 'antigravity', { waitsToConnect: true })).toBe('choose how Antigravity signs in on desk, on My Machines');
    expect(machineChoiceProblem(recordedMachine({ ...recorded, agentSignIns: { antigravity: 'oauth-personal' } }), 'antigravity', { waitsToConnect: true })).toBeUndefined();
    expect(recordedMachine({ name: 'bare' })).toEqual({ name: 'bare', online: false, agents: [], agentSignIns: {} });
  });

  it('takes an agent that is still being checked, connected or waited for, since its run waits on the machine for the check to end', () => {
    const checking = { ...machine, agents: [{ id: 'antigravity', title: 'Antigravity', state: 'checking' as const, source: 'found' as const }] };
    expect(machineChoiceProblem(checking, 'antigravity')).toBeUndefined();
    expect(machineChoiceProblem(recordedMachine(checking), 'antigravity', { waitsToConnect: true })).toBeUndefined();
    expect(machineChoiceProblem({ ...checking, online: false }, 'antigravity')).toBe('desk is not connected, so Antigravity cannot answer');
  });

  it('takes an agent that opened a session though it offers ways to sign in, since it is signed in already', () => {
    const signedIn = { ...machine, agents: machine.agents.map((agent) => ({ ...agent, signIn: [{ id: 'chat-gpt', name: 'ChatGPT' }] })) };
    expect(machineChoiceProblem(signedIn, 'antigravity')).toBeUndefined();
    expect(machineChoiceProblem(recordedMachine(signedIn), 'antigravity', { waitsToConnect: true })).toBeUndefined();
  });

  it('refuses an agent that opened no session until the person chose how it signs in, and takes it once they have', () => {
    const signsIn = { ...machine, agents: machine.agents.map((agent) => ({ ...agent, signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }], noSession: 'Authentication required' })) };
    expect(machineChoiceProblem(signsIn, 'antigravity')).toBe('choose how Antigravity signs in on desk, on My Machines');
    expect(machineChoiceProblem({ ...signsIn, agentSignIns: { antigravity: 'oauth-personal' } }, 'antigravity')).toBeUndefined();
  });
});

describe('a machine\'s mesh address', () => {
  it('takes only an address in the mesh\'s range', () => {
    expect(meshAddress(' 100.64.0.9 ')).toBe('100.64.0.9');
    expect(meshAddress('100.127.255.1')).toBe('100.127.255.1');
    expect(meshAddress('100.128.0.1')).toBeUndefined();
    expect(meshAddress('10.0.0.1')).toBeUndefined();
    expect(meshAddress('100.64.0')).toBeUndefined();
    expect(meshAddress('100.64.0.256')).toBeUndefined();
    expect(meshAddress(42)).toBeUndefined();
  });
});


describe('what a machine answers when root offers it a new key', () => {
  it('takes replaced only when the machine says so, and otherwise keeps why, shortened, or says the machine did not say', () => {
    expect(keyReplacedOf({ replaced: true })).toEqual({ replaced: true });
    expect(keyReplacedOf({ replaced: false, problem: 'the disk was full' })).toEqual({ replaced: false, problem: 'the disk was full' });
    expect(keyReplacedOf({ replaced: false, problem: 'x'.repeat(900) })).toEqual({ replaced: false, problem: 'x'.repeat(500) });
    expect(keyReplacedOf(undefined)).toEqual({ replaced: false, problem: 'the machine did not say whether it replaced its key' });
    expect(keyReplacedOf({ replaced: 'yes' })).toEqual({ replaced: false, problem: 'the machine did not say whether it replaced its key' });
  });
});

describe('when a spent join code stops being heard', () => {
  const stage = (state: string, stage = 'k3s') => ({ stage, title: stage, state }) as never;
  it('is heard while its join is under way, and not once it failed or its last stage is done', () => {
    const usedAt = '2026-12-10T10:00:00.000Z';
    expect(joinReportingEnded({ usedAt, progress: stage('running') })).toBe(false);
    expect(joinReportingEnded({ usedAt, progress: stage('failed') })).toBe(true);
    expect(joinReportingEnded({ usedAt, progress: stage('done', 'service') })).toBe(true);
    expect(joinReportingEnded({ usedAt, progress: stage('already-done', 'service') })).toBe(true);
  });

  it('leaves a code that was never spent to its own lapse, so a failed join can be run again', () => {
    expect(joinReportingEnded({ progress: stage('failed') })).toBe(false);
  });
});
