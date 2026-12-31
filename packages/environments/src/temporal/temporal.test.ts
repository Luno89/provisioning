import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConnectionOptions } from 'node:tls';
import { describe, expect, it, vi } from 'vitest';
import protos from '@temporalio/proto';
import type { TemporalDial } from '@koala/engine-core/temporal';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import { runSteps, StepFailed, wipeSteps, type Command, type Provider, type Step } from '@koala/provision';
import { fakeCommands, memoryReporter } from '@koala/provision/testing';
import { temporalJwks } from '@koala/engine-core/temporal-auth';
import { scratch } from '../../testing/scratch.js';
import { grpcError, scriptedTemporal, type ScriptedTemporal } from '../../testing/scripted-temporal.js';
import type { WorldContext } from '../registry.js';
import { dialOf, heldOn, opensHttp2, stepsAsOne, systemAdmin, temporal, temporalGone, temporalHolderOf, temporalJwksStep, temporalPlaceOf, temporalProcess, temporalProcessStep, temporalSetUpStep, temporalStep, temporalTlsStep, temporalWipe, whyNotConnected, type TemporalProcessPlace, type TlsDial, type TlsOpening } from './temporal.js';

const dialled = vi.hoisted(() => [] as Array<{ dial: TemporalDial; side: string }>);

vi.mock('@koala/engine-core/temporal', async (importOriginal) => {
  const { scriptedTemporal: scripted } = await import('../../testing/scripted-temporal.js');
  const served = scripted();
  return {
    ...await importOriginal<typeof import('@koala/engine-core/temporal')>(),
    connectTemporal: async (dial: TemporalDial, side: string) => {
      dialled.push({ dial, side });
      return served.connect({ address: dial.address, namespace: '', tlsDir: '', key: () => '' });
    },
  };
});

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

class Opening extends EventEmitter {
  readonly written: Buffer[] = [];
  ended = false;
  destroyed = false;
  idleAfter: number | undefined;
  idle: (() => void) | undefined;
  secured: () => void = () => undefined;
  write(data: Buffer): boolean { this.written.push(data); return true; }
  end(): this { this.ended = true; return this; }
  destroy(): this { this.destroyed = true; return this; }
  setTimeout(after: number, then: () => void): this { this.idleAfter = after; this.idle = then; return this; }
}

const dialling = () => {
  const asked: ConnectionOptions[] = [];
  const socket = new Opening();
  const dial: TlsDial = (options, secured) => { asked.push(options); socket.secured = secured; return socket as unknown as TlsOpening; };
  return { asked, socket, dial };
};

const CA = Buffer.from('its CA\n');
const SETTINGS = Buffer.from([0, 0, 0, 4, 0, 0, 0, 0, 0]);
const NO_GRPC_YET = 'its TLS handshake completes, but its gRPC connection did not open yet';
const failedWith = (code: string, message = code) => Object.assign(new Error(message), { code });
const settled = async (running: Promise<unknown>): Promise<unknown> => running.then(() => 'resolved', (err: unknown) => err);
const stillDownSaying = (said: string): unknown => expect.objectContaining({ name: 'DependencyStillDown', message: said });

