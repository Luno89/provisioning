import { describe, expect, it } from 'vitest';
import { budgetAsked, filesListed, layerRunArgs, noFilesIn, testedWorkspaces, workspacesWithFiles } from './layers.js';
import { WORKSPACES } from '../coupling/workspaces.js';

describe('the workspaces that have files of a layer', () => {
  it('reads the files vitest lists for the layer and no other line', () => {
    expect(filesListed('component', '[component] src/a.component.test.ts\n[contract] src/b.contract.test.ts\nnoise\n')).toEqual(['src/a.component.test.ts']);
  });

  it('keeps those with a file, in the order of WORKSPACES', () => {
    const listed = new Map([['engine-core', ['x']], ['backend', ['y']], ['frontend', []]]);
    expect(workspacesWithFiles(WORKSPACES, listed).map((workspace) => workspace.name)).toEqual(['backend', 'engine-core']);
  });

  it('says no layer passes on no files, naming the layer', () => {
    expect(workspacesWithFiles(WORKSPACES, new Map())).toEqual([]);
    expect(noFilesIn('contract')).toContain('contract');
  });
});

describe('the workspaces a layer runs in', () => {
  const folders: Record<string, string[]> = { apps: ['backend', 'frontend'], packages: ['coupling', 'harness-types'] };
  const configured = new Set(['apps/backend', 'apps/frontend', 'packages/coupling']);
  const found = testedWorkspaces(['apps/*', 'packages/*'], (dir) => folders[dir] ?? [], (folder) => configured.has(folder));

  it('are every npm workspace with a vitest config, coupling included', () => {
    expect(found.map((workspace) => workspace.folder)).toEqual(['apps/backend', 'apps/frontend', 'packages/coupling']);
  });

  it('are named by their folder', () => {
    expect(found.map((workspace) => workspace.name)).toEqual(['backend', 'frontend', 'coupling']);
  });

  it('refuse a workspace pattern they cannot read, naming it', () => {
    expect(() => testedWorkspaces(['tools/**'], () => [], () => true)).toThrow('tools/**');
  });
});

describe('the budget a layer runs under', () => {
  it('is the layer\'s own when none is asked for, and one asked for only below it', () => {
    expect(budgetAsked('unit', undefined)).toEqual({ seconds: 120 });
    expect(budgetAsked('integration', undefined)).toEqual({ seconds: 900 });
    expect(budgetAsked('unit', '3')).toEqual({ seconds: 3 });
  });

  it('is refused above the layer\'s own, or when it is no number of seconds', () => {
    expect(budgetAsked('unit', '121')).toEqual({ refused: '--budget 121 is above the 120 s the unit layer may take; a budget only comes down' });
    expect(budgetAsked('unit', 'soon')).toEqual({ refused: '--budget soon is no number of seconds above zero' });
    expect(budgetAsked('unit', '0')).toEqual({ refused: '--budget 0 is no number of seconds above zero' });
  });
});

describe('how vitest runs a layer', () => {
  it('runs every layer\'s project on as many workers as vitest takes for this machine, none held back', () => {
    for (const layer of ['unit', 'component', 'contract', 'dependency', 'container', 'integration'] as const) expect(layerRunArgs(layer), layer).toEqual(['run', '--project', layer]);
  });
});
