import { describe, expect, it } from 'vitest';
import { emptiedEachTime } from '../../platform/lib/test-database.js';
import type { Principal } from '../../platform/lib/permissions.js';
import type { UserMetadata } from '../../platform/lib/types.js';
import { browserSocket, closedAfterEach, hearing, servedBrowserSockets } from '../testing/wiring-world.js';

const fresh = await emptiedEachTime();
const closers = closedAfterEach();

const person = (id: string): { user: UserMetadata; principal: Principal } => ({
  user: { id, email: `${id}@koala.test`, twoFactorEnabled: false, emailVerified: true, createdAt: 'then' },
  principal: { kind: 'person', id, claims: [{ role: 'person' }] },
});

const PEOPLE: Record<string, ReturnType<typeof person>> = { 'session=ann': person('ann'), 'session=bo': person('bo') };

const ANNS_CLUSTERS = new Set(['desk']);
const ANNS_APPS: Record<string, { id: string; name: string; clusterId: string }> = {
  shop: { id: 'shop', name: 'shop', clusterId: 'a-cluster-gone' },
};

const koala = async () => servedBrowserSockets(await fresh(), (cookie) => {
  const held = cookie ? PEOPLE[cookie] : undefined;
  return held ? { ...held, sessionId: `${held.user.id}-session`, sessionAt: 0 } : undefined;
}, 'ann', closers, {
  clusters: { access: {}, getById: async (id: string, principal: Principal) => (principal.id === 'ann' && ANNS_CLUSTERS.has(id) ? { id } : undefined) } as never,
  apps: { getById: async (id: string, ownerId: string) => (ownerId === 'ann' ? ANNS_APPS[id] : undefined) } as never,
});

describe('a cluster\'s live events in the browser', () => {
  it('reach whoever may see the cluster once they join its room, and anyone else is told the room is not theirs', async () => {
    const { io, url } = await koala();
    const ann = await browserSocket(url, 'session=ann', closers);
    const bo = await browserSocket(url, 'session=bo', closers);
    const annHears = hearing<string>(ann, 'kube-event');
    const annDenied = hearing<{ id: string }>(ann, 'room-denied');
    const boDenied = hearing<{ id: string }>(bo, 'room-denied');

    bo.emit('join-kube-room', 'desk');
    expect(await boDenied.saidTimes(1)).toEqual([{ id: 'desk' }]);

    const joined = new Promise<void>((done) => { io.of('/').adapter.on('join-room', (room: string) => { if (room === 'desk-kube') done(); }); });
    ann.emit('join-kube-room', 'desk');
    await Promise.race([joined, annDenied.saidTimes(1).then((said) => { throw new Error(`ann was refused the room she may see: ${JSON.stringify(said)}`); })]);
    io.to('desk-kube').emit('kube-event', 'pod shop-1 started');

    expect(await annHears.saidTimes(1)).toEqual(['pod shop-1 started']);
  });
});

describe('following a pod\'s log in the browser', () => {
  it('is refused for an app the person may not see, a pod name that is not one, and an app whose cluster they cannot reach', async () => {
    const { url } = await koala();
    const ann = await browserSocket(url, 'session=ann', closers);
    const bo = await browserSocket(url, 'session=bo', closers);
    const annDenied = hearing<{ id?: unknown }>(ann, 'room-denied');
    const boDenied = hearing<{ id?: unknown }>(bo, 'room-denied');

    bo.emit('tail-pod', { resourceId: 'shop', podName: 'shop-1' });
    expect(await boDenied.saidTimes(1)).toEqual([{ id: 'shop' }]);

    ann.emit('tail-pod', { podName: 'shop-1' });
    expect(await annDenied.saidTimes(1)).toEqual([{}]);
    ann.emit('tail-pod', { resourceId: 'shop', podName: 'not a pod; rm -rf' });
    expect(await annDenied.saidTimes(2)).toEqual([{}, { id: 'shop' }]);
    ann.emit('tail-pod', { resourceId: 'shop', podName: 'shop-1' });
    expect(await annDenied.saidTimes(3)).toEqual([{}, { id: 'shop' }, { id: 'shop' }]);
  });
});
