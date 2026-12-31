import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { timeSkippingServer, type TimeSkippingServer } from './time-skipping-server.js';

const undo: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const one of undo.splice(0).reverse()) await one();
});

describe('the server of a Temporal whose clock a test moves', () => {
  it('is given up on at once where another program holds its port, saying so, though the server itself never ends', async () => {
    const holder = createServer((socket) => { socket.destroy(); });
    await new Promise<void>((listening) => { holder.listen(0, '127.0.0.1', listening); });
    undo.push(() => new Promise((closed) => { holder.close(() => { closed(); }); }));
    const { port } = holder.address() as AddressInfo;

    const starting: Promise<TimeSkippingServer> = timeSkippingServer({ port });

    await expect(starting).rejects.toThrow(new RegExp(`temporal-test-server could not start: .*Failed to bind to address \\S+:${port}`));
  });
});
