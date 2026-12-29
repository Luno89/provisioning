import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Client } from '@temporalio/client';
import protos from '@temporalio/proto';
import { afterEach, describe, expect, it } from 'vitest';
import { connectTemporal } from '@koala/engine-core/temporal';
import { readyNamespace } from '@koala/engine-core/temporal-setup';
import { composeCommand, localCommands, runSteps, untilFound, waiting, wipeSteps } from '@koala/provision';
import { emailWayFrom } from '../lib/email-way.js';
import { MailService } from '../services/MailService.js';
import { memoryReporter } from '@koala/provision/testing';
import { caddyAdminAnswer, loadCaddyfile, ROOT_CADDY_ADMIN_SOCKET } from '@koala/environments/caddy';
import { caddyHostsServed } from '@koala/environments/testing';
import { composedMongoAdmin, mongoClientFor, replicaSetProblem } from '@koala/environments/mongo';
import { temporalJwks, temporalToken } from '@koala/engine-core/temporal-auth';
import { OWNER_ATTRIBUTE, PROJECT_ATTRIBUTE } from '../lib/workflow-owner.js';
import { temporalDial } from '@koala/engine-core/temporal-dial';
import { COMPOSE, REPO, rootServicesWorld } from '../testing/root-services-world.js';
import { headscaleAddressCommand } from '../testing/headscale-address.js';
import { rootServicesAt, rootServiceSteps, type RootServiceName, type RootServices } from './root-services.js';

const KEY = randomUUID().replaceAll('-', '').repeat(2);
const commands = localCommands(process.env);
const quiet = { line: () => undefined };
const made: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const down of made.splice(0)) await down();
});

async function world(): Promise<{ services: RootServices; override: (name: string, yaml: string) => string }> {
  const { places, program, override, down } = await rootServicesWorld();
  made.push(down);
  return { services: rootServicesAt(places, program, () => KEY), override };
}

const headscaleSaysItServes = async (services: RootServices): Promise<string> => (await commands.run({ command: 'bash', args: ['-c', headscaleAddressCommand(services.headscale.url)] }, quiet)).stdout.trim();

async function provisioned(services: RootServices, names: RootServiceName[]): Promise<string[]> {
  const reporter = memoryReporter();
  await runSteps(rootServiceSteps(services, names), { commands }, reporter);
  return reporter.reported.flatMap((entry) => (entry.kind === 'done' || entry.kind === 'already-done' ? [`${entry.id} ${entry.kind}`] : []));
}

const koalaOn = (temporal: RootServices['temporal']) => connectTemporal(temporalDial('koala-backend', { temporal: { address: temporal.address, namespace: temporal.namespace, caPath: join(temporal.tlsDir, 'ca.crt') }, keys: { temporal: KEY } }), 'client');

async function startedOn(connection: Awaited<ReturnType<typeof koalaOn>>, namespace: string): Promise<string> {
  const started = await new Client({ connection, namespace }).workflow.start('rootServicesStart', { taskQueue: 'root-services-start', workflowId: `root-services-${randomUUID()}` });
  return started.firstExecutionRunId;
}

