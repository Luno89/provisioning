import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratch } from './scratch.js';
import { untilFileSays } from './watch-file.js';

describe('waiting for a file to say something', () => {
  const { folder } = scratch('watch-file-', {});

  it('ends with the line the moment it is written, the file made after the wait began', async () => {
    const dir = await folder();
    const file = join(dir, 'serial.log');
    const said = untilFileSays(file, /finished at/, new Promise<string>(() => undefined));
    writeFileSync(file, 'booting\n');
    appendFileSync(file, 'Cloud-init v. 24.4 finished at Mon\n');
    expect(await said).toMatch(/Cloud-init v. 24.4 finished at Mon/);
  });

  it('ends at once when the file already says it', async () => {
    const file = join(await folder(), 'serial.log');
    writeFileSync(file, 'Cloud-init v. 24.4 finished at Mon\n');
    expect(await untilFileSays(file, /finished at/, new Promise<string>(() => undefined))).toMatch(/finished at/);
  });

  it('fails saying why when what writes it ends first', async () => {
    const file = join(await folder(), 'serial.log');
    writeFileSync(file, 'booting\n');
    await expect(untilFileSays(file, /finished at/, Promise.resolve('QEMU exited with 1: could not open disk'))).rejects.toThrow(/QEMU exited with 1: could not open disk/);
  });
});
