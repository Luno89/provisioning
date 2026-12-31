import { beforeAll, describe, expect, it } from 'vitest';
import { ROOT } from './artifacts.js';
import { fileHashes, type ShellReaders } from './impact.js';
import { readersIn } from './plan-readers.js';
import { testFilesIn } from './rerun.js';
import { WORKSPACES } from './workspaces.js';

const ROOM = 'tests/tiers/room.ts';
const RUNNER = 'tests/tiers/cut-runner.ts';
const ROOT_BASE = 'tests/root-steps/root-base-setup.ts';

describe('what the plan reads of this repository\'s own configs and test code', () => {
  let readers: ShellReaders;
  beforeAll(() => {
    const hashes = fileHashes(ROOT, ['tests/tiers', 'tests/lib']);
    readers = readersIn(ROOT, Object.keys(hashes), testFilesIn(hashes));
  });

  it('knows every project of every workspace by its real config, each with the one runner', () => {
    const configured = readers.configured();
    expect([...new Set(configured.map(({ workspace }) => workspace))]).toEqual(WORKSPACES.map(({ folder }) => folder));
    expect(configured.filter(({ names }) => !names.includes(RUNNER))).toEqual([]);
    expect(configured.filter(({ names }) => names.includes(ROOT_BASE)).map(({ workspace, project }) => `${workspace} ${project}`)).toEqual(['apps/backend container']);
  });

  it('finds what imports a helper, its own tests and the setup that boots a VM through it, and no file that does not', () => {
    const reached = readers.importers([ROOM]);
    expect(reached).toEqual(expect.arrayContaining(['tests/tiers/room.test.ts', 'tests/tiers/room.component.test.ts', ROOT_BASE]));
    expect(reached).not.toContain(RUNNER);
    expect(reached).not.toContain('tests/lib/waiting.test.ts');
  });
});
