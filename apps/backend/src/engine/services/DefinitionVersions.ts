import { canonicalJson } from '@koala/engine-core/canonical';
import type { Persona } from '@koala/agent-engine';
import { definitionText, whatChanged, type Procedure } from '@koala/agent-engine/procedure';
import { contentNameOf, type Tx } from '../../platform/index.js';
import { agentContents, procedureContents, type DefinitionContents, type DefinitionKind, type DefinitionVersion, type SavedBy } from '../lib/definition-versions.js';
import type { EngineStore } from '../store.js';

export type VersionStore = Pick<EngineStore, 'addDefinitionVersion' | 'getDefinitionVersions' | 'getDefinitionHeads' | 'keepDefinitionContents' | 'getDefinitionContents'>;

export interface DefinitionRef {
  ownerId: string;
  kind: DefinitionKind;
  id: string;
}

export interface Standing {
  number: number;
  contents: DefinitionContents;
  mine: boolean;
}

export type VersionView = Omit<DefinitionVersion, 'ownerId' | 'kind' | 'id'>;

export interface OpenedVersion {
  name: string;
  version?: VersionView | undefined;
  contents: DefinitionContents;
}

export interface ComparedVersion {
  number?: number | undefined;
  name: string;
  text: string;
}

export interface Comparison {
  before: ComparedVersion;
  after: ComparedVersion;
  changed: string[];
}

export interface MovedOn {
  error: string;
  newest?: { number: number; name: string; mine: boolean } | undefined;
  since: VersionView[];
}

export interface DeletedDefinition {
  id: string;
  last: number;
  at: string;
}

export interface SaveFrom {
  by: SavedBy;
  from?: string | number | undefined;
  restores?: number | undefined;
}

const CONTENT_NAME = /^[0-9a-f]{64}$/;
const WHAT: Readonly<Record<DefinitionKind, string>> = { procedure: 'procedure', agent: 'agent' };

const viewOf = ({ ownerId: _ownerId, kind: _kind, id: _id, ...view }: DefinitionVersion): VersionView => view;
const idIn = (kind: DefinitionKind, contents: DefinitionContents): unknown => (kind === 'agent' ? contents.slug : contents.id);

export class DefinitionVersions {
  constructor(private readonly store: VersionStore, private readonly now: () => string = () => new Date().toISOString()) {}

  async list(of: DefinitionRef, tx?: Tx): Promise<VersionView[]> {
    return (await this.store.getDefinitionVersions(of.ownerId, of.kind, of.id, tx)).map(viewOf);
  }

  async open(of: DefinitionRef, which: string): Promise<OpenedVersion | undefined> {
    const versions = await this.list(of);
    const version = versions.find((one) => (CONTENT_NAME.test(which) ? one.name === which : String(one.number) === which));
    const name = version?.name ?? (CONTENT_NAME.test(which) ? which : undefined);
    const kept = name ? await this.store.getDefinitionContents(of.ownerId, name) : undefined;
    if (!name || !kept || kept.kind !== of.kind) return undefined;
    const contents = JSON.parse(kept.contents) as DefinitionContents;
    if (!version && idIn(of.kind, contents) !== of.id) return undefined;
    return { name, ...(version ? { version } : {}), contents };
  }

  async compare(of: DefinitionRef, before: string, after: string): Promise<Comparison | undefined> {
    const [older, newer] = await Promise.all([this.open(of, before), this.open(of, after)]);
    if (!older || !newer) return undefined;
    const side = (one: OpenedVersion): ComparedVersion => ({ ...(one.version ? { number: one.version.number } : {}), name: one.name, text: definitionText(of.kind, one.contents) });
    return { before: side(older), after: side(newer), changed: whatChanged(of.kind, older.contents, newer.contents) };
  }

