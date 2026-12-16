import { describe, it, expect } from 'vitest';
import { joinReportingEnded, keyReplacedOf, meshAddress, machineAgentsFrom, machineChoiceProblem, manualAgentsOf, manualAgentsProblem } from './machines.js';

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
});

describe('picking an agent on a machine', () => {
  const machine = { name: 'desk', online: true, agents: [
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
