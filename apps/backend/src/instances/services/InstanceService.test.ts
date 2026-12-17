import { SETUP_AGAIN_ASKED } from '@koala/engine-core/koala-install';
import { describe, it, expect } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { InstanceService, instanceIdFor } from './InstanceService.js';
import { koalaPlacedAndUp, tokenOfInstance } from '../testing/placed-koala.js';
import { instanceServiceBehaviour, settings, matching, containing } from '../testing/instance-service-behaviour.js';

const world = instanceServiceBehaviour(async () => memoryDatabase(), () => new Date('2026-10-02T12:00:00Z'));

describe('bringing a user\'s own machine in as their instance', () => {
  it('tells its owner\'s machines where their Koala is when a report brings it into service, as when it reached root still installing', async () => {
    const told: string[] = [];
    world.service = new InstanceService(world.db, { ...settings, serviceChanged: (instance) => { told.push(`${instance.ownerId}:${instance.status}`); } }, () => world.now, () => undefined);
    const placed = await world.placedOn('u1');
    const { instanceId, token } = placed;

    await world.service.report(instanceId, token, { status: 'installing', detail: 'installing Koala on this machine' });
    await world.service.report(instanceId, token, { status: 'installing', detail: 'still installing' });
    await world.service.report(instanceId, token, { status: 'ready', detail: 'Running dev' });
    await world.service.report(instanceId, token, { status: 'ready', detail: 'Running dev' });

    expect(told).toEqual(['u1:installing', 'u1:ready']);
  });
});

