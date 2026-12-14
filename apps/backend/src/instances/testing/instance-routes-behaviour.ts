import { describe, expect, it, beforeEach } from 'vitest';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { Database } from '../../platform/index.js';
import { InstanceRoutes, type AnswersAt, type CaddyControl } from '../services/InstanceRoutes.js';
import type { InstanceRecord } from '../lib/instances.js';

export const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);

export const record = (patch: Partial<InstanceRecord>): InstanceRecord => ({ id: 'inst-1', ownerId: 'u1', url: '', createdAt: 'x', updatedAt: 'x', name: 'luno', meshIp: '100.64.0.7', status: 'ready', ...patch });

export const unasked: AnswersAt = { answersAt: async () => { throw new Error('no Koala here waits to be reached'); } };

export interface InstanceRoutesWorld {
  readonly db: Pick<Database, 'instances'>;
  readonly dir: string;
  readonly reloads: number;
  readonly routes: InstanceRoutes;
  served: string | undefined;
  log: string;
}

export function instanceRoutesBehaviour(database: () => Promise<Pick<Database, 'instances'>>): InstanceRoutesWorld {
  let db: Pick<Database, 'instances'>;
  let dir: string;
  let reloads: number;
  let served: string | undefined;
  let log: string;
  let routes: InstanceRoutes;

  beforeEach(async () => {
    db = await database();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'routes-'));
    reloads = 0;
    served = undefined;
    log = '';
    const caddy: CaddyControl = {
      reload: async () => { reloads += 1; },
      certificateFor: async (serverName) => (serverName === 'koala-probe.luno.koala.dev' ? served : undefined),
      recentLog: async () => log,
    };
    routes = new InstanceRoutes(db.instances, 'koala.dev', dir, caddy, unasked);
  });

  describe('root\'s routes to instances', () => {
    it('writes a ready instance\'s routes once, reloading only when they change, and removes them when it goes', async () => {
      await db.instances.saveInstance(record({}));
      await routes.sync();
      expect(await fs.readFile(path.join(dir, 'instances', 'luno.caddy'), 'utf8')).toContain('host luno.koala.dev');
      expect(reloads).toBe(1);
      await routes.sync();
      expect(reloads).toBe(1);
      await db.instances.deleteInstance('inst-1');
      await routes.sync();
      expect(await fs.readdir(path.join(dir, 'instances'))).toEqual([]);
      expect(reloads).toBe(2);
    });

    it('reloads again on every pass after a reload fails, though the files no longer change, and once on starting', async () => {
      await db.instances.saveInstance(record({}));
      let refusing = true;
      const attempts: boolean[] = [];
      const flaky = new InstanceRoutes(db.instances, 'koala.dev', dir, {
        reload: async () => { attempts.push(refusing); if (refusing) throw new Error('Caddy is restarting'); },
        certificateFor: async () => undefined,
        recentLog: async () => '',
      }, unasked);
      await expect(flaky.sync()).rejects.toThrow('Caddy is restarting');
      await expect(flaky.sync()).rejects.toThrow('Caddy is restarting');
      refusing = false;
      await flaky.sync();
      await flaky.sync();
      expect(attempts).toEqual([true, true, false]);
      await routes.sync();
      expect(reloads).toBe(1);
    });

    it('reaches a newly placed Koala at its address only once Caddy holds its route, keeps why while it does not answer, and reaches it again from a new machine', async () => {
      const install = { id: 'install-1', machineId: 'desk', state: 'ready' as const, at: 'x' };
      await db.instances.saveInstance(record({ url: 'https://luno.koala.dev', install, route: {} }));
      const tries: { url: string; meshIp: string | undefined; reloadsBefore: number }[] = [];
      let answer: string | undefined = 'it answered 404';
      const proving = new InstanceRoutes(db.instances, 'koala.dev', dir, { reload: async () => { reloads += 1; }, certificateFor: async () => undefined, recentLog: async () => '' }, {
        answersAt: async (instance) => {
          tries.push({ url: instance.url, meshIp: instance.meshIp, reloadsBefore: reloads });
          return answer;
        },
      });
      const pass = async () => {
        await proving.sync();
        await proving.settled();
      };
      await pass();
      expect(tries).toEqual([{ url: 'https://luno.koala.dev', meshIp: '100.64.0.7', reloadsBefore: 1 }]);
      expect((await db.instances.getInstances())[0]!.route).toEqual({ meshIp: '100.64.0.7', why: 'it answered 404' });
      answer = undefined;
      await pass();
      expect((await db.instances.getInstances())[0]!.route).toEqual({ meshIp: '100.64.0.7', answeredAt: matching(/^\d{4}-/) });
      await pass();
      expect(tries).toHaveLength(2);

      const moved = (await db.instances.getInstances())[0]!;
      await db.instances.saveInstance({ ...moved, meshIp: '100.64.0.9' });
      await pass();
      expect(tries.at(-1)).toEqual({ url: 'https://luno.koala.dev', meshIp: '100.64.0.9', reloadsBefore: 2 });
      expect((await db.instances.getInstances())[0]!.route).toEqual({ meshIp: '100.64.0.9', answeredAt: matching(/^\d{4}-/) });
    });

    it('marks nested addresses ready once Caddy serves their certificate, and says why while it does not', async () => {
      await db.instances.saveInstance(record({ addresses: { nested: true, state: 'issuing' } }));
      log = JSON.stringify({ level: 'error', identifier: '*.luno.koala.dev', error: 'rateLimited: too many certificates' });
      await routes.sync();
      expect(await fs.readFile(path.join(dir, 'instance-sites', 'luno.caddy'), 'utf8')).toMatch(/^\*\.luno\.koala\.dev/);
      expect((await db.instances.getInstances())[0]!.addresses).toMatchObject({ state: 'issuing', detail: matching(/weekly limit/) });
      served = 'DNS:*.luno.koala.dev';
      await routes.sync();
      expect((await db.instances.getInstances())[0]!.addresses).toEqual({ nested: true, state: 'ready' });
    });
  });

  return {
    get db() { return db; },
    get dir() { return dir; },
    get reloads() { return reloads; },
    get routes() { return routes; },
    get served() { return served; },
    set served(value) { served = value; },
    get log() { return log; },
    set log(value) { log = value; },
  };
}
