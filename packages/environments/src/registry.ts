import type { CommandRunner, Probing, Step } from '@koala/provision';

export interface WorldContext {
  commands: CommandRunner;
  probing?: Probing;
}

export interface StepRecord {
  description: string;
  module: string;
  place: Record<string, string>;
}

export type RemovableWhenAbsent = Step<WorldContext> & Required<Pick<Step<WorldContext>, 'remove'>>;

export type Description = (place: Record<string, string>) => RemovableWhenAbsent;

interface Registered { describe: Description; module?: string }

const DESCRIPTIONS = Symbol.for('koala.descriptions');

type Holder = Record<typeof DESCRIPTIONS, Map<string, Registered> | undefined>;

const descriptions = (): Map<string, Registered> => ((globalThis as unknown as Holder)[DESCRIPTIONS] ??= new Map<string, Registered>());

export function registerDescription(id: string, describe: Description, module?: string): void {
  const known = descriptions().get(id);
  if (known && (known.describe === describe || (module !== undefined && known.module === module))) return;
  if (known) throw new Error(`a description ${id} is registered already; each description is registered once`);
  descriptions().set(id, module === undefined ? { describe } : { describe, module });
}

export const descriptionOf = (id: string): Description | undefined => descriptions().get(id)?.describe;

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export const DEPENDENCY_MODULES = '@koala/environments/';

const DEPENDENCY_MODULE = /^@koala\/environments\/[a-z0-9-]+(\/[a-z0-9-]+)*$/;

export class RecordRefused extends Error {
  constructor(why: string, readonly remedy: string, options?: ErrorOptions) {
    super(why, options);
    this.name = 'RecordRefused';
  }
}

export async function describedBy(record: Pick<StepRecord, 'description' | 'module'>): Promise<Description | undefined> {
  if (!record.module) throw new RecordRefused('naming no module, so the dependency it was applied with is not known', 'remove');
  if (!DEPENDENCY_MODULE.test(record.module)) throw new RecordRefused(`naming its module ${record.module}, which is not one of ${DEPENDENCY_MODULES.slice(0, -1)}' dependency modules, so it is not loaded`, 'remove');
  const known = descriptionOf(record.description);
  if (known) return known;
  try {
    await import(record.module);
  } catch (err) {
    throw new RecordRefused(`naming its module ${record.module}, which cannot be loaded (${messageOf(err)})`, `run from a checkout that has ${record.module}, or remove`, { cause: err });
  }
  return descriptionOf(record.description);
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
