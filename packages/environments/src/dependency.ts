import type { Step } from '@koala/provision';
import { registerDescription, type StepRecord, type WorldContext } from './registry.js';

export type DependencyStep = Step<WorldContext> & Required<Pick<Step<WorldContext>, 'check' | 'apply' | 'wipe' | 'gone' | 'ended' | 'remove'>>;

export interface Dependency<Place extends Record<string, string>> {
  id: string;
  module: string;
  title: string;
  placeOf(raw: Readonly<Record<string, string>>): Place;
  step(place: Place): DependencyStep;
}

export function defineDependency<Place extends Record<string, string>>(dependency: Dependency<Place>): Dependency<Place> {
  registerDescription(dependency.id, (raw) => dependency.step(dependency.placeOf(raw)), dependency.module);
  return dependency;
}

export const recordOf = <Place extends Record<string, string>>(dependency: Dependency<Place>, place: Place): StepRecord => ({ description: dependency.id, module: dependency.module, place });
