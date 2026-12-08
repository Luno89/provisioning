import type { Step } from '@koala/provision';
import { registerDescription, type WorldContext } from './registry.js';

export type DependencyStep<Ctx> = Step<Ctx> & Required<Pick<Step<Ctx>, 'check' | 'apply' | 'wipe' | 'remove'>>;

export interface Dependency<Place extends Record<string, string>, Ctx = WorldContext> {
  id: string;
  title: string;
  placeOf(raw: Readonly<Record<string, string>>): Place;
  step(place: Place): DependencyStep<Ctx>;
}

export function defineDependency<Place extends Record<string, string>>(dependency: Dependency<Place>): Dependency<Place> {
  registerDescription(dependency.id, (raw) => dependency.step(dependency.placeOf(raw)));
  return dependency;
}
