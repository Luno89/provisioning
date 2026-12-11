import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { setupTitleOf } from '@koala/environments/testing';
import { testedWorkspaces } from './layers.js';
import { SETUP_LIMIT_END, SETUP_LIMIT_START } from './projects.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');

interface Project { test?: { name?: string; globalSetup?: string | string[] } }

async function globalSetups(): Promise<{ where: string; file: string }[]> {
  const globs = (JSON.parse(readFileSync(join(CHECKOUT, 'package.json'), 'utf8')) as { workspaces: string[] }).workspaces;
  const workspaces = testedWorkspaces(globs, (dir) => readdirSync(join(CHECKOUT, dir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name), (folder) => existsSync(join(CHECKOUT, folder, 'vitest.config.ts')));
  const found: { where: string; file: string }[] = [];
  for (const workspace of workspaces) {
    const folder = join(CHECKOUT, workspace.folder);
    const config = (await import(pathToFileURL(join(folder, 'vitest.config.ts')).href) as { default: { test?: { projects?: Project[] } } }).default;
    for (const project of config.test?.projects ?? []) {
      for (const setup of [project.test?.globalSetup ?? []].flat()) {
        const file = isAbsolute(setup) ? setup : resolve(folder, setup);
        if (file === SETUP_LIMIT_START || file === SETUP_LIMIT_END) continue;
        found.push({ where: `${workspace.name} ${project.test?.name ?? '?'}`, file });
      }
    }
  }
  return found;
}

describe('the global setups every layer runs', () => {
  it('each say what they are, so a setup stopped at its hang limit is named', async () => {
    const setups = await globalSetups();
    expect(setups.length).toBeGreaterThan(0);
    const unnamed: string[] = [];
    for (const setup of setups) {
      const module = await import(pathToFileURL(setup.file).href) as { default?: unknown };
      if (setupTitleOf(module.default) === undefined) unnamed.push(`${setup.where}: ${setup.file.slice(CHECKOUT.length + 1)}`);
    }
    expect([...new Set(unnamed)]).toEqual([]);
  });
});
