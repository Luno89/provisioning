import { describe, expect, it, vi } from 'vitest';
import { generateKey, reopening, type AccessRevoked, type DeploymentMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { AppAccountKeeper } from './AppAccountKeeper.js';
import { AppSignIn } from './AppSignIn.js';

const app = (id: string, over: Partial<DeploymentMetadata> = {}): DeploymentMetadata =>
  ({ id, name: id, clusterId: 'c1', ownerId: 'u1', strategy: 'native', appType: 'audiobookshelf', status: 'running', appApiKey: 'held-key', ...over }) as DeploymentMetadata;

const signedOut: AccessRevoked = { personId: 'cy', because: 'signed-out-everywhere', at: '2026-12-20T09:00:00.000Z' };

async function koala(deployments: DeploymentMetadata[], db = memoryDatabase()) {
  await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
  for (const deployment of deployments) await db.infrastructure.saveDeployment(deployment);
  const down = new Set<string>();
  const tried: string[] = [];
  const done: string[] = [];
  const problems: string[] = [];
  const process = () => {
    const signIn = new AppSignIn({
      db, rootUrl: 'https://root.example', dataKey: generateKey(), clients: {} as never,
      apis: { audiobookshelf: {
        setUp: async () => undefined,
        endSessions: async (http) => { done.push(`ended in ${await (await http('/')).text()}`); return 'a1'; },
        admit: async (http) => { done.push(`let into ${await (await http('/')).text()}`); return 'a1'; },
      } },
    });
    const keeper = new AppAccountKeeper({
      signIn,
      reach: {
        exec: async () => undefined,
        at: async (dep) => {
          tried.push(dep.id);
          if (down.has(dep.id)) throw new Error('its machine is off');
          return async () => new Response(dep.id);
        },
      },
      watch: (on) => db.instances.watchAppAccounts(on),
      wait: () => reopening(1, 1),
      problem: (what) => { problems.push(what); },
    });
    return { signIn, keeper };
  };
  return { db, down, tried, done, problems, process };
}

describe('keeping people\'s accounts in the apps as their access says', () => {
  it('takes a revocation as soon as it is kept, and carries it out in an app that is off once it answers, holding up no other', async () => {
    const world = await koala([app('books'), app('films')]);
    world.down.add('books');
    const { keeper } = world.process();
    await keeper.start();
    await keeper.revoked(signedOut);
    await vi.waitFor(() => { expect(world.done).toEqual(['ended in films']); });
    await vi.waitFor(() => { expect(world.tried.filter((id) => id === 'books').length).toBeGreaterThan(2); });
    world.down.clear();
    await vi.waitFor(() => { expect(world.done).toEqual(['ended in films', 'ended in books']); });
    await vi.waitFor(async () => { expect((await world.db.infrastructure.getDeployments()).map((one) => one.accountsUndone ?? '')).toEqual(['', '']); });
    await keeper.stop();
  });

  it('refuses a revocation it could not keep, so root sends it again', async () => {
    const world = await koala([app('books')]);
    const { keeper } = world.process();
    world.db.instances.saveAppAccount = async () => { throw new Error('the database is gone'); };
    await expect(keeper.revoked(signedOut)).rejects.toThrow('the database is gone');
    expect(world.tried).toEqual([]);
  });

  it('carries out what was left when Koala stopped, once it starts again', async () => {
    const world = await koala([app('books')]);
    world.down.add('books');
    const before = world.process();
    await before.keeper.revoked(signedOut);
    await vi.waitFor(async () => { expect((await world.db.infrastructure.getDeployments())[0]!.accountsUndone).toContain('its machine is off'); });
    await before.keeper.stop();

    world.down.clear();
    const after = world.process();
    await after.keeper.start();
    await vi.waitFor(() => { expect(world.done).toEqual(['ended in books']); });
    await after.keeper.stop();
  });

  it('does not ask an app it cannot do it in again and again, and does once another process has set sign-in up there', async () => {
    const world = await koala([app('books', { appApiKey: '' })]);
    const { keeper } = world.process();
    await keeper.start();
    await keeper.revoked(signedOut);
    await vi.waitFor(async () => { expect((await world.db.infrastructure.getDeployments())[0]!.accountsUndone).toContain('Koala holds no key to books\'s API yet'); });
    const carried = vi.spyOn(world.db.instances, 'saveAppAccount');
    await new Promise((settled) => setTimeout(settled, 30));
    expect(carried).not.toHaveBeenCalled();
    expect(world.tried).toEqual([]);

    await world.db.infrastructure.saveDeploymentInfo({ id: 'books', appApiKey: 'made-key' });
    await world.process().signIn.recordApplied('books', { status: 'applied' });
    await vi.waitFor(() => { expect(world.done).toEqual(['ended in books']); });
    await keeper.stop();
  });

  it('lets someone in once an app that was off as they signed in answers', async () => {
    const world = await koala([app('books')]);
    world.down.add('books');
    const { keeper } = world.process();
    await keeper.admitted({ sub: 'cy', claims: [{ role: 'app', app: 'books', as: 'user' }], claimsAt: Date.parse('2026-12-21T09:00:00.000Z') });
    expect(world.done).toEqual([]);
    world.down.clear();
    await vi.waitFor(() => { expect(world.done).toEqual(['let into books']); });
    await keeper.stop();
  });

  it('lets someone in once the database it could not keep that in answers again, saying so', async () => {
    const world = await koala([app('books')]);
    const { keeper } = world.process();
    const save = world.db.instances.saveAppAccount.bind(world.db.instances);
    world.db.instances.saveAppAccount = async () => { throw new Error('the database is gone'); };
    await keeper.admitted({ sub: 'cy', claims: [{ role: 'app', app: 'books', as: 'user' }] });
    expect(world.problems.join()).toContain('the database is gone');
    world.db.instances.saveAppAccount = save;
    await vi.waitFor(() => { expect(world.done).toEqual(['let into books']); });
    await keeper.stop();
  });

  it('carries on after the database could not be read, saying so', async () => {
    const world = await koala([app('books')]);
    world.down.add('books');
    const { keeper } = world.process();
    await keeper.revoked(signedOut);
    const read = world.db.instances.getAppAccounts.bind(world.db.instances);
    world.db.instances.getAppAccounts = async () => { throw new Error('the database is gone'); };
    await vi.waitFor(() => { expect(world.problems.join()).toContain('the database is gone'); });
    world.db.instances.getAppAccounts = read;
    world.down.clear();
    await vi.waitFor(() => { expect(world.done).toEqual(['ended in books']); });
    await keeper.stop();
  });
});
