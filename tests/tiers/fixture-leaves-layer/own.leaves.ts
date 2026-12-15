import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('a file that leaves a program of its own beside the layer\'s', () => {
  it('starts one it never ends', () => {
    const left = spawn('sleep', ['602'], { stdio: 'ignore' });
    expect(left.pid).toBeGreaterThan(0);
  });
});
