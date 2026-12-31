import { describe, expect, it, vi } from 'vitest';
import { AccessRevocations, generateKey, type DeploymentMetadata, type LocalAgentDeviceMetadata } from '../../platform/index.js';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { DEPLOYMENT_UPDATED } from '../../infrastructure/index.js';
import type { PersonAdmitted } from '../services/AppAccounts.js';
import { appAccountsKept, appReach, handsOver, instanceAppSignIn, machineTokensCheckedBy, rootTokenOf, SignInFollowing, signInsToldOn, type MeshAddressCheck } from './sign-in.js';
import { SIGN_INS_CHANGED } from '@koala/engine-core/socket-again';

const desk = { id: 'dev-1', name: 'desk' } as LocalAgentDeviceMetadata;

describe('a machine given its token by root', () => {
  it('has its mesh address checked by root\'s machine accounts, once they are there', async () => {
    const checked: string[] = [];
    let accounts: MeshAddressCheck | undefined;
    const tokens = machineTokensCheckedBy(() => accounts);
    accounts = { checkMeshAddress: async (machine) => { checked.push(machine.name); } };
    await tokens.issued(desk);
    expect(checked).toEqual(['desk']);
  });

  it('is refused the check, saying why, on a root that keeps no machines\' accounts', async () => {
    await expect(machineTokensCheckedBy(() => undefined).issued(desk)).rejects.toThrow('this root keeps no machines\' accounts, so it checks no machine\'s mesh address');
  });

  it('fails with what the check found', async () => {
    const tokens = machineTokensCheckedBy(() => ({ checkMeshAddress: async () => { throw new Error('desk has no mesh address yet'); } }));
    await expect(tokens.issued(desk)).rejects.toThrow('desk has no mesh address yet');
  });
});

describe('a person\'s sign-ins changing at root', () => {
  it('is told to their own open pages and no one else\'s', () => {
    const told: unknown[] = [];
    signInsToldOn({ to: (room) => ({ emit: (event) => { told.push([room, event]); } }) })('ann');
    expect(told).toEqual([['user:ann', SIGN_INS_CHANGED]]);
  });
});

describe('the token a process shows root', () => {
  it('is asked of its sign-in at root each time it is shown, so a token that ran out is never shown again', async () => {
    const tokens = ['first', 'second'];
    const show = rootTokenOf({ serviceToken: async () => tokens.shift() ?? 'none left' });
    expect([await show(), await show()]).toEqual(['first', 'second']);
  });

  it('is none for a process that signs in to no root', () => {
    expect(rootTokenOf(undefined)).toBeUndefined();
  });
});

describe('a Koala keeping people\'s accounts in its apps', () => {
  it('carries out a revocation and a sign-in in the app itself, through its own API on the machine it runs on, and tells its owner what could not be done', async () => {
    const db = memoryDatabase();
    const books = { id: 'dep-books', name: 'My Books', namespace: 'my-books-1a2b3c', appType: 'audiobookshelf', clusterId: 'machine-desk', ownerId: 'u1', strategy: 'native', status: 'running', appApiKey: 'held-key' } as DeploymentMetadata;
    await db.infrastructure.saveDeployment(books);
    await db.accounts.saveUser({ id: 'cy', email: 'cy@example.com' } as never);
    const cys = { id: 'a1', username: 'cy@example.com', email: 'cy@example.com', hasOpenIDLink: true, isActive: true };
    const asked: string[] = [];
    let answers = true;
    const revocations = new AccessRevocations();
    let signedIn!: (person: PersonAdmitted) => Promise<void>;
    const told: unknown[] = [];
    const { signIn } = instanceAppSignIn({ rootUrl: 'https://root.example', instanceId: 'inst-1', token: async () => 't', db, dataKey: generateKey(), dependency: {} as never, io: { to: (room) => ({ emit: (event) => { told.push([room, event]); } }) } });
    const keeper = await appAccountsKept({
      signIn, db, revocations,
      sessions: { onAdmitted: (listener) => { signedIn = listener as typeof signedIn; } },
      reach: appReach({
        exec: async () => undefined,
        apiAt: async (clusterId, namespace, api) => async (path, init) => {
          if (!answers) throw new Error('its machine is off');
          asked.push(`${clusterId} ${namespace} ${api.service}:${api.port} ${init?.method ?? 'GET'} ${path}`);
          if (init?.method === 'PATCH') Object.assign(cys, JSON.parse(init.body as string));
          return new Response(JSON.stringify({ users: [cys] }));
        },
      }),
    });
    expect(await revocations.revoked({ personId: 'cy', because: 'removed-from-app', appId: 'dep-books', at: '2026-12-20T09:00:00.000Z' })).toEqual([]);
    await vi.waitFor(() => { expect(asked).toHaveLength(4); });
    expect(asked.slice(0, 2)).toEqual(['machine-desk my-books-1a2b3c audiobookshelf:80 GET /api/users', 'machine-desk my-books-1a2b3c audiobookshelf:80 PATCH /api/users/a1']);
    expect(cys.isActive).toBe(false);
    await signedIn({ sub: 'cy', claims: [{ role: 'app', app: 'dep-books', as: 'user' }] });
    expect(cys.isActive).toBe(true);
    expect(told).toEqual([]);
    answers = false;
    await signedIn({ sub: 'cy', claims: [{ role: 'app', app: 'dep-books', as: 'user' }] });
    expect(told).toEqual([['user:u1', DEPLOYMENT_UPDATED]]);
    await keeper.stop();
  });
});