describe('root\'s services from their pinned compose files, on this computer\'s Docker', () => {
  it('Temporal gets its certificate and its key, starts from an empty database, takes a workflow from a token Koala signed, stays up, and is left alone the next time', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['temporal'])).toEqual(['temporal-tls done', 'temporal-jwks done', 'temporal done', 'temporal-setup done']);
    expect(JSON.parse(readFileSync(services.temporal.jwksFile, 'utf8'))).toEqual(temporalJwks(KEY));
    const { temporal } = services;
    const connection = await koalaOn(temporal);
    try {
      const listed = await connection.withApiKey(temporalToken(KEY, { subject: 'koala-backend', namespace: temporal.namespace, role: 'admin' }), () => connection.operatorService.listSearchAttributes({ namespace: temporal.namespace }));
      expect(Object.keys(listed.customAttributes ?? {})).toEqual(expect.arrayContaining([OWNER_ATTRIBUTE.name, PROJECT_ATTRIBUTE.name]));
      expect(await startedOn(connection, temporal.namespace)).not.toBe('');
    } finally {
      await connection.close();
    }
    const id = (await commands.run(composeCommand({ program: services.program, files: temporal.files, project: services.project! }, ['ps', '-q', 'temporal']), quiet)).stdout.trim();
    expect((await commands.run({ command: 'docker', args: ['inspect', '--format', '{{.State.Status}} {{.RestartCount}}', id] }, quiet)).stdout.trim()).toBe('running 0');
    expect(await provisioned(services, ['temporal'])).toEqual(['temporal-tls already-done', 'temporal-jwks already-done', 'temporal already-done', 'temporal-setup already-done']);
  });

  it('Temporal is wiped of one stamp\'s namespaces alone, then of every namespace but its own and its emptied namespace, as Koala signs, and takes work straight after', async () => {
    const { services } = await world();
    await provisioned(services, ['temporal']);
    const { temporal } = services;
    const connection = await koalaOn(temporal);
    const system = temporalToken(KEY, { subject: 'koala-backend', namespace: 'temporal-system', role: 'admin' });
    const names = async (): Promise<string[]> => (await connection.withApiKey(system, () => connection.workflowService.listNamespaces({ pageSize: 100 }))).namespaces
      .filter((one) => one.namespaceInfo?.state === protos.temporal.api.enums.v1.NamespaceState.NAMESPACE_STATE_REGISTERED)
      .map((one) => one.namespaceInfo?.name ?? '')
      .sort();
    try {
      for (const namespace of ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other']) await readyNamespace(connection, namespace, () => undefined, { system, namespace: temporalToken(KEY, { subject: 'koala-backend', namespace, role: 'admin' }) });
      const steps = rootServiceSteps(services, ['temporal']);
      await wipeSteps(steps, { commands }, memoryReporter(), { mark: 'k0000aaaa' });
      expect(await names()).toEqual(['default', 'k1111bbbb-other', 'temporal-system']);
      await wipeSteps(steps, { commands }, memoryReporter(), {});
      expect(await names()).toEqual(['default', 'temporal-system']);
      expect(await startedOn(connection, temporal.namespace)).not.toBe('');
    } finally {
      await connection.close();
    }
    expect(await provisioned(services, ['temporal'])).toEqual(['temporal-tls already-done', 'temporal-jwks already-done', 'temporal already-done', 'temporal-setup already-done']);
  });

  it('Mongo starts as a replica set, and one running on its own is started again as one, its data kept', async () => {
    const { services, override } = await world();
    const standalone = override('mongo-standalone', 'services:\n  mongodb:\n    entrypoint: !override ["docker-entrypoint.sh", "mongod", "--bind_ip_all"]\n');
    await commands.run(composeCommand({ program: services.program, files: [...services.mongo.files, standalone], project: services.project! }, ['up', '-d']), quiet);
    const client = mongoClientFor(`mongodb://${services.mongo.address}/`);
    try {
      expect(await replicaSetProblem(client)).toContain('not as a replica set');
      expect(await provisioned(services, ['mongo'])).toEqual(['mongo done']);
      expect(await replicaSetProblem(client)).toBeUndefined();
      expect(await client.db('admin').command({ hello: 1 })).toMatchObject({ setName: 'rs0', isWritablePrimary: true });
    } finally {
      await client.close();
    }
    expect(await provisioned(services, ['mongo'])).toEqual(['mongo already-done']);
  });

  it('Mongo is never started without the admin password root\'s compose env names, and compose says which setting is missing', async () => {
    const { services } = await world();
    const { MONGO_ROOT_PASSWORD: _named, ...unset } = process.env;
    const said: string[] = [];
    const unnamed = await localCommands(unset).run({ ...composeCommand({ program: [COMPOSE, '--env-file', '/dev/null'], files: services.mongo.files, project: services.project! }, ['config', '--format', 'json']), accept: [0, 1, 14, 15] }, { line: (text) => { said.push(text); } });
    expect(unnamed.code).not.toBe(0);
    expect(said.join('\n')).toContain('MONGO_ROOT_PASSWORD');
  });

  it('Mongo is wiped as root\'s admin of one stamp\'s databases alone, then of every database but its own, and still answers', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['mongo'])).toEqual(['mongo done']);
    const as = await composedMongoAdmin({ program: services.program, files: services.mongo.files, project: services.project! })({ commands });
    const client = mongoClientFor(`mongodb://${as}${services.mongo.address}/?authSource=admin`);
    const names = async (): Promise<string[]> => (await client.db('admin').admin().listDatabases({ nameOnly: true })).databases.map((one) => one.name).sort();
    try {
      for (const name of ['k0000aaaa_one', 'k0000aaaa_two', 'k1111bbbb_other', 'provisioning']) await client.db(name).collection('probe').insertOne({ written: true });
      const steps = rootServiceSteps(services, ['mongo']);
      await wipeSteps(steps, { commands }, memoryReporter(), { mark: 'k0000aaaa' });
      expect(await names()).toEqual(['admin', 'config', 'k1111bbbb_other', 'local', 'provisioning']);
      await wipeSteps(steps, { commands }, memoryReporter(), {});
      expect(await names()).toEqual(['admin', 'config', 'local']);
    } finally {
      await client.close();
    }
    expect(await provisioned(services, ['mongo'])).toEqual(['mongo already-done']);
  });

  it('Caddy, from its pinned compose, answers on its admin socket, is wiped of one stamp\'s routes alone, then of every route, and still serves the base config', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['caddy'])).toEqual(['caddy done']);
    const admin = services.caddy.admin;
    const [apps = ''] = services.caddy.routes;
    const hosts = async (): Promise<string[]> => caddyHostsServed(admin, '.wiped.test');
    for (const name of ['k0000aaaa-one', 'k0000aaaa-two', 'k1111bbbb-other']) await writeFile(join(apps, `${name}.caddy`), `http://${name}.wiped.test {\n\trespond "${name}"\n}\n`);
    const loaded = await loadCaddyfile(admin, readFileSync(services.caddy.caddyfile, 'utf8'));
    expect(loaded.status, loaded.body).toBe(200);
    expect(await hosts()).toEqual(['k0000aaaa-one.wiped.test', 'k0000aaaa-two.wiped.test', 'k1111bbbb-other.wiped.test']);
    const steps = rootServiceSteps(services, ['caddy']);
    await wipeSteps(steps, { commands }, memoryReporter(), { mark: 'k0000aaaa' });
    expect(await hosts()).toEqual(['k1111bbbb-other.wiped.test']);
    await wipeSteps(steps, { commands }, memoryReporter(), {});
    expect(await hosts()).toEqual([]);
    expect((await caddyAdminAnswer(admin, 'GET', '/config/admin/listen')).body.trim()).toBe(JSON.stringify(ROOT_CADDY_ADMIN_SOCKET));
    expect(await provisioned(services, ['caddy'])).toEqual(['caddy already-done']);
  });

  it('Caddy makes its admin socket for its own user and the group root\'s compose env names alone, so no other account on root can drive it', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['caddy'])).toEqual(['caddy done']);
    const { admin } = services.caddy;
    const socket = statSync('socket' in admin ? admin.socket : '');
    expect({ mode: (socket.mode & 0o777).toString(8), uid: socket.uid, gid: socket.gid }).toEqual({ mode: '660', uid: 0, gid: process.getgid!() });
    expect((await caddyAdminAnswer(services.caddy.admin, 'GET', '/config/admin/listen')).status).toBe(200);
  });

  it('Temporal answers only on a network of its own stack, which root\'s other services are not on', async () => {
    const { services } = await world();
    await provisioned(services, ['temporal', 'mongo']);
    const networksOf = async (files: string[], service: string): Promise<string[]> => {
      const id = (await commands.run(composeCommand({ program: services.program, files, project: services.project! }, ['ps', '-q', service]), quiet)).stdout.trim();
      const listed = (await commands.run({ command: 'docker', args: ['inspect', '--format', '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}', id] }, quiet)).stdout;
      return listed.trim().split(/\s+/).sort();
    };
    expect(await networksOf(services.temporal.files, 'temporal')).toEqual([`${services.project}_temporal`]);
    expect(await networksOf(services.mongo.files, 'mongodb')).not.toContain(`${services.project}_temporal`);
  });

  it('Headscale starts and answers its health check', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['headscale'])).toEqual(['headscale done']);
    expect((await fetch(`${services.headscale.url}/health`)).status).toBe(200);
  });

  it('Headscale sends the machines that join to the mesh address root\'s compose settings name, whatever its own settings file says', async () => {
    const { services, override } = await world();
    const named = override('root-env', '');
    await writeFile(named, 'MESH_DOMAIN=mesh.root.example\n');
    expect(await provisioned({ ...services, program: [...services.program, '--env-file', named] }, ['headscale'])).toEqual(['headscale done']);
    expect(await headscaleSaysItServes(services)).toBe('https://mesh.root.example');
  });

  it('Headscale sends them to the address in its settings file where root\'s compose settings name none, as on a root whose first release wrote it there', async () => {
    const { services, override } = await world();
    const config = join(dirname(override('headscale-settings', '')), 'headscale-settings');
    mkdirSync(config);
    writeFileSync(join(config, 'config.yaml'), readFileSync(join(REPO, 'headscale/config/config.yaml'), 'utf8').replace(/^server_url:.*$/m, 'server_url: https://mesh.first.example'));
    copyFileSync(join(REPO, 'headscale/config/acl.hujson'), join(config, 'acl.hujson'));
    const mounted = override('headscale-settings', `services:\n  headscale:\n    volumes: !override [{ type: bind, source: "${config}", target: "/etc/headscale", read_only: true, bind: { create_host_path: false, selinux: z } }, "headscale-data:/var/lib/headscale"]\n`);
    const withItsFile = { ...services, headscale: { ...services.headscale, files: [...services.headscale.files, mounted] } };
    expect(await provisioned(withItsFile, ['headscale'])).toEqual(['headscale done']);
    expect(await headscaleSaysItServes(services)).toBe('https://mesh.first.example');
  });

  it('Headscale starts and passes its health check with no internet access', async () => {
    const { services, override } = await world();
    const offline = override('headscale-offline', 'services:\n  headscale:\n    network_mode: none\n    ports: !reset []\n');
    const compose = { program: services.program, files: [...services.headscale.files, offline], project: services.project! };
    await commands.run(composeCommand(compose, ['up', '-d']), quiet);
    const id = (await commands.run(composeCommand(compose, ['ps', '-q', 'headscale']), quiet)).stdout.trim();
    const healthy = await untilFound('offline Headscale to pass its health check', async () => {
      const check = await commands.run({ command: 'docker', args: ['exec', id, 'headscale', 'health'], accept: [0, 1] }, quiet);
      return check.code === 0 ? true : waiting(check.stdout.trim() || 'headscale health not ready');
    }, async () => {
      const status = (await commands.run({ command: 'docker', args: ['inspect', '-f', '{{.State.Status}}', id] }, quiet)).stdout.trim();
      if (status !== 'exited' && status !== 'dead') return undefined;
      const tail: string[] = [];
      await commands.run({ command: 'docker', args: ['logs', '--tail', '20', id] }, { line: (line) => { tail.push(line); } });
      return `offline Headscale exited: ${tail.join(' | ')}`;
    });
    expect(healthy).toBe(true);
  });

  it('Mailpit starts, and mail root sends to its SMTP port is listed on its API, as dev\'s root sends its mail', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['mailpit'])).toEqual(['mailpit done']);
    const subject = `Your Koala sign-up code ${randomUUID()}`;
    await new MailService({ way: emailWayFrom({ MAIL_SMTP_URL: `smtp://${services.mailpit.smtp}`, MAIL_FROM: 'koala@koala.localhost' }, { role: 'root' }), emailOf: async () => undefined }).toAddress('invited@example.com', { subject, text: 'Your code is 123456' });
    const listed = await untilFound('the email in Mailpit', async () => {
      const answer = await (await fetch(`${services.mailpit.api}/api/v1/messages`)).json() as { messages: Array<{ Subject: string; To: Array<{ Address: string }> }> };
      return answer.messages.find((message) => message.Subject === subject) ?? waiting(`${answer.messages.length} messages, none titled ${subject}`);
    }, async () => fetch(`${services.mailpit.api}/api/v1/info`).then(() => undefined, (err: Error) => `Mailpit at ${services.mailpit.api} stopped answering: ${err.message}`));
    expect(listed.To.map((to) => to.Address)).toEqual(['invited@example.com']);
  });

  it('the registry starts, its writer answering for pushes', async () => {
    const { services } = await world();
    expect(await provisioned(services, ['registry'])).toEqual(['registry done']);
    expect((await fetch(`http://${services.registry.push}/v2/`)).status).toBe(200);
  });
});
