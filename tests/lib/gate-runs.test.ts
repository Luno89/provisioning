import { describe, expect, it } from 'vitest';
import { carriedLine, noNetworkOf, ranRound, tellingRunning, type RoundResult } from './gate-runs.js';
import { MemoryShortError } from '../tiers/room.js';
import type { RoundEntry } from './gates.js';

describe('a round of VM suites', () => {
  const step = (script: string) => ({ name: script, script: `test:${script}` });
  const round: RoundEntry[] = [{ steps: [step('mesh-live'), step('routing-live')], memoryMB: 40960, world: 'A' }, { steps: [step('hardening-live')], memoryMB: 2048 }];

  it('starts nothing where its memory is not there, and says why for each of its suites', async () => {
    const asked: [string, number][] = [];
    const started: RoundEntry[] = [];
    const results = await ranRound(round, async (purpose, needsMB) => { asked.push([purpose, needsMB]); throw new MemoryShortError('only 30.0 GB is free'); }, async (entry) => { started.push(entry); return []; });
    expect(asked).toEqual([['world A (mesh-live, routing-live) + hardening-live', 43008]]);
    expect(started).toEqual([]);
    expect(results.map(({ step: { script }, passed, notRun }) => ({ script, passed, notRun }))).toEqual(['mesh-live', 'routing-live', 'hardening-live'].map((script) => ({ script: `test:${script}`, passed: false, notRun: 'only 30.0 GB is free' })));
  });

  it('runs every entry side by side where it is, and gives what each of them ended with', async () => {
    const result = (script: string): RoundResult => ({ step: step(script), passed: true, minutes: 1, seconds: 60, log: script });
    const results = await ranRound(round, async () => undefined, async (entry) => entry.steps.map((one) => result(one.name)));
    expect(results.map((one) => one.log)).toEqual(['mesh-live', 'routing-live', 'hardening-live']);
  });

  it('ends the run where the memory could not be read at all', async () => {
    await expect(ranRound(round, async () => { throw new Error('/proc/meminfo has no MemAvailable'); }, async () => [])).rejects.toThrow('/proc/meminfo has no MemAvailable');
  });
});

describe('what a run has begun and not finished', () => {
  it('is told at every change, suites side by side together, so a run ended from outside is known to have left them', () => {
    const told: (readonly string[])[] = [];
    const running = tellingRunning((scripts) => { told.push(scripts); });
    running.begins(['test:mesh-live', 'test:routing-live']);
    running.begins(['test:release-live']);
    running.ends('test:mesh-live');
    expect(told).toEqual([['test:mesh-live', 'test:routing-live'], ['test:mesh-live', 'test:routing-live', 'test:release-live'], ['test:routing-live', 'test:release-live']]);
  });
});

const scan = (why: string): Error =>
  new Error(`osv-scanner could not scan package-lock.json: Error during extraction: (extracting as vulnmatch/osvdev) max retries exceeded: attempt 4: ${why}`);
const asking = 'request failed: Post "https://api.osv.dev/v1/querybatch":';

describe('a scan of the packages that failed', () => {
  it('had no network when the connection to OSV was never opened', () => {
    for (const why of [
      'dial tcp: lookup api.osv.dev on 192.0.2.53:53: no such host',
      'dial tcp: lookup api.osv.dev on 192.0.2.53:53: server misbehaving',
      'dial tcp 192.0.2.1:443: connect: network is unreachable',
      'dial tcp 192.0.2.1:443: connect: no route to host',
      'dial tcp 192.0.2.1:443: i/o timeout',
    ]) expect(noNetworkOf(scan(`${asking} ${why}`)), why).toBe(true);
  });

  it('had a network when OSV answered with an error, or its certificate was refused, so the last read is never carried for it', () => {
    for (const why of [
      'server error: 503 Service Unavailable from https://api.osv.dev/v1/querybatch',
      'client error: status="400 Bad Request" body={"code":3,"message":"Invalid query"} from https://api.osv.dev/v1/querybatch',
      `${asking} tls: failed to verify certificate: x509: certificate signed by unknown authority`,
      `${asking} remote error: tls: handshake failure`,
      `${asking} EOF`,
    ]) expect(noNetworkOf(scan(why)), why).toBe(false);
  });
});

describe('what ship says of advisories carried from an earlier read', () => {
  const carried = { commit: '9582daebb02cfdeb5713f60f777e5388f53e0b9e', at: '2026-12-24T08:00:00.000Z' };

  it('says how old they are and that newer ones are not among them, never that they still stand', () => {
    const line = carriedLine(carried, new Date('2026-12-27T09:30:00.000Z'));
    expect(line).toBe('OSV could not be reached, so these are the advisories it named 3 days ago (2026-12-24T08:00:00.000Z, on 9582daebb02c): any published since are not here');
    expect(line).not.toContain('stand');
  });

  it('counts hours within two days, and says less than an hour when it is', () => {
    expect(carriedLine(carried, new Date('2026-12-25T09:30:00.000Z'))).toContain('25 hours ago');
    expect(carriedLine(carried, new Date('2026-12-24T09:05:00.000Z'))).toContain('1 hour ago');
    expect(carriedLine(carried, new Date('2026-12-24T08:20:00.000Z'))).toContain('less than an hour ago');
  });
});
