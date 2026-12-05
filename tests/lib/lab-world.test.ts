import { describe, expect, it } from 'vitest';
import { firstGone } from './lab-world.js';

const vm = (reason?: string) => ({ gone: async () => reason });

describe('a lab world\'s wait ending when one of its VMs is gone', () => {
  it('says why the first VM that is gone went, and nothing while every one runs', async () => {
    expect(await firstGone([vm(), vm()])).toBeUndefined();
    expect(await firstGone([vm(), vm('the machine VM exited (code 1)'), vm('the root VM exited')])).toBe('the machine VM exited (code 1)');
    expect(await firstGone([])).toBeUndefined();
  });
});
