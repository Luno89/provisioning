import type { CommandRunner, Step, WaitOptions } from '@koala/provision';

export interface WorldContext {
  commands: CommandRunner;
  wait?: WaitOptions;
}

export interface StepRecord {
  description: string;
  place: Record<string, string>;
}

export type RemovableWhenAbsent = Step<WorldContext> & Required<Pick<Step<WorldContext>, 'remove'>>;

export type Description = (place: Record<string, string>) => RemovableWhenAbsent;

const descriptions = new Map<string, Description>();

export function registerDescription(id: string, describe: Description): void {
  if (descriptions.get(id) === describe) return;
  if (descriptions.has(id)) throw new Error(`a description ${id} is registered already; each description is registered once`);
  descriptions.set(id, describe);
}

export const descriptionOf = (id: string): Description | undefined => descriptions.get(id);

export function stepOf(record: StepRecord): RemovableWhenAbsent {
  const describe = descriptions.get(record.description);
  if (!describe) throw new Error(`no description ${record.description} is registered, so what a test run applied with it (${JSON.stringify(record.place)}) cannot be removed`);
  return describe(record.place);
}
