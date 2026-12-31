import { describe, expect, it } from 'vitest';
import { BUILT_FROM, builtImagesIn, imageInputsKey, ofThoseThere, reusedSaid, staleBuiltImages, sweptReport, type BuiltImage, type TreeEntry, type Uses } from './built-images.js';

const IGNORE = ['*', '!package.json', '!apps/', '!packages/', '**/node_modules/', '**/*.log'].join('\n');
const BOUND = JSON.stringify({ terraformProviders: ['hashicorp/helm@~> 2.0'] });
const TREE: Record<string, string> = {
  Dockerfile: 'd1',
  '.dockerignore': 'i1',
  'package.json': 'p1',
  'apps/backend/src/index.ts': 'b1',
  'packages/cdktf-infra/cdktf.json': 'c1',
  'packages/cdktf-infra/.gen/providers/helm/index.ts': 'g1',
  'tests/LAST-PASSED.md': 't1',
  'docs/plan.md': 'm1',
  'apps/backend/run.log': 'l1',
};
const entries = (tree: Record<string, string>, modes: Record<string, string> = {}): TreeEntry[] => Object.entries(tree).map(([path, blob]) => ({ path, blob, mode: modes[path] ?? '100644' }));
const texts = (cdktf = BOUND) => (path: string): string => {
  if (path === '.dockerignore') return IGNORE;
  if (path === 'packages/cdktf-infra/cdktf.json') return cdktf;
  throw new Error(`the key read ${path}, which no image is built from`);
};
const noGenerator = (): Record<string, string> => { throw new Error('the bindings are in the tree, so nothing is generated'); };
const keyOf = (tree: Record<string, string>, modes: Record<string, string> = {}): string => imageInputsKey(entries(tree, modes), texts(), noGenerator);

