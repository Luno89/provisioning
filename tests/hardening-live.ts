import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, leaseMongo } from '../apps/backend/src/platform/index.js';
import { caddyTlsSnippet } from '../apps/backend/src/infrastructure/lib/dns-providers.js';
import { instanceRouteFiles } from '../apps/backend/src/instances/lib/instance-routes.js';
import { generateIdentityKey, RootClient } from '../apps/backend/src/instances/index.js';
import { identityKeysFrom } from '../apps/backend/src/instances/lib/identity-token.js';
import { registrationCodeAt } from '../apps/backend/src/instances/testing/registration-code.js';
import { buildAppImage } from './lib/app-image.js';
import { call, envArgs, ownerOnInstance, startSplitStack, type SplitStack } from './lib/split-stack.js';
import { firstAdmin, withDatabase } from './lib/suite-root.js';
import { portToHandOn } from '@koala/engine-core/testing/ports';
import { databaseSettingsFrom } from '../apps/backend/src/platform/lib/settings.js';
import { until, waiting } from './lib/until.js';
import { fetchSide } from '../apps/backend/src/platform/testing/handoff.js';
import { readyAt } from '../apps/backend/src/platform/testing/ready-at.js';
import { containerNotRunning } from './lib/dead-states.js';
import { caddyContainer, caddyContainerStep } from '@koala/environments/caddy';
import { testCaddyPlace } from '@koala/environments/testing';
import { localCommands, removeSteps, runSteps } from '@koala/provision';
import { memoryReporter } from '@koala/provision/testing';
import { liveSteps, type LiveSteps } from './lib/live-steps.js';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const STAMP = Date.now().toString(36);
const caddyContext = { commands: localCommands(process.env) };
const SUBNET = '100.127.250';
const DOMAIN = 'people.localhost';
const NAMES = { network: `nw-hardening-${STAMP}`, echo: `nw-hardening-echo-${STAMP}`, caddy: `nw-hardening-caddy-${STAMP}`, visitor: `nw-hardening-visitor-${STAMP}`, root: `nw-hardening-root-${STAMP}`, refused: `nw-hardening-refused-${STAMP}` };
const VISITOR_IP = `${SUBNET}.9`;

