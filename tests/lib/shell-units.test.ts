import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { batsFiles, batsResults, batsTools, runsBats } from './shell-units.js';

const ROOT = join(import.meta.dirname, 'fixture-shell-units');
const pinning = (fetch: Record<string, string>) => ({
  components: Object.entries(fetch).map(([name, how]) => ({ name, version: '1.0.0', sha256: 'a'.repeat(64), source: 'https://example.org/x.tar.gz', fetch: how, ciTool: true })),
});
const ALL = { 'bats-core': 'tree:bats-core-1.0.0/bin/bats', 'bats-support': 'library:bats-support-1.0.0/load.bash', 'bats-assert': 'library:bats-assert-1.0.0/load.bash' };

describe('the pinned bats the scripts\' unit tests run on', () => {
  it('is found where ci-tools.sh unpacks each pin, once it has been fetched', () => {
    const tools = batsTools('/repo', pinning(ALL), '/repo/.ci-tools', () => true);
    expect(tools).toEqual({
      bats: '/repo/.ci-tools/bats-core-1.0.0/bats-core-1.0.0/bin/bats',
      support: '/repo/.ci-tools/bats-support-1.0.0/bats-support-1.0.0/load.bash',
      assert: '/repo/.ci-tools/bats-assert-1.0.0/bats-assert-1.0.0/load.bash',
    });
  });

  it('says which is not fetched and how to fetch it, rather than running anything else', () => {
    const tools = batsTools('/repo', pinning(ALL), '/repo/.ci-tools', (path) => !path.includes('bats-assert'));
    expect(tools).toEqual({ missing: 'bats-assert 1.0.0 is not fetched into .ci-tools: npm run test:unit fetches it, or bash scripts/ci-tools.sh bats-assert, at its pinned checksum' });
  });

  it('refuses a pin that is not a test tool, or that unpacks no folder', () => {
    const { 'bats-support': _support, ...unpinned } = ALL;
    expect(batsTools('/repo', pinning(unpinned), '/repo/.ci-tools', () => true)).toEqual({ missing: 'bats-support is not pinned in dependencies.pins.json as a test tool, so the scripts\' unit tests cannot run' });
    expect(batsTools('/repo', pinning({ ...ALL, 'bats-core': 'binary' }), '/repo/.ci-tools', () => true)).toEqual({ missing: 'bats-core is pinned to be fetched as binary, which unpacks no folder to run it from' });
  });
});

describe('what a unit test may start', () => {
  const allowed = runsBats('/repo/.ci-tools/bats-core-1.0.0/bats-core-1.0.0/bin/bats');

  it('is bash running the pinned bats', () => {
    expect(allowed('bash', ['/repo/.ci-tools/bats-core-1.0.0/bats-core-1.0.0/bin/bats', '--tap', 'x.bats'])).toBe(true);
  });

  it('is nothing else: not bash running a script, not another bats, not another program', () => {
    expect(allowed('bash', ['scripts/root-node/update.sh'])).toBe(false);
    expect(allowed('bash', ['/usr/bin/bats', '--tap', 'x.bats'])).toBe(false);
    expect(allowed('sh', ['/repo/.ci-tools/bats-core-1.0.0/bats-core-1.0.0/bin/bats'])).toBe(false);
    expect(allowed('kubectl', ['version'])).toBe(false);
    expect(allowed('bash', [])).toBe(false);
  });
});

describe('the scripts\' unit test files', () => {
  it('are the *.bats files in a tests folder beside the scripts', () => {
    expect(batsFiles(ROOT)).toEqual(['scripts/machine/tests/machine.bats', 'scripts/root-node/tests/root-ready.bats']);
  });
});

describe('what bats says of each test', () => {
  it('is read from its TAP: each test passed, failed with why, or was skipped', () => {
    const tap = [
      '1..3',
      'ok 1 refuses a lab without its domain',
      'not ok 2 keeps a key it already has',
      '# (in test file scripts/root-node/tests/x.bats, line 9)',
      '#   `assert_output "kept"\' failed',
      'ok 3 waits for nothing # skip not yet',
      '',
    ].join('\n');
    expect(batsResults(tap)).toEqual([
      { name: 'refuses a lab without its domain', ok: true, skipped: false, said: '' },
      { name: 'keeps a key it already has', ok: false, skipped: false, said: '(in test file scripts/root-node/tests/x.bats, line 9)\n  `assert_output "kept"\' failed\n' },
      { name: 'waits for nothing', ok: true, skipped: true, said: 'not yet' },
    ]);
  });
});
