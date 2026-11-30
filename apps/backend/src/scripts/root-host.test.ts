import { beforeEach, describe, expect, it } from 'vitest';
import { matching } from '../platform/lib/test-matchers.js';
import { recordingProcesses } from '@koala/engine-core/testing/processes';
import type { ProcessRun } from '@koala/engine-core/processes';
import { memoryDatabase } from '../platform/testing/memory-database.js';
import type { Database } from '../platform/lib/db-interface.js';
import { DnsProviders } from '../infrastructure/services/dns/DnsProviders.js';
import { fakeCloudflare, fakePorkbun } from '../infrastructure/services/dns/fake-dns.js';
import { ServerOrderService } from '../infrastructure/services/ServerOrderService.js';
import { newLines, rootHost, rootHostFile } from './root-host.js';

const FILE = {
  ssh: 'ubuntu@40.160.60.57',
  domain: 'nowrinkles.dev',
  ingressDomain: 'nowrinkles.app',
  email: 'me@example.com',
  signIn: { google: { clientId: 'google-client-id' } },
};
const NAMESERVERS: Record<string, string[]> = {
  'nowrinkles.dev': ['journey.ns.cloudflare.com'],
  'nowrinkles.app': ['fortaleza.ns.porkbun.com'],
};

describe('the root host file', () => {
  it('reads the server, both domains, the email and each sign-in provider\'s public fields', () => {
    expect(rootHostFile(JSON.stringify(FILE))).toEqual({
      ip: '40.160.60.57', sshUser: 'ubuntu', domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', email: 'me@example.com',
      signIn: [{ id: 'google', values: { clientId: 'google-client-id' } }],
    });
  });

  it('says what is wrong with it', () => {
    expect(rootHostFile('{')).toEqual({ problem: matching(/is not JSON/) });
    expect(rootHostFile(JSON.stringify({ ...FILE, ssh: '40.160.60.57' }))).toEqual({ problem: matching(/"ssh" is user@address/) });
    expect(rootHostFile(JSON.stringify({ ...FILE, domain: undefined }))).toEqual({ problem: matching(/"domain"/) });
    expect(rootHostFile(JSON.stringify({ ...FILE, signIn: { github: { clientId: 'x', clientSecret: 'kept-in-a-file' } } }))).toEqual({ problem: matching(/clientSecret.*is asked for, never kept in the file/) });
    expect(rootHostFile(JSON.stringify({ ...FILE, signIn: { myspace: { clientId: 'x' } } }))).toEqual({ problem: matching(/myspace is not a sign-in provider/) });
  });
});

