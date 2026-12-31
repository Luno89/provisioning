import { vi } from 'vitest';

const world: { serve: (activities: unknown) => void } = { serve: () => undefined };

export const nextServed = <Activities>(): Promise<Activities> => new Promise((serving) => { world.serve = (activities) => serving(activities as Activities); });

vi.mock('../../../platform/lib/temporal-connection.js', async (actual) => ({
  ...(await actual<typeof import('../../../platform/lib/temporal-connection.js')>()),
  connectTemporalWorker: async () => ({}),
}));

vi.mock('@koala/engine-core/temporal', async (actual) => ({
  ...(await actual<typeof import('@koala/engine-core/temporal')>()),
  createWorker: async (options: { activities: unknown }) => {
    let stop: () => void = () => undefined;
    const stopped = new Promise<void>((done) => { stop = done; });
    world.serve(options.activities);
    return { run: () => stopped, getState: () => 'RUNNING', shutdown: () => stop() };
  },
}));

vi.mock('../../../platform/lib/temporal-client.js', async (actual) => ({
  ...(await actual<typeof import('../../../platform/lib/temporal-client.js')>()),
  givenDeletingMarks: () => ({}),
}));
