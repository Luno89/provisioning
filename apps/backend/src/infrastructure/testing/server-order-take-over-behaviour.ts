import { arrayWith, matching } from '../../platform/lib/test-matchers.js';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../../platform/lib/db-interface.js';
import { FAKE_OVH_KEYS, fakeOvh, type FakeOvhState } from '../services/fake-ovh.js';
import type { FetchLike } from '../services/OvhClient.js';
import { DnsProviders } from '../services/dns/DnsProviders.js';
import { fakeCloudflare, fakePorkbun, type FakeDns } from '../services/dns/fake-dns.js';
import { ServerOrderService, type BootstrapSsh, type OrderSignal } from '../services/ServerOrderService.js';
import type { ServerOrder } from '../lib/server-orders.js';

const KEY = 'server-order-take-over-key';
const ADDRESS = '51.68.10.20';
const PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKoalaTakeOver koala-root-test';
const HOST_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyOfTheServer';
const ASK = { address: ADDRESS, domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com' };
const NAMESERVERS: Record<string, string[]> = {
  'nowrinkles.dev': ['journey.ns.cloudflare.com', 'quinton.ns.cloudflare.com'],
  'nowrinkles.app': ['fortaleza.ns.porkbun.com', 'maceio.ns.porkbun.com'],
};

const answering = (os = 'almalinux 10.0 AlmaLinux 10.0 (Purple Lion)', uid = '0', addresses = [`${ADDRESS}/24`, '127.0.0.1/8']): string[] => [
  `KOALA-TAKE-OVER uid ${uid}`,
  `KOALA-TAKE-OVER os ${os}`,
  ...addresses.map((address) => `KOALA-TAKE-OVER address ${address}`),
  `KOALA-TAKE-OVER hostkey ${HOST_KEY}`,
];

export function serverOrderTakeOverBehaviour(database: () => Promise<Database>): void {
  describe('taking over a server the person already has', () => {
    let db: Database;
    let ovh: { fetch: FetchLike; state: FakeOvhState };
    let cf: FakeDns;
    let pb: FakeDns;
    let started: ServerOrder[];
    let signalled: string[];
    let ovhKeys: boolean;
    let server: { lines: string[]; code: number; targets: unknown[] };
    let service: ServerOrderService;

    const ssh: BootstrapSsh = {
      installer: 'echo installer',
      run: async (target, _script, onLine) => { server.targets.push(target); server.lines.forEach(onLine); return server.code; },
      read: async () => '',
    };

    beforeEach(async () => {
      db = await database();
      ovh = fakeOvh();
      cf = fakeCloudflare(['nowrinkles.dev']);
      pb = fakePorkbun(['nowrinkles.app']);
      started = [];
      signalled = [];
      ovhKeys = true;
      server = { lines: answering(), code: 0, targets: [] };
      const stored: Record<string, Record<string, string>> = { cloudflare: cf.good, porkbun: pb.good };
      service = new ServerOrderService({
        store: db.infrastructure,
        dataKey: KEY,
        credentials: {
          ovhAccountOf: async () => (ovhKeys ? { ...FAKE_OVH_KEYS, subsidiary: 'AU' } : undefined),
          dnsCredentialsOf: async (_owner, provider) => stored[provider],
        },
        startFollowing: async (order) => { started.push(order); return `root-node-${order.id}`; },
        signalOrder: async (workflowId, signal: OrderSignal) => { signalled.push(`${signal} ${workflowId}`); },
        makeKeypair: async (comment) => ({ publicKey: `${PUBLIC_KEY.replace('koala-root-test', comment)}\n`, privateKey: 'PRIVATE-KEY-OF-THE-ORDER' }),
        fetchImpl: ovh.fetch,
        dns: new DnsProviders((input, init) => (input.startsWith('https://api.cloudflare.com') ? cf.fetch(input, init) : pb.fetch(input, init)), async (zone) => NAMESERVERS[zone] ?? []),
      });
    });

    it('makes the order with its own key, waits for the person to run one command that installs it, and follows it as a take-over without buying anything', async () => {
      const order = await service.takeOver('op', ASK);
      expect(order).toMatchObject({ state: 'waiting-key', ip: ADDRESS, takeOver: { address: ADDRESS }, hasSshKey: true, workflowId: `root-node-${order.id}` });
      expect(order.said).toBe('Waiting for you to run the command below on the server as root, then press "I ran it"');
      const command = order.takeOver?.command ?? '';
      expect(command).toContain(`'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKoalaTakeOver koala-root-${order.id.slice(0, 8)}'`);
      expect(command).toContain('/root/.ssh/authorized_keys');
      expect(JSON.stringify(order)).not.toContain('PRIVATE-KEY-OF-THE-ORDER');
      expect(started.map((made) => [made.id, made.takeOver?.address])).toEqual([[order.id, ADDRESS]]);
      expect(ovh.state.calls).toEqual([]);
      expect(ovh.state.checkedOut).toBe(0);
    });

    it('refuses an address that is not a public IPv4, and domains, email or sign-in it would refuse for a bought server, starting nothing', async () => {
      await expect(service.takeOver('op', { ...ASK, address: '' })).rejects.toMatchObject({ status: 400, message: 'Name the server\'s public IPv4 address.' });
      await expect(service.takeOver('op', { ...ASK, address: 'root.example.com' })).rejects.toMatchObject({ status: 400, message: matching(/not an IPv4 address/) });
      await expect(service.takeOver('op', { ...ASK, address: '192.168.1.20' })).rejects.toMatchObject({ status: 400, message: '192.168.1.20 is a private, loopback, mesh or reserved address' });
      await expect(service.takeOver('op', { ...ASK, ingressDomain: 'app.nowrinkles.dev' })).rejects.toMatchObject({ status: 400 });
      await expect(service.takeOver('op', { ...ASK, acmeEmail: 'nobody' })).rejects.toMatchObject({ status: 400, message: 'Give an email address for the certificate authority.' });
      expect(started).toEqual([]);
      expect(await service.list('op')).toEqual([]);
    });

    it('checks the server only when the person says they ran the command, and only while it waits for that', async () => {
      const { id } = await service.takeOver('op', ASK);
      await expect(service.keyInstalled('someone-else', id)).rejects.toMatchObject({ status: 404 });
      expect((await service.keyInstalled('op', id)).state).toBe('checking-server');
      expect(signalled).toEqual([`keyInstalled root-node-${id}`]);
      await expect(service.keyInstalled('op', id)).rejects.toMatchObject({ status: 409 });
      expect(signalled).toHaveLength(1);
    });

    it('goes on to the domains once Koala signs in as root to the named AlmaLinux 10 server, and trusts only its host key from then on', async () => {
      const { id } = await service.takeOver('op', ASK);
      await service.keyInstalled('op', id);
      expect(await service.checkTakeOver(id, ssh)).toEqual({ done: true });
      const order = await service.get('op', id);
      expect(order).toMatchObject({ state: 'dns', takeOver: { address: ADDRESS, hostKey: HOST_KEY } });
      expect(order.log).toEqual(arrayWith([matching(/Koala signs in to 51\.68\.10\.20 as root; it runs AlmaLinux 10/)]));
      expect(server.targets).toEqual([{ host: ADDRESS, privateKey: 'PRIVATE-KEY-OF-THE-ORDER' }]);
      expect(service.targetOf(await service.order(id))).toEqual({ host: ADDRESS, privateKey: 'PRIVATE-KEY-OF-THE-ORDER', hostKey: HOST_KEY });
      expect((await service.pointDomains(id)).done).toBe(true);
    });

    it('says what to do when Koala cannot sign in, is not root, finds another system or reaches a server that does not hold the address, and can be told again', async () => {
      const { id } = await service.takeOver('op', ASK);
      const refusedWith = async (lines: string[], code: number): Promise<string> => {
        await service.keyInstalled('op', id);
        server.lines = lines;
        server.code = code;
        expect(await service.checkTakeOver(id, ssh)).toEqual({ done: false });
        const order = await service.get('op', id);
        expect(order.state).toBe('waiting-key');
        return order.said;
      };
      expect(await refusedWith([`root@${ADDRESS}: Permission denied (publickey,gssapi-keyex,gssapi-with-mic).`], 255))
        .toMatch(/could not sign in to 51\.68\.10\.20 as root with its key \(ssh said: root@51\.68\.10\.20: Permission denied.*Run the command below on the server as root.*press "I ran it" again/);
      expect(await refusedWith(answering(undefined, '1000'), 0)).toMatch(/not as root \(user id 1000\)\. Run the command as root/);
      expect(await refusedWith(answering('ubuntu 24.04 Ubuntu 24.04.1 LTS'), 0)).toMatch(/51\.68\.10\.20 runs Ubuntu 24\.04\.1 LTS, and root runs on AlmaLinux 10\. Koala wipes nothing: reinstall the server with AlmaLinux 10 yourself/);
      expect(await refusedWith(answering(undefined, '0', ['10.0.0.5/24']), 0)).toMatch(/does not hold 51\.68\.10\.20 itself \(its addresses: 10\.0\.0\.5\)/);
      expect((await service.order(id)).takeOver?.hostKey).toBeUndefined();
      await service.keyInstalled('op', id);
      server.lines = answering();
      server.code = 0;
      expect(await service.checkTakeOver(id, ssh)).toEqual({ done: true });
    });

    it('sets the reverse DNS through OVHcloud when the person\'s OVHcloud keys hold the address, and otherwise says the record is theirs to ask for', async () => {
      const readyAt = async (): Promise<string> => {
        const { id } = await service.takeOver('op', ASK);
        await service.checkTakeOver(id, ssh);
        await service.pointDomains(id);
        await service.ready(id, undefined, 'v2026.12.10');
        cf.zones.get('nowrinkles.dev')!.records.push({ id: `r-mail-${id}`, type: 'A', name: 'mail.nowrinkles.dev', content: ADDRESS });
        return id;
      };
      const elsewhere = await readyAt();
      expect(await service.setReverseDns(elsewhere)).toEqual({ done: true });
      expect((await service.get('op', elsewhere)).reverseDns).toMatchObject({
        state: 'yours',
        said: 'the reverse DNS of 51.68.10.20 is yours to set (your OVHcloud account holds no IP block with 51.68.10.20): ask whoever provides 51.68.10.20 (its control panel or support) for the record 20.10.68.51.in-addr.arpa. PTR mail.nowrinkles.dev.; many mailbox providers refuse mail from an address without it',
      });
      ovhKeys = false;
      expect(await service.setReverseDns(elsewhere)).toEqual({ done: true });
      expect((await service.get('op', elsewhere)).reverseDns?.said).toMatch(/yours to set \(no OVHcloud keys are saved under Settings › Connections to set it with\)/);
      ovhKeys = true;
      ovh.state.addresses.push(ADDRESS);
      const atOvh = await readyAt();
      expect(await service.setReverseDns(atOvh)).toEqual({ done: true });
      expect(ovh.state.reverses).toEqual({ [ADDRESS]: 'mail.nowrinkles.dev.' });
      expect((await service.get('op', atOvh)).reverseDns?.state).toBe('set');
    });

    it('says where Koala\'s key stays when the person stops following the order', async () => {
      const { id } = await service.takeOver('op', ASK);
      await service.stopped(id);
      expect((await service.get('op', id)).said).toBe(`Koala stopped following this order. Koala's key stays in /root/.ssh/authorized_keys on ${ADDRESS} (the line ending koala-root-${id.slice(0, 8)}); delete that line to take it out.`);
    });
  });
}
