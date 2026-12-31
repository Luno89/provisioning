import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROOT } from '../coupling/artifacts.js';
import type { VitestTest } from '../coupling/test-configs.js';
import { WORKSPACES } from '../coupling/workspaces.js';
import { SETUPS_WANTED, wantedSetups, type Setup } from './projects.js';

const imported = (folder: string, file: string): Promise<unknown> => import(pathToFileURL(join(ROOT, folder, file)).href);

async function globalSetupsIn(folder: string, wanted: string | undefined): Promise<string[]> {
  vi.stubEnv(SETUPS_WANTED, wanted);
  vi.resetModules();
  const { default: config } = await imported(folder, 'vitest.config.ts') as { default: { test: VitestTest } };
  return [...new Set((config.test.projects ?? []).flatMap(({ test }) => [test?.globalSetup ?? []].flat() as string[]))];
}

async function setupsInTable(folder: string): Promise<string[]> {
  if (!existsSync(join(ROOT, folder, 'vitest.setups.ts'))) return [];
  const tables = await imported(folder, 'vitest.setups.ts') as Record<string, Record<string, Setup>>;
  return [...new Set(Object.values(tables).flatMap((table) => Object.keys(table)))];
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('the optional setups each workspace\'s vitest config names', () => {
  it.each(WORKSPACES.map(({ folder }) => folder))('%s keeps every one in its vitest.setups.ts, where a run of a few files finds which setups they need', async (folder) => {
    const everyone = await globalSetupsIn(folder, undefined);
    expect(await globalSetupsIn(folder, (await setupsInTable(folder)).join(','))).toEqual(everyone);
  });
});

const optional = { k3s: { globalSetup: './k3s.ts', setupFiles: ['./check.ts'] }, minio: { globalSetup: './minio.ts' } };

describe('the optional setups an integration run starts', () => {
  it('starts every one when none are named, and only those named otherwise', () => {
    expect(wantedSetups(optional, undefined)).toEqual([optional.k3s, optional.minio]);
    expect(wantedSetups(optional, 'minio')).toEqual([optional.minio]);
    expect(wantedSetups(optional, '')).toEqual([]);
  });

  it('refuses a name the workspace does not set up', () => {
    expect(() => wantedSetups(optional, 'k3d')).toThrow('KOALA_SETUPS names k3d, which this workspace does not set up; it sets up k3s, minio');
  });

  it('takes from one layer only the named setups it has, when another layer of the workspace sets up the rest, and refuses a name no layer sets up', () => {
    const workspace = ['repo-graphs', 'k3s', 'minio'];
    const component = { 'repo-graphs': { globalSetup: './graphs.ts' } };
    expect(wantedSetups(component, 'minio', workspace)).toEqual([]);
    expect(wantedSetups(optional, 'minio,repo-graphs', workspace)).toEqual([optional.minio]);
    expect(() => wantedSetups(component, 'k3d', workspace)).toThrow('KOALA_SETUPS names k3d, which this workspace does not set up; it sets up repo-graphs, k3s, minio');
  });
});
