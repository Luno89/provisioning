import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn, type ChildProcess } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { nodeProcesses } from '@koala/engine-core/node-processes';

vi.mock('node:child_process', async (real) => ({ ...await real<typeof import('node:child_process')>(), spawn: vi.fn() }));

it('leaves a test its stand-in for a program while what it runs is measured, having loaded none of the code it measures first', async () => {
  vi.mocked(spawn).mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), stdin: new PassThrough() }) as unknown as ChildProcess;
    queueMicrotask(() => child.emit('close', 7, null));
    return child;
  });
  expect(await nodeProcesses.run({ command: 'true', args: [] })).toMatchObject({ code: 7 });
});
