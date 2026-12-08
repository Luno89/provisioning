import type { CommandRunner, Step, WaitOptions } from '@koala/provision';

export interface WorldContext {
  commands: CommandRunner;
  wait?: WaitOptions;
}

export interface StepRecord {
  description: string;
  module: string;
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

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function describedBy(record: Pick<StepRecord, 'description' | 'module'>): Promise<Description | undefined> {
  const known = descriptions.get(record.description);
  if (known || !record.module) return known;
  try {
    await import(record.module);
  } catch (err) {
    throw new Error(`naming its module ${record.module}, which cannot be loaded (${messageOf(err)})`, { cause: err });
  }
  return descriptions.get(record.description);
}

export async function stepOf(record: StepRecord): Promise<RemovableWhenAbsent> {
  let describe: Description | undefined;
  try {
    describe = await describedBy(record);
  } catch (err) {
    throw new Error(`what a test run applied with ${record.description} (${JSON.stringify(record.place)}), ${messageOf(err)}, cannot be removed`, { cause: err });
  }
  if (!describe) throw new Error(`no description ${record.description} is registered, so what a test run applied with it (${JSON.stringify(record.place)}) cannot be removed`);
  return describe(record.place);
}
