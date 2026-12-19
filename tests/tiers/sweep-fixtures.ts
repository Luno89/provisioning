import { join, resolve } from 'node:path';

export const SWEEP_CHECKOUT = resolve(import.meta.dirname, '..', '..');
export const TSX = join(SWEEP_CHECKOUT, 'node_modules', '.bin', 'tsx');
export const sweepFixture = (name: string): string => join(import.meta.dirname, 'fixture-sweep', name);
