import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { composeCommand, localCommands, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { rootServicesWorld } from '../../apps/backend/src/platform/testing/root-services-world.js';
import { rootServicesAt, rootServiceSteps } from '../../apps/backend/src/platform/wiring/root-services.js';
import { spawnScript } from '../coupling/shell-trace.js';
import { executable, scratchFolders } from './script-folders.js';

const HELPER = new URL('../../scripts/root-node/headscale-key.sh', import.meta.url).pathname;
const commands = localCommands(process.env);
const quiet = { line: () => undefined };
const scratch = scratchFolders();
const made: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const down of made.splice(0)) await down();
});

async function headscale(): Promise<string> {
  const { places, program, down } = await rootServicesWorld();
  made.push(down);
  const services = rootServicesAt(places, program, () => 'k'.repeat(64));
  await runSteps(rootServiceSteps(services, ['headscale']), { commands }, memoryReporter());
  return (await commands.run(composeCommand({ program, files: services.headscale.files, project: places.project }, ['ps', '-q', 'headscale']), quiet)).stdout.trim();
}

const headscaleSays = async (container: string, ...args: string[]): Promise<string> => (await commands.run({ command: 'docker', args: ['exec', container, 'headscale', ...args] }, quiet)).stdout.trim();

describe('root\'s Headscale API key, against the Headscale root pins', () => {
  it('lives 90 days, is renewed once fewer than 30 are left or when it was made to live longer, and the key it replaces is expired only when asked', async () => {
    const container = await headscale();
    const dir = scratch('headscale-key-');
    const env = join(dir, 'backend.env');
    writeFileSync(env, 'PUBLIC_URL=https://app.example\n', { mode: 0o600 });
    const wrapper = join(dir, 'renew.sh');
    executable(wrapper, `#!/usr/bin/env bash\nset -euo pipefail\n. "${HELPER}"\nHEADSCALE_CONTAINER="$1"\nheadscale_key_renew "$2"\nif [ "\${3:-}" = retire ]; then headscale_key_retire; fi\n`);
    const renew = (retire: boolean) => spawnScript(wrapper, [container, env, ...(retire ? ['retire'] : [])], { encoding: 'utf8' });
    const keyIn = (): string => /^HEADSCALE_API_KEY=(hskey-api-\S+)$/m.exec(readFileSync(env, 'utf8'))?.[1] ?? '';
    const daysLeft = async (key: string): Promise<number> => {
      const listed = JSON.parse(await headscaleSays(container, 'apikeys', 'list', '-o', 'json')) as Array<{ prefix: string; expiration: { seconds: string | number } }>;
      const found = listed.find((entry) => entry.prefix === `${key.slice(0, 22)}-***`);
      if (!found) throw new Error(`Headscale lists no key ${key.slice(0, 22)}`);
      return (Number(found.expiration.seconds) * 1000 - Date.now()) / 86_400_000;
    };

    const first = renew(false);
    expect(first.status, first.stderr).toBe(0);
    const key = keyIn();
    expect(await daysLeft(key)).toBeGreaterThan(89.9);
    expect(await daysLeft(key)).toBeLessThanOrEqual(90);
    expect(`${first.stdout}${first.stderr}`).not.toContain(key);
    const again = renew(true);
    expect(again.status, again.stderr).toBe(0);
    expect(keyIn()).toBe(key);
    expect(await daysLeft(key)).toBeGreaterThan(89.9);

    for (const life of ['87600h', '240h']) {
      const old = await headscaleSays(container, 'apikeys', 'create', '--expiration', life);
      writeFileSync(env, `PUBLIC_URL=https://app.example\nHEADSCALE_API_KEY=${old}\n`, { mode: 0o600 });
      const renewed = renew(true);
      expect(renewed.status, renewed.stderr).toBe(0);
      expect(keyIn()).not.toBe(old);
      expect(await daysLeft(keyIn())).toBeGreaterThan(89.9);
      expect(await daysLeft(old)).toBeLessThanOrEqual(0);
    }
    expect(readFileSync(env, 'utf8')).toMatch(/^PUBLIC_URL=https:\/\/app\.example\nHEADSCALE_API_KEY=hskey-api-\S+\n$/);
  });
});
