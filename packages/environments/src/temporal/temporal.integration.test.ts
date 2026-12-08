import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, Connection } from '@temporalio/client';
import protos from '@temporalio/proto';
import { afterEach, describe, expect, it } from 'vitest';
import { readyNamespace } from '@koala/engine-core/temporal-setup';
import { temporalServerExecutable } from '@koala/engine-core/testing/shared';
import { localCommands, removeSteps, runSteps, wipeSteps, type Step } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { alive } from '../run.js';
import { stepOf, type WorldContext } from '../registry.js';
import '../descriptions.js';
import { testTemporalPlace } from '../../testing/temporal.js';
import { TEMPORAL_DESCRIPTION, temporalDescription, temporalProcess, temporalProcessStep, type TemporalPlace } from './temporal.js';

const ctx: WorldContext = { commands: localCommands(process.env) };
const started: Step<WorldContext>[] = [];
const folders: string[] = [];
const quiet = { line: () => undefined };

afterEach(async () => {
  await removeSteps(started.splice(0), ctx, memoryReporter());
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), 'koala-temporal-'));
  folders.push(made);
  return made;
}

async function stepFor(place?: Partial<TemporalPlace>) {
  const placed = { ...await testTemporalPlace(join(await folder(), 'temporal')), ...place };
  const temporal = temporalProcess(placed);
  const step = temporalProcessStep<WorldContext>(temporal);
  started.push(step);
  return { place: placed, temporal, step };
}

async function on<T>(address: string, ask: (connection: Connection) => Promise<T>, ca?: string): Promise<T> {
  const connection = await Connection.connect({ address, ...(ca ? { tls: { serverRootCACertificate: Buffer.from(ca) } } : {}) });
  try {
    return await ask(connection);
  } finally {
    await connection.close();
  }
}

async function namespaces(address: string): Promise<string[]> {
  const listed = await on(address, (connection) => connection.workflowService.listNamespaces({ pageSize: 100 }));
  return listed.namespaces
    .filter((one) => one.namespaceInfo?.state === protos.temporal.api.enums.v1.NamespaceState.NAMESPACE_STATE_REGISTERED)
    .map((one) => one.namespaceInfo?.name ?? '')
    .sort();
}

const attributesOf = async (address: string, namespace: string): Promise<string[]> =>
  Object.keys((await on(address, (connection) => connection.operatorService.listSearchAttributes({ namespace }))).customAttributes ?? {});

const startsWork = (address: string, namespace: string, ca?: string): Promise<string> => on(address, async (connection) => {
  const handle = await new Client({ connection, namespace }).workflow.start('temporalDescribed', { taskQueue: `described-${randomUUID()}`, workflowId: `described-${randomUUID()}` });
  return handle.firstExecutionRunId;
}, ca);

async function holderScript(name: string): Promise<string> {
  const script = join(await folder(), name);
  await writeFile(script, '#!/bin/sh\nwhile :; do sleep 1; done\n');
  await chmod(script, 0o755);
  return script;
}

const SLOW_START_SECONDS = 8;

async function slowToStart(): Promise<string> {
  const script = join(await folder(), 'temporal');
  await writeFile(script, `#!/bin/sh\nsleep ${SLOW_START_SECONDS}\nexec "${temporalServerExecutable().path}" "$@"\n`);
  await chmod(script, 0o755);
  return script;
}

