import { closeSync, openSync, readFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { DISK_TESTS, type TestRun } from '@koala/environments';
import { gatherEnv } from '../coupling/artifacts.js';
import { freshPlaces } from '../lib/fresh-places.js';
import type { AllowedCall } from '../lib/outside-calls.js';
import { innerRunEnv } from './inner-run.js';
import { runLayerProcess } from './layer-process.js';
import { thisRun } from './run-stamp.js';

const VITEST = join(resolve(import.meta.dirname, '..', '..'), 'node_modules', '.bin', 'vitest');
const REACHES = join(import.meta.dirname, 'fixture-calls-out');
const TEST = 'tests/tiers/fixture-calls-out/reaches.component.test.mts';
const aPlace = freshPlaces('layer-outside-');

async function aServerTakenForOutside(): Promise<{ port: number; seen: () => void }> {
  let letGo = (): void => undefined;
  const seen = new Promise<void>((done) => { letGo = done; });
  const server = createServer((socket) => {
    socket.on('error', () => undefined).resume();
    void seen.then(() => socket.end('seen'));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  onTestFinished(() => new Promise<void>((done) => { server.close(() => done()); }));
  return { port: (server.address() as AddressInfo).port, seen: () => { letGo(); } };
}

async function layerReaching(allowed: readonly AllowedCall[], reaches = true): Promise<{ ended: Awaited<ReturnType<typeof runLayerProcess>>; said: string[]; port: number; log: string }> {
  const place = aPlace();
  const { port, seen } = await aServerTakenForOutside();
  const said: string[] = [];
  const parent: TestRun = { ...(await thisRun(process.env)), root: join(place, 'koala-tests') };
  const env = gatherEnv({ ...process.env, ...innerRunEnv({ CI: '1', FORCE_COLOR: '0', TMPDIR: place, ...(reaches ? { FIXTURE_REACHES: String(port) } : {}) }) }, undefined, parent);
  const log = join(place, 'layer.log');
  const out = openSync(log, 'w');
  try {
    const ended = await runLayerProcess({
      layer: 'component', workspace: 'a fixture', command: VITEST, args: ['run', '--project', 'component'], cwd: REACHES, env, stdio: ['ignore', out, out], parent, leftovers: { containers: false, disk: DISK_TESTS },
      outside: { allowed, refuses: true, isOutside: (_ip, at) => at === port, seen, say: (line) => said.push(line) },
    });
    return { ended, said, port, log: readFileSync(log, 'utf8') };
  } finally {
    closeSync(out);
  }
}

describe('a layer whose tests all pass', () => {
  it('fails when one of them reached outside this computer, naming the test, the program and where it went', async () => {
    const { ended, said, port, log } = await layerReaching([]);
    expect(log).toContain('1 passed');
    expect(ended, log).toEqual({ code: 1 });
    expect(said.join('\n')).toContain(`${TEST}: ${process.execPath} -e`);
    expect(said.join('\n')).toContain(`reached 127.0.0.1:${port}`);
    expect(said[0]).toContain('the component layer of a fixture reached outside this computer');
  });

  it('passes when the list allows that test the program, saying what it reached and why', async () => {
    const { ended, said, log } = await layerReaching([{ test: TEST, program: 'node', host: 'the fixture server', why: 'it is what this proves' }]);
    expect(ended, log).toEqual({ code: 0 });
    expect(said.join('\n')).toContain('allowed for the fixture server: it is what this proves');
  });

  it('passes and says nothing when none of them did', async () => {
    const { ended, said, log } = await layerReaching([], false);
    expect(ended, log).toEqual({ code: 0 });
    expect(said).toEqual([]);
  });
});
