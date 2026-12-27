import { describe, it, expect, vi } from 'vitest';
import { MemoryProjectsStore } from '../testing/memory-store.js';
import { renderStarterFiles, resolveTreeType, seedTreeTypes, treeTypesFor } from './tree-types.js';

describe('the tree types a person picks from', () => {
  it('are the shipped ones and their own, theirs in place of a shipped one with the same id, and never another person\'s', () => {
    const shippedOdoo = { id: 'odoo', label: 'Odoo' };
    const shippedPaper = { id: 'paper', label: 'Paper' };
    const annsOdoo = { id: 'odoo', ownerId: 'ann', label: 'My Odoo' };
    const bobsPaper = { id: 'paper', ownerId: 'bob', label: 'Bob\'s paper' };
    const rows = [shippedOdoo, shippedPaper, annsOdoo, bobsPaper];
    expect(treeTypesFor(rows, 'ann')).toEqual([shippedPaper, annsOdoo]);
    expect(treeTypesFor(rows, 'bob')).toEqual([shippedOdoo, bobsPaper]);
    expect(treeTypesFor(rows, 'cy')).toEqual([shippedOdoo, shippedPaper]);
  });
});

const unanswering = () => {
  const store = new MemoryProjectsStore();
  vi.spyOn(store, 'getTreeTypes').mockRejectedValue(new Error('the database is not answering'));
  return store;
};

describe('the files a new tree starts with', () => {
  it('carry the project\'s own values in their paths and contents, and leave a placeholder with no value as written', () => {
    expect(renderStarterFiles([
      { path: 'charts/{{projectName}}/values.yaml', content: 'image: {{registryHost}}/{{projectName}}\nversion: {{version}}\nnote: {{unknown}}\n' },
      { path: 'run.sh', content: 'echo {{projectName}}\n', executable: true },
    ], { projectName: 'shop', registryHost: 'registry.example' })).toEqual([
      { path: 'charts/shop/values.yaml', content: 'image: registry.example/shop\nversion: {{version}}\nnote: {{unknown}}\n' },
      { path: 'run.sh', content: 'echo shop\n', executable: true },
    ]);
  });
});

describe('a tree type read from a store that fails', () => {
  it('a store that does not answer is not read as no tree type', async () => {
    await expect(resolveTreeType(unanswering(), 'u1', 'odoo')).rejects.toThrow('the database is not answering');
  });

  it('seeding over a store that does not answer writes nothing and says why', async () => {
    const store = unanswering();
    const save = vi.spyOn(store, 'saveTreeType');

    await expect(seedTreeTypes(store)).rejects.toThrow('the database is not answering');
    expect(save).not.toHaveBeenCalled();
  });
});
