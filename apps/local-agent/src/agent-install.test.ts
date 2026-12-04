import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProcessFailed } from '@koala/engine-core/processes';
import { AGENT_PINS, type AgentPins, type AgentTarget, type PinnedAgentId, type PinnedBuild } from './agent-pins.js';
import { installAgent, type InstallDeps } from './agent-install.js';

interface Component { name: string; version: string; source?: string; sha256?: string; sha256s?: Record<string, string> }
const pinsFile = JSON.parse(readFileSync(new URL('../../../dependencies.pins.json', import.meta.url), 'utf8')) as { components: Component[] };

const COMPONENTS: Record<PinnedAgentId, string> = {
  'antigravity-acp': 'antigravity-acp',
  'claude-agent-acp': 'claude-agent-acp',
  'codex-acp': '@agentclientprotocol/codex-acp',
  goose: 'goose',
};
const MACHINES: [string, string, AgentTarget][] = [['linux', 'x64', 'linux-x64'], ['linux', 'arm64', 'linux-arm64'], ['darwin', 'x64', 'darwin-x64'], ['darwin', 'arm64', 'darwin-arm64']];

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'agent-install-unit-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const answering = (asked: string[], body: () => Response): typeof fetch => (async (input: string | URL | Request) => {
  asked.push(String(input));
  return body();
}) as typeof fetch;

const deps = (fetchFn: typeof fetch, platform = 'linux', arch = 'x64'): InstallDeps => ({
  fetch: fetchFn,
  platform,
  arch,
  nodeVersion: 'v22.0.0',
  pins: AGENT_PINS,
  unpack: async () => { throw new Error('nothing is unpacked here'); },
  npm: async () => { throw new Error('npm must not be asked'); },
});

describe('installing a coding agent from its pin', () => {
  it('asks only for the build dependencies.pins.json pins for this machine, never the ACP registry', async () => {
    for (const [id, name] of Object.entries(COMPONENTS) as [PinnedAgentId, string][]) {
      const pinned = pinsFile.components.find((component) => component.name === name);
      expect(pinned, `${name} in dependencies.pins.json`).toBeDefined();
      for (const [platform, arch, target] of MACHINES) {
        const asked: string[] = [];
        const outcome = await installAgent({ pin: id, into: path.join(dir, id) }, deps(answering(asked, () => new Response('not here', { status: 404 })), platform, arch));
        expect(asked, `${id} on ${target}`).toHaveLength(1);
        expect(asked[0]!.startsWith(pinned!.source!), `${asked[0]} is under ${pinned!.source}`).toBe(true);
        expect(asked[0]).toContain(pinned!.version);
        expect(asked[0]).not.toContain('raw.githubusercontent.com');
        expect(AGENT_PINS[id].builds[target]?.sha256, `${id} on ${target}`).toBe(pinned!.sha256s?.[target] ?? pinned!.sha256);
        expect(outcome).toEqual({ ok: false, output: `downloading ${asked[0]} failed (404)` });
      }
    }
  });

  it('refuses a download that is not the pinned build, unpacks nothing and leaves nothing behind', async () => {
    const asked: string[] = [];
    const into = path.join(dir, 'agents', 'goose');
    const outcome = await installAgent({ pin: 'goose', into }, deps(answering(asked, () => new Response('a build someone swapped'))));
    const pin = AGENT_PINS.goose;
    expect(outcome.ok).toBe(false);
    expect(outcome.output).toBe(`the download of Goose ${pin.version} from ${asked[0]} is not the pinned build (its sha256 is ${createHash('sha256').update('a build someone swapped').digest('hex')}, the pin is ${pin.builds['linux-x64']!.sha256}), so nothing was installed`);
    expect(await readdir(path.join(dir, 'agents'))).toEqual([]);
  });

  it('refuses a machine Koala pins no build for, and downloads nothing', async () => {
    const asked: string[] = [];
    const outcome = await installAgent({ pin: 'goose', into: path.join(dir, 'goose') }, deps(answering(asked, () => new Response('')), 'win32', 'x64'));
    expect(outcome).toEqual({ ok: false, output: `Goose ${AGENT_PINS.goose.version} has no pinned build for win32 on x64` });
    expect(asked).toEqual([]);
  });

  it('refuses an agent Koala holds no pin for, and downloads nothing', async () => {
    const asked: string[] = [];
    const outcome = await installAgent({ pin: 'goose', into: path.join(dir, 'goose') }, { ...deps(answering(asked, () => new Response(''))), pins: { ...AGENT_PINS, goose: undefined } as unknown as InstallDeps['pins'] });
    expect(outcome).toEqual({ ok: false, output: 'Koala holds no pin for goose, so it installs nothing for it' });
    expect(asked).toEqual([]);
  });
});

