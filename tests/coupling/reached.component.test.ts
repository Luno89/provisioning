import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshPlaces } from '../lib/fresh-places.js';
import { here } from '../lib/processes.js';
import { innerRunEnv } from '../tiers/inner-run.js';

const CHECKOUT = resolve(import.meta.dirname, '..', '..');
const TSX = join(CHECKOUT, 'node_modules', '.bin', 'tsx');
const aPlace = freshPlaces('reached-');

describe('a run of what a change reaches', () => {
  it('runs the listed files of each layer alone, in their own workspace, and stops at the first layer that fails, naming the file', async () => {
    const place = aPlace();
    const ranIn = join(place, 'ran');
    const run = await here.run({ command: TSX, args: [join(import.meta.dirname, 'fixture-reached', 'runs-reached.ts')], cwd: CHECKOUT, env: { ...process.env, ...innerRunEnv({ KOALA_TEST_RUNS: join(place, 'runs'), CI: '1', FORCE_COLOR: '0', FIXTURE_RAN: ranIn }) } });
    const said = `${run.stdout}${run.stderr}`;
    expect(existsSync(ranIn) ? readFileSync(ranIn, 'utf8') : said).toBe('listed\nbreaks\n');
    expect(run.code, said).toBe(1);
    expect(said).toContain('the component layer failed, so integration did not run');
    expect(said).toMatch(/npx vitest run --project component \S*breaks\.component\.test\.mjs/);
  });
});
