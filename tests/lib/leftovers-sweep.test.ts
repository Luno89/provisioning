import { describe, expect, it } from 'vitest';
import { roomSaid, sweepParts, sweptAfter } from './leftovers-sweep.js';

const GIB = 1024 ** 3;
const roomNow = (...free: number[]) => () => [{ mount: '/', size: 100 * GIB, available: free.shift()! * GIB }];

describe('a run that ends with the sweep', () => {
  it('sweeps once its work is done, then says the room before and after and all that went and stayed', async () => {
    const order: string[] = [];
    const said: string[] = [];
    await sweptAfter('ship', '/code/koala', async () => { order.push('work'); }, {
      say: (line) => said.push(line), room: roomNow(5, 21),
      sweep: async (repo) => { order.push(`sweep ${repo}`); return { lines: ['removed a', 'kept b: in use'], unswept: [] }; },
    });
    expect(order).toEqual(['work', 'sweep /code/koala']);
    expect(said).toEqual([
      '\n━━ what this ship leaves on the disk: only what Koala still uses or would have to download again',
      '  removed a', '  kept b: in use',
      '  /: 5.0 GB free when it began, 21.0 GB free now of 100.0 GB',
    ]);
  });

  it('sweeps after work that failed too, and fails with the work\'s own reason', async () => {
    const swept: string[] = [];
    await expect(sweptAfter('soak', '/code/koala', async () => { throw new Error('a suite failed'); }, {
      say: () => undefined, room: roomNow(5, 5), sweep: async () => { swept.push('sweep'); return { lines: [], unswept: [] }; },
    })).rejects.toThrow('a suite failed');
    expect(swept).toEqual(['sweep']);
  });
});

describe('the parts of the sweep', () => {
  it('go on past one that cannot be swept, which is said with why', async () => {
    const swept = await sweepParts([
      { what: 'the images', sweep: async () => ['removed x'] },
      { what: 'the registry', sweep: async () => { throw new Error('its container is paused'); } },
      { what: 'the VM disks', sweep: async () => ['kept y'] },
    ]);
    expect(swept).toEqual({ lines: ['removed x', 'the registry: not swept, its container is paused', 'kept y'], unswept: ['the registry'] });
  });

  it('say the room of each filesystem before and after', () => {
    expect(roomSaid([{ mount: '/', size: 94 * GIB, available: 5 * GIB }, { mount: '/home', size: 200 * GIB, available: 100 * GIB }], [{ mount: '/', size: 94 * GIB, available: 6 * GIB }, { mount: '/home', size: 200 * GIB, available: 126 * GIB }])).toEqual([
      '/: 5.0 GB free when it began, 6.0 GB free now of 94.0 GB', '/home: 100.0 GB free when it began, 126.0 GB free now of 200.0 GB',
    ]);
  });
});
