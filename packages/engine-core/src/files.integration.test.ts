import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FILES = join(import.meta.dirname, 'files.ts');

async function ranToEnd(script: string): Promise<{ code: number | null; said: string[] }> {
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  child.stdout.on('data', (chunk: Buffer) => { said += chunk.toString(); });
  const code = await new Promise<number | null>((done) => child.once('exit', done));
  return { code, said: said.trim().split('\n') };
}

describe('the scratch folders of a process that has ended', () => {
  it('are gone once it ended on its own, and so are the kubeconfigs they held and the work still holding one', async () => {
    const prefix = `koala-files-${randomUUID()}`;
    const ran = await ranToEnd(`
      import { writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { processScratch, scratchFolder } from ${JSON.stringify(FILES)};
      const folder = processScratch(${JSON.stringify(prefix)});
      writeFileSync(join(folder, 'kubeconfig-a'), 'secret');
      const held = scratchFolder('koala-files-test');
      writeFileSync(join(held, 'chart.tgz'), 'chart');
      console.log(folder);
      console.log(held);
    `);
    expect(ran.code).toBe(0);
    expect(ran.said).toHaveLength(2);
    expect(ran.said[0]).toContain(prefix);
    for (const folder of ran.said) expect(existsSync(folder)).toBe(false);
  });

  it('are gone once it ended by failing', async () => {
    const prefix = `koala-files-${randomUUID()}`;
    const ran = await ranToEnd(`
      import { processScratch } from ${JSON.stringify(FILES)};
      console.log(processScratch(${JSON.stringify(prefix)}));
      process.exitCode = 3;
    `);
    expect(ran.code).toBe(3);
    expect(existsSync(ran.said[0]!)).toBe(false);
  });

  it('are gone once it was killed, as soon as another process makes its own', async () => {
    const prefix = `koala-files-${randomUUID()}`;
    const killed = await ranToEnd(`
      import { processScratch } from ${JSON.stringify(FILES)};
      console.log(processScratch(${JSON.stringify(prefix)}));
      process.kill(process.pid, 'SIGKILL');
    `);
    expect(killed.code).toBe(null);
    expect(existsSync(killed.said[0]!)).toBe(true);
    const next = await ranToEnd(`
      import { processScratch } from ${JSON.stringify(FILES)};
      console.log(processScratch(${JSON.stringify(prefix)}));
    `);
    expect(next.code).toBe(0);
    expect(existsSync(killed.said[0]!)).toBe(false);
  });
});