describe('the place a Temporal description is recorded with', () => {
  it('names the binary, folder, port and TLS front\'s port alone, whatever else a place carries', () => {
    expect(temporalPlaceOf({ binary: '/b/temporal', folder: '/f', port: '7299', front: '7298', other: 'x' })).toEqual({ binary: '/b/temporal', folder: '/f', port: '7299', front: '7298' });
  });

  it('refuses a place that lacks one, naming what is missing', () => {
    expect(() => temporalPlaceOf({ binary: '/b/temporal', port: '7299' })).toThrow(/^a Temporal process is placed by its binary, folder, port and TLS front's port; \{"binary":"\/b\/temporal","port":"7299"\} lacks folder, front$/);
  });
});

const claimsOf = (token: string): { sub: string; permissions: string[] } => JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { sub: string; permissions: string[] };

describe('how Koala\'s root services sign in to a Temporal', () => {
  const at = async () => {
    const tlsDir = await folder();
    writeFileSync(join(tlsDir, 'ca.crt'), 'its CA\n');
    return { address: '127.0.0.1:7298', namespace: 'koala', tlsDir, key: () => KEY };
  };

  it('dials its address trusting the CA in its TLS folder, signed as the root services for its namespace, writing unless only reading is asked', async () => {
    const temporal = await at();
    const writing = dialOf(temporal);
    expect(writing.address).toBe('127.0.0.1:7298');
    expect(Buffer.from(writing.tls.ca).toString()).toBe('its CA\n');
    expect('apiKey' in writing.auth && claimsOf(writing.auth.apiKey())).toMatchObject({ sub: 'koala-root-services', permissions: ['koala:write'] });
    const reading = dialOf(temporal, 'read');
    expect('apiKey' in reading.auth && claimsOf(reading.auth.apiKey())).toMatchObject({ sub: 'koala-root-services', permissions: ['koala:read'] });
  });

  it('wipes as the admin of Temporal\'s own system namespace', async () => {
    expect(claimsOf(systemAdmin(await at()))).toMatchObject({ sub: 'koala-root-services', permissions: ['temporal-system:admin'] });
  });

  it('looks at Koala\'s namespace over a client connection to its address, trusting its CA, writing as the root services', async () => {
    dialled.length = 0;
    expect(await temporalSetUpStep(await at()).check({}, unheard)).toEqual({ done: false, why: 'the namespace is not there yet' });
    expect(dialled.map(({ dial, side }) => {
      const claims = 'apiKey' in dial.auth ? claimsOf(dial.auth.apiKey()) : undefined;
      return { side, address: dial.address, ca: Buffer.from(dial.tls.ca).toString(), as: claims?.sub, may: claims?.permissions };
    })).toEqual([{ side: 'client', address: '127.0.0.1:7298', ca: 'its CA\n', as: 'koala-root-services', may: ['koala:write'] }]);
  });
});

describe('a page of the namespaces Temporal lists', () => {
  const { NAMESPACE_STATE_REGISTERED, NAMESPACE_STATE_DEPRECATED, NAMESPACE_STATE_DELETED } = protos.temporal.api.enums.v1.NamespaceState;

  it('names every namespace Temporal holds on it with its state, registered, deprecated or deleted, leaving out the nameless', () => {
    expect(heldOn({
      namespaces: [
        { namespaceInfo: { name: 'koala', state: NAMESPACE_STATE_REGISTERED } },
        { namespaceInfo: { name: 'old', state: NAMESPACE_STATE_DEPRECATED } },
        { namespaceInfo: { name: 'gone-deleted-1a2b3', state: NAMESPACE_STATE_DELETED } },
        { namespaceInfo: { name: '', state: NAMESPACE_STATE_REGISTERED } },
        { namespaceInfo: null },
        { namespaceInfo: { name: 'temporal-system', state: NAMESPACE_STATE_REGISTERED } },
      ],
      nextPageToken: new Uint8Array(),
    })).toEqual({ namespaces: [
      { name: 'koala', state: NAMESPACE_STATE_REGISTERED },
      { name: 'old', state: NAMESPACE_STATE_DEPRECATED },
      { name: 'gone-deleted-1a2b3', state: NAMESPACE_STATE_DELETED },
      { name: 'temporal-system', state: NAMESPACE_STATE_REGISTERED },
    ] });
  });

  it('says where the next page starts while Temporal gives one', () => {
    expect(heldOn({ namespaces: [], nextPageToken: Uint8Array.from([7, 1]) })).toEqual({ namespaces: [], next: Uint8Array.from([7, 1]) });
  });
});

describe('steps run as one', () => {
  const part = (id: string, done: boolean, says: string[] = [], fails?: string): Step<WorldContext> => ({
    id,
    title: `the ${id} part`,
    check: async () => (done ? { done: true } : { done: false, why: `${id} is not there` }),
    apply: async (_ctx, progress) => {
      for (const line of says) progress.line(line);
      if (fails) throw new Error(fails);
      done = true;
    },
  });
  const ctx: WorldContext = { commands: openssl() };

  it('is done once every part is, and otherwise names the first part that is not and why', async () => {
    const one = stepsAsOne([part('first', true), part('second', false), part('third', false)]);
    expect(await one.check(ctx)).toEqual({ done: false, why: 'the second part: second is not there' });
    expect(await stepsAsOne([part('first', true)]).check(ctx)).toEqual({ done: true });
  });

  it('applies the parts not done in order, passing on only what they say', async () => {
    const said: string[] = [];
    await stepsAsOne([part('first', true, ['never said']), part('second', false, ['made the second']), part('third', false, ['made the third'])]).apply(ctx, { line: (text) => { said.push(text); } });
    expect(said).toEqual(['made the second', 'made the third']);
  });

  it('fails as the part that failed, after passing on what it said', async () => {
    const said: string[] = [];
    const failed = await stepsAsOne([part('first', false, ['trying the first'], 'the disk is full'), part('second', false, ['never said'])]).apply(ctx, { line: (text) => { said.push(text); } }).then(() => undefined, (err: unknown) => err);
    expect(failed).toBeInstanceOf(StepFailed);
    expect((failed as StepFailed).message).toBe('the first part (first): the disk is full');
    expect(said).toEqual(['trying the first']);
  });
});

describe('whether Temporal opens a gRPC connection', () => {
  it('dials its address over TLS for HTTP/2, trusting its CA, writes HTTP/2\'s preface once secured, and opens when its first frame is HTTP/2\'s settings, however it arrives', async () => {
    const { asked, socket, dial } = dialling();
    const opening = opensHttp2('127.0.0.1:7233', CA, dial);
    expect(asked).toEqual([{ host: '127.0.0.1', port: 7233, ca: CA, ALPNProtocols: ['h2'] }]);
    socket.secured();
    expect(Buffer.concat(socket.written).subarray(0, 24).toString()).toBe('PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n');
    socket.emit('data', SETTINGS.subarray(0, 4));
    expect(socket.destroyed).toBe(false);
    socket.emit('data', SETTINGS.subarray(4));
    expect(await settled(opening)).toBe('resolved');
    expect(socket.destroyed).toBe(true);
  });

  it('is still down when its first frame is not HTTP/2\'s settings', async () => {
    const { socket, dial } = dialling();
    const opening = opensHttp2('127.0.0.1:7233', CA, dial);
    socket.secured();
    socket.emit('data', Buffer.from([0, 0, 0, 7, 0, 0, 0, 0, 0]));
    expect(await settled(opening)).toEqual(stillDownSaying(`${NO_GRPC_YET}: its first frame is not HTTP/2's settings`));
  });

  it('is still down, saying what failed, when the connection fails after its handshake or closes', async () => {
    const failing = dialling();
    const failed = opensHttp2('127.0.0.1:7233', CA, failing.dial);
    failing.socket.secured();
    failing.socket.emit('error', failedWith('ECONNRESET', 'read ECONNRESET'));
    expect(await settled(failed)).toEqual(stillDownSaying(`${NO_GRPC_YET}: read ECONNRESET`));
    const closing = dialling();
    const closed = opensHttp2('127.0.0.1:7233', CA, closing.dial);
    closing.socket.secured();
    closing.socket.emit('close');
    expect(await settled(closed)).toEqual(stillDownSaying(`${NO_GRPC_YET}: it closed the connection after the handshake`));
  });

  it('is still down while nothing takes the connection, and refused for good when its certificate is', async () => {
    const refusing = dialling();
    const refused = opensHttp2('127.0.0.1:7233', CA, refusing.dial);
    refusing.socket.emit('error', failedWith('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:7233'));
    expect(await settled(refused)).toEqual(stillDownSaying('it takes no connections yet: it refused the connection (ECONNREFUSED)'));
    const untrusted = dialling();
    const distrusted = opensHttp2('127.0.0.1:7233', CA, untrusted.dial);
    untrusted.socket.emit('error', failedWith('SELF_SIGNED_CERT_IN_CHAIN', 'self-signed certificate in certificate chain'));
    const final = await settled(distrusted);
    expect(final).toBeInstanceOf(Error);
    expect((final as Error).name).toBe('Error');
    expect((final as Error).message).toBe('Temporal\'s certificate is refused: self-signed certificate in certificate chain');
  });

  it('gives up on this attempt after the ten seconds a connection may take to open, saying how far it got', async () => {
    const silent = dialling();
    const unanswered = opensHttp2('127.0.0.1:7233', CA, silent.dial);
    expect(silent.socket.idleAfter).toBe(10_000);
    silent.socket.idle!();
    expect(await settled(unanswered)).toEqual(stillDownSaying('it takes no connections yet: nothing came within the 10 s a connection may take to open'));
    expect(silent.socket.destroyed).toBe(true);
    const secured = dialling();
    const quiet = opensHttp2('127.0.0.1:7233', CA, secured.dial);
    secured.socket.secured();
    secured.socket.idle!();
    expect(await settled(quiet)).toEqual(stillDownSaying(`${NO_GRPC_YET}: nothing came within the 10 s a connection may take to open`));
  });
});

describe('why Temporal\'s client did not connect', () => {
  it('is the client\'s own failure when it is final, without dialling again', async () => {
    const { asked, dial } = dialling();
    const refused = new Error('7 PERMISSION_DENIED: Request unauthorized.');
    expect(await whyNotConnected('127.0.0.1:7233', CA, refused, dial)).toBe(refused);
    expect(asked).toEqual([]);
  });

  it('is that gRPC does not answer yet when a TLS handshake to it completes, the handshake then ended', async () => {
    const { asked, socket, dial } = dialling();
    const why = whyNotConnected('127.0.0.1:7233', CA, failedWith('ECONNRESET'), dial);
    expect(asked).toEqual([{ host: '127.0.0.1', port: 7233, ca: CA, ALPNProtocols: ['h2'] }]);
    socket.secured();
    expect(await why).toEqual(stillDownSaying(`${NO_GRPC_YET}: the connection to it was cut off (ECONNRESET)`));
    expect(socket.ended).toBe(true);
  });

  it('is what refused the handshake when one fails: still down while nothing takes connections, for good when its certificate is refused', async () => {
    const closed = dialling();
    const notYet = whyNotConnected('127.0.0.1:7233', CA, failedWith('ECONNRESET'), closed.dial);
    closed.socket.emit('error', failedWith('ECONNREFUSED'));
    expect(await notYet).toEqual(stillDownSaying('it takes no connections yet: it refused the connection (ECONNREFUSED)'));
    const untrusted = dialling();
    const never = whyNotConnected('127.0.0.1:7233', CA, failedWith('ECONNRESET'), untrusted.dial);
    untrusted.socket.emit('error', failedWith('CERT_HAS_EXPIRED', 'certificate has expired'));
    expect(await never).toEqual(expect.objectContaining({ name: 'Error', message: 'Temporal\'s certificate is refused: certificate has expired' }));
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

  const certified = async (place: TemporalProcessPlace): Promise<void> => {
    await mkdir(join(place.folder, 'tls'), { recursive: true });
    writeFileSync(join(place.folder, 'tls', 'server.crt'), 'its certificate\n');
    writeFileSync(join(place.folder, 'tls', 'server.key'), 'its key\n');
  };

  const fronted = () => {
    const opened: Array<{ target: string; certificate: { cert: string; key: string }; port: number; closed: boolean }> = [];
    const front = async (target: string, certificate: { cert: string; key: string }, port: number) => {
      const one = { target, certificate, port, closed: false };
      opened.push(one);
      return { address: `127.0.0.1:${port}`, close: async () => { one.closed = true; } };
    };
    return { opened, front };
  };

  it('runs Temporal\'s dev server on loopback with its database in its folder, behind a TLS front with its own certificate, and stops both with its data kept', async () => {
    const place = await placed();
    await certified(place);
    const streams = recordingProcesses(() => ({ runsUntilStopped: true }));
    const { opened, front } = fronted();
    const temporal = temporalProcess(place, streams, front);
    await temporal.start(ctx, quiet);
    expect(streams.ran[0]?.command).toBe('/nowhere/temporal');
    expect(streams.ran[0]?.args).toEqual(['server', 'start-dev', '--ip', '127.0.0.1', '--port', '7299', '--headless', '--log-level', 'warn', '--db-filename', join(place.folder, 'temporal.db')]);
    expect(streams.ran[0]?.env).toMatchObject({ TEMPORAL_VERSION_CHECK_DISABLED: '1' });
    expect(opened).toEqual([{ target: '127.0.0.1:7299', certificate: { cert: 'its certificate\n', key: 'its key\n' }, port: 7298, closed: false }]);
    expect(await temporal.running(ctx)).toEqual({ done: true });
    expect(temporal.pid()).toEqual(expect.any(Number));
    const { said, progress } = lines();
    await temporal.stop(ctx, progress);
    expect(streams.recorded[0]?.stoppedWith).toBe('SIGTERM');
    expect(opened[0]?.closed).toBe(true);
    expect(await temporal.running(ctx)).toEqual({ done: false, why: 'the test Temporal is not started' });
    expect(said).toEqual([`stopped the test Temporal, its data kept in ${place.folder}`]);
    expect(existsSync(place.folder)).toBe(true);
  });

  it('gives its server each setting a test asks of it, and none of its own accord', async () => {
    const place = await placed();
    await certified(place);
    const streams = recordingProcesses(() => ({ runsUntilStopped: true }));
    const temporal = temporalProcess(place, streams, fronted().front, { 'matching.longPollExpirationInterval': '5s', 'frontend.enableServerVersionCheck': false });
    await temporal.start(ctx, quiet);
    await temporal.stop(ctx, quiet);
    expect(streams.ran[0]?.args?.slice(-4)).toEqual(['--dynamic-config-value', 'matching.longPollExpirationInterval="5s"', '--dynamic-config-value', 'frontend.enableServerVersionCheck=false']);
  });

  it('asks nobody outside for a newer version where root, the dev stack and a Koala run it, whose settings are one file', () => {
    const settings = readFileSync(new URL('../../../../charts/instance/files/temporal-dynamic-config.yaml', import.meta.url), 'utf8');
    expect(settings).toBe('frontend.enableServerVersionCheck:\n  - value: false\n');
  });

  it('tells whoever listens when its server ends while the run needs it, with what it last said', async () => {
    const place = await placed();
    await certified(place);
    const temporal = temporalProcess(place, recordingProcesses(() => ({ code: 1, stderr: 'database is locked\n' })), fronted().front);
    const heard = new Promise<string>((done) => { temporal.onEnded(done); });
    await temporal.start(ctx, quiet);
    expect(await heard).toBe('the test Temporal ended while the run needed it: temporal exited with 1 (last said: database is locked)');
  });

  it('has not ended through its step while its server runs, and once the server ends says why it could not start', async () => {
    const running = await placed();
    await certified(running);
    const alive = temporalProcess(running, recordingProcesses(() => ({ runsUntilStopped: true })), fronted().front);
    await alive.start(ctx, quiet);
    expect(await temporalProcessStep(alive).ended(ctx, quiet)).toBeUndefined();
    await alive.stop(ctx, quiet);

    const failing = await placed();
    await certified(failing);
    const gone = temporalProcess(failing, recordingProcesses(() => ({ code: 1, stderr: 'database is locked\n' })), fronted().front);
    const heard = new Promise<string>((done) => { gone.onEnded(done); });
    await gone.start(ctx, quiet);
    await heard;
    expect(await temporalProcessStep(gone).ended(ctx, quiet)).toBe('the test Temporal could not start: temporal exited with 1 (last said: database is locked)');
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

const KOALA_AT = { address: '127.0.0.1:7298', namespace: 'koala', tlsDir: '/nowhere', key: () => KEY };
const unheard = { line: () => undefined };
const DAY = protos.google.protobuf.Duration.fromObject({ seconds: 86_400 });
const grantOf = (key: string | undefined): string => {
  if (key === undefined) return 'no key';
  const { sub, permissions } = claimsOf(key);
  return `${sub} as ${permissions.join(',')}`;
};

describe('Temporal\'s namespace and the search attributes Koala uses, set up as a step', () => {
  it('is not done while the namespace is not there, and each look closes the connection it opened', async () => {
    const temporal = scriptedTemporal();
    expect(await temporalSetUpStep(KOALA_AT, temporal.connect).check({}, unheard)).toEqual({ done: false, why: 'the namespace is not there yet' });
    expect(temporal.connections()).toEqual({ opened: 1, closed: 1 });
  });

  it('registers the namespace as an admin of Temporal\'s own, adds each attribute as the namespace\'s admin, and is then done', async () => {
    const temporal = scriptedTemporal();
    const step = temporalSetUpStep(KOALA_AT, temporal.connect);
    await step.apply({}, unheard);
    expect(temporal.asked.filter((ask) => ask.operation === 'registerNamespace' || ask.operation === 'addSearchAttributes').map((ask) => `${grantOf(ask.key)} ${ask.operation} ${ask.namespace}`)).toEqual([
      'koala-root-services as temporal-system:admin registerNamespace koala',
      'koala-root-services as koala:admin addSearchAttributes koala',
      'koala-root-services as koala:admin addSearchAttributes koala',
    ]);
    expect(await step.check({}, unheard)).toEqual({ done: true });
    expect(temporal.connections()).toEqual({ opened: 2, closed: 2 });
  });

  it('names the attribute not registered yet while only one of Koala\'s is', async () => {
    const temporal = scriptedTemporal();
    const connection = await temporal.connect(KOALA_AT);
    await connection.workflowService.registerNamespace({ namespace: 'koala', workflowExecutionRetentionPeriod: DAY });
    await connection.operatorService.addSearchAttributes({ namespace: 'koala', searchAttributes: { KoalaOwner: protos.temporal.api.enums.v1.IndexedValueType.INDEXED_VALUE_TYPE_KEYWORD } });
    await connection.close();
    expect(await temporalSetUpStep(KOALA_AT, temporal.connect).check({}, unheard)).toEqual({ done: false, why: 'KoalaProject is not registered yet' });
  });

  it('is applied again over a namespace already set up, and stays done', async () => {
    const temporal = scriptedTemporal();
    const step = temporalSetUpStep(KOALA_AT, temporal.connect);
    await step.apply({}, unheard);
    await step.apply({}, unheard);
    expect(await step.check({}, unheard)).toEqual({ done: true });
  });

  it('fails with the reason when Temporal refuses the namespace for good, still closing its connection', async () => {
    const temporal = scriptedTemporal();
    temporal.refuseNext('registerNamespace', grpcError(7, 'Request unauthorized.'));
    await expect(temporalSetUpStep(KOALA_AT, temporal.connect).apply({}, unheard)).rejects.toThrow('Temporal\'s namespace koala cannot be registered: 7 PERMISSION_DENIED: Request unauthorized.');
    expect(temporal.connections()).toEqual({ opened: 1, closed: 1 });
  });
});

describe('wiping a Temporal', () => {
  async function holding(names: readonly string[]): Promise<ScriptedTemporal> {
    const temporal = scriptedTemporal();
    const connection = await temporal.connect(KOALA_AT);
    for (const namespace of names) await connection.workflowService.registerNamespace({ namespace, workflowExecutionRetentionPeriod: DAY });
    await connection.close();
    return temporal;
  }

  async function registered(temporal: ScriptedTemporal): Promise<string[]> {
    const connection = await temporal.connect(KOALA_AT);
    const { namespaces } = heldOn(await connection.workflowService.listNamespaces({ pageSize: 1000 }));
    await connection.close();
    return namespaces.filter((one) => one.state === protos.temporal.api.enums.v1.NamespaceState.NAMESPACE_STATE_REGISTERED).map((one) => one.name).sort();
  }

  const immediately = { probing: { pace: { after: async () => undefined } } };

  const startsNothing: Provider<typeof immediately> = {
    running: async () => { throw new Error('a wipe asked whether Temporal runs'); },
    start: async () => { throw new Error('a wipe started Temporal'); },
    ended: async () => undefined,
  };

  const setUpAndWiped = (temporal: ScriptedTemporal): Step<typeof immediately> => temporalStep(startsNothing, KOALA_AT, temporal.connect);

  it('deletes every namespace but Temporal\'s own, over every page Temporal lists, as Temporal\'s own admin, setting none up again itself', async () => {
    const many = Array.from({ length: 150 }, (_, at) => `run-${String(at).padStart(3, '0')}`);
    const temporal = await holding(['koala', ...many]);
    const lines: string[] = [];
    await temporalWipe(KOALA_AT, temporal.connect)({}, { line: (text) => lines.push(text) }, {});
    const wiping = temporal.asked.filter((ask) => ask.operation === 'listNamespaces' || ask.operation === 'deleteNamespace');
    expect(lines).toEqual([`deleted every namespace but Temporal's own: ${['default', 'koala', ...many].sort().join(', ')}`]);
    expect(await registered(temporal)).toEqual(['temporal-system']);
    expect(temporal.asked.filter((ask) => ask.operation === 'registerNamespace' && ask.key !== undefined)).toEqual([]);
    expect(wiping.filter((ask) => ask.operation === 'listNamespaces')).toHaveLength(2);
    expect(new Set(wiping.map((ask) => grantOf(ask.key)))).toEqual(new Set(['koala-root-services as temporal-system:admin']));
  });

  it('deletes only the namespaces stamped with the scope\'s mark, leaving Koala\'s own as it is', async () => {
    const temporal = await holding(['koala', 'k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other']);
    const lines: string[] = [];
    await temporalWipe(KOALA_AT, temporal.connect)({}, { line: (text) => lines.push(text) }, { mark: 'k0000aaaa' });
    expect(lines).toEqual(['deleted the namespaces stamped k0000aaaa: k0000aaaa-one, k0000aaaa-two']);
    expect(await registered(temporal)).toEqual(['default', 'k1111bbbb-other', 'koala', 'temporal-system']);
    expect(temporal.asked.filter((ask) => ask.operation === 'registerNamespace' && ask.key !== undefined)).toEqual([]);
  });

  it('is gone only once Temporal has let go of every namespace the wipe took, naming each it still holds deleted, asked as Temporal\'s own admin', async () => {
    const temporal = await holding(['koala', 'k0000aaaa-one', 'k1111bbbb-other']);
    await temporalWipe(KOALA_AT, temporal.connect)({}, unheard, { mark: 'k0000aaaa' });
    const gone = temporalGone(KOALA_AT, temporal.connect);
    const first = await gone({}, { mark: 'k0000aaaa' });
    expect(first.done).toBe(false);
    expect(first.done ? '' : first.why).toMatch(/^k0000aaaa-one-deleted-namespace-\d+ is deleted, and Temporal's deleter has not finished with it$/);
    expect(await gone({}, { mark: 'k0000aaaa' })).toEqual({ done: true });
    expect(new Set(temporal.asked.filter((ask) => ask.operation === 'listNamespaces').map((ask) => grantOf(ask.key)))).toEqual(new Set(['koala-root-services as temporal-system:admin']));
    expect(temporal.connections()).toEqual({ opened: 4, closed: 4 });
  });

  it('is not gone while a namespace it would take is still registered, saying so', async () => {
    const temporal = await holding(['k0000aaaa-one']);
    expect(await temporalGone(KOALA_AT, temporal.connect)({}, { mark: 'k0000aaaa' })).toEqual({ done: false, why: 'k0000aaaa-one is still registered' });
  });

  it('deletes no namespace Temporal already holds as deleted, and is gone once its deleter is done', async () => {
    const temporal = await holding(['k0000aaaa-one']);
    await temporalWipe(KOALA_AT, temporal.connect)({}, unheard, { mark: 'k0000aaaa' });
    const lines: string[] = [];
    await temporalWipe(KOALA_AT, temporal.connect)({}, { line: (text) => lines.push(text) }, { mark: 'k0000aaaa' });
    expect(lines).toEqual(['the namespaces stamped k0000aaaa: none to delete']);
    expect(temporal.asked.filter((ask) => ask.operation === 'deleteNamespace')).toHaveLength(1);
  });

  it('is set up again, through the steps\' wipe, only once Temporal let go of Koala\'s own namespace, so its frontend no longer knows the deleted one', async () => {
    const temporal = await holding(['koala']);
    const reporter = memoryReporter();
    await wipeSteps([setUpAndWiped(temporal)], immediately, reporter, {});
    const wiping = temporal.asked.slice(temporal.asked.findIndex((ask) => ask.operation === 'deleteNamespace'));
    const order = wiping.filter((ask) => ask.operation === 'deleteNamespace' || ask.operation === 'registerNamespace' || ask.operation === 'addSearchAttributes').map((ask) => ask.operation);
    expect(order).toEqual(['deleteNamespace', 'deleteNamespace', 'registerNamespace', 'addSearchAttributes', 'addSearchAttributes']);
    expect(reporter.reported.filter((entry) => entry.kind === 'line').map((entry) => (entry as { text: string }).text)).toEqual([
      'deleted every namespace but Temporal\'s own: default, koala',
      expect.stringMatching(/^waiting until what was wiped is gone: default-deleted-namespace-\d+ is deleted, and Temporal's deleter has not finished with it; koala-deleted-namespace-\d+ is deleted/),
    ]);
    expect(await registered(temporal)).toEqual(['koala', 'temporal-system']);
    expect(await temporalSetUpStep(KOALA_AT, temporal.connect).check({}, unheard)).toEqual({ done: true });
  });

  it('registers nothing again, through the steps\' wipe, when one mark\'s namespaces were wiped and Koala\'s own is still set up', async () => {
    const temporal = await holding(['koala', 'k0000aaaa-one']);
    await runSteps([temporalSetUpStep(KOALA_AT, temporal.connect)], {}, memoryReporter());
    const before = temporal.asked.length;
    await wipeSteps([setUpAndWiped(temporal)], immediately, memoryReporter(), { mark: 'k0000aaaa' });
    expect(temporal.asked.slice(before).filter((ask) => ask.operation === 'registerNamespace' || ask.operation === 'addSearchAttributes')).toEqual([]);
    expect(await registered(temporal)).toEqual(['default', 'koala', 'temporal-system']);
  });

  it('says what it waits for while Temporal does not serve yet as Koala\'s own namespace is set up again', async () => {
    const temporal = await holding(['koala']);
    const reporter = memoryReporter();
    const step = setUpAndWiped(temporal);
    const wipe = step.wipe!;
    step.wipe = async (ctx, progress, scope) => {
      await wipe(ctx, progress, scope);
      temporal.refuseNext('check', grpcError(14, 'No connection established'));
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'setImmediate'] });
    try {
      const wiping = wipeSteps([step], immediately, reporter, {});
      await vi.runAllTimersAsync();
      await wiping;
    } finally {
      vi.useRealTimers();
    }
    expect(reporter.reported.filter((entry) => entry.kind === 'line').map((entry) => (entry as { text: string }).text)).toContain('waiting for Temporal\'s frontend to serve: it is unavailable: 14 UNAVAILABLE: No connection established');
    expect(await registered(temporal)).toEqual(['koala', 'temporal-system']);
  });

  it('says there was none to delete when nothing carries the mark, closing its connection', async () => {
    const temporal = await holding([]);
    const lines: string[] = [];
    await temporalWipe(KOALA_AT, temporal.connect)({}, { line: (text) => lines.push(text) }, { mark: 'k2222cccc' });
    expect(lines).toEqual(['the namespaces stamped k2222cccc: none to delete']);
    expect(temporal.connections()).toEqual({ opened: 2, closed: 2 });
  });
});
