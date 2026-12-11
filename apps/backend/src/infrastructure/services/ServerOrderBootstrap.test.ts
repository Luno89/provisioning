import { beforeEach, describe, expect, it } from 'vitest';
import { decryptValue, encryptValue } from '../../platform/index.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import type { ServerOrder } from '../lib/server-orders.js';
import { fakeCloudflare, fakePorkbun } from './dns/fake-dns.js';
import { ServerOrderProblem, ServerOrderService, type BootstrapSsh } from './ServerOrderService.js';

const KEY = 'server-order-bootstrap-key';
const CODE = '0123456789abcdef0123456789abcdef';
const GITHUB = { GITHUB_CLIENT_ID: 'github-fake-client', GITHUB_CLIENT_SECRET: 'github-client-secret-0123' };

describe('installing root over ssh', () => {
  let db: Database;
  let service: ServerOrderService;
  const cf = fakeCloudflare(['nowrinkles.dev']);
  const pb = fakePorkbun(['nowrinkles.app']);

  const order = (extra: Partial<ServerOrder> = {}): ServerOrder => ({
    id: 'order-1', ownerId: 'op', provider: 'ovh', purpose: 'root', subsidiary: 'AU', planCode: 'vps', planLabel: 'VPS', datacenter: 'SYD',
    domain: 'nowrinkles.dev', ingressDomain: 'nowrinkles.app', acmeEmail: 'me@example.com', dns: { domain: 'cloudflare', ingress: 'porkbun' },
    quote: { currency: 'AUD', withTax: 1, monthly: 1, setupFee: 0, contracts: [] } as unknown as ServerOrder['quote'], quotedAt: '2026-01-01T00:00:00.000Z',
    ip: '203.0.113.7', state: 'waiting-release', sshPrivateKey: encryptValue('k', KEY), createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });

  const ssh = (lines: string[], code: number, env: string): { ssh: BootstrapSsh; scripts: string[]; commands: string[] } => {
    const scripts: string[] = [];
    const commands: string[] = [];
    return {
      scripts,
      commands,
      ssh: {
        installer: 'echo installer',
        run: async (_target, script, onLine) => { scripts.push(script); lines.forEach(onLine); return code; },
        read: async (_target, command) => { commands.push(command); return env; },
      },
    };
  };

  const logOf = async (): Promise<string> => ((await db.infrastructure.getServerOrder('order-1'))?.log ?? []).join('\n');

  beforeEach(async () => {
    db = memoryDatabase();
    service = new ServerOrderService({
      store: db.infrastructure,
      dataKey: KEY,
      credentials: {
        ovhAccountOf: async () => undefined,
        dnsCredentialsOf: async (_owner, provider) => ({ cloudflare: cf.good, porkbun: pb.good })[provider as 'cloudflare' | 'porkbun'],
      },
    });
  });

  it('logs the install in batches without the DNS keys or the setup code, and opens the order with the code sealed', async () => {
    await db.infrastructure.saveServerOrder(order());
    const lines = Array.from({ length: 25 }, (_, n) => (n === 3 ? `token ${cf.good.token} code ${CODE}` : `step ${n}`));
    const run = ssh([...lines, 'KOALA-ROOT-READY'], 0, `ADMIN_SETUP_CODE=${CODE}\n`);
    await service.bootstrap('order-1', 'v2026.10.30', run.ssh);
    expect(run.scripts[0]).toContain('echo installer');
    const logged = await logOf();
    expect(logged).toContain('step 24');
    expect(logged).toContain('step 0');
    expect(logged).not.toContain('KOALA-ROOT-READY');
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain(cf.good.token);
    const stored = await db.infrastructure.getServerOrder('order-1');
    expect(stored).toMatchObject({ state: 'ready', release: 'v2026.10.30' });
    expect(stored?.setupCode).not.toContain(CODE);
    expect(decryptValue(stored?.setupCode ?? '', KEY)).toBe(CODE);
    expect(run.commands).toHaveLength(1);
  });

  it('refuses an install that ended badly or never said it was ready, keeping the log', async () => {
    await db.infrastructure.saveServerOrder(order());
    await expect(service.bootstrap('order-1', 'v2026.10.30', ssh(['step 1', 'KOALA-ROOT-READY'], 3, '').ssh)).rejects.toThrow(ServerOrderProblem);
    await expect(service.bootstrap('order-1', 'v2026.10.30', ssh(['step 1'], 0, '').ssh)).rejects.toThrow(/ended with 0/);
    expect(await logOf()).toContain('step 1');
    expect((await db.infrastructure.getServerOrder('order-1'))?.state).toBe('bootstrapping');
  });

  it('refuses an order whose server has no address yet', async () => {
    await db.infrastructure.saveServerOrder(order({ ip: undefined }));
    await expect(service.bootstrap('order-1', 'v2026.10.30', ssh([], 0, '').ssh)).rejects.toThrow(/no address yet/);
  });

  it('says whether root took the sign-in providers the order was given', async () => {
    await db.infrastructure.saveServerOrder(order({ signInEnv: encryptValue(JSON.stringify(GITHUB), KEY), signIn: [{ id: 'github', label: 'GitHub', values: {} }] as unknown as ServerOrder['signIn'] }));
    const took = ssh(['KOALA-ROOT-READY'], 0, 'GITHUB_CLIENT_ID=\nGITHUB_CLIENT_SECRET=\n');
    await service.bootstrap('order-1', 'v2026.10.30', took.ssh);
    expect(took.commands).toHaveLength(2);
    expect(await logOf()).toContain('root offers sign-in with GitHub beside passwords');
    const lost = ssh(['KOALA-ROOT-READY'], 0, 'GITHUB_CLIENT_ID=\n');
    await service.bootstrap('order-1', 'v2026.10.30', lost.ssh);
    expect(await logOf()).toContain('did not write GITHUB_CLIENT_SECRET');
  });
});