describe('the key of what the app image is built from', () => {
  it('is the same for the same files, in whatever order git lists them', () => {
    expect(keyOf(TREE)).toMatch(/^[0-9a-f]{64}$/);
    expect(keyOf(Object.fromEntries(Object.entries(TREE).reverse()))).toBe(keyOf(TREE));
  });

  it('stays the same when a commit changes only what the build never sees: the ledgers, the tests, the plans, a file .dockerignore leaves out', () => {
    expect(keyOf({ ...TREE, 'tests/LAST-PASSED.md': 't2', 'docs/plan.md': 'm2', 'apps/backend/run.log': 'l2', 'tests/new.test.ts': 'n1' })).toBe(keyOf(TREE));
  });

  it('changes with each thing the build reads: a file in its context, the Dockerfile, .dockerignore, a new or a removed file, a file made executable', () => {
    const keys = [
      keyOf(TREE),
      keyOf({ ...TREE, 'apps/backend/src/index.ts': 'b2' }),
      keyOf({ ...TREE, Dockerfile: 'd2' }),
      keyOf({ ...TREE, '.dockerignore': 'i2' }),
      keyOf({ ...TREE, 'apps/backend/src/more.ts': 'b1' }),
      keyOf(Object.fromEntries(Object.entries(TREE).filter(([path]) => path !== 'package.json'))),
      keyOf(TREE, { 'apps/backend/src/index.ts': '100755' }),
    ];
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('takes in what generates the CDKTF bindings only for a commit that does not carry them, since the build then holds what this checkout\'s tools wrote', () => {
    const unbound = JSON.stringify({ terraformProviders: ['hashicorp/helm@~> 2.0', 'hashicorp/kubernetes@~> 2.0'] });
    const keyWith = (tools: Record<string, string>) => imageInputsKey(entries(TREE), texts(unbound), () => tools);
    expect(keyWith({ cdktf: '0.20.12', terraform: 'aaa' })).not.toBe(keyOf(TREE));
    expect(keyWith({ cdktf: '0.20.12', terraform: 'aaa' })).toBe(keyWith({ terraform: 'aaa', cdktf: '0.20.12' }));
    expect(keyWith({ cdktf: '0.20.13', terraform: 'aaa' })).not.toBe(keyWith({ cdktf: '0.20.12', terraform: 'aaa' }));
    expect(keyWith({ cdktf: '0.20.12', terraform: 'bbb' })).not.toBe(keyWith({ cdktf: '0.20.12', terraform: 'aaa' }));
  });

  it('is refused, never guessed, for a commit with no Dockerfile or no .dockerignore, and when the generator of missing bindings cannot be read', () => {
    const without = (gone: string) => Object.fromEntries(Object.entries(TREE).filter(([path]) => path !== gone));
    expect(() => keyOf(without('Dockerfile'))).toThrow('the commit has no Dockerfile, so what its image is built from cannot be told');
    expect(() => keyOf(without('.dockerignore'))).toThrow('the commit has no .dockerignore, so what its image is built from cannot be told');
    expect(() => imageInputsKey(entries(TREE), texts(JSON.stringify({ terraformProviders: ['hashicorp/aws@~> 5.0'] })), () => { throw new Error('no cdktf at /repo/node_modules/cdktf-cli'); })).toThrow('no cdktf at /repo/node_modules/cdktf-cli');
  });
});

const INSPECTED = JSON.stringify([
  { Id: 'sha256:aaa', RepoTags: ['nowrinkles/app:111111111111'], Config: { Labels: { [BUILT_FROM]: 'key-a' } } },
  { Id: 'sha256:bbb', RepoTags: ['nowrinkles/app:222222222222', 'nowrinkles/app:dev'], Config: {} },
  { Id: 'sha256:ccc', RepoTags: [], Config: { Labels: null } },
  { Id: 'sha256:ddd', RepoTags: null, Config: { Labels: { 'koala.dev.image-inputs': 'dev-a' } } },
]);

describe('the images Docker lists', () => {
  it('are read with their tags and labels, one with neither as having none', () => {
    expect(builtImagesIn(INSPECTED)).toEqual([
      { id: 'sha256:aaa', tags: ['nowrinkles/app:111111111111'], labels: { [BUILT_FROM]: 'key-a' } },
      { id: 'sha256:bbb', tags: ['nowrinkles/app:222222222222', 'nowrinkles/app:dev'], labels: {} },
      { id: 'sha256:ccc', tags: [], labels: {} },
      { id: 'sha256:ddd', tags: [], labels: { 'koala.dev.image-inputs': 'dev-a' } },
    ]);
  });

  it('may lose one, or a container, between being listed and being asked of, which then uses nothing, while any other failure is refused', () => {
    const gone = { code: 1, stdout: 'sha256:aaa\n', stderr: 'Error response from daemon: No such container: 111\nError response from daemon: No such image: sha256:bbb\n' };
    expect(ofThoseThere(gone, 'the containers')).toBe('sha256:aaa\n');
    expect(ofThoseThere({ code: 0, stdout: 'sha256:aaa\n', stderr: '' }, 'the containers')).toBe('sha256:aaa\n');
    expect(() => ofThoseThere({ ...gone, stderr: `${gone.stderr}Cannot connect to the Docker daemon` }, 'the containers')).toThrow('the containers could not be read (exit 1): Error response from daemon: No such container: 111');
    expect(() => ofThoseThere({ code: 1, stdout: '', stderr: '' }, 'the images')).toThrow('the images could not be read (exit 1)');
  });
});

const image = (id: string, tags: string[], labels: Record<string, string> = {}): BuiltImage => ({ id, tags, labels });
const NOTHING: Uses = { containers: [], tags: {}, keys: {} };

describe('which images the sweep takes', () => {
  it('takes only an image Koala built here that nothing uses: one its build labelled, a dev image left without a name, and an unlabelled one from before the label under the tag only its builds give', () => {
    const chosen = staleBuiltImages([
      image('sha256:labelled', ['nowrinkles/app:111111111111', 'nowrinkles/app:333333333333'], { [BUILT_FROM]: 'key-a' }),
      image('sha256:old-dev', [], { 'koala.dev.image-inputs': 'dev-a' }),
      image('sha256:before-the-label', ['nowrinkles/app:222222222222']),
    ], NOTHING);

    expect(chosen).toEqual({
      stale: [
        { id: 'sha256:labelled', refs: ['nowrinkles/app:111111111111', 'nowrinkles/app:333333333333'] },
        { id: 'sha256:old-dev', refs: ['sha256:old-dev'] },
        { id: 'sha256:before-the-label', refs: ['nowrinkles/app:222222222222'] },
      ],
      kept: [],
    });
  });

  it('never names an image Koala did not build: a pulled base, a third party\'s app, a pull-through cache\'s registry, an image without a name, one that only looks alike', () => {
    const chosen = staleBuiltImages([
      image('sha256:base', ['node:22-bookworm-slim']),
      image('sha256:third', ['ghcr.io/immich-app/immich-server:v2']),
      image('sha256:cache', ['registry:2.8.3']),
      image('sha256:nameless', []),
      image('sha256:published', ['ghcr.io/luno89/nowrinkles/app:111111111111']),
      image('sha256:released', ['nowrinkles/app:v2026.12.18']),
      image('sha256:labelled-by-another', ['other/thing:1'], { 'org.opencontainers.image.source': 'https://example.com' }),
    ], NOTHING);

    expect(chosen).toEqual({ stale: [], kept: [] });
  });

  it('keeps an image a container was made from, running or stopped, the dev image under either of its names, a tag in use and an image built from what a head is built from, each with why', () => {
    const chosen = staleBuiltImages([
      image('sha256:run', ['nowrinkles/app:111111111111'], { [BUILT_FROM]: 'key-a' }),
      image('sha256:dev', ['nowrinkles/app:222222222222', 'nowrinkles/app:dev'], { [BUILT_FROM]: 'key-b' }),
      image('sha256:pushed', ['127.0.0.1:5000/nowrinkles/app:dev'], { 'koala.dev.image-inputs': 'dev-a' }),
      image('sha256:head', ['nowrinkles/app:333333333333']),
      image('sha256:same-files', ['nowrinkles/app:444444444444'], { [BUILT_FROM]: 'key-head' }),
      image('sha256:stale', ['nowrinkles/app:555555555555'], { [BUILT_FROM]: 'key-c' }),
    ], {
      containers: ['sha256:run', 'sha256:base'],
      tags: { 'nowrinkles/app:333333333333': 'it is the image of the head of /code/main', 'nowrinkles/app:999999999999': 'process 41 is using it' },
      keys: { 'key-head': 'it is built from the files the head of /code/main is built from' },
    });

    expect(chosen).toEqual({
      stale: [{ id: 'sha256:stale', refs: ['nowrinkles/app:555555555555'] }],
      kept: [
        { refs: ['nowrinkles/app:111111111111'], why: 'a container was made from it' },
        { refs: ['nowrinkles/app:222222222222', 'nowrinkles/app:dev'], why: 'it is the dev image' },
        { refs: ['127.0.0.1:5000/nowrinkles/app:dev'], why: 'it is the dev image' },
        { refs: ['nowrinkles/app:333333333333'], why: 'it is the image of the head of /code/main' },
        { refs: ['nowrinkles/app:444444444444'], why: 'it is built from the files the head of /code/main is built from' },
      ],
    });
  });

  it('takes from an unlabelled image only the tags Koala\'s builds gave it, leaving a name someone else gave', () => {
    expect(staleBuiltImages([image('sha256:shared', ['nowrinkles/app:111111111111', 'mine/copy:1'])], NOTHING)).toEqual({
      stale: [{ id: 'sha256:shared', refs: ['nowrinkles/app:111111111111'] }],
      kept: [],
    });
  });
});

describe('what a suite is told about the image it asked for', () => {
  it('names the image it was reused from and why nothing was built, or that this commit\'s own is already there', () => {
    const key = 'abcdef0123456789';
    expect(reusedSaid('nowrinkles/app:222222222222', key, { id: 'sha256:aaa', tags: ['nowrinkles/app:111111111111'] }))
      .toBe('nowrinkles/app:222222222222 is nowrinkles/app:111111111111, reused and not built again: nothing its build reads changed between them (inputs abcdef012345)');
    expect(reusedSaid('nowrinkles/app:222222222222', key, { id: 'sha256:aaa', tags: [] }))
      .toBe('nowrinkles/app:222222222222 is sha256:aaa, reused and not built again: nothing its build reads changed between them (inputs abcdef012345)');
    expect(reusedSaid('nowrinkles/app:222222222222', key, { id: 'sha256:aaa', tags: ['nowrinkles/app:111111111111', 'nowrinkles/app:222222222222'] }))
      .toBe('nowrinkles/app:222222222222 is already built from these files (inputs abcdef012345)');
  });
});

describe('what the image sweep says', () => {
  it('names each image removed and each kept with why and what it alone takes, then what Docker says its images take before and after', () => {
    expect(sweptReport({
      sizes: { 'nowrinkles/app:555555555555': '3.311GB', 'nowrinkles/app:dev': '33.14kB' },
      removed: [{ id: 'sha256:stale', refs: ['nowrinkles/app:555555555555', 'nowrinkles/app:666666666666'] }],
      refused: [{ refs: ['nowrinkles/app:777777777777'], why: 'conflict: unable to delete, image is being used by running container 1f2' }],
      kept: [{ refs: ['nowrinkles/app:dev'], why: 'it is the dev image' }],
      before: '38.19GB',
      after: '34.6GB',
    }, false)).toEqual([
      'removed nowrinkles/app:555555555555, nowrinkles/app:666666666666 (3.311GB of its own): Koala built it here and nothing uses it',
      'not removed nowrinkles/app:777777777777: Docker refused: conflict: unable to delete, image is being used by running container 1f2',
      'kept nowrinkles/app:dev (33.14kB of its own): it is the dev image',
      'Docker\'s images took 38.19GB and now take 34.6GB; every image that was downloaded is kept',
    ]);
  });

  it('says what it would remove, removing nothing, when only asked', () => {
    expect(sweptReport({
      removed: [{ id: 'sha256:stale', refs: ['nowrinkles/app:555555555555'] }],
      refused: [],
      kept: [],
      sizes: {},
      before: '38.19GB',
      after: '38.19GB',
    }, true)).toEqual([
      'would remove nowrinkles/app:555555555555: Koala built it here and nothing uses it',
      'no image was removed. Docker\'s images take 38.19GB',
    ]);
  });

  it('says so when no image Koala built here is unused', () => {
    expect(sweptReport({ removed: [], refused: [], kept: [], sizes: {}, before: '1GB', after: '1GB' }, false)).toEqual([
      'no image Koala built here is unused',
    ]);
  });
});