describe('unpacking the pinned build of a coding agent', () => {
  const BODY = 'the pinned build';
  const pinned = (unpack: PinnedBuild['unpack']): AgentPins => ({
    ...AGENT_PINS,
    goose: { ...AGENT_PINS.goose, before: '2026-11-01T00:00:00Z', builds: { 'linux-x64': { url: 'https://builds.test/goose', sha256: createHash('sha256').update(BODY).digest('hex'), unpack } } },
  });
  const placing = (into: string) => writeFile(path.join(into, AGENT_PINS.goose.command), '#!/bin/sh\n');
  const runnable = async (file: string) => ((await stat(file)).mode & 0o111) === 0o111;

  it('unpacks an archive into the agent\'s folder and leaves its command runnable', async () => {
    const unpacked: string[] = [];
    const into = path.join(dir, 'agents', 'goose');
    const outcome = await installAgent({ pin: 'goose', into }, {
      ...deps(answering([], () => new Response(BODY))),
      pins: pinned('tar'),
      unpack: async (archive, kind, folder) => { unpacked.push(`${kind} ${path.basename(archive)}`); await placing(folder); },
    });
    expect(outcome).toEqual({ ok: true, output: `Installed Goose ${AGENT_PINS.goose.version} in ${into}` });
    expect(unpacked).toEqual(['tar goose.download.tar.gz']);
    expect(await runnable(path.join(into, AGENT_PINS.goose.command))).toBe(true);
    expect(await readdir(path.join(dir, 'agents'))).toEqual(['goose']);
  });

  it('installs an npm package with the pin\'s cut-off date and leaves its command runnable', async () => {
    const asked: Array<[string, string | undefined]> = [];
    const into = path.join(dir, 'agents', 'goose');
    const outcome = await installAgent({ pin: 'goose', into }, {
      ...deps(answering([], () => new Response(BODY))),
      pins: pinned('npm'),
      npm: async (tarball, folder, before) => { asked.push([path.basename(tarball), before]); await placing(folder); return 'added 1 package'; },
    });
    expect(outcome.ok).toBe(true);
    expect(asked).toEqual([['goose.download.tgz', '2026-11-01T00:00:00Z']]);
    expect(await runnable(path.join(into, AGENT_PINS.goose.command))).toBe(true);
  });

  it('says the machine\'s Node.js is too old when npm refuses the package\'s engine, with the end of what npm said', async () => {
    const into = path.join(dir, 'agents', 'goose');
    const said = [...Array.from({ length: 24 }, (_, line) => `npm warn line ${line + 1}`), 'npm error code EBADENGINE'].join('\n');
    const outcome = await installAgent({ pin: 'goose', into }, {
      ...deps(answering([], () => new Response(BODY))),
      pins: pinned('npm'),
      npm: async () => { throw new ProcessFailed({ command: 'npm', args: ['install', 'goose.tgz'] }, { code: 1, stdout: '', stderr: said }); },
    });
    expect(outcome.ok).toBe(false);
    const lines = outcome.output.split('\n');
    expect(lines.slice(0, 2)).toEqual(['Goose needs a newer Node.js than this machine\'s v22.0.0', 'npm install goose.tgz exited 1']);
    expect(lines.slice(2)).toHaveLength(20);
    expect(lines[2]).toBe('npm warn line 6');
    expect(lines.at(-1)).toBe('npm error code EBADENGINE');
    expect(await readdir(path.join(dir, 'agents'))).toEqual([]);
  });

  it('says why when npm could not install the package for another reason', async () => {
    const outcome = await installAgent({ pin: 'goose', into: path.join(dir, 'agents', 'goose') }, {
      ...deps(answering([], () => new Response(BODY))),
      pins: pinned('npm'),
      npm: async () => { throw new Error('npm is not installed on this machine'); },
    });
    expect(outcome).toEqual({ ok: false, output: 'npm is not installed on this machine' });
  });
});