const docker = (args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const quietly = (args: string[]): void => { spawnSync('docker', args, { stdio: 'ignore' }); };
const anyDown = async (...names: string[]): Promise<string | undefined> => {
  for (const name of names) {
    const reason = await containerNotRunning(name);
    if (reason) return reason;
  }
  return undefined;
};
const containers: string[] = [];
const databases: string[] = [];
const run = (name: string, args: string[]): void => {
  docker(['run', '-d', '--name', name, ...args]);
  containers.push(name);
};

interface Seen { ip: string; forwardedFor: string | null; peer: string }

const VISIT = `const host = process.argv[1], forged = process.argv[2];
require('node:https').request({ host: '${SUBNET}.2', port: 443, path: '/', servername: host, headers: { host, 'x-forwarded-for': forged }, rejectUnauthorized: false }, (response) => {
  let body = '';
  response.on('data', (chunk) => { body += chunk; });
  response.on('end', () => { console.log(JSON.stringify({ status: response.statusCode, body })); });
}).on('error', (err) => { console.log(JSON.stringify({ error: err.message })); }).end();`;

async function askThroughRoot(image: string, host: string, forged: string): Promise<Seen | ReturnType<typeof waiting>> {
  const out = spawnSync('docker', ['run', '--rm', '--name', NAMES.visitor, '--network', NAMES.network, '--ip', VISITOR_IP, '--entrypoint', 'node', image, '-e', VISIT, host, forged], { encoding: 'utf8' });
  const said = (out.stdout ?? '').trim().split('\n').pop() ?? '';
  if (!said.startsWith('{')) return waiting(`the visitor's container said nothing it could read: ${(out.stderr ?? '').slice(-300)}`);
  const answer = JSON.parse(said) as { status?: number; body?: string; error?: string };
  if (answer.error) return waiting(`${host} did not answer: ${answer.error}`);
  if (answer.status !== 200) return waiting(`${host} answered ${answer.status}: ${(answer.body ?? '').slice(0, 200)}`);
  return JSON.parse(answer.body ?? '{}') as Seen;
}

interface Started { env: Record<string, string>; mounts: string[] }

function startedWith(container: string): Started {
  const [info] = JSON.parse(docker(['inspect', container])) as { Config: { Env: string[] }; HostConfig: { Binds?: string[] | null } }[];
  if (!info) throw new Error(`${container} is not there to start beside`);
  const env = Object.fromEntries(info.Config.Env.map((pair) => { const at = pair.indexOf('='); return [pair.slice(0, at), pair.slice(at + 1)]; }));
  return { env, mounts: (info.HostConfig.Binds ?? []).flatMap((bind) => ['-v', bind]) };
}

async function clientAddresses(image: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'hardening-live-'));
  let removeCaddy = async (): Promise<void> => undefined;
  try {
    docker(['network', 'create', '--subnet', `${SUBNET}.0/24`, '--gateway', `${SUBNET}.1`, NAMES.network]);
    run(NAMES.echo, ['--network', NAMES.network, '--ip', `${SUBNET}.4`, '--sysctl', 'net.ipv4.ip_unprivileged_port_start=0',
      '-v', `${join(REPO, 'tests/lib/client-address-echo.ts')}:/app/tests/lib/client-address-echo.ts:ro`, image, 'npx', 'tsx', '/app/tests/lib/client-address-echo.ts', '80', '3000', '30320']);

    const caddyDir = join(work, 'root-caddy');
    mkdirSync(join(caddyDir, 'instances'), { recursive: true });
    const routed = [
      { name: 'ownbox', meshIp: `${SUBNET}.4`, nested: false },
    ];
    for (const instance of routed) writeFileSync(join(caddyDir, 'instances', `${instance.name}.caddy`), instanceRouteFiles(instance, DOMAIN).handles);
    const rootCaddy = caddyContainerStep(caddyContainer({
      ...testCaddyPlace(caddyDir, { tls: caddyTlsSnippet('internal'), args: ['--network', NAMES.network, '--ip', `${SUBNET}.2`], env: { INGRESS_DOMAIN: DOMAIN, APP_DOMAIN: 'app.koala.localhost', MESH_DOMAIN: 'mesh.koala.localhost' } }),
      name: NAMES.caddy,
    }));
    removeCaddy = () => removeSteps([rootCaddy], caddyContext, memoryReporter());
    await runSteps([rootCaddy], caddyContext, memoryReporter());

    const own = await until('an own-machine instance answering through root\'s Caddy', () => askThroughRoot(image, `ownbox.${DOMAIN}`, '6.6.6.6'), () => anyDown(NAMES.caddy, NAMES.echo));
    const visitor = own.ip;
    assert.notEqual(visitor, '6.6.6.6', 'root\'s Caddy passed on an address the visitor made up');
    assert.notEqual(visitor, `${SUBNET}.2`, 'an own-machine instance saw root\'s Caddy instead of the visitor');
    assert.equal(visitor, VISITOR_IP, `the instance saw ${visitor}, not the visitor at ${VISITOR_IP}`);
    console.log(`  an instance on its owner's machine sees the visitor (${visitor}), not root's Caddy (${SUBNET}.2) nor the made-up 6.6.6.6`);
  } finally {
    for (const name of [NAMES.visitor, NAMES.echo]) quietly(['rm', '-f', '-v', name]);
    await removeCaddy();
    quietly(['network', 'rm', NAMES.network]);
    rmSync(work, { recursive: true, force: true });
  }
}

