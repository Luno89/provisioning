import { basename } from 'node:path';
import { describe, expect, it } from 'vitest';
import { fakeCommands } from '@koala/provision/testing';
import { rootServicesIn } from '../platform/index.js';
import { rootServicesEndedSaid } from './root-services-ended.js';

interface Running { state: string; exitCode?: number; id: string; restarts: number }

type Root = Record<string, { services: Record<string, Running>; logs?: string }>;

const healthy = (): Root => ({
  'docker-compose.temporal.yml': { services: { postgresql: { state: 'running', id: 'p1', restarts: 0 }, temporal: { state: 'running', id: 't1', restarts: 1 } } },
  'docker-compose.mongo.yml': { services: { mongodb: { state: 'running', id: 'm1', restarts: 0 } }, logs: 'nowrinkles-mongo  | /usr/local/bin/docker-entrypoint.sh: cannot create /tmp/mongo-keyfile: Permission denied\n' },
  'docker-compose.headscale.yml': { services: { headscale: { state: 'running', id: 'h1', restarts: 0 } } },
  'docker-compose.registry.yml': { services: { 'registry-writer': { state: 'running', id: 'w1', restarts: 0 }, 'registry-reader': { state: 'running', id: 'r1', restarts: 0 } } },
  'docker-compose.caddy.yml': { services: { caddy: { state: 'running', id: 'c1', restarts: 0 } } },
});

const dockerOn = (root: Root) => fakeCommands((command) => {
  const args = command.args ?? [];
  if (command.command !== 'docker') return undefined;
  if (args[0] === 'inspect') {
    const asked = args.slice(3);
    return { stdout: Object.values(root).flatMap(({ services }) => Object.values(services)).filter((one) => asked.includes(one.id)).map((one) => `${one.id}full ${one.restarts}\n`).join('') };
  }
  const at = args.indexOf('-f');
  const file = root[basename(args[at + 1] ?? '')];
  if (args[0] !== 'compose' || at !== 1 || !file || !(args[at + 1] ?? '').startsWith('/opt/nowrinkles/')) return undefined;
  const [verb] = args.slice(at + 2);
  const services = Object.entries(file.services);
  if (verb === 'config') return { stdout: services.map(([service]) => `${service} h\n`).join('') };
  if (verb === 'ps') return { stdout: services.map(([service, one]) => `${service}\t${one.state}\t${one.exitCode ?? 0}\th\t\t${one.id}\n`).join('') };
  if (verb === 'logs') return { stdout: file.logs ?? '' };
  return undefined;
});

const said = (argv: string[], root: Root) => rootServicesEndedSaid(argv, { places: rootServicesIn('/opt/nowrinkles'), commands: dockerOn(root) });

describe('reading whether root\'s services ended for good, for the wait on root', () => {
  it('reads how often every container of root\'s services restarted, from each of their compose files in the checkout', async () => {
    expect(JSON.parse(await said(['restarts'], healthy()))).toEqual({ p1: 0, t1: 1, m1: 0, h1: 0, w1: 0, r1: 0, c1: 0 });
  });

  it('says nothing while every service runs, restarted no more often than when read', async () => {
    const root = healthy();
    expect(await said(['since', await said(['restarts'], root)], root)).toBe('');
  });

  it('names the service that restarted since, with the last lines it said', async () => {
    const root = healthy();
    const before = await said(['restarts'], root);
    root['docker-compose.mongo.yml']!.services['mongodb'] = { state: 'restarting', id: 'm1', restarts: 1 };
    expect(await said(['since', before], root)).toBe('mongodb keeps exiting as it starts (last said: nowrinkles-mongo  | /usr/local/bin/docker-entrypoint.sh: cannot create /tmp/mongo-keyfile: Permission denied)');
  });

  it('names a service that exited and is not started again, with its exit', async () => {
    const root = healthy();
    const before = await said(['restarts'], root);
    root['docker-compose.mongo.yml']!.services['mongodb'] = { state: 'exited', exitCode: 2, id: 'm1', restarts: 0 };
    expect(await said(['since', before], root)).toBe('mongodb exited with 2 (last said: nowrinkles-mongo  | /usr/local/bin/docker-entrypoint.sh: cannot create /tmp/mongo-keyfile: Permission denied)');
  });

  it('refuses what it is not asked as it reads, naming how it is asked', async () => {
    await expect(said([], healthy())).rejects.toThrow('usage: root-services-ended.ts restarts | since <restarts it printed>');
    await expect(said(['since'], healthy())).rejects.toThrow('usage: root-services-ended.ts restarts | since <restarts it printed>');
    await expect(said(['since', '{"m1":"zero"}'], healthy())).rejects.toThrow('{"m1":"zero"} is not the restarts root-services-ended.ts printed; usage: root-services-ended.ts restarts | since <restarts it printed>');
    await expect(said(['since', '{'], healthy())).rejects.toThrow('{ is not the restarts root-services-ended.ts printed');
  });
});
