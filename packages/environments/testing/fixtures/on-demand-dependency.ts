import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { registerDescription } from '../../src/registry.js';

registerDescription('on-demand-file', (place) => ({
  id: `on-demand-file-${place.name ?? ''}`,
  title: `the file a dependency loaded on demand made, ${place.path ?? ''}`,
  check: async () => (existsSync(place.path ?? '') ? { done: true } : { done: false, why: `${place.path ?? ''} is not made` }),
  async apply() { throw new Error('only removed in this test'); },
  async remove(_ctx, progress) {
    await rm(place.path ?? '', { force: true });
    progress.line(`removed ${place.path ?? ''}`);
  },
}));
