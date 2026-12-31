import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client, type Connection } from '@temporalio/client';
import protos from '@temporalio/proto';
import { describe, expect, it } from 'vitest';
import { readyNamespace } from '@koala/engine-core/temporal-setup';
import { temporalServerExecutable } from '@koala/engine-core/testing/shared';
import { connectionTo } from '@koala/engine-core/testing/temporal';
import { localCommands, removeSteps, runSteps } from '@koala/provision';
import { memoryReporter, stepFailureOf } from '@koala/provision/testing';
import { alive } from '../run.js';
import type { WorldContext } from '../registry.js';
import { dependencyContract } from '../../testing/dependency-contract.js';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { scratch } from '../../testing/scratch.js';
import { testTemporalPlace } from '../../testing/temporal.js';
import { temporal as temporalDependency, temporalHolderOf, temporalProcess, temporalProcessStep, type TemporalProcessPlace } from './temporal.js';

const ctx: WorldContext = { commands: localCommands(process.env) };
const { started, folder } = scratch('koala-temporal-', ctx);

async function stepFor(place?: Partial<TemporalProcessPlace>) {
  const placed = { ...await testTemporalPlace(join(await folder(), 'temporal')), ...place };
  const temporal = temporalProcess(placed);
  const step = temporalProcessStep<WorldContext>(temporal);
  started.push(step);
  return { place: placed, temporal, step };
}

async function on<T>(address: string, ask: (connection: Connection) => Promise<T>, ca?: string): Promise<T> {
  const connection = await connectionTo(address, ca ? { tls: { serverRootCACertificate: Buffer.from(ca) } } : {});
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

async function held(address: string): Promise<string[]> {
  const listed = await on(address, (connection) => connection.workflowService.listNamespaces({ pageSize: 100, namespaceFilter: { includeDeleted: true } }));
  return listed.namespaces.map((one) => one.namespaceInfo?.name ?? '').sort();
}

const attributesOf = async (address: string, namespace: string): Promise<string[]> =>
  Object.keys((await on(address, (connection) => connection.operatorService.listSearchAttributes({ namespace }))).customAttributes ?? {});

async function temporalDescribed(): Promise<void> {
  return undefined;
}

const startsWork = (address: string, namespace: string, ca?: string): Promise<string> => on(address, async (connection) => {
  const handle = await new Client({ connection, namespace }).workflow.start(temporalDescribed, { taskQueue: `described-${randomUUID()}`, workflowId: `described-${randomUUID()}` });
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

dependencyContract(temporalDependency, {
  ctx,
  place: async (lives) => testTemporalPlace(join(await folder(lives), 'temporal')),
  own: ['default', 'temporal-system'],
  stamped: { mark: 'k0000aaaa', names: ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other'] },
  emptyMarkRefused: 'a wipe scoped by an empty stamp would delete every namespace; name the stamp, or no scope to wipe everything',
  write: (place, names) => on(`127.0.0.1:${place.port}`, async (connection) => {
    for (const namespace of names) await readyNamespace(connection, namespace, () => undefined);
  }),
  names: (place) => held(`127.0.0.1:${place.port}`),
  usable: async (place) => {
    expect(await attributesOf(`127.0.0.1:${place.port}`, 'default')).toEqual(expect.arrayContaining(['KoalaOwner', 'KoalaProject']));
    expect(await startsWork(`127.0.0.1:${place.front}`, 'default', readFileSync(join(place.folder, 'tls', 'ca.crt'), 'utf8'))).not.toBe('');
    expect(await startsWork(`127.0.0.1:${place.port}`, 'default')).not.toBe('');
  },
  pid: (place) => temporalHolderOf(place),
  ports: (place) => [Number(place.port), Number(place.front)],
  left: (place) => existsSync(place.folder),
});

describe('Temporal run as a process for a test layer, by the steps root\'s Temporal is', () => {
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
    const place = { binary: script, folder: join(await folder(), 'temporal'), port: String(await portToHandOn()), front: String(await portToHandOn()) };
    await mkdir(place.folder);
    const left = spawn(script, ['server', 'start-dev', '--port', place.port, '--db-filename', join(place.folder, 'temporal.db')], { stdio: 'ignore' });
    const other = spawn(script, ['server', 'start-dev', '--port', String(await portToHandOn()), '--db-filename', join(await folder(), 'temporal.db')], { stdio: 'ignore' });
    left.once('error', () => undefined);
    other.once('error', () => undefined);
    try {
      const lines: string[] = [];
      await temporalDependency.step(place).remove(ctx, { line: (text) => lines.push(text) });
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

});
