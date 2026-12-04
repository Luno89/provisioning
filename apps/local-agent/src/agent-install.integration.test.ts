import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { AGENT_PINS, type AgentPin, type AgentPins, type PinnedBuild } from './agent-pins.js';
import { installAgent, systemInstallDeps, type InstallDeps } from './agent-install.js';

let dir: string;
let server: Server;
let base: string;
const served = new Map<string, Buffer>();
const asked: string[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'agent-install-'));
  served.clear();
  asked.length = 0;
  server = createServer((req, res) => {
    asked.push(req.url ?? '');
    const body = served.get(req.url ?? '');
    if (!body) return void res.writeHead(404).end('missing');
    res.writeHead(200).end(body);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', () => listening()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>((closed) => server.close(() => closed()));
  await rm(dir, { recursive: true, force: true });
});

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const program = async (name: string): Promise<string> => {
  const source = path.join(dir, 'source', name);
  await mkdir(path.dirname(source), { recursive: true });
  await writeFile(source, '#!/bin/sh\necho hi\n');
  return source;
};

const zipped = async (name: string): Promise<Buffer> => {
  const archive = path.join(dir, `${name}.zip`);
  execFileSync('python3', ['-I', '-m', 'zipfile', '-c', archive, await program(name)]);
  return readFile(archive);
};

const tarred = async (name: string): Promise<Buffer> => {
  await program(name);
  const archive = path.join(dir, `${name}.tar.gz`);
  execFileSync('tar', ['-czf', archive, '-C', path.join(dir, 'source'), `./${name}`]);
  return readFile(archive);
};

const servedAt = (file: string, bytes: Buffer, unpack: PinnedBuild['unpack'], sha = sha256(bytes)): PinnedBuild => {
  served.set(`/${file}`, bytes);
  return { url: `${base}/${file}`, sha256: sha, unpack };
};

const pinsWith = (id: keyof AgentPins, build: PinnedBuild, more: Partial<AgentPin> = {}): AgentPins => ({
  ...AGENT_PINS,
  [id]: { ...AGENT_PINS[id], ...more, builds: { 'linux-x64': build } },
});

const deps = (pins: AgentPins): InstallDeps => ({
  ...systemInstallDeps(),
  platform: 'linux',
  arch: 'x64',
  nodeVersion: 'v20.11.0',
  pins,
  npm: async () => { throw new Error('npm must not be asked'); },
});

