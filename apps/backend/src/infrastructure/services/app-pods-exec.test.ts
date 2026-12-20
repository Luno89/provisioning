import { describe, expect, it } from 'vitest';
import { appServiceHttp, execInAppPods } from './app-pods-exec.js';

const pod = (name: string, phase: string, containers: string[]) => ({ metadata: { name }, status: { phase }, spec: { containers: containers.map((entry) => ({ name: entry })) } });

const cluster = (pods: unknown[], failing?: string) => {
  const asked: string[][] = [];
  return {
    asked,
    access: {
      kubectl: async (target: string, args: readonly string[]): Promise<string> => {
        asked.push([target, ...args]);
        if (args[0] === 'get') return JSON.stringify({ items: pods });
        if (failing && args.includes(failing)) throw new Error(`${failing} refused the command`);
        return '';
      },
    },
  };
};

const app = { id: 'dep-1', name: 'shop', clusterId: 'c1', namespace: 'shop-ab12' } as never;

describe('running an app\'s own command for a person in each of its pods', () => {
  it('runs it in every running pod of the app that has the container, so each slot of a release hears it', async () => {
    const { access, asked } = cluster([pod('shop-odoo-a-1', 'Running', ['odoo']), pod('shop-odoo-b-1', 'Running', ['odoo']), pod('shop-postgres-0', 'Running', ['postgres']), pod('shop-odoo-a-0', 'Succeeded', ['odoo'])]);
    await execInAppPods(access)(app, 'odoo', ['koala-account', 'disable', 'cy']);
    expect(asked).toEqual([
      ['c1', 'get', 'pods', '-n', 'shop-ab12', '-o', 'json'],
      ['c1', 'exec', '-n', 'shop-ab12', 'shop-odoo-a-1', '-c', 'odoo', '--', 'koala-account', 'disable', 'cy'],
      ['c1', 'exec', '-n', 'shop-ab12', 'shop-odoo-b-1', '-c', 'odoo', '--', 'koala-account', 'disable', 'cy'],
    ]);
  });

  it('fails naming the app and container when no pod of it runs, so the person\'s account is never said reached', async () => {
    const { access } = cluster([pod('shop-postgres-0', 'Running', ['postgres'])]);
    await expect(execInAppPods(access)(app, 'odoo', ['koala-account', 'disable', 'cy'])).rejects.toThrow('no pod of shop runs its odoo container in namespace shop-ab12, so the command could not run there');
  });

  it('runs it in every pod even when one refuses, then fails naming that pod', async () => {
    const { access, asked } = cluster([pod('shop-odoo-a-1', 'Running', ['odoo']), pod('shop-odoo-b-1', 'Running', ['odoo'])], 'shop-odoo-a-1');
    await expect(execInAppPods(access)(app, 'odoo', ['koala-account', 'end-sessions', 'cy'])).rejects.toThrow('shop-odoo-a-1: shop-odoo-a-1 refused the command');
    expect(asked.filter((args) => args[1] === 'exec').map((args) => args[4])).toEqual(['shop-odoo-a-1', 'shop-odoo-b-1']);
  });
});

describe('reaching an app\'s own API on its cluster', () => {
  it('asks the cluster proxy for the app\'s Service in its namespace and sends each call there', async () => {
    const asked: unknown[][] = [];
    const sent: string[] = [];
    const proxy = { serviceUrl: async (...args: unknown[]) => { asked.push(args); return 'http://10.43.0.7:80/'; } };
    const send = (async (url: string | URL | Request) => { sent.push(String(url)); return new Response('{}'); }) as typeof fetch;
    const http = await appServiceHttp(proxy, send)('c1', 'books-ab12', { adapter: 'audiobookshelf', service: 'audiobookshelf', port: 80 });
    expect((await http('/api/users')).ok).toBe(true);
    expect(asked).toEqual([['c1', 'app-api:books-ab12/audiobookshelf', { service: 'audiobookshelf', namespace: 'books-ab12', remotePort: 80 }]]);
    expect(sent).toEqual(['http://10.43.0.7:80/api/users']);
  });
});