describe('the lines of a log heard again', () => {
  it('are those after what was heard before, even once the log keeps only its last lines', () => {
    expect(newLines([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(newLines(['a', 'b'], ['a', 'b', 'c'])).toEqual(['c']);
    expect(newLines(['a', 'b', 'c'], ['b', 'c', 'd', 'e'])).toEqual(['d', 'e']);
    expect(newLines(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([]);
    expect(newLines(['x', 'a'], ['a', 'b', 'a', 'c'])).toEqual(['b', 'a', 'c']);
  });
});

describe('hosting root on a server the person already has', () => {
  let db: Database;
  let orders: ServerOrderService;
  let started: string[];
  let said: string[];
  let asked: string[];
  let server: { sudo: boolean; os: string; rootTakesKey: boolean; keys: string[] };

  const answer = (run: ProcessRun) => {
    const script = String(run.input ?? '');
    if (run.args.includes('-i')) return server.rootTakesKey ? {} : { code: 255, stderr: 'root@40.160.60.57: Permission denied (publickey).\n' };
    if (script.includes('os-release')) {
      if (!server.sudo) return { code: 10 };
      return { stdout: `os=${server.os}\n` };
    }
    if (script.includes('authorized_keys')) {
      const key = /KEY='([^']+)'/.exec(script)?.[1] ?? '';
      if (!server.keys.includes(key)) server.keys.push(key);
      return {};
    }
    return { code: 99 };
  };

  const run = (file = JSON.stringify(FILE), endsAs: 'ready' | 'failed' = 'ready') => rootHost(file, {
    orders,
    owner: 'op',
    processes: recordingProcesses(answer),
    ask: async (prompt) => { asked.push(prompt); return 'google-client-secret-0123'; },
    keypair: async () => ({ publicKey: `ssh-ed25519 AAAA${started.length} koala`, privateKey: 'PRIVATE' }),
    follow: async (id, heard) => {
      await orders.log(id, ['installing']);
      if (endsAs === 'ready') await orders.ready(id, '0123456789abcdef0123456789abcdef', 'v2026.11.25-2');
      else await orders.failed(id, 'the bootstrap stopped at DNS');
      const order = await orders.get('op', id);
      heard(order);
      return order;
    },
    log: (line) => said.push(line),
  });

  beforeEach(async () => {
    db = memoryDatabase();
    const cf = fakeCloudflare(['nowrinkles.dev']);
    const pb = fakePorkbun(['nowrinkles.app']);
    const stored: Record<string, Record<string, string>> = { cloudflare: cf.good, porkbun: pb.good };
    started = [];
    said = [];
    asked = [];
    server = { sudo: true, os: 'ubuntu 24.04', rootTakesKey: true, keys: [] };
    orders = new ServerOrderService({
      store: db.infrastructure,
      dataKey: 'root-host-test-key',
      credentials: { ovhAccountOf: async () => undefined, dnsCredentialsOf: async (_owner, provider) => stored[provider] },
      startFollowing: async (order) => { started.push(order.id); return `root-node-${order.id}`; },
      dns: new DnsProviders((input, init) => (input.startsWith('https://api.cloudflare.com') ? cf.fetch(input, init) : pb.fetch(input, init)), async (zone) => NAMESERVERS[zone] ?? []),
    });
  });

  it('puts Koala\'s key on the server, follows the install and prints the setup code once', async () => {
    expect(await run()).toBe(true);
    const [order] = await db.infrastructure.getServerOrders('op');
    expect(order).toMatchObject({ provider: 'own', ip: '40.160.60.57', state: 'ready', signIn: [{ id: 'google', label: 'Google' }] });
    expect(server.keys).toEqual(['ssh-ed25519 AAAA0 koala']);
    expect(started).toEqual([order!.id]);
    expect(asked).toEqual(['Google client secret: ']);
    expect(said).toEqual(expect.arrayContaining([matching(/ installing$/), 'Setup code (shown once): 0123456789abcdef0123456789abcdef']));
    expect(said.filter((line) => line.includes('0123456789abcdef0123456789abcdef'))).toHaveLength(1);
    expect(said.join('\n')).not.toContain('google-client-secret-0123');
  });

  it('refuses before changing anything when sudo asks for a password or the server is not Ubuntu 24.04', async () => {
    server.sudo = false;
    expect(await run()).toBe(false);
    expect(said.at(-1)).toMatch(/sudo asks ubuntu for a password/);
    server.sudo = true;
    server.os = 'debian 12';
    expect(await run()).toBe(false);
    expect(said.at(-1)).toMatch(/debian 12.*Ubuntu 24.04/);
    expect(await db.infrastructure.getServerOrders('op')).toEqual([]);
    expect(server.keys).toEqual([]);
  });

  it('does not begin when root will not take Koala\'s key, and says what the server answered', async () => {
    server.rootTakesKey = false;
    expect(await run()).toBe(false);
    expect(said.at(-1)).toMatch(/root on 40.160.60.57 does not take Koala's key.*Permission denied \(publickey\)/);
    expect(started).toEqual([]);
  });

  it('leaves a root that is already running alone when run again', async () => {
    expect(await run()).toBe(true);
    said = [];
    expect(await run()).toBe(true);
    expect(said).toEqual([matching(/Root already runs at https:\/\/app.nowrinkles.dev on 40.160.60.57/)]);
    expect(await db.infrastructure.getServerOrders('op')).toHaveLength(1);
    expect(started).toHaveLength(1);
  });

  it('carries on the same order when run again after it failed, asking for nothing again and adding no second key', async () => {
    expect(await run(JSON.stringify(FILE), 'failed')).toBe(false);
    expect(said.at(-1)).toMatch(/the bootstrap stopped at DNS/);
    asked = [];
    said = [];
    expect(await run()).toBe(true);
    expect(said.filter((line) => line.includes('the bootstrap stopped at DNS'))).toEqual([]);
    expect(await db.infrastructure.getServerOrders('op')).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(server.keys).toEqual(['ssh-ed25519 AAAA0 koala']);
    expect(started).toHaveLength(2);
  });
});