describe('installing an agent a machine lacks, from its pin', () => {
  it('downloads the pinned zip for this machine, checks it, and leaves its command runnable', async () => {
    const into = path.join(dir, 'agents', 'antigravity-acp');
    const build = servedAt('agy.zip', await zipped('agy_acp_server.par'), 'zip');
    const outcome = await installAgent({ pin: 'antigravity-acp', into }, deps(pinsWith('antigravity-acp', build)));
    expect(outcome).toEqual({ ok: true, output: `Installed Google Antigravity ${AGENT_PINS['antigravity-acp'].version} in ${into}` });
    expect(asked).toEqual(['/agy.zip']);
    await access(path.join(into, 'agy_acp_server.par'), constants.X_OK);
    expect(await readdir(path.join(dir, 'agents'))).toEqual(['antigravity-acp']);
  });

  it('installs Goose from its pinned tarball', async () => {
    const into = path.join(dir, 'agents', 'goose');
    const build = servedAt('goose.tar.gz', await tarred('goose'), 'tar');
    const outcome = await installAgent({ pin: 'goose', into }, deps(pinsWith('goose', build)));
    expect(outcome).toEqual({ ok: true, output: `Installed Goose ${AGENT_PINS.goose.version} in ${into}` });
    await access(path.join(into, 'goose'), constants.X_OK);
    expect(await readdir(path.join(dir, 'agents'))).toEqual(['goose']);
  });

  it('keeps what was installed before when the download fails or is not the pinned build', async () => {
    const into = path.join(dir, 'agents', 'goose');
    await mkdir(into, { recursive: true });
    await writeFile(path.join(into, 'goose'), 'old');
    const missing = await installAgent({ pin: 'goose', into }, deps(pinsWith('goose', { url: `${base}/gone.tar.gz`, sha256: 'a'.repeat(64), unpack: 'tar' })));
    expect(missing).toEqual({ ok: false, output: `downloading ${base}/gone.tar.gz failed (404)` });
    const tampered = await installAgent({ pin: 'goose', into }, deps(pinsWith('goose', servedAt('goose.tar.gz', await tarred('goose'), 'tar', 'b'.repeat(64)))));
    expect(tampered.ok).toBe(false);
    expect(tampered.output).toContain('is not the pinned build');
    expect(await readFile(path.join(into, 'goose'), 'utf8')).toBe('old');
    expect(await readdir(path.join(dir, 'agents'))).toEqual(['goose']);
  });

  it('says the adapter needs a newer Node.js when npm refuses it for its engine', async () => {
    const refusing = recordingProcesses(() => ({ code: 1, stderr: 'npm error code EBADENGINE\nnpm error engine Not compatible with your version of node/npm' }));
    const tarball = Buffer.from('a pinned npm tarball');
    const pins = pinsWith('codex-acp', servedAt('codex-acp.tgz', tarball, 'npm'));
    const outcome = await installAgent({ pin: 'codex-acp', into: path.join(dir, 'agents', 'codex-acp') }, { ...deps(pins), npm: systemInstallDeps(refusing).npm });
    expect(outcome.ok).toBe(false);
    expect(outcome.output.split('\n')[0]).toBe("Codex ACP adapter needs a newer Node.js than this machine's v20.11.0");
    expect(await readdir(path.join(dir, 'agents'))).toEqual([]);
  });

  describe('with this machine\'s own npm', () => {
    let home: string | undefined;
    beforeEach(async () => {
      home = process.env.HOME;
      process.env.HOME = path.join(dir, 'home');
      await mkdir(process.env.HOME, { recursive: true });
      await writeFile(path.join(process.env.HOME, '.npmrc'), 'offline=true\naudit=false\nfund=false\nupdate-notifier=false\n');
    });
    afterEach(() => { process.env.HOME = home; });

    const adapter = async (engines?: Record<string, string>): Promise<Buffer> => {
      const made = path.join(dir, 'made', 'package');
      await mkdir(made, { recursive: true });
      await writeFile(path.join(made, 'package.json'), JSON.stringify({ name: 'koala-test-acp', version: '0.91.0', bin: { 'codex-acp': 'acp.js' }, ...(engines ? { engines } : {}) }));
      await writeFile(path.join(made, 'acp.js'), '#!/usr/bin/env node\n');
      const tarball = path.join(dir, 'koala-test-acp-0.91.0.tgz');
      execFileSync('tar', ['-czf', tarball, '-C', path.dirname(made), 'package']);
      return readFile(tarball);
    };

    it('installs the pinned npm tarball into Koala\'s own folder for it, and its command runs from there', async () => {
      const into = path.join(dir, 'agents', 'codex-acp');
      const pins = pinsWith('codex-acp', servedAt('codex-acp.tgz', await adapter(), 'npm'));
      const outcome = await installAgent({ pin: 'codex-acp', into }, { ...systemInstallDeps(), platform: 'linux', arch: 'x64', pins });
      expect(outcome, outcome.output).toEqual({ ok: true, output: `Installed Codex ACP adapter ${AGENT_PINS['codex-acp'].version} in ${into}` });
      await access(path.join(into, 'node_modules', '.bin', 'codex-acp'), constants.X_OK);
      expect(await readdir(path.join(dir, 'agents'))).toEqual(['codex-acp']);
    });

    it('says the adapter needs a newer Node.js when this machine\'s npm refuses it for its engine, and installs nothing', async () => {
      const into = path.join(dir, 'agents', 'codex-acp');
      const pins = pinsWith('codex-acp', servedAt('codex-acp.tgz', await adapter({ node: '>=99' }), 'npm'));
      const outcome = await installAgent({ pin: 'codex-acp', into }, { ...systemInstallDeps(), platform: 'linux', arch: 'x64', pins });
      expect(outcome.ok).toBe(false);
      expect(outcome.output.split('\n')[0]).toBe(`Codex ACP adapter needs a newer Node.js than this machine's ${process.version}`);
      expect(await readdir(path.join(dir, 'agents'))).toEqual([]);
    });
  });
});