describe('Temporal run as a process for a test layer, by the steps root\'s Temporal is', () => {
  it('starts with its certificate, answers in plaintext and over TLS to its own CA, has the namespace and the search attributes Koala uses, and is left alone the next time', async () => {
    const { temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const ca = readFileSync(temporal.caPath(), 'utf8');
    expect(await attributesOf(temporal.address(), 'default')).toEqual(expect.arrayContaining(['KoalaOwner', 'KoalaProject']));
    expect(await startsWork(temporal.tlsAddress(), 'default', ca)).not.toBe('');
    expect(await startsWork(temporal.address(), 'default')).not.toBe('');
    const again = memoryReporter();
    await runSteps([step], ctx, again);
    expect(again.reported.map((entry) => entry.kind)).toEqual(['started', 'already-done']);
  });

  it('is waited for until it answers, however long it takes to start, and is gone once removed', async () => {
    const { place, temporal, step } = await stepFor({ binary: await slowToStart() });
    await runSteps([step], ctx, memoryReporter());
    expect(await attributesOf(temporal.address(), 'default')).toEqual(expect.arrayContaining(['KoalaOwner', 'KoalaProject']));
    const pid = temporal.pid();
    await removeSteps([step], ctx, memoryReporter());
    expect(await alive(pid)).toBe(false);
    expect(existsSync(place.folder)).toBe(false);
  });

  it('fails at once when Temporal cannot start, saying why', async () => {
    const binary = join(await folder(), 'refuses');
    await writeFile(binary, '#!/bin/sh\necho "no room for its database" >&2\nexit 3\n');
    await chmod(binary, 0o755);
    const { step } = await stepFor({ binary });
    const failure = await stepFailureOf(runSteps([step], ctx, memoryReporter()));
    expect(failure.stepId).toBe('temporal');
    expect(failure.why).toContain('the test Temporal could not start: temporal exited with 3 (last said: no room for its database)');
  });

  it('says when Temporal ends while the run still needs it, with why', async () => {
    const { temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const ended = new Promise<string>((done) => { temporal.onEnded(done); });
    process.kill(temporal.pid(), 'SIGKILL');
    expect(await ended).toMatch(/^the test Temporal ended while the run needed it: temporal was killed by SIGKILL/);
  });

  it('is wiped of one stamp\'s namespaces alone, then of every namespace but Temporal\'s own, and its steps make its namespace again', async () => {
    const { temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    await on(temporal.address(), async (connection) => {
      for (const namespace of ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other']) await readyNamespace(connection, namespace, () => undefined);
    });
    const scoped = memoryReporter();
    await wipeSteps([step], ctx, scoped, { mark: 'k0000aaaa' });
    expect(await namespaces(temporal.address())).toEqual(['default', 'k1111bbbb-other', 'temporal-system']);
    expect(scoped.linesOf('temporal')).toEqual(['deleted the namespaces stamped k0000aaaa: k0000aaaa-one, k0000aaaa-two']);
    await wipeSteps([step], ctx, memoryReporter(), {});
    expect(await namespaces(temporal.address())).toEqual(['temporal-system']);
    await runSteps([step], ctx, memoryReporter());
    expect(await attributesOf(temporal.address(), 'default')).toEqual(expect.arrayContaining(['KoalaOwner', 'KoalaProject']));
    expect(await startsWork(temporal.address(), 'default')).not.toBe('');
  });

  it('refuses a wipe scoped by an empty stamp, which would take every namespace, and deletes nothing', async () => {
    const { temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    await on(temporal.address(), (connection) => readyNamespace(connection, 'k0000aaaa-kept', () => undefined));
    await expect(wipeSteps([step], ctx, memoryReporter(), { mark: '' })).rejects.toThrow('a wipe scoped by an empty stamp would delete every namespace; name the stamp, or no scope to wipe everything');
    expect(await namespaces(temporal.address())).toContain('k0000aaaa-kept');
  });

  it('stops keeping its data, and its step starts it again on it', async () => {
    const { temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    await on(temporal.address(), (connection) => readyNamespace(connection, 'kept', () => undefined));
    const pid = temporal.pid();
    const lines: string[] = [];
    await temporal.stop(ctx, { line: (text) => lines.push(text) });
    expect(await alive(pid)).toBe(false);
    expect(lines.at(-1)).toBe(`stopped the test Temporal, its data kept in ${temporal.place.folder}`);
    await runSteps([step], ctx, memoryReporter());
    expect(await namespaces(temporal.address())).toContain('kept');
  });

  it('says nothing was running when it is stopped before anything started it, and removes nothing', async () => {
    const place = await testTemporalPlace(join(await folder(), 'temporal'));
    await mkdir(place.folder);
    const lines: string[] = [];
    await temporalProcess(place).stop(ctx, { line: (text) => lines.push(text) });
    expect(lines).toEqual([`no test Temporal was running for ${place.folder}, its data kept`]);
    expect(existsSync(place.folder)).toBe(true);
  });

  it('stops the Temporal a gone run left in its folder when stopped by another process object, keeping the data', async () => {
    const { place, temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const pid = temporal.pid();
    const lines: string[] = [];
    await temporalProcess(place).stop(ctx, { line: (text) => lines.push(text) });
    expect(await alive(pid)).toBe(false);
    expect(lines).toEqual([`stopped Temporal ${pid}, which held ${place.folder}`, `stopped the test Temporal, its data kept in ${place.folder}`]);
    expect(existsSync(place.folder)).toBe(true);
  });

  it('finds and stops what a gone run left by the folder and port it was started for, removes the folder, and leaves alone the same program run elsewhere', async () => {
    const script = await holderScript('holder-left');
    const place = { binary: script, folder: join(await folder(), 'temporal'), port: '45778', front: '45779' };
    await mkdir(place.folder);
    const left = spawn(script, ['server', 'start-dev', '--port', place.port, '--db-filename', join(place.folder, 'temporal.db')], { stdio: 'ignore' });
    const other = spawn(script, ['server', 'start-dev', '--port', '45780', '--db-filename', join(await folder(), 'temporal.db')], { stdio: 'ignore' });
    left.once('error', () => undefined);
    other.once('error', () => undefined);
    try {
      const lines: string[] = [];
      await temporalDescription<WorldContext>(place).remove(ctx, { line: (text) => lines.push(text) });
      const stopped = !(await alive(left.pid!));
      if (!stopped) left.kill('SIGKILL');
      expect(stopped).toBe(true);
      expect(existsSync(place.folder)).toBe(false);
      expect(lines[0]).toBe(`stopped Temporal ${left.pid}, which held ${place.folder}`);
      expect(other.exitCode).toBeNull();
      expect(other.signalCode).toBeNull();
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('is removed without fault when nothing of it is there, and by its registered description alone, as a later run removes what a killed one left', async () => {
    const absent = await testTemporalPlace(join(await folder(), 'never-started'));
    await stepOf({ description: TEMPORAL_DESCRIPTION, place: absent }).remove(ctx, quiet);
    expect(existsSync(absent.folder)).toBe(false);
    const { place, temporal, step } = await stepFor();
    await runSteps([step], ctx, memoryReporter());
    const pid = temporal.pid();
    await stepOf({ description: TEMPORAL_DESCRIPTION, place }).remove(ctx, quiet);
    expect(await alive(pid)).toBe(false);
    expect(existsSync(place.folder)).toBe(false);
  });
});
