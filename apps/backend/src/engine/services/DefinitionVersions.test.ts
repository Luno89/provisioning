import { describe, expect, it } from 'vitest';
import type { DefinitionContents } from '../lib/definition-versions.js';
import { MemoryEngineStore } from '../testing/memory-store.js';
import { DefinitionVersions } from './DefinitionVersions.js';

describe('the definitions a person deleted, whose versions are kept', () => {
  it('are listed by name, each with its last version, without the ones still there or another person\'s', async () => {
    const versions = new DefinitionVersions(new MemoryEngineStore(), () => 'then');
    const saved = (ownerId: string, id: string) => versions.add({ ownerId, kind: 'agent', id }, { slug: id } as unknown as DefinitionContents, { by: { kind: 'person', id: ownerId } } as never, undefined, undefined as never);
    for (const id of ['writer', 'digger', 'kept', 'planner']) await saved('ann', id);
    await saved('bo', 'other');

    expect(await versions.deleted('ann', 'agent', new Set(['kept']))).toEqual(['digger', 'planner', 'writer'].map((id) => ({ id, last: 1, at: 'then' })));
  });
});