  async deleted(ownerId: string, kind: DefinitionKind, there: ReadonlySet<string>): Promise<DeletedDefinition[]> {
    return (await this.store.getDefinitionHeads(ownerId, kind))
      .filter((head) => !there.has(head.id))
      .map(({ id, last, at }) => ({ id, last, at }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async keepContents(of: Pick<DefinitionRef, 'ownerId' | 'kind'>, contents: DefinitionContents, tx?: Tx): Promise<string> {
    const name = contentNameOf(contents);
    await this.store.keepDefinitionContents({ ownerId: of.ownerId, kind: of.kind, name, contents: canonicalJson(contents) }, tx);
    return name;
  }

  async keepAsItStands(of: DefinitionRef, standing: Standing, tx: Tx): Promise<string> {
    const name = await this.keepContents(of, standing.contents, tx);
    if (standing.mine) {
      const [newest] = await this.list(of, tx);
      if (newest?.name !== name) await this.store.addDefinitionVersion({ ...of, name, at: this.now(), by: { kind: 'kept' }, changed: [] }, standing.number - 1, tx);
    }
    return name;
  }

  async add(of: DefinitionRef, contents: DefinitionContents, how: Pick<SaveFrom, 'by' | 'restores'>, standing: Standing | undefined, tx: Tx): Promise<VersionView> {
    const from = standing ? await this.keepAsItStands(of, standing, tx) : undefined;
    const name = await this.keepContents(of, contents, tx);
    return viewOf(await this.store.addDefinitionVersion({
      ...of,
      name,
      at: this.now(),
      by: how.by,
      ...(from ? { from } : {}),
      ...(how.restores !== undefined ? { restores: how.restores } : {}),
      changed: whatChanged(of.kind, standing && !('unreadable' in standing.contents) ? standing.contents : undefined, contents),
    }, standing?.number ?? 0, tx));
  }

  async movedOn(of: DefinitionRef, shown: Standing | undefined, from: string | number | undefined, tx: Tx): Promise<MovedOn | undefined> {
    const name = shown ? contentNameOf(shown.contents) : undefined;
    if (typeof from === 'number' ? shown?.number === from : name === from) return undefined;
    const versions = await this.list(of, tx);
    if (!shown || !name) return { error: 'Your copy was deleted since you opened it. Nothing of yours was saved.', since: [] };
    const newest = { number: shown.number, name, mine: shown.mine };
    if (from === undefined) return { error: `Say which version you edited: version ${shown.number} is the newest. Nothing of yours was saved.`, newest, since: [] };
    return { error: `This ${WHAT[of.kind]} was saved again since the version you edited: version ${shown.number} is the newest. Nothing of yours was saved.`, newest, since: savedSince(versions, from) };
  }

  async alreadySaved(of: DefinitionRef, shown: Standing | undefined, contents: DefinitionContents, how: SaveFrom, tx: Tx): Promise<VersionView | undefined> {
    const [newest, before] = await this.list(of, tx);
    if (!shown || !newest || newest.name !== contentNameOf(contents) || newest.name !== contentNameOf(shown.contents)) return undefined;
    if (canonicalJson(newest.by) !== canonicalJson(how.by) || newest.restores !== how.restores) return undefined;
    return newest.from === (typeof how.from === 'number' && before?.number === how.from ? before.name : how.from) ? newest : undefined;
  }
}

export interface RunContentNames {
  procedure: string;
  agent: string;
}

export interface RunVersions {
  keep(ownerId: string, run: { agent: Persona; asSaved: Procedure }): Promise<RunContentNames>;
}

export function runVersionsFor(store: VersionStore): RunVersions {
  const versions = new DefinitionVersions(store);
  return {
    async keep(ownerId, run) {
      const [procedure, agent] = await Promise.all([
        versions.keepContents({ ownerId, kind: 'procedure' }, procedureContents(run.asSaved)),
        versions.keepContents({ ownerId, kind: 'agent' }, agentContents(run.agent)),
      ]);
      return { procedure, agent };
    },
  };
}

function savedSince(versions: readonly VersionView[], from: string | number): VersionView[] {
  if (typeof from === 'number') return versions.filter((version) => version.number > from);
  const since: VersionView[] = [];
  for (const version of versions) {
    if (version.name === from) break;
    since.push(version);
    if (version.from === from) break;
  }
  return since;
}
