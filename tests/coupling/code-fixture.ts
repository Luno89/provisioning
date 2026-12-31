import { dirname, join, normalize } from 'node:path';
import type { RanRange } from './collect.js';
import type { Edge, Unit } from './graph.js';

export const unit = (id: string, file: string, name: string, extra: Partial<Unit> = {}): Unit => ({ id, file, name, line: 1, column: 1, start: 0, end: 0, inTest: false, ...extra });
export const site = (file: string, line: number) => ({ file, line, column: 5, start: 0, end: 0 });
export const importedAmong = (texts: Readonly<Record<string, string>>) => (from: string, specifier: string): string | undefined => {
  const at = normalize(join(dirname(from), specifier)).replace(/\.js$/, '.ts');
  return at in texts ? at : undefined;
};
export const ran = (count: number, fn: string): RanRange => ({ start: { line: 1, column: 1 }, end: { line: 10, column: 80 }, count, fn });

export const SAVE = 'apps/backend/src/projects/services/save.ts';
export const HELP = 'apps/backend/src/projects/lib/help.ts';
export const STORE = 'apps/backend/src/platform/lib/store.ts';
export const FAKE = 'apps/backend/src/platform/testing/fake-store.ts';

export const SAVE_CALLS_HELP: Edge = { from: 'save', site: site(SAVE, 2), to: ['help'], through: 'call' };
export const STORE_INSERTS: Edge = { from: 'store', site: site(STORE, 5), to: ['pkg:mongodb#Collection.insertOne'], through: 'dependency', path: ['mongodb', 'users', 'Collection.insertOne'] };
