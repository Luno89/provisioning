import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pinnedMongod } from './mongo-place.js';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const pins = JSON.parse(readFileSync(join(REPO, 'dependencies.pins.json'), 'utf8')) as { components: Array<{ kind: string; name: string; version: string }> };
const image = pins.components.find((one) => one.kind === 'image' && one.name === 'mongo');

describe('the Mongo the tests run', () => {
  it('is the mongod npm run setup put in the checkout\'s bin folder, at the version the pinned mongo image runs, so nothing is fetched while tests run', () => {
    const mongod = pinnedMongod();
    expect(mongod).toEqual({ type: 'existing-path', path: join(REPO, 'bin', `mongod-${image?.version}`) });
    expect(existsSync(mongod.path)).toBe(true);
  });
});
