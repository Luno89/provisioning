import { describe, expect, it, vi } from 'vitest';
import fs from 'fs/promises';
import path from 'path';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { InstanceRoutes } from './InstanceRoutes.js';
import { InstanceReach } from './InstanceReach.js';
import { reachSettingsFrom } from '../lib/instance-reach.js';
import { instanceRoutesBehaviour, matching, record, unasked } from '../testing/instance-routes-behaviour.js';

const world = instanceRoutesBehaviour(async () => memoryDatabase());

describe('root\'s routes running on their own', () => {
  it('syncs when changed, once at a time, and again if asked meanwhile', async () => {
    await world.db.instances.saveInstance(record({}));
    world.routes.changed();
    world.routes.changed();
    await world.routes.settled();
    expect(world.reloads).toBeGreaterThanOrEqual(1);
    expect(await fs.readFile(path.join(world.dir, 'instances', 'luno.caddy'), 'utf8')).toContain('host luno.koala.dev');
  });

  it('logs a failed pass rather than throwing it', async () => {
    const messages: string[] = [];
    const failing = new InstanceRoutes(world.db.instances, 'koala.dev', world.dir, { reload: async () => { throw new Error('Caddy is restarting'); }, certificateFor: async () => undefined, recentLog: async () => '' }, unasked, (message) => messages.push(message));
    await world.db.instances.saveInstance(record({}));
    failing.changed();
    await failing.settled();
    expect(messages).toEqual(['instance routes: Caddy is restarting']);
  });

  it('reaches a Koala once at a time, and says when whether it answers could not be found out, leaving it held back', async () => {
    const messages: string[] = [];
    let answered: () => void = () => undefined;
    const tries: string[] = [];
    const reaching = new InstanceRoutes(world.db.instances, 'koala.dev', world.dir, { reload: async () => undefined, certificateFor: async () => undefined, recentLog: async () => '' }, {
      answersAt: async (instance) => {
        tries.push(instance.url);
        await new Promise<void>((resolve) => { answered = resolve; });
        throw new Error('root\'s Caddy refused the connection');
      },
    }, (message) => messages.push(message));
    await world.db.instances.saveInstance(record({ url: 'https://luno.koala.dev', install: { id: 'install-1', machineId: 'desk', state: 'ready', at: 'x' }, route: {} }));
    await reaching.sync();
    await reaching.sync();
    expect(tries).toEqual(['https://luno.koala.dev']);
    answered();
    await reaching.settled();
    expect(messages).toEqual(['instance routes: whether https://luno.koala.dev answers could not be recorded: root\'s Caddy refused the connection']);
    expect((await world.db.instances.getInstances())[0]!.route).toEqual({});
  });

  it('holds a Koala back while its own sign-in answers 404 through root\'s Caddy, and lets it through once its sign-in answers', async () => {
    const answers: Response[] = [new Response('', { status: 404 }), Response.json({ url: '/api/auth/oidc/start' })];
    const asked: string[] = [];
    const reach = new InstanceReach(reachSettingsFrom({ NODE_ENV: 'production', INGRESS_DOMAIN: 'koala.dev', CADDY_TLS_ADDRESS: '127.0.0.1:8443' }, false), {
      open: async () => { throw new Error('a Koala under root\'s domain is reached only through root\'s Caddy'); },
      public: async () => { throw new Error('a Koala under root\'s domain is reached only through root\'s Caddy'); },
      publicProblem: async () => undefined,
      viaCaddy: async (url, _init, to) => { asked.push(`${url.href} via ${to.host}:${to.port} as ${to.servername}`); return answers.shift()!; },
    });
    const proving = new InstanceRoutes(world.db.instances, 'koala.dev', world.dir, { reload: async () => undefined, certificateFor: async () => undefined, recentLog: async () => '' }, reach);
    await world.db.instances.saveInstance(record({ url: 'https://luno.koala.dev', install: { id: 'install-1', machineId: 'desk', state: 'ready', at: 'x' }, route: {} }));
    await proving.sync();
    await proving.settled();
    expect((await world.db.instances.getInstances())[0]!.route).toEqual({ meshIp: '100.64.0.7', why: 'https://luno.koala.dev/api/auth/sign-in answered 404' });
    await proving.sync();
    await proving.settled();
    expect((await world.db.instances.getInstances())[0]!.route).toEqual({ meshIp: '100.64.0.7', answeredAt: matching(/^\d{4}-/) });
    expect(asked).toEqual(Array(2).fill('https://luno.koala.dev/api/auth/sign-in via 127.0.0.1:8443 as luno.koala.dev'));
  });

  it('syncs on a timer once started, until stopped', async () => {
    vi.useFakeTimers();
    try {
      await world.db.instances.saveInstance(record({}));
      world.routes.start(1000);
      await vi.advanceTimersByTimeAsync(2500);
      await world.routes.settled();
      world.routes.stop();
      const before = world.reloads;
      await world.db.instances.saveInstance(record({ name: 'two', id: 'inst-2', ownerId: 'u2' }));
      await vi.advanceTimersByTimeAsync(5000);
      expect(world.reloads).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves nested addresses alone that another pass already settled', async () => {
    await world.db.instances.saveInstance(record({ addresses: { nested: true, state: 'issuing' } }));
    world.served = 'DNS:*.luno.koala.dev';
    await world.routes.sync();
    const first = (await world.db.instances.getInstances())[0]!;
    expect(first.addresses).toEqual({ nested: true, state: 'ready' });
    await world.routes.sync();
    expect((await world.db.instances.getInstances())[0]!.updatedAt).toBe(first.updatedAt);
  });

  it('says it could not read Caddy\'s log and carries on', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      await world.db.instances.saveInstance(record({ addresses: { nested: true, state: 'issuing' } }));
      const unreadable = new InstanceRoutes(world.db.instances, 'koala.dev', world.dir, { reload: async () => undefined, certificateFor: async () => undefined, recentLog: async () => { throw new Error('no such container'); } }, unasked);
      await unreadable.sync();
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('no such container'));
    } finally {
      warned.mockRestore();
    }
  });
});