describe('a Koala signing someone in to an app as they open it', () => {
  it('asks its sign-in for the session with a way to reach the app on the machine it runs on, and has none to ask without a client of root', async () => {
    const asked: unknown[] = [];
    const session = { set: { token: 't' }, clear: [] };
    const exec = async () => undefined;
    const handOver = handsOver({
      handOver: async (deploymentId, person, run) => {
        await (await run.at({ id: deploymentId, name: 'Music', namespace: 'music-1a2b3c', clusterId: 'machine-desk' } as DeploymentMetadata, { adapter: 'music', service: 'music', port: 4533 }))('/ping');
        asked.push(deploymentId, person.sub, run.exec === exec);
        return session;
      },
    }, appReach({ exec, apiAt: async (clusterId, namespace, api) => async (path) => { asked.push(`${clusterId} ${namespace} ${api.service} ${path}`); return new Response(); } }));
    expect(await handOver!('dep-music', { sub: 'cy', email: 'cy@example.com', claims: [], claimsAt: 1 })).toBe(session);
    expect(asked).toEqual(['machine-desk music-1a2b3c music /ping', 'dep-music', 'cy', true]);
    expect(handsOver(undefined, appReach({ exec, apiAt: async () => async () => new Response() }))).toBeUndefined();
  });
});

describe('sign-in following an app to its new address', () => {
  const shop = { id: 'dep-shop', name: 'shop', appType: 'odoo', clusterId: 'machine-desk', ownerId: 'u1', strategy: 'native', status: 'running' } as DeploymentMetadata;
  const project = { ...shop, id: 'dep-p', name: 'acme', appType: 'odoo-project', gitappProjectId: 'p1' } as DeploymentMetadata;

  const following = (outcome: { started: true } | { waiting: string } | Error = { started: true }, signIn = true) => {
    const done: string[] = [];
    const recorded: unknown[] = [];
    const follows = new SignInFollowing();
    follows.followWith({
      deployments: { getDeployments: async () => [shop, project, { ...shop, id: 'dep-lost', name: 'lost', appType: 'odoo-project' }] },
      signIn: signIn ? { recordApplied: async (id, state) => { recorded.push([id, state]); } } : undefined,
      releases: {
        signInAgain: async (ownerId, projectId) => {
          done.push(`sign in again ${ownerId} ${projectId}`);
          if (outcome instanceof Error) throw outcome;
          return outcome;
        },
      },
      configs: { syncConfig: async (id) => { done.push(`sync ${id}`); }, syncSignIn: async (id) => { done.push(`sign-in of ${id}`); } },
    });
    return { follows, done, recorded };
  };

  it('has only its sign-in brought up to date when Koala finds it changed, never the whole app applied again, which would stop it', async () => {
    const { follows, done } = following();
    await follows.changed('dep-shop', 'changed');
    expect(done).toEqual(['sign-in of dep-shop']);
  });

  it('syncs an app\'s config again, which carries its sign-in, when the person has it set up again', async () => {
    const { follows, done } = following();
    await follows.changed('dep-shop', 'asked');
    expect(done).toEqual(['sync dep-shop']);
  });

  it('has a project\'s Odoo released with its sign-in again, shows it being set up from then on, and shows on its page when that waits', async () => {
    const started = following();
    await started.follows.changed('dep-p', 'changed');
    expect(started.done).toEqual(['sign in again u1 p1']);
    expect(started.recorded).toEqual([['dep-p', { status: 'running' }]]);
    const waiting = following({ waiting: 'a release of acme is running' });
    await waiting.follows.changed('dep-p', 'changed');
    expect(waiting.recorded).toEqual([['dep-p', { status: 'running' }], ['dep-p', { status: 'waiting', why: 'a release of acme is running' }]]);
  });

  it('shows a project\'s Odoo being set up before its run starts, so a run that ends at once is never shown as still setting up', async () => {
    const recorded: string[] = [];
    const follows = new SignInFollowing();
    follows.followWith({
      deployments: { getDeployments: async () => [project] },
      signIn: { recordApplied: async (_id, state) => { recorded.push(state.status); } },
      releases: { signInAgain: async () => { recorded.push('the run applied it'); return { started: true }; } },
      configs: { syncConfig: async () => undefined, syncSignIn: async () => undefined },
    });
    await follows.changed('dep-p', 'changed');
    expect(recorded).toEqual(['running', 'the run applied it']);
  });

  it('shows on a project\'s Odoo why its sign-in could not be started, and says so to whoever asked', async () => {
    const refused = following(new Error('the project\'s cluster is gone, so sign-in cannot follow its address'));
    await expect(refused.follows.changed('dep-p', 'changed')).rejects.toThrow('the project\'s cluster is gone, so sign-in cannot follow its address');
    expect(refused.recorded).toEqual([
      ['dep-p', { status: 'running' }],
      ['dep-p', { status: 'failed', error: 'the project\'s cluster is gone, so sign-in cannot follow its address' }],
    ]);
  });

  it('does nothing for an app that is gone', async () => {
    const { follows, done } = following();
    await follows.changed('dep-gone', 'changed');
    expect(done).toEqual([]);
  });

  it('says why it cannot follow a project\'s app with no project recorded, or on a Koala with no client of root', async () => {
    await expect(following().follows.changed('dep-lost', 'changed')).rejects.toThrow('lost is a project\'s app with no project or owner recorded, so sign-in cannot follow its address');
    await expect(following({ started: true }, false).follows.changed('dep-p', 'changed')).rejects.toThrow('this Koala holds no client of root, so it cannot sign anyone in to an app');
  });

  it('says it cannot follow an address before Koala has finished starting', async () => {
    await expect(new SignInFollowing().changed('dep-shop', 'changed')).rejects.toThrow('sign-in cannot follow an app\'s address before Koala has finished starting');
  });
});
