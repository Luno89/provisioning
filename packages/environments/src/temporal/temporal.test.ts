import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runSteps, type Command } from '@koala/provision';
import { fakeCommands, memoryReporter } from '@koala/provision/testing';
import { temporalJwks } from '@koala/engine-core/temporal-auth';
import { scratch } from '../../testing/scratch.js';
import type { WorldContext } from '../registry.js';
import { temporal, temporalHolderOf, temporalJwksStep, temporalProcess, temporalProcessStep, temporalTlsStep, type TemporalProcessPlace } from './temporal.js';

const KEY = 'k'.repeat(64);
const { folder } = scratch('koala-temporal-', {});

const extensions: string[] = [];

const openssl = () => fakeCommands((command: Command) => {
  if (command.command !== 'openssl') return undefined;
  const args = command.args ?? [];
  if (args.includes('-extfile')) extensions.push(readFileSync(args[args.indexOf('-extfile') + 1]!, 'utf8'));
  const out = args[args.indexOf('-out') + 1];
  if (out) writeFileSync(out, `made by openssl ${command.args?.[0] ?? ''}\n`);
  return {};
});

describe('Temporal\'s certificate', () => {
  it('is made with a CA of its own when it is not there, its key readable only by its owner', async () => {
    const tls = join(await folder(), 'temporal-tls');
    const commands = openssl();
    const reporter = memoryReporter();
    await runSteps([temporalTlsStep(tls)], { commands }, reporter);
    expect(commands.ran.map((command) => command.args?.[0])).toEqual(['ecparam', 'req', 'ecparam', 'req', 'x509']);
    expect(commands.ran[1]?.args).toEqual(expect.arrayContaining(['-x509', '-subj', '/CN=Koala Temporal CA', '-out', join(tls, 'ca.crt')]));
    expect(extensions.at(-1)).toBe('subjectAltName=DNS:localhost,DNS:temporal,DNS:host.k3d.internal,DNS:host.docker.internal,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\n');
    expect(statSync(join(tls, 'server.key')).mode & 0o777).toBe(0o600);
    expect(statSync(join(tls, 'server.crt')).mode & 0o777).toBe(0o644);
    expect(statSync(join(tls, 'ca.crt')).mode & 0o777).toBe(0o644);
    expect(reporter.reported.at(-1)).toEqual({ kind: 'done', id: 'temporal-tls' });
  });

  it('is kept when it is there, since every Koala process trusts its CA', async () => {
    const tls = await folder();
    for (const file of ['ca.crt', 'server.crt', 'server.key']) writeFileSync(join(tls, file), 'kept\n');
    const commands = openssl();
    const reporter = memoryReporter();
    await runSteps([temporalTlsStep(tls)], { commands }, reporter);
    expect(commands.ran).toEqual([]);
    expect(reporter.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
    expect(readFileSync(join(tls, 'ca.crt'), 'utf8')).toBe('kept\n');
  });

  it('is not done while its files are not owned by whom Temporal runs as, and is handed to them without being made again', async () => {
    const tls = await folder();
    for (const file of ['ca.crt', 'server.crt', 'server.key']) writeFileSync(join(tls, file), 'kept\n');
    const someoneElse = { uid: process.getuid!() + 1, gid: process.getgid!() };
    expect(await temporalTlsStep(tls, someoneElse).check({ commands: openssl() })).toEqual({ done: false, why: `${join(tls, '')} is not owned by ${someoneElse.uid}, whom Temporal runs as` });
    const commands = openssl();
    await runSteps([temporalTlsStep(tls, { uid: process.getuid!(), gid: process.getgid!() })], { commands }, memoryReporter());
    expect(commands.ran).toEqual([]);
  });

  it('is not there when its key is missing, and says which file is', async () => {
    const tls = await folder();
    for (const file of ['ca.crt', 'server.crt']) writeFileSync(join(tls, file), 'kept\n');
    expect(await temporalTlsStep(tls).check({ commands: openssl() })).toEqual({ done: false, why: `${join(tls, 'server.key')} is not there` });
  });
});

describe('the key Temporal checks Koala\'s tokens with', () => {
  it('is written where Temporal reads it, from the platform\'s Temporal key', async () => {
    const target = join(await folder(), 'temporal-keys', 'temporal-jwks.json');
    const step = temporalJwksStep(target, () => KEY);
    expect(await step.check({ commands: openssl() })).toEqual({ done: false, why: `${target} is not there` });
    await runSteps([step], { commands: openssl() }, memoryReporter());
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(temporalJwks(KEY));
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });

  it('is written again when it holds another key', async () => {
    const target = join(await folder(), 'temporal-jwks.json');
    writeFileSync(target, `${JSON.stringify(temporalJwks('o'.repeat(64)))}\n`);
    expect(await temporalJwksStep(target, () => KEY).check({ commands: openssl() })).toEqual({ done: false, why: `${target} holds another key than the platform's Temporal key` });
  });
});

describe('a test Temporal process before it is started', () => {
  const ctx: WorldContext = { commands: openssl() };
  const quiet = { line: () => undefined };
  const placed = async (): Promise<TemporalProcessPlace> => ({ binary: '/nowhere/temporal', folder: join(await folder(), 'temporal'), port: '7299', front: '7298' });
  const lines = () => { const said: string[] = []; return { said, progress: { line: (text: string) => { said.push(text); } } }; };

  it('is dialled over TLS at its front, trusting the CA in its own folder, with a key of its own', async () => {
    const place = await placed();
    const one = temporalProcess(place);
    expect(one.at).toMatchObject({ address: '127.0.0.1:7298', namespace: 'default', tlsDir: join(place.folder, 'tls') });
    expect(one.address()).toBe('127.0.0.1:7299');
    expect(one.tlsAddress()).toBe('127.0.0.1:7298');
    expect(one.caPath()).toBe(join(place.folder, 'tls', 'ca.crt'));
    expect(one.at.key()).toMatch(/^[0-9a-f]{64}$/);
    expect(temporalProcess(place).at.key()).not.toBe(one.at.key());
  });

  it('is not running, and has no process to name, saying it is not started', async () => {
    const temporal = temporalProcess(await placed());
    expect(await temporal.running(ctx)).toEqual({ done: false, why: 'the test Temporal is not started' });
    expect(() => temporal.pid()).toThrow('the test Temporal is not started');
    expect(await temporal.ended(ctx, quiet)).toBeUndefined();
    await expect(temporal.ending!(ctx)).rejects.toThrow('the test Temporal is not started');
  });

  it('has no holder of its folder when no Temporal serves it', async () => {
    expect(await temporalHolderOf(await placed())).toBeUndefined();
  });

  it('is not ready while its certificate is not made, naming the part and the file', async () => {
    const place = await placed();
    expect(await temporalProcessStep(temporalProcess(place)).check(ctx, quiet)).toEqual({ done: false, why: `Temporal's certificate, signed by a CA of its own: ${join(place.folder, 'tls', 'ca.crt')} is not there` });
  });

  it('is stopped with its data kept, saying no Temporal was running for it', async () => {
    const place = await placed();
    await mkdir(place.folder, { recursive: true });
    const { said, progress } = lines();
    await temporalProcess(place).stop(ctx, progress);
    expect(existsSync(place.folder)).toBe(true);
    expect(said).toEqual([`no test Temporal was running for ${place.folder}, its data kept`]);
  });

  it('is removed with its data, through the step its recorded place describes', async () => {
    const place = await placed();
    await mkdir(place.folder, { recursive: true });
    const { said, progress } = lines();
    await temporal.step(place).remove(ctx, progress);
    expect(existsSync(place.folder)).toBe(false);
    expect(said).toEqual([`stopped the test Temporal and removed ${place.folder}`]);
  });
});
