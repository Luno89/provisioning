import type ts from 'typescript';
import type { TemporalWorld } from './temporal-edges.js';

export interface BuiltWorld { program: ts.Program; world: TemporalWorld }

export const NO_BUILT_WORLD = "the workflows' Temporal world was not built for this file: the layer's temporal-world setup (apps/backend/vitest.world-setup.ts) builds the program over the workflow and worker files before the file's tests, so no hook waits on it";

let built: BuiltWorld | undefined;

export const keepBuiltWorld = (world: BuiltWorld): void => {
  built = world;
};

export function builtWorld(): BuiltWorld {
  if (!built) throw new Error(NO_BUILT_WORLD);
  return built;
}
