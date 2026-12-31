import { existsSync } from 'node:fs';
import { VitestSnapshotEnvironment } from 'vitest/runtime';
import { SAID_AT_ONCE } from '../../lib/at-once.js';

const { filepath } = (globalThis as unknown as { __vitest_worker__: { ctx: { files: Array<{ filepath: string }> } } }).__vitest_worker__.ctx.files[0]!;

if (filepath.endsWith(`/${process.env.FIXTURE_LATE!}.runs.ts`)) {
  const told = new Promise<void>((done) => {
    const heard = (message: unknown): void => {
      if (!JSON.stringify(message).includes('onCancel')) return;
      process.off('message', heard);
      done();
    };
    process.on('message', heard);
  });
  if (!existsSync(process.env[SAID_AT_ONCE]!)) await told;
}

export default new VitestSnapshotEnvironment();