describe('an instance service given no clock and nothing to tell of its routes', () => {
  it('records the time it is now, and still follows its machine\'s mesh address', async () => {
    const service = new InstanceService(world.db, settings);
    const before = Date.now();
    await service.placeOn('u1', { id: 'm-u1', name: 'desk', meshIp: '100.64.0.7' }, 'luno', 'install-1');
    const after = Date.now();
    const placed = await service.installOf('install-1');
    expect(Date.parse(placed!.updatedAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(placed!.updatedAt)).toBeLessThanOrEqual(after);
    await service.machineAddress({ id: 'm-u1', ownerId: 'u1', meshIp: '100.64.0.8' });
    expect((await service.installOf('install-1'))?.meshIp).toBe('100.64.0.8');
  });
});

describe('an instance asking root about itself', () => {
  const running = { id: 'inst-p', ownerId: 'p1', name: 'alice', status: 'ready', url: '', createdAt: 'then', updatedAt: 'then', running: 'abc123' } as const;

  it('says which release it runs, to its own service token only', async () => {
    await world.db.instances.saveInstance({ ...running });
    expect(await world.service.runningOf('inst-p', tokenOfInstance('inst-p'))).toEqual({ ok: true, value: { running: 'abc123' } });
    expect(await world.service.runningOf('inst-p', tokenOfInstance('inst-q'))).toEqual({ ok: false, status: 401, error: 'unknown instance or credential' });
    expect(await world.service.runningOf('inst-p', 'wrong')).toEqual({ ok: false, status: 401, error: 'unknown instance or credential' });
  });
});

describe('putting a person\'s Koala on one of their machines', () => {
  const desk = { id: 'desk', name: 'desk', meshIp: '100.64.0.7' };

  it('finds an instance by its install, and takes where Koala answers on the machine only at the instance\'s own mesh address', async () => {
    await world.service.placeOn('u1', desk, 'luno', 'install-1');
    const instance = await world.service.installOf('install-1');
    expect(instance).toMatchObject({ id: instanceIdFor('u1'), install: { id: 'install-1' } });
    expect(await world.service.installOf('install-0')).toBeUndefined();
    expect(await world.service.installedUrl(instance!, 'http://100.64.0.7:30320/')).toEqual({ ok: true, value: 'http://100.64.0.7:30320' });
    expect(await world.service.installedUrl(instance!, 'http://100.64.0.8:30320')).toMatchObject({ ok: false, status: 400, error: matching(/^root does not call http:\/\/100\.64\.0\.8:30320/) });
    expect(await world.service.installedUrl(instance!, 'javascript:alert(1)')).toMatchObject({ ok: false, status: 400 });
  });
});

describe('an instance telling root how its setup after the chart goes', () => {
  const gitea = (state: 'started' | 'done' | 'failed', more: Record<string, string> = {}) => ({ stage: 'gitea', title: 'Gitea, your repositories and images', state, ...more });
  const setUp = { stage: 'set-up', title: 'Koala is set up', state: 'done' };

  const joinedOn = () => koalaPlacedAndUp(world.service, world.db, 'u1', { id: 'desk', name: 'desk', meshIp: '100.64.0.7' }, 'luno');

  it('follows the setup of the earlier revision a rollback put back, once the check-in says it runs, asks it to set itself up again, and is ready once that setup says so', async () => {
    const told: Array<[string, string]> = [];
    world.service = new InstanceService(world.db, { ...settings, tell: (id, event) => { told.push([id, event]); } }, () => world.now, () => undefined);
    const { instanceId, token } = await joinedOn();
    expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-3', progress: setUp } })).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(await world.service.report(instanceId, token, { status: 'installing', detail: 'Running v1', imageTag: 'v1', revision: 1 }))
      .toMatchObject({ ok: true, value: { status: 'installing', detail: 'Koala on desk is setting itself up: Going back to the release it ran before', setup: { revision: 1, abandoned: 3 } } });
    expect(told).toEqual([[instanceId, SETUP_AGAIN_ASKED]]);
    expect(await world.service.setupAskedAs(instanceId, token)).toMatchObject({ ok: true, value: { asked: true } });
    expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-3', progress: gitea('started') } })).toMatchObject({ ok: false, status: 409 });
    expect(await world.service.report(instanceId, token, { provision: { revision: 1, run: 'run-1', progress: setUp } })).toMatchObject({ ok: true, value: { status: 'ready', detail: 'Running v1', setup: { revision: 1, state: 'up' } } });
  });

  it('shows each piece as it comes, fails at the piece that stopped, and is ready only once the setup says so', async () => {
    const { instanceId, token } = await joinedOn();
    expect(await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-2', progress: gitea('started', { line: 'waiting for statefulset/gitea in gitea: 0 of 1 ready' }) } }))
      .toMatchObject({ ok: true, value: { status: 'installing', detail: 'Koala on desk is setting itself up: Gitea, your repositories and images, waiting for statefulset/gitea in gitea: 0 of 1 ready', setup: { revision: 2, state: 'running', stage: 'gitea' } } });
    expect(await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-2', progress: gitea('failed', { why: 'pod gitea-0 is Init:Error' }) } }))
      .toMatchObject({ ok: true, value: { status: 'failed', detail: 'Koala on desk stopped setting itself up at Gitea, your repositories and images: pod gitea-0 is Init:Error' } });
    expect(await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-2', progress: setUp } })).toMatchObject({ ok: true, value: { status: 'ready', detail: matching(/^Running \S+$/), setup: { revision: 2, state: 'up' } } });
    expect(await world.service.mine('u1')).toMatchObject({ status: 'ready', setupRevision: 2 });
    expect(await world.service.report(instanceId, token, { provision: { revision: 0, run: 'run-2', progress: setUp } })).toMatchObject({ ok: false, status: 400, error: containing('"revision"') });
    expect(await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-2', progress: { stage: 'koala', title: 'Koala', state: 'done' } } })).toMatchObject({ ok: false, status: 400, error: containing('"stage" is one of') });
    expect(await world.service.report(instanceId, token, { status: 'ready', provision: { revision: 2, run: 'run-2', progress: setUp } })).toEqual({ ok: false, status: 400, error: 'a report of Koala\'s setup sends only "provision"' });
  });

  it('refuses, saying why, a setup for a revision it has moved past, keeping the one it follows', async () => {
    const { instanceId, token } = await joinedOn();
    await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-1', progress: gitea('started') } });
    expect(await world.service.report(instanceId, token, { provision: { revision: 1, run: 'run-1', progress: setUp } })).toEqual({ ok: false, status: 409, error: 'root follows the setup of revision 2, so revision 1\'s is no longer this Koala\'s' });
    expect((await world.db.instances.getInstances('u1'))[0]!.setup).toMatchObject({ revision: 2, state: 'running' });
  });

  it('holds a report naming the revision it runs to that revision\'s setup, never ready before it nor over a piece that failed, while the release it runs is kept', async () => {
    const { instanceId, token } = await joinedOn();
    expect(await world.service.report(instanceId, token, { status: 'installing', detail: 'Upgraded to v8', imageTag: 'v8', revision: 2 })).toMatchObject({ ok: true, value: { status: 'installing', detail: 'Upgraded to v8', running: 'v8' } });
    await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-1', progress: gitea('failed', { why: 'pod gitea-0 is Init:Error' }) } });
    expect(await world.service.report(instanceId, token, { status: 'installing', detail: 'Running v8', imageTag: 'v8', revision: 2 })).toMatchObject({ ok: true, value: { status: 'failed', detail: containing('stopped setting itself up at Gitea') } });
    await world.service.report(instanceId, token, { provision: { revision: 2, run: 'run-1', progress: setUp } });
    expect(await world.service.report(instanceId, token, { status: 'installing', detail: 'Running v8', imageTag: 'v8', revision: 2 })).toMatchObject({ ok: true, value: { status: 'ready', detail: 'Running v8' } });
    expect(await world.service.report(instanceId, token, { status: 'ready', detail: 'Running v8', revision: 2 })).toMatchObject({ ok: false, status: 400, error: containing('ready comes from') });
    expect(await world.service.report(instanceId, token, { status: 'installing', revision: 'two' })).toMatchObject({ ok: false, status: 400 });
  });

  it('hands the setup of a Koala still being put on its machine to that install, and writes nothing itself', async () => {
    const handed: unknown[] = [];
    let down = false;
    world.service = new InstanceService(world.db, { ...settings, installs: { setupHeard: async (installId, report) => {
      if (down) return { ok: false, status: 503, error: 'root could not hand this to the install it follows: Temporal is down' };
      handed.push([installId, report]);
      return { ok: true, value: { recorded: true } };
    } } }, () => world.now);
    const placed = await world.service.placeOn('u1', { id: 'desk', name: 'desk', meshIp: '100.64.0.7' }, 'luno', 'install-1');
    if (!placed.ok) throw new Error(placed.error);
    const koala = await world.service.placedKoala('install-1', { id: 'desk', name: 'desk', meshIp: '100.64.0.7' });
    if (!koala.ok) throw new Error(koala.error);
    const line = { revision: 1, run: 'run-1', progress: gitea('started') };
    expect(await world.service.report(placed.value.instanceId, tokenOfInstance(koala.value.instanceId), { provision: line })).toMatchObject({ ok: true, value: { status: 'joined' } });
    expect(handed).toEqual([['install-1', line]]);
    expect((await world.db.instances.getInstances('u1'))[0]!.setup).toBeUndefined();
    down = true;
    expect(await world.service.report(placed.value.instanceId, tokenOfInstance(koala.value.instanceId), { provision: line })).toMatchObject({ ok: false, status: 503 });
  });

  it('forgets the setup of a Koala it puts on a machine afresh, since a fresh chart counts its revisions from 1 again', async () => {
    const { instanceId, token } = await joinedOn();
    await world.service.report(instanceId, token, { provision: { revision: 4, run: 'run-1', progress: setUp } });
    await world.service.placeOn('u1', { id: 'desk', name: 'desk', meshIp: '100.64.0.7' }, 'luno', 'install-2');
    expect((await world.db.instances.getInstances('u1'))[0]!.setup).toBeUndefined();
  });

  it('ignores a repeat of an already-finished setup run, including its piece replays after a backend restart, so a rolled-back upgrade failure or in-flight upgrade is not overwritten with ready', async () => {
    const changed: string[] = [];
    world.service = new InstanceService(world.db, { ...settings, serviceChanged: (saved) => { changed.push(`${saved.status}:${saved.detail}`); } }, () => world.now, () => undefined);
    const { instanceId, token } = await joinedOn();
    expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-3', progress: setUp } })).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(await world.service.report(instanceId, token, { status: 'installing', detail: 'Upgrading from v1 to v2' })).toMatchObject({ ok: true, value: { status: 'installing', detail: 'Upgrading from v1 to v2' } });
    changed.length = 0;
    for (const progress of [gitea('done'), setUp]) {
      expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-3', progress } })).toMatchObject({ ok: true, value: { status: 'installing', detail: 'Upgrading from v1 to v2' } });
    }
    expect(changed).toEqual([]);
    expect(await world.service.report(instanceId, token, { status: 'failed', detail: 'The upgrade to v2 failed, so it was rolled back to v1: ErrImagePull' })).toMatchObject({ ok: true, value: { status: 'failed', detail: 'The upgrade to v2 failed, so it was rolled back to v1: ErrImagePull' } });
    changed.length = 0;
    for (const progress of [gitea('done'), setUp]) {
      expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-3', progress } })).toMatchObject({ ok: true, value: { status: 'failed', detail: 'The upgrade to v2 failed, so it was rolled back to v1: ErrImagePull' } });
    }
    expect(changed).toEqual([]);
    expect(await world.service.report(instanceId, token, { provision: { revision: 3, run: 'run-4', progress: setUp } })).toMatchObject({ ok: true, value: { status: 'ready', setup: { revision: 3, run: 'run-4', state: 'up' } } });
  });
});
