import { describe, expect, it } from 'vitest';
import type { DeploymentMetadata, LocalAgentDeviceMetadata } from '../../platform/index.js';
import { machineTokensCheckedBy, rootTokenOf, SignInFollowing, type MeshAddressCheck } from './sign-in.js';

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
      configs: { syncConfig: async (id) => { done.push(`sync ${id}`); } },
    });
    return { follows, done, recorded };
  };

  it('syncs an app\'s config again, which carries its sign-in', async () => {
    const { follows, done } = following();
    await follows.changed('dep-shop');
    expect(done).toEqual(['sync dep-shop']);
  });

  it('has a project\'s Odoo released with its sign-in again, shows it being set up from then on, and shows on its page when that waits', async () => {
    const started = following();
    await started.follows.changed('dep-p');
    expect(started.done).toEqual(['sign in again u1 p1']);
    expect(started.recorded).toEqual([['dep-p', { status: 'running' }]]);
    const waiting = following({ waiting: 'a release of acme is running' });
    await waiting.follows.changed('dep-p');
    expect(waiting.recorded).toEqual([['dep-p', { status: 'running' }], ['dep-p', { status: 'waiting', why: 'a release of acme is running' }]]);
  });

  it('shows a project\'s Odoo being set up before its run starts, so a run that ends at once is never shown as still setting up', async () => {
    const recorded: string[] = [];
    const follows = new SignInFollowing();
    follows.followWith({
      deployments: { getDeployments: async () => [project] },
      signIn: { recordApplied: async (_id, state) => { recorded.push(state.status); } },
      releases: { signInAgain: async () => { recorded.push('the run applied it'); return { started: true }; } },
      configs: { syncConfig: async () => undefined },
    });
    await follows.changed('dep-p');
    expect(recorded).toEqual(['running', 'the run applied it']);
  });

  it('shows on a project\'s Odoo why its sign-in could not be started, and says so to whoever asked', async () => {
    const refused = following(new Error('the project\'s cluster is gone, so sign-in cannot follow its address'));
    await expect(refused.follows.changed('dep-p')).rejects.toThrow('the project\'s cluster is gone, so sign-in cannot follow its address');
    expect(refused.recorded).toEqual([
      ['dep-p', { status: 'running' }],
      ['dep-p', { status: 'failed', error: 'the project\'s cluster is gone, so sign-in cannot follow its address' }],
    ]);
  });

  it('does nothing for an app that is gone', async () => {
    const { follows, done } = following();
    await follows.changed('dep-gone');
    expect(done).toEqual([]);
  });

  it('says why it cannot follow a project\'s app with no project recorded, or on a Koala with no client of root', async () => {
    await expect(following().follows.changed('dep-lost')).rejects.toThrow('lost is a project\'s app with no project or owner recorded, so sign-in cannot follow its address');
    await expect(following({ started: true }, false).follows.changed('dep-p')).rejects.toThrow('this Koala holds no client of root, so it cannot sign anyone in to an app');
  });

  it('says it cannot follow an address before Koala has finished starting', async () => {
    await expect(new SignInFollowing().changed('dep-shop')).rejects.toThrow('sign-in cannot follow an app\'s address before Koala has finished starting');
  });
});
