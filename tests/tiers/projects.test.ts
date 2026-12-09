import { matchesGlob } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectOfTest, tiers } from './projects.js';

const names = ['unit', 'component', 'contract', 'dependency', 'container', 'integration'];
const pattern = (kind: string): string => `src/a/b.${kind}.test.ts`;

describe('the projects a workspace gets', () => {
  const projects = tiers({ include: ['src/**/*.test.ts'] });
  const kinds = [['component', 'component'], ['contract', 'contract'], ['dependency', 'dependency'], ['container', 'container'], ['integration', 'integration'], ['real-minio', 'integration']] as const;

  it('are one per layer', () => {
    expect(projects.map((project) => project.test?.name)).toEqual(names);
  });

  it.each(kinds)('take a *.%s.test file in exactly one project', (kind, project) => {
    const file = pattern(kind);
    const owners = projects.filter((one) => matches(one.test?.include ?? [], file) && !matches(one.test?.exclude ?? [], file)).map((one) => one.test?.name);
    expect(owners).toEqual([project]);
  });

  it.each([['unit', 'unit-guard.ts'], ['component', 'component-guard.ts'], ['contract', 'contract-guard.ts'], ['container', 'container-guard.ts']])('hold the %s layer to its own guard', (name, guard) => {
    const setup = projects.find((one) => one.test?.name === name)?.test?.setupFiles;
    expect((Array.isArray(setup) ? setup : []).filter((file) => file.endsWith('-guard.ts')).map((file) => file.split('/').pop())).toEqual([guard]);
  });

  it('start the dependency layer\'s dependencies fresh in each file through their product steps, with no layer guard refusing them', () => {
    const setup = projects.find((one) => one.test?.name === 'dependency')?.test?.setupFiles;
    expect((Array.isArray(setup) ? setup : []).filter((file) => file.endsWith('-guard.ts'))).toEqual([]);
  });

  it.each(['unit', 'component', 'contract', 'dependency', 'container', 'integration'])('hold the %s layer to starting dependencies only through the product, in its tests and its global setup', (name) => {
    const test = projects.find((one) => one.test?.name === name)?.test;
    const names = (files: unknown): string[] => (Array.isArray(files) ? files : [files]).map((file) => String(file).split('/').pop() ?? '');
    expect(names(test?.setupFiles)).toContain('own-dependencies.ts');
    expect(names(test?.globalSetup)[0]).toBe('own-dependencies-setup.ts');
  });

  it.each([['unit', 1_000, 1_000], ['component', 10_000, 10_000], ['contract', 10_000, 10_000], ['dependency', 60_000, 120_000], ['container', 60_000, 120_000], ['integration', 30_000, 30_000]] as const)('stop a %s test the moment it passes its budget and its shared setup at its setup budget in a plain run', (name, limit, setup) => {
    const test = tiers({ include: ['src/**/*.test.ts'], run: 'plain' }).find((one) => one.test?.name === name)?.test;
    expect([test?.testTimeout, test?.hookTimeout]).toEqual([limit, setup]);
  });

  it.each([['unit', 10_000, 10_000], ['component', 10_000, 10_000], ['integration', 30_000, 30_000]] as const)('stop a %s test at its hang limit or budget and its shared setup at its setup budget in the coverage gather', (name, limit, setup) => {
    const test = tiers({ include: ['src/**/*.test.ts'], run: 'coverage' }).find((one) => one.test?.name === name)?.test;
    expect([test?.testTimeout, test?.hookTimeout]).toEqual([limit, setup]);
  });

  it('give a plain *.test file to unit alone', () => {
    const owners = projects.filter((one) => matches(one.test?.include ?? [], pattern('unit').replace('.unit', '')) && !matches(one.test?.exclude ?? [], pattern('unit').replace('.unit', ''))).map((one) => one.test?.name);
    expect(owners).toEqual(['unit']);
  });
});

describe('the optional setups a run names', () => {
  it('start in the layers that offer them, and a layer that offers none starts none and is not refused for it', () => {
    const before = process.env.KOALA_SETUPS;
    process.env.KOALA_SETUPS = 'mail';
    try {
      const projects = tiers({ include: ['src/**/*.test.ts'], container: { optional: { mail: { globalSetup: './mail-setup.ts' }, minio: { globalSetup: './minio-setup.ts' } } } });
      const setups = Object.fromEntries(projects.map((one) => [one.test?.name, (Array.isArray(one.test?.globalSetup) ? one.test.globalSetup : []).filter((file) => file.startsWith('./'))]));
      expect(setups).toEqual({ unit: [], component: [], contract: [], dependency: [], container: ['./mail-setup.ts'], integration: [] });
    } finally {
      if (before === undefined) delete process.env.KOALA_SETUPS;
      else process.env.KOALA_SETUPS = before;
    }
  });
});

const matches = (globs: string[], file: string): boolean => globs.some((glob) => matchesGlob(file, glob));

describe('the projects of a workspace that also runs files outside its own folder', () => {
  const projects = tiers({ include: ['src/**/*.test.ts', '../../tests/root-steps/*.test.ts'] });

  it.each(['component', 'contract', 'dependency', 'container', 'integration'])('take a *.%s.test file there in its own layer alone, never in unit', (kind) => {
    const file = `../../tests/root-steps/k3s.${kind}.test.ts`;
    const owners = projects.filter((one) => matches(one.test?.include ?? [], file) && !matches(one.test?.exclude ?? [], file)).map((one) => one.test?.name);
    expect(owners).toEqual([kind]);
  });
});

describe('the project a test file runs in', () => {
  it.each([
    ['src/a/b.test.ts', 'unit'],
    ['src/a/b.component.test.ts', 'component'],
    ['src/a/b.contract.test.tsx', 'contract'],
    ['src/a/b.dependency.test.ts', 'dependency'],
    ['src/a/b.container.test.ts', 'container'],
    ['src/a/b.integration.test.ts', 'integration'],
    ['src/a/b.real-minio.test.ts', 'integration'],
  ])('puts %s in %s', (file, project) => {
    expect(projectOfTest(file)).toBe(project);
  });
});
