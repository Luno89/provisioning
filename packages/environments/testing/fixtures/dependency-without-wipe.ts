import { defineDependency } from '../../src/dependency.js';

export const withoutWipe = defineDependency({
  id: 'without-wipe',
  module: 'fixture',
  title: 'A dependency that cannot be wiped',
  placeOf: (raw) => ({ folder: raw.folder ?? '' }),
  step: () => ({
    id: 'without-wipe',
    title: 'A dependency that cannot be wiped',
    check: async () => ({ done: true }),
    apply: async () => undefined,
    gone: async () => ({ done: true }),
    ended: async () => undefined,
    remove: async () => undefined,
  }),
});