async function refusesToStart(image: string, what: string, beside: Started, env: Record<string, string>, command: string, expected: RegExp): Promise<void> {
  const name = `${NAMES.refused}-${command}-${randomBytes(3).toString('hex')}`;
  run(name, ['--network', 'host', ...beside.mounts, ...envArgs({ ...beside.env, ...env }), image, command]);
  const said = (): string => execFileSync('sh', ['-c', `docker logs ${name} 2>&1`], { encoding: 'utf8' });
  await until(`${what} stopping`, async () => { const running = docker(['inspect', '-f', '{{.State.Running}}', name]); return running === 'false' ? true : waiting(`the container's Running is ${running}`); });
  const exit = docker(['inspect', '-f', '{{.State.ExitCode}}', name]);
  const text = said();
  assert.notEqual(exit, '0', `${what} ended well: ${text.slice(-400)}`);
  assert.match(text, expected, `${what} did not say why: ${text.slice(-800)}`);
  console.log(`  ${what} stopped (exit ${exit}): ${(expected.exec(text)?.[0] ?? '').slice(0, 160)}`);
  quietly(['rm', '-f', '-v', name]);
}

async function temporalPlaintextRefused(stack: SplitStack, image: string): Promise<void> {
  const root = startedWith(stack.names.containers.root);
  await refusesToStart(image, 'the backend without Temporal\'s CA', root, { TEMPORAL_TLS_CA: '/nowhere/ca.crt', PORT: String(await portToHandOn()) }, 'backend', /Temporal's certificate authority is not at \/nowhere\/ca\.crt \(TEMPORAL_TLS_CA\)\. Koala never talks to Temporal in plaintext/);
  await refusesToStart(image, 'the host worker without Temporal\'s CA', startedWith(stack.names.containers['root-host']), { TEMPORAL_TLS_CA: '/nowhere/ca.crt', HEALTH_PORT: '0', TEMPORAL_METRICS_PORT: String(await portToHandOn()) }, 'worker-host', /Koala never talks to Temporal in plaintext/);
}

async function plainHttpRootRefused(stack: SplitStack, image: string): Promise<void> {
  const instance = startedWith(stack.names.containers.instance);
  const database = `koala_hardening_${STAMP}_plain`;
  databases.push(database);
  await refusesToStart(image, 'an instance whose ROOT_URL is http://app.nowrinkles.dev', instance, {
    CERTIFICATES: '', ROOT_URL: 'http://app.nowrinkles.dev', MONGO_URI: withDatabase(instance.env.MONGO_URI!, database), PORT: String(await portToHandOn()),
  }, 'backend', /ROOT_URL is http:\/\/app\.nowrinkles\.dev: plain http to an address on the open internet/);
}

async function noStubClouds(stack: SplitStack): Promise<void> {
  const session = await ownerOnInstance(stack);
  const offered = await call(`${stack.instanceUrl}/api/cluster-providers`, { cookie: session });
  assert.equal(offered.status, 404, `the instance still answers for cluster providers: ${JSON.stringify(offered.body)}`);
  const providers = (await call(`${stack.instanceUrl}/api/credentials`, { cookie: session })).body as { providers: { provider: string; clusters?: string }[] };
  for (const name of ['aws', 'gcp', 'azure', 'do', 'hetzner']) {
    assert.ok(!providers.providers.some((entry) => entry.provider === name), `Settings › Connections still lists ${name}`);
  }
  assert.ok(!providers.providers.some((entry) => 'clusters' in entry), 'Settings › Connections still says which providers make clusters');
  for (const provider of ['aws', 'gcp', 'azure', 'k3d', 'hetzner', 'do']) {
    const asked = await call(`${stack.instanceUrl}/api/clusters`, { method: 'POST', cookie: session, body: JSON.stringify({ name: `hardening-${provider}-${STAMP}`, provider }) });
    assert.equal(asked.status, 404, `asking for a ${provider} cluster: ${JSON.stringify(asked.body)}`);
  }
  const clusters = (await call(`${stack.instanceUrl}/api/clusters`, { cookie: session })).body as { name: string }[];
  assert.ok(!clusters.some((cluster) => cluster.name.includes(STAMP)), 'a cluster was recorded anyway');
  console.log('  no cluster providers, no cloud credentials for clusters, and asking for a cluster of any provider finds no route; nothing recorded');
}

interface MadeUpRoot { rootUrl: string; owner: Awaited<ReturnType<typeof firstAdmin>>; db: ReturnType<typeof createDatabase>; instanceClient: RootClient; madeUp: string; heard: () => number }

function rootNeverCallsMadeUpAddresses(steps: LiveSteps, started: () => { stack: SplitStack; image: string }): () => Promise<void> {
  let made: MadeUpRoot | undefined;
  let listener: http.Server | undefined;
  let db: ReturnType<typeof createDatabase> | undefined;
  const madeRoot = (): MadeUpRoot => {
    if (!made) throw new Error('the root that is not a lab never started');
    return made;
  };

  steps.dependent('root-in-production', 'a root that is not a lab starts in production on a database of its own', async () => {
    const { stack, image } = started();
    const port = await portToHandOn();
    const rootUrl = `http://localhost:${port}`;
    const database = `koala_hardening_${STAMP}_root`;
    databases.push(database);
    const beside = startedWith(stack.names.containers.root);
    mongoUri = beside.env.MONGO_URI!;
    const ownMongo = withDatabase(mongoUri, database);
    const setupCode = randomBytes(12).toString('base64url');
    run(NAMES.root, ['--network', 'host', ...beside.mounts, ...envArgs({
      ...beside.env, CERTIFICATES: '', PORT: String(port), PUBLIC_URL: rootUrl, MONGO_URI: ownMongo, ADMIN_SETUP_CODE: setupCode,
      MACHINE_GATEWAY_PORT: String(await portToHandOn()),
    }), image, 'backend']);
    await until('the root saying it is ready', readyAt(fetchSide(rootUrl)), () => containerNotRunning(NAMES.root));
    const owner = await firstAdmin(rootUrl, { suite: 'hardening', database, mongoUri: ownMongo, setupCode, namespace: stack.names.namespace, metricsPort: 0, env: [] });

    let heard = 0;
    const listening = http.createServer((_req, res) => { heard += 1; res.end('{}'); });
    listener = listening;
    await new Promise<void>((resolveListen) => listening.listen(0, '127.0.0.1', resolveListen));
    const madeUp = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
    const clientKey = generateIdentityKey();
    const opened = createDatabase(databaseSettingsFrom({ ...beside.env, MONGO_URI: ownMongo }));
    db = opened;
    await opened.init();
    await opened.instances.saveInstance({ id: 'inst-hardening', ownerId: owner.id, name: 'hardbox', url: `https://hardbox.${DOMAIN}`, status: 'ready', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    const instanceClient = new RootClient({ kind: 'instance', clientId: 'inst-hardening', rootUrl, publicUrl: `https://hardbox.${DOMAIN}`, owner: owner.id, keys: identityKeysFrom(clientKey), registrationCode: await registrationCodeAt({ db: opened, url: rootUrl, signing: identityKeysFrom(generateIdentityKey()) }, { id: 'inst-hardening', ownerId: owner.id }) });
    await instanceClient.register();
    made = { rootUrl, owner, db: opened, instanceClient, madeUp, heard: () => heard };
  });

  steps.independent('refuses-private-addresses', 'root refuses an address an instance reports on this machine, a private network or the cloud\'s metadata service', async () => {
    const { rootUrl, owner, db, instanceClient, madeUp } = madeRoot();
    for (const url of [madeUp, 'http://10.0.0.5:3001', 'http://169.254.169.254']) {
      const reported = await call(`${rootUrl}/api/instances/status`, { method: 'POST', headers: { 'X-Instance-Id': 'inst-hardening', Authorization: `Bearer ${await instanceClient.serviceToken()}` }, body: JSON.stringify({ status: 'ready', url }) });
      assert.equal(reported.status, 400, `${url}: ${JSON.stringify(reported.body)}`);
      assert.match((reported.body as { error: string }).error, new RegExp(`^root does not call ${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `));
    }
    assert.equal((await db.instances.getInstances(owner.id))[0]?.url, `https://hardbox.${DOMAIN}`, 'root kept a refused address');
    console.log(`  each refused with its reason; root kept https://hardbox.${DOMAIN}`);
  });

  steps.independent('stored-address-never-called', 'an address stored before is never called: not to ask how the instance signs in, not to tell it someone signed out', async () => {
    const { rootUrl, owner, db, madeUp, heard } = madeRoot();
    await db.instances.saveInstance({ ...(await db.instances.getInstances(owner.id))[0]!, url: madeUp });
    await db.instances.saveSignInKey('inst-hardening', { jwk: { kty: 'OKP', crv: 'Ed25519', x: 'x', kid: 'k' }, since: new Date().toISOString() });
    const go = await call(`${rootUrl}/api/identity/go`, { cookie: owner.cookie });
    assert.equal(go.location, `${madeUp}/api/auth/oidc/start`, `root sent the owner to ${go.location}`);
    const ended = await call(`${rootUrl}/api/auth/sessions/end-others`, { method: 'POST', cookie: owner.cookie, body: '{}' });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    const delivery = await until('root trying to tell the instance', async () => {
      const [pending] = await db.instances.pendingLogouts();
      return pending?.lastError ? pending : waiting(pending ? 'a logout is pending with no error yet' : 'no logout is pending');
    }, () => containerNotRunning(NAMES.root));
    assert.match(delivery.lastError!, /Koala does not reach that from here: 127\.0\.0\.1 is a private, loopback, mesh or reserved address/);
    assert.equal(heard(), 0, 'root called the made-up address');
    console.log(`  root sent the owner to OpenID sign-in without asking, and its logout stayed undelivered: ${delivery.lastError}`);
  });

  return async () => {
    try {
      await db?.close?.();
    } finally {
      const closing = listener;
      if (closing) await new Promise((resolveClose) => closing.close(resolveClose));
      quietly(['rm', '-f', '-v', NAMES.root]);
    }
  };
}

let mongoUri: string | undefined;

async function dropDatabases(): Promise<void> {
  if (!mongoUri || databases.length === 0) return;
  const { client, release } = await leaseMongo(mongoUri);
  try {
    for (const database of databases) if (database.startsWith('koala_hardening_')) await client.db(database).dropDatabase();
  } finally {
    await release();
  }
}

async function main(): Promise<void> {
  const image = await buildAppImage(REPO, execFileSync('git', ['-C', REPO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), (line) => console.log(`  ${line}`));
  let stack: SplitStack | undefined;
  const started = (): { stack: SplitStack; image: string } => {
    if (!stack) throw new Error('the root and instance of the suite\'s own never started');
    return { stack, image };
  };
  const steps = liveSteps('hardening-live', {
    whenFailed: async () => {
      if (stack) for (const side of ['root', 'instance'] as const) console.error(`\n── ${side}'s last lines ──\n${await stack.logs(side, 40)}`);
    },
  });
  steps.independent('client-addresses', 'root\'s Caddy and an instance backend run on a network of mesh-shaped addresses, each as Koala configures it', () => clientAddresses(image));
  steps.dependent('stack-starts', 'a root and an instance of their own start in production containers from this commit\'s image', async () => { stack = await startSplitStack(); });
  steps.independent('temporal-plaintext-refused', 'production refuses to talk to Temporal in plaintext: the backend and a worker stop without the CA, each otherwise set up as the suite\'s own root runs', () => temporalPlaintextRefused(started().stack, image));
  steps.independent('plain-http-root-refused', 'an instance in production, not a lab, refuses to sign in through root over plain http to the open internet', () => plainHttpRootRefused(started().stack, image));
  steps.independent('no-stub-clouds', 'an instance in production makes no cluster of its own and offers no cloud to make one on', () => noStubClouds(started().stack));
  const closeRoot = rootNeverCallsMadeUpAddresses(steps, started);
  try {
    try {
      await steps.run();
    } finally {
      try {
        await closeRoot();
      } finally {
        await stack?.stop();
      }
    }
  } finally {
    for (const name of containers) quietly(['rm', '-f', '-v', name]);
    await dropDatabases().catch((err: Error) => console.error(`  could not drop ${databases.join(', ')}: ${err.message}`));
  }
  console.log('\nhardening live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
