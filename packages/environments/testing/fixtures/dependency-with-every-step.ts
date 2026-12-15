import { defineDependency } from '../../src/dependency.js';

export const withEveryStep = defineDependency({
  id: 'with-every-step',
  module: 'fixture',
  title: 'A dependency with every step',
  placeOf: (raw) => ({ folder: raw.folder ?? '' }),
  step: () => ({
    id: 'with-every-step',
    title: 'A dependency with every step',
    check: async () => ({ done: true }),
    apply: async () => undefined,
    wipe: async () => undefined,
    gone: async () => ({ done: true }),
    ended: async () => undefined,
    remove: async () => undefined,
  }),
});
