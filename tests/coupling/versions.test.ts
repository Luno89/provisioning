import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT } from './artifacts.js';
import { PINNED_BEHIND, versionsOf } from './versions.js';

const LOCK = JSON.stringify({ packages: {
  '': { name: 'koala' },
  'node_modules/mongodb': { version: '6.12.0' },
  'node_modules/mongodb/node_modules/bson': { version: '6.0.0' },
  'node_modules/@temporalio/client': { version: '1.13.1' },
  'node_modules/yaml': { version: '2.9.0' },
} });
const pins = (mongo: string) => JSON.stringify({ components: [
  { kind: 'image', name: 'mongo', version: mongo },
  { kind: 'binary', name: 'temporal-cli', version: '1.10.1' },
  { kind: 'image', name: 'temporalio/server', version: '1.32.2' },
  { kind: 'binary', name: 'kubectl', version: 'v1.36.2' },
] });

describe('the versions a dependency call runs against', () => {
  it('reads each package installed at the top of the lockfile, leaving out what a package installs for itself', () => {
    expect(versionsOf(LOCK, JSON.stringify({ components: [] }))).toMatchObject({ mongodb: '6.12.0', '@temporalio/client': '1.13.1', yaml: '2.9.0' });
    expect(versionsOf(LOCK, JSON.stringify({ components: [] }))).not.toHaveProperty('bson');
  });

  it('adds to a package the pinned program or image its calls reach, so a new pin is a new version of that package', () => {
    const versions = versionsOf(LOCK, pins('8.0.38'));
    expect(versions.mongodb).toBe('6.12.0 mongo@8.0.38');
    expect(versions['@temporalio/client']).toBe('1.13.1 temporal-cli@1.10.1 temporalio/server@1.32.2');
    expect(versions['node:child_process']).toBe('kubectl@v1.36.2');
    expect(versions.yaml).toBe('2.9.0');
    expect(versions).not.toHaveProperty('connect-mongo');
    expect(versionsOf(LOCK, pins('8.0.39')).mongodb).not.toBe(versions.mongodb);
  });

  it('names only pins the pins file holds', () => {
    const named = new Set((JSON.parse(readFileSync(join(ROOT, 'dependencies.pins.json'), 'utf8')) as { components: Array<{ name: string }> }).components.map((pin) => pin.name));
    expect(Object.values(PINNED_BEHIND).flat().filter((name) => !named.has(name))).toEqual([]);
  });
});
