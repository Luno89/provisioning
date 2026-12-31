import { createServer, type Server } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { here } from './processes.js';
import { watchOutside, type OutsideCall, type OutsideWatch } from './outside-calls.js';
import { until, waiting } from './until.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function aServerTakenForOutside(): Promise<number> {
  const server: Server = createServer((socket) => { socket.on('error', () => undefined).resume(); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanups.push(() => new Promise<void>((done) => { server.close(() => done()); }));
  return (server.address() as AddressInfo).port;
}

const CONNECTS = 'require("node:net").connect(Number(process.argv[1]), "127.0.0.1"); process.stdin.resume()';

const connecting = (port: number, env: Record<string, string> = {}) => {
  const child = here.start({ command: process.execPath, args: ['-e', CONNECTS, String(port)], env });
  cleanups.push(async () => { child.stop(); await child.ended; });
  return child;
};

function watched(port: number, options: { roots: () => number[]; parent?: string; workers?: () => Map<number, string> }): OutsideWatch {
  const watch = watchOutside({ outside: (_ip, at) => at === port, workers: () => new Map(), ...options });
  cleanups.push(() => { watch.stop(); });
  return watch;
}

const seen = (watch: OutsideWatch): Promise<OutsideCall[]> => until('the connection is seen', async () => (watch.calls().length > 0 ? [...watch.calls()] : waiting('nothing seen yet')));

describe('watching what a layer\'s processes reach', () => {
  it('sees what a program a test started reached, whose test it was and what the program is', async () => {
    const port = await aServerTakenForOutside();
    const child = connecting(port);
    const watch = watched(port, { roots: () => [process.pid], workers: () => new Map([[process.pid, 'apps/a/src/a.integration.test.ts']]) });
    const [call] = await seen(watch);
    expect(call).toMatchObject({ ip: '127.0.0.1', port, pid: child.pid, test: 'apps/a/src/a.integration.test.ts' });
    expect(call!.command).toContain('-e');
    expect(watch.calls()).toHaveLength(1);
  });

  it('sees one no longer under the layer by the run its environment names, and nothing of a program that is neither', async () => {
    const port = await aServerTakenForOutside();
    const other = connecting(port);
    const own = connecting(port, { KOALA_TEST_RUN_PARENT: '7:8:/somewhere' });
    const watch = watched(port, { roots: () => [], parent: '7:8:/somewhere' });
    const calls = await seen(watch);
    expect(calls.map((call) => call.pid)).toEqual([own.pid]);
    expect(other.pid).not.toBe(own.pid);
  });
});
