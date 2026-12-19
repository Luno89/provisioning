import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { LocalAgentDeviceMetadata } from '../../platform/index.js';
import { OwnersMachines } from './OwnersMachines.js';

const desk = (extra: Partial<LocalAgentDeviceMetadata> = {}): LocalAgentDeviceMetadata => ({
  id: 'desk-1', ownerId: 'bo', name: 'Desk', rootDir: '/home/bo', createdAt: '2026-12-01T00:00:00.000Z',
  agents: [
    { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', models: [{ id: 'gemini-3-pro', name: 'Gemini 3 Pro' }] },
    { id: 'goose', title: 'Goose', state: 'checking', source: 'found' },
    { id: 'gemini', title: 'Gemini CLI', state: 'not-answering', source: 'found', reason: 'Google refuses personal sign-ins' },
  ],
  ...extra,
});

async function machinesOf(...devices: LocalAgentDeviceMetadata[]): Promise<OwnersMachines> {
  const db = memoryDatabase();
  for (const device of devices) await db.machines.saveLocalAgentDevice(device);
  return new OwnersMachines(db.machines);
}

describe('a run asking for an agent on one of its owner\'s machines, as the engine worker judges it', () => {
  it('lets a ready agent take it, though the worker cannot see whether the machine is connected', async () => {
    const machines = await machinesOf(desk());
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'antigravity' })).toBeUndefined();
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'antigravity', model: 'gemini-3-pro' })).toBeUndefined();
  });

  it('lets an agent the machine is still checking take it, as it is waited for', async () => {
    const machines = await machinesOf(desk());
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'goose' })).toBeUndefined();
  });

  it('refuses another person\'s machine as not one of theirs', async () => {
    const machines = await machinesOf(desk(), desk({ id: 'desk-2', ownerId: 'cy' }));
    expect(await machines.problem('bo', { deviceId: 'desk-2', agent: 'antigravity' })).toBe('that machine is not one of yours any more; pick another on My Machines or in the model list');
    expect(await machines.problem('bo', { deviceId: 'gone', agent: 'antigravity' })).toBe('that machine is not one of yours any more; pick another on My Machines or in the model list');
  });

  it('refuses an agent that cannot answer, a model it no longer offers and an agent the machine does not have, saying why', async () => {
    const machines = await machinesOf(desk());
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'gemini' })).toBe('Gemini CLI on Desk is not ready: Google refuses personal sign-ins');
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'antigravity', model: 'gemini-2' })).toBe('Antigravity on Desk no longer offers the model gemini-2 (it offers Gemini 3 Pro); pick another in the model list');
    expect(await machines.problem('bo', { deviceId: 'desk-1', agent: 'codex' })).toBe('Desk has no agent called codex');
  });

  it('judges many choices against one reading of the owner\'s machines', async () => {
    const machines = await machinesOf(desk(), desk({ id: 'desk-2', ownerId: 'cy' }));
    const problem = await machines.problems('bo');
    expect([problem({ deviceId: 'desk-1', agent: 'antigravity' }), problem({ deviceId: 'desk-2', agent: 'antigravity' })]).toEqual([undefined, 'that machine is not one of yours any more; pick another on My Machines or in the model list']);
  });
});

describe('the name of one of an owner\'s machines', () => {
  it('is the machine\'s own name, and none for another person\'s machine or one that is gone', async () => {
    const machines = await machinesOf(desk(), desk({ id: 'desk-2', ownerId: 'cy', name: 'Their desk' }));
    expect(await machines.name('bo', 'desk-1')).toBe('Desk');
    expect(await machines.name('bo', 'desk-2')).toBeUndefined();
    expect(await machines.name('bo', 'gone')).toBeUndefined();
  });
});
