import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cacheRecords, chainsOf, forgetSteps, supersededSteps, sweepBuildCache } from './build-cache.js';
import { freshPlaces } from './fresh-places.js';
import { dockerSaid, here, said } from './processes.js';

const aPlace = freshPlaces('build-cache-');
const DOCKERFILE = join(resolve(import.meta.dirname, '..', '..'), 'Dockerfile');
const mine: string[] = [];
const images: string[] = [];

const put = (folder: string, path: string, text: string): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
};

async function built(context: string): Promise<Map<string, 'cached' | 'ran'>> {
  const image = `koala-cache-test-${randomUUID().slice(0, 8)}`;
  images.push(image);
  const { code, stderr: told } = await here.run({ command: 'docker', args: ['build', '--progress=plain', '-t', image, context] });
  if (code !== 0) throw new Error(`the build of ${context} failed: ${told}`);
  const cached = new Set([...told.matchAll(/^#(\d+) CACHED$/gm)].map((found) => found[1]));
  return new Map([...told.matchAll(/^#(\d+) \[(?:[^\]]+ )?\d+\/\d+\] (.+)$/gm)].map((found) => [found[2]!, cached.has(found[1]) ? 'cached' : 'ran']));
}

afterEach(async () => {
  for (const image of images.splice(0)) await dockerSaid('image', 'rm', image);
  await forgetSteps(supersededSteps(await cacheRecords(), chainsOf(mine.splice(0)), new Set()).superseded);
});

describe('the build cache after a newer build', () => {
  it('loses the steps the newer build replaced and nothing else: not what that build reused, and not another project\'s steps on the same base', async () => {
    const own = randomUUID().slice(0, 8);
    const [repo, theirs] = [aPlace(), aPlace()];
    const dockerfile = `FROM scratch\nCOPY packages-${own} /packages\nCOPY source-${own} /source\n`;
    const theirDockerfile = `FROM scratch\nCOPY packages-${own} /packages\nCOPY theirs-${own} /theirs\n`;
    mine.push(dockerfile, theirDockerfile);
    for (const place of [repo, theirs]) put(place, `packages-${own}`, own);
    put(repo, 'Dockerfile', dockerfile);
    put(repo, `source-${own}`, 'first');
    put(theirs, 'Dockerfile', theirDockerfile);
    put(theirs, `theirs-${own}`, 'theirs');
    const git = (...args: string[]): Promise<string> => said('git', '-C', repo, '-c', 'user.email=b@i', '-c', 'user.name=b', ...args);
    await git('init', '-q', '-b', 'main');
    await git('add', '-A');
    await git('commit', '-qm', 'an image');
    await built(repo);
    await built(theirs);
    put(repo, `source-${own}`, 'second');
    expect(await built(repo)).toEqual(new Map([[`COPY packages-${own} /packages`, 'cached'], [`COPY source-${own} /source`, 'ran']]));

    expect((await sweepBuildCache(repo, true)).removed.steps).toBe(1);
    const swept = await sweepBuildCache(repo, false);

    expect([swept.removed.steps, swept.refused.steps, swept.kept.steps]).toEqual([1, 0, 2]);
    const left = (await cacheRecords()).map((one) => one.description).filter((description) => description.includes(own)).map((description) => description.replace(/^\[[^\]]+\] /, '')).sort();
    expect(left).toEqual([`COPY packages-${own} /packages`, `COPY source-${own} /source`, `COPY theirs-${own} /theirs`]);
    expect([...(await built(repo)).values()]).toEqual(['cached', 'cached']);
  });
});

describe('the app image built again after one source file changed', () => {
  it('runs none of the steps that download, in the order the real Dockerfile gives them, with a stand-in for each download', async () => {
    const own = randomUUID().slice(0, 8);
    const context = aPlace();
    const dockerfile = readFileSync(DOCKERFILE, 'utf8').replace(/\\\n/g, ' ').split('\n').map((line) => {
      if (/^RUN .*(apt-get|curl|terraform-providers|npm ci)/.test(line)) return `RUN echo download-${own} ${/apt-get|npm ci|terraform-providers|curl/.exec(line)![0]}`;
      if (line === 'RUN npm run build -w apps/frontend') return 'RUN mkdir -p apps/frontend/dist && cp apps/frontend/page.txt apps/frontend/dist/';
      return line.replace(/^COPY --from=docker:\S+ \S+/, 'COPY --from=tools /etc/hostname');
    }).join('\n');
    mine.push(dockerfile);
    put(context, 'Dockerfile', dockerfile);
    put(context, '.dockerignore', 'Dockerfile\n.dockerignore\n');
    for (const line of dockerfile.split('\n').filter((one) => one.startsWith('COPY ') && !one.includes('--from='))) {
      const paths = line.split(' ').slice(1).filter((part) => !part.startsWith('--')).slice(0, -1);
      for (const path of paths) if (path !== '.') put(context, path.endsWith('/') ? `${path}package.json` : path, own);
    }
    put(context, 'apps/frontend/page.txt', 'first');
    const downloads = (steps: Map<string, 'cached' | 'ran'>): string[] => [...steps].filter(([step]) => step.includes(`download-${own}`)).map(([, how]) => how);
    const first = await built(context);
    expect(downloads(first).length).toBeGreaterThanOrEqual(4);
    expect(new Set(downloads(first))).toEqual(new Set(['ran']));

    put(context, 'apps/frontend/page.txt', 'second');
    const second = await built(context);

    expect(second.get('COPY --chown=node:node . .')).toBe('ran');
    expect(new Set(downloads(second))).toEqual(new Set(['cached']));
    expect(second.get('COPY --chown=node:node --from=tools /tools/ ./bin/')).toBe('cached');
  });
});
