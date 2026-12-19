import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { describedBy, descriptionOf, registerDescription, stepOf, type Description } from './index.js';

const MUST_NOT_LOAD = join(import.meta.dirname, '..', 'testing', 'fixtures', 'must-not-load.ts');

describe('the registry of dependency descriptions', () => {
  it('makes the step a description gives for a place, and refuses a second registration of one id', async () => {
    registerDescription('registry-test', (place) => ({ id: `registry-test-${place.name ?? ''}`, title: 'a described step', check: async () => ({ done: true }), apply: async () => undefined, remove: async () => undefined }));
    expect((await stepOf({ description: 'registry-test', module: '@koala/environments/testing', place: { name: 'one' } })).id).toBe('registry-test-one');
    expect(() => registerDescription('registry-test', () => { throw new Error('never described'); })).toThrow('a description registry-test is registered already; each description is registered once');
  });

  it('takes a second load of a dependency\'s module as the same description, and refuses another module under its id', () => {
    const describe: Description = (place) => ({ id: `registry-loaded-twice-${place.name ?? ''}`, title: 'a step loaded twice', check: async () => ({ done: true }), apply: async () => undefined, remove: async () => undefined });
    registerDescription('registry-loaded-twice', describe, '@koala/environments/one');
    registerDescription('registry-loaded-twice', (place) => describe(place), '@koala/environments/one');
    expect(descriptionOf('registry-loaded-twice')).toBe(describe);
    expect(() => registerDescription('registry-loaded-twice', (place) => describe(place), '@koala/environments/other')).toThrow('a description registry-loaded-twice is registered already; each description is registered once');
  });

  it('keeps one registry for every copy of this module a process loads', async () => {
    registerDescription('registry-one-of-two', () => { throw new Error('never described'); }, '@koala/environments/one');
    vi.resetModules();
    const another = await import('./registry.js');
    expect(another.descriptionOf('registry-one-of-two')).toBeDefined();
  });

  it('describes a record of a dependency this process had not loaded, by loading the module the record names', async () => {
    expect(descriptionOf('mongo')).toBeUndefined();
    expect((await stepOf({ description: 'mongo', module: '@koala/environments/mongo', place: { binary: '/nowhere/mongod', dbPath: '/nowhere/db', port: '1' } })).title).toMatch(/mongo/i);
  });

  it('refuses a record whose description no one registered, naming it and its place', async () => {
    await expect(stepOf({ description: 'registry-unregistered', module: '@koala/environments/mongo', place: { name: 'x' } })).rejects.toThrow('no description registry-unregistered is registered, so what a test run applied with it ({"name":"x"}) cannot be removed');
  });

  it.each([
    ['a file URL', pathToFileURL(MUST_NOT_LOAD).href],
    ['an absolute path', MUST_NOT_LOAD],
    ['a path out of the package', '@koala/environments/../environments/testing/fixtures/must-not-load'],
  ])('refuses a record whose module is %s, and loads nothing', async (_kind, module) => {
    await expect(describedBy({ description: 'must-not-load', module })).rejects.toThrow(`naming its module ${module}, which is not one of @koala/environments' dependency modules, so it is not loaded`);
    expect(descriptionOf('must-not-load')).toBeUndefined();
  });

  it('refuses a record whose module this checkout cannot load, naming why and how to go on', async () => {
    const refused = await describedBy({ description: 'registry-gone-module', module: '@koala/environments/no-such-dependency' }).then(() => undefined, (err: unknown) => err);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toMatch(/^naming its module @koala\/environments\/no-such-dependency, which cannot be loaded \(.+\)$/);
    expect((refused as { remedy?: string }).remedy).toBe('run from a checkout that has @koala/environments/no-such-dependency, or remove');
  });

  it('refuses a record that names no module, though its description is registered here', async () => {
    registerDescription('registry-without-module', () => { throw new Error('never described'); });
    await expect(describedBy({ description: 'registry-without-module', module: undefined as unknown as string })).rejects.toThrow('naming no module, so the dependency it was applied with is not known');
  });
});
