import { beforeAll, describe, expect, it } from 'vitest';
import { deliveredOrder } from '../infrastructure/testing/server-order-fixture.js';
import { ServerOrderFailedActivity, ServerOrderStoppedActivity } from './RootNodeActivities.js';
import { setupRootHostActivities } from './testing/root-host-setup.js';

let db: Awaited<ReturnType<typeof setupRootHostActivities>>;

beforeAll(async () => {
  db = await setupRootHostActivities('root-node-host');
});

const ordered = (id: string, extra: Parameters<typeof deliveredOrder>[1] = {}) => db.infrastructure.saveServerOrder(deliveredOrder('root-node-host', { id, ...extra }));

describe('ending an ordered server\'s follow, as root\'s host worker runs it on root\'s Mongo', () => {
  it('marks a bought server the person stopped following as stopped, telling them how to stop paying for it', async () => {
    await ordered('order-stopped', { orderId: 4521 });

    await ServerOrderStoppedActivity('order-stopped');

    const order = await db.infrastructure.getServerOrder('order-stopped');
    expect(order?.state).toBe('stopped');
    expect(order?.detail).toContain('OVHcloud order 4521');
    expect(order?.log?.at(-1)).toContain('Koala stopped following this order.');
  });

  it('marks an order that failed with its reason, and leaves a root already running ready, noting only that checking its mail stopped', async () => {
    await ordered('order-failed');
    await ordered('order-ready', { state: 'ready' });

    await ServerOrderFailedActivity('order-failed', 'the installer exited with 3');
    await ServerOrderFailedActivity('order-ready', 'the mail check could not reach the server');

    expect(await db.infrastructure.getServerOrder('order-failed')).toMatchObject({ state: 'failed', detail: 'the installer exited with 3' });
    const ready = await db.infrastructure.getServerOrder('order-ready');
    expect(ready?.state).toBe('ready');
    expect(ready?.log?.at(-1)).toContain('root is running, but checking its mail stopped: the mail check could not reach the server');
  });
});
