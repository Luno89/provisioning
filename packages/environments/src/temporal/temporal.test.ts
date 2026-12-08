import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSteps, type Command } from '@koala/provision';
import { fakeCommands, memoryReporter } from '@koala/provision/testing';
import { temporalJwks } from '@koala/engine-core/temporal-auth';
import { temporalJwksStep, temporalTlsStep } from './temporal.js';

const KEY = 'k'.repeat(64);
const folders: string[] = [];
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'koala-temporal-'));
  folders.push(made);
  return made;
};

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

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
    const tls = join(folder(), 'temporal-tls');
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
    const tls = folder();
    for (const file of ['ca.crt', 'server.crt', 'server.key']) writeFileSync(join(tls, file), 'kept\n');
    const commands = openssl();
    const reporter = memoryReporter();
    await runSteps([temporalTlsStep(tls)], { commands }, reporter);
    expect(commands.ran).toEqual([]);
    expect(reporter.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
    expect(readFileSync(join(tls, 'ca.crt'), 'utf8')).toBe('kept\n');
  });

  it('is not done while its files are not owned by whom Temporal runs as, and is handed to them without being made again', async () => {
    const tls = folder();
    for (const file of ['ca.crt', 'server.crt', 'server.key']) writeFileSync(join(tls, file), 'kept\n');
    const someoneElse = { uid: process.getuid!() + 1, gid: process.getgid!() };
    expect(await temporalTlsStep(tls, someoneElse).check({ commands: openssl() })).toEqual({ done: false, why: `${join(tls, '')} is not owned by ${someoneElse.uid}, whom Temporal runs as` });
    const commands = openssl();
    await runSteps([temporalTlsStep(tls, { uid: process.getuid!(), gid: process.getgid!() })], { commands }, memoryReporter());
    expect(commands.ran).toEqual([]);
  });

  it('is not there when its key is missing, and says which file is', async () => {
    const tls = folder();
    for (const file of ['ca.crt', 'server.crt']) writeFileSync(join(tls, file), 'kept\n');
    expect(await temporalTlsStep(tls).check({ commands: openssl() })).toEqual({ done: false, why: `${join(tls, 'server.key')} is not there` });
  });
});

describe('the key Temporal checks Koala\'s tokens with', () => {
  it('is written where Temporal reads it, from the platform\'s Temporal key', async () => {
    const target = join(folder(), 'temporal-keys', 'temporal-jwks.json');
    const step = temporalJwksStep(target, () => KEY);
    expect(await step.check({ commands: openssl() })).toEqual({ done: false, why: `${target} is not there` });
    await runSteps([step], { commands: openssl() }, memoryReporter());
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(temporalJwks(KEY));
    expect(statSync(target).mode & 0o777).toBe(0o644);
  });

  it('is written again when it holds another key', async () => {
    const target = join(folder(), 'temporal-jwks.json');
    writeFileSync(target, `${JSON.stringify(temporalJwks('o'.repeat(64)))}\n`);
    expect(await temporalJwksStep(target, () => KEY).check({ commands: openssl() })).toEqual({ done: false, why: `${target} holds another key than the platform's Temporal key` });
  });
});
