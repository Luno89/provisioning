import { describe, expect, it } from 'vitest';
import { framesFrom } from './lab-switch.js';

const frame = (bytes: number[]): Buffer => Buffer.concat([Buffer.from([0, 0, 0, bytes.length]), Buffer.from(bytes)]);

describe('the frames a VM sends the lab switch', () => {
  it('are split on QEMU\'s length before each frame, a frame cut across reads kept until the rest comes', () => {
    const sent = Buffer.concat([frame([1, 2, 3]), frame([4, 5])]);
    const first = framesFrom(Buffer.alloc(0), sent.subarray(0, 9));
    expect(first.frames).toEqual([frame([1, 2, 3])]);
    const second = framesFrom(first.rest, sent.subarray(9));
    expect(second.frames).toEqual([frame([4, 5])]);
    expect(second.rest.length).toBe(0);
  });
});
