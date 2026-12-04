import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { git } from './gate-runs.js';
import { pinnedImage } from './pinned-image.js';

const ROOT = resolve(import.meta.dirname, '..', '..');
const BUILT_APART = ['caddy', 'mail'] as const;
const PUBLISHED_AS = (name: string): string => `ghcr.io/luno89/nowrinkles/${name}`;

describe('the images of what Koala did not write', () => {
  it.each(BUILT_APART)('%s is pinned at what its docker folder holds, published by the dependency image workflow', (name) => {
    const folder = git(ROOT, ['rev-parse', `HEAD:docker/${name}`]).slice(0, 12);
    const pinned = pinnedImage(PUBLISHED_AS(name));
    expect(pinned, `docker/${name} changed since its image was published; publish it with a signed tag image-${name}-<upstream version>-${folder} and pin the digest it prints`)
      .toMatch(new RegExp(`^${PUBLISHED_AS(name)}:[\\w.]+-${folder}@sha256:[0-9a-f]{64}$`));
  });

  it('are what root runs, each by its pin, and root builds none of them', () => {
    const composeFiles = readdirSync(ROOT).filter((file) => /^docker-compose\..+\.ya?ml$/.test(file));
    for (const file of composeFiles) expect(readFileSync(join(ROOT, file), 'utf8'), `${file} builds an image`).not.toMatch(/^\s*build:/m);
    for (const name of BUILT_APART) {
      expect(readFileSync(join(ROOT, `docker-compose.${name}.yml`), 'utf8')).toContain(`image: ${pinnedImage(PUBLISHED_AS(name))}`);
    }
  });
});
