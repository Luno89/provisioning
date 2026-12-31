import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { downloadBundle, ownBundle, ownVersion, placeOf, prepareBundle } from './agent-bundle.js';
import { BUNDLE_FILE } from './self-update.js';

const URL_OF_AGENT = 'https://koala.test/machine/agent.tgz';
const BYTES = 'the agent bundle';
const SHA = createHash('sha256').update(BYTES).digest('hex');

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'agent-bundle-unit-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const answering = (answer: () => Response | Promise<Response>): typeof fetch => (async () => answer()) as typeof fetch;

describe('which agent a machine says it runs', () => {
  it('is the bundle and version kept beside it', async () => {
    await writeFile(path.join(dir, BUNDLE_FILE), `${SHA}\n`);
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'agent', version: '1.2.3' }));
    expect(ownBundle(dir)).toBe(SHA);
    expect(ownVersion(dir)).toBe('1.2.3');
  });

  it('is unknown when it was not installed from a bundle, or its package names no version', async () => {
    expect(ownBundle(dir)).toBeUndefined();
    expect(ownVersion(dir)).toBeUndefined();
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'agent' }));
    expect(ownVersion(dir)).toBeUndefined();
  });

  it('is an error, never unknown, when what is kept beside it cannot be read', async () => {
    await writeFile(path.join(dir, 'package.json'), '{ "version": ');
    expect(() => ownVersion(dir)).toThrow(SyntaxError);
    expect(() => ownBundle(path.join(dir, 'package.json'))).toThrow('ENOTDIR');
  });
});

describe('downloading the agent Koala names', () => {
  it('keeps the bundle it was sent and says its sha256', async () => {
    const to = path.join(dir, 'agent.tgz');
    expect(await downloadBundle(URL_OF_AGENT, to, answering(() => new Response(BYTES)))).toBe(SHA);
    expect(await readFile(to, 'utf8')).toBe(BYTES);
  });

  it('says where it could not download the agent from when Koala cannot be reached', async () => {
    await expect(downloadBundle(URL_OF_AGENT, path.join(dir, 'agent.tgz'), answering(() => { throw new TypeError('fetch failed'); })))
      .rejects.toThrow(`the agent could not be downloaded from ${URL_OF_AGENT}: fetch failed`);
  });

  it('says what Koala answered when it does not send the agent', async () => {
    await expect(downloadBundle(URL_OF_AGENT, path.join(dir, 'agent.tgz'), answering(() => new Response('gone', { status: 404 }))))
      .rejects.toThrow(`Koala answered 404 when asked for the agent at ${URL_OF_AGENT}`);
  });
});

describe('readying the next agent beside the running one', () => {
  const versionSays = (bundle: string) => recordingProcesses((run) => (run.command === 'node' ? { stdout: `starting\n${JSON.stringify({ bundle, version: '1.2.3' })}\n` } : {}));

  it('unpacks the bundle Koala named, installs its packages, and keeps it once it starts as itself', async () => {
    const place = placeOf(path.join(dir, 'machine'));
    const processes = versionSays(SHA);
    await prepareBundle({ place, bundle: SHA, url: URL_OF_AGENT, node: 'node', processes, fetcher: answering(() => new Response(BYTES)) });
    expect(processes.ran.map((run) => run.command)).toEqual(['tar', 'npm', 'node']);
    expect(processes.ran[1]!.args).toEqual(expect.arrayContaining(['--prefer-offline', '--no-update-notifier']));
    expect(processes.ran.every((run) => run.cwd === place.next)).toBe(true);
    expect(processes.ran[2]!.args).toEqual([path.join(place.next, 'agent.mjs'), 'version']);
    expect(await readFile(path.join(place.next, BUNDLE_FILE), 'utf8')).toBe(`${SHA}\n`);
  });

  it('refuses a bundle that is not the one Koala named, and runs nothing of it', async () => {
    const place = placeOf(path.join(dir, 'machine'));
    const processes = versionSays(SHA);
    const named = 'b'.repeat(64);
    await expect(prepareBundle({ place, bundle: named, url: URL_OF_AGENT, node: 'node', processes, fetcher: answering(() => new Response(BYTES)) }))
      .rejects.toThrow(`the agent Koala sent is not the one it named (its sha256 is ${SHA.slice(0, 12)}, Koala named ${named.slice(0, 12)})`);
    expect(processes.ran).toEqual([]);
    expect(existsSync(place.next)).toBe(false);
  });

  it('removes the next agent when it does not start as itself', async () => {
    const place = placeOf(path.join(dir, 'machine'));
    await expect(prepareBundle({ place, bundle: SHA, url: URL_OF_AGENT, node: 'node', processes: versionSays('c'.repeat(64)), fetcher: answering(() => new Response(BYTES)) }))
      .rejects.toThrow('the new agent did not start as itself');
    expect(existsSync(place.next)).toBe(false);
  });
});
