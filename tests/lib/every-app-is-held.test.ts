import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCOPES } from '../copies/scan.js';
import { WORKSPACES } from '../coupling/workspaces.js';
import { SUPPRESSION_FILES } from './baseline-growth.js';

const ROOT = resolve(import.meta.dirname, '../..');
const APPS = readdirSync(join(ROOT, 'apps')).filter((name) => existsSync(join(ROOT, 'apps', name, 'package.json'))).map((name) => `apps/${name}`);

describe('every app a person runs', () => {
  it('is held to the coupling rules, the copies scan and a suppressions ledger that only shrinks, as every other is', () => {
    expect(APPS).toContain('apps/cli');
    expect(WORKSPACES.map(({ folder }) => folder)).toEqual(expect.arrayContaining(APPS));
    expect(SCOPES.src.paths(ROOT)).toEqual(expect.arrayContaining(APPS.map((app) => `${app}/src`)));
    expect(SUPPRESSION_FILES).toEqual(expect.arrayContaining(APPS.map((app) => `${app}/eslint-suppressions.json`)));
  });
});
