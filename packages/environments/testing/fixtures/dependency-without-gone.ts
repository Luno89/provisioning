import { defineDependency } from '../../src/dependency.js';

export const withoutGone = defineDependency({
  id: 'without-gone',
  module: 'fixture',
  title: 'A dependency that cannot say what it wiped is gone',
  placeOf: (raw) => ({ folder: raw.folder ?? '' }),
  step: () => ({
    id: 'without-gone',
    title: 'A dependency that cannot say what it wiped is gone',
    check: async () => ({ done: true }),
    apply: async () => undefined,
    wipe: async () => undefined,
    ended: async () => undefined,
    remove: async () => undefined,
  }),
});
