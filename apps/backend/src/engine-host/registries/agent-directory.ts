import {
  grantChanges,
  handOffsShippedBy,
  kindOfGrant,
  sourcedTools,
  visibleAgents,
  withGrants,
  type GrantKind,
  type Need,
  type Persona,
  type PersonaRecord,
  type SourcedTool,
  type ToolGrant,
} from '@koala/agent-engine';
import type { DefinitionHead, HiddenVocabulary, MovedOn, SavedBy, SaveFrom, Standing } from '../../engine/index.js';
import { agentContents, agentRecordOf, DefinitionVersions, numberOf } from '../../engine/index.js';
import { contentNameOf, type Database, type Tx } from '../../platform/index.js';
import { seededGrants, seededPersonas } from '../../extensions/seeds.js';

export interface AgentRecordStore {
  list(ownerId: string, tx?: Tx): Promise<PersonaRecord[]>;
}

export interface ToolGrantStore {
  list(ownerId: string, tx?: Tx): Promise<ToolGrant[]>;
  save(grant: ToolGrant & { ownerId: string }, tx?: Tx): Promise<void>;
  remove(ownerId: string, agent: string, tool: string, kind?: GrantKind | undefined, tx?: Tx): Promise<void>;
  removeAll(ownerId: string, of: { agent?: string; tool?: string; kind?: GrantKind | undefined }, tx?: Tx): Promise<number>;
}

export interface AgentReadOptions {
  withHidden?: boolean | undefined;
}

export interface GrantMeta {
  why?: string | undefined;
  proposalId?: string | undefined;
}

export interface SourcedAgents {
  agents: Persona[];
  sources: Record<string, SourcedTool[]>;
  serverSources: Record<string, SourcedTool[]>;
  handOffSources: Record<string, SourcedTool[]>;
}

export type KeptAgent = { kept: true; unchanged?: true } | { kept: false; movedOn: MovedOn };

export interface AgentDirectory {
  agents(ownerId: string, options?: AgentReadOptions): Promise<Persona[]>;
  sourced(ownerId: string, options?: AgentReadOptions): Promise<SourcedAgents>;
  versions(): DefinitionVersions;
  save(ownerId: string, agent: Persona, how: SaveFrom): Promise<KeptAgent>;
  remove(ownerId: string, slug: string): Promise<boolean>;
  setTools(ownerId: string, slug: string, wanted: readonly string[], meta?: GrantMeta): Promise<boolean>;
  setServers(ownerId: string, slug: string, wanted: readonly string[], meta?: GrantMeta): Promise<boolean>;
  renameServer(ownerId: string, from: string, to: string): Promise<number>;
  forgetServer(ownerId: string, name: string): Promise<number>;
  forgetTool(ownerId: string, tool: string): Promise<number>;
  keepAsTheyStand(ownerId: string): Promise<number>;
}

export interface AgentWrites {
  versions: DefinitionVersions;
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
  records: {
    save(record: PersonaRecord, tx: Tx): Promise<void>;
    remove(ownerId: string, slug: string, tx: Tx): Promise<void>;
  };
}

export interface AgentDirectoryOptions {
  records: AgentRecordStore;
  grants: ToolGrantStore;
  heads: (ownerId: string, tx?: Tx) => Promise<DefinitionHead[]>;
  writes: AgentWrites;
  hidden?: ((ownerId: string) => Promise<HiddenVocabulary>) | undefined;
  builtIn?: (() => readonly PersonaRecord[]) | undefined;
  shipped?: (() => readonly ToolGrant[]) | undefined;
  now?: (() => string) | undefined;
  onChanged?: ((ownerId: string) => void) | undefined;
  stepNeeds?: ((ownerId: string, procedureId: string) => Promise<Need[]>) | undefined;
}

interface Told {
  how?: Pick<SaveFrom, 'by' | 'restores'> | undefined;
  saved?: string | undefined;
  removed?: string | undefined;
}

const theOwner = (ownerId: string): SavedBy => ({ kind: 'person', id: ownerId });

export function createAgentDirectory(options: AgentDirectoryOptions): AgentDirectory {
  const builtIn = options.builtIn ?? seededPersonas;
  const shippedAll = (): ToolGrant[] => [...(options.shipped ?? seededGrants)(), ...handOffsShippedBy(builtIn())];
  const now = options.now ?? (() => new Date().toISOString());

  const { writes } = options;

  const view = async (ownerId: string, read: AgentReadOptions = {}, tx?: Tx) => {
    const hidden = !read.withHidden && options.hidden ? await options.hidden(ownerId) : undefined;
    const shown = (slug: string) => !hidden?.agents.has(slug);
    const records = [
      ...builtIn().filter((record) => shown(record.slug)),
      ...(await options.records.list(ownerId, tx)).filter((record) => record.ownerId !== undefined && shown(record.slug)),
    ];
    const usable = (grant: ToolGrant) => kindOfGrant(grant) === 'server' || !hidden?.tools.has(grant.tool);
    const heads = new Map((await options.heads(ownerId, tx)).map((head) => [head.id, head]));
    const numbered = (agent: Persona): Persona => {
      const head = heads.get(agent.slug);
      return head && head.name === contentNameOf(agentContents(agent)) ? { ...agent, version: String(head.last) } : agent;
    };
    const shipped = shippedAll().filter(usable);
    const person = (await options.grants.list(ownerId, tx)).filter(usable);
    return { records, shipped, person, agents: withGrants(records, shipped, person).map(numbered) };
  };

  const standing = async (ownerId: string, tx: Tx): Promise<Map<string, Standing>> => {
    const { agents, person } = await view(ownerId, { withHidden: true }, tx);
    const touched = new Set(person.map((grant) => grant.agent));
    return new Map(visibleAgents(agents, ownerId).map((agent) => [
      agent.slug,
      { number: numberOf(agent.version), contents: agentContents(agent), mine: agent.ownerId !== undefined || touched.has(agent.slug) },
    ]));
  };

  const keepingVersions = async <T>(tx: Tx, ownerId: string, told: Told, work: () => Promise<T>): Promise<T> => {
    const { versions, records } = writes;
    const before = await standing(ownerId, tx);
    const removed = told.removed === undefined ? undefined : before.get(told.removed);
    if (told.removed !== undefined && removed) await versions.keepAsItStands({ ownerId, kind: 'agent', id: told.removed }, removed, tx);
    const result = await work();
    const rows = new Map((await options.records.list(ownerId, tx)).filter((row) => row.ownerId === ownerId).map((row) => [row.slug, row]));
    for (const [slug, after] of await standing(ownerId, tx)) {
      if (slug === told.removed) continue;
      const was = before.get(slug);
      if (slug !== told.saved && was && contentNameOf(was.contents) === contentNameOf(after.contents)) continue;
      const version = await versions.add({ ownerId, kind: 'agent', id: slug }, after.contents, told.how ?? { by: theOwner(ownerId) }, was, tx);
      const row = rows.get(slug);
      if (row) await records.save({ ...agentRecordOf(row), version: String(version.number) }, tx);
    }
    return result;
  };

  const change = async <T>(ownerId: string, changed: (result: T) => boolean, work: (tx: Tx) => Promise<T>, told: Told = {}): Promise<T> => {
    const result = await writes.transaction((tx) => keepingVersions(tx, ownerId, told, () => work(tx)));
    if (changed(result)) options.onChanged?.(ownerId);
    return result;
  };
  const some = (count: number): boolean => count > 0;

  const setGranted = async (tx: Tx, ownerId: string, slug: string, wanted: readonly string[], kind: GrantKind, meta: GrantMeta = {}): Promise<boolean> => {
    const changes = grantChanges(slug, wanted, shippedAll(), await options.grants.list(ownerId, tx), kind);
    const at = now();
    const extra = { ...(meta.why ? { why: meta.why } : {}), ...(meta.proposalId ? { proposalId: meta.proposalId } : {}), ...(kind === 'tool' ? {} : { kind }) };
    for (const tool of changes.drop) await options.grants.remove(ownerId, slug, tool, kind, tx);
    for (const tool of changes.grant) await options.grants.save({ ownerId, agent: slug, tool, grantedAt: at, ...extra }, tx);
    for (const tool of changes.revoke) await options.grants.save({ ownerId, agent: slug, tool, revoked: true, grantedAt: at, ...extra }, tx);
    return changes.grant.length + changes.revoke.length + changes.drop.length > 0;
  };

  const forget = (ownerId: string, of: { tool: string; kind: GrantKind }): Promise<number> =>
    change(ownerId, some, (tx) => options.grants.removeAll(ownerId, of, tx));

  const sameDefinition = (one: PersonaRecord, other: PersonaRecord): boolean => {
    const bare = (record: PersonaRecord) => contentNameOf(agentContents({ ...agentRecordOf(record), tools: [] }));
    return bare(one) === bare(other);
  };

  const withNeeds = async (ownerId: string, agents: Persona[]): Promise<Persona[]> => {
    if (!options.stepNeeds) return agents;
    const byProcedure = new Map<string, Promise<Need[]>>();
    const needsOf = (procedure: string) => {
      if (!byProcedure.has(procedure)) {
        byProcedure.set(procedure, options.stepNeeds!(ownerId, procedure).catch((err: unknown): Need[] => {
          console.warn(`[agents] what the steps of ${procedure} need could not be read, so its agents are listed without it: ${(err as Error).message}`);
          return [];
        }));
      }
      return byProcedure.get(procedure)!;
    };
    return Promise.all(agents.map(async (agent) => {
      const needsFrom = agent.procedure ? await needsOf(agent.procedure) : [];
      return needsFrom.length ? { ...agent, needs: [...new Set(needsFrom.map((need) => need.name))].sort(), needsFrom } : agent;
    }));
  };

  return {
    async agents(ownerId, read) {
      return withNeeds(ownerId, (await view(ownerId, read)).agents);
    },

    async sourced(ownerId, read) {
      const { records, shipped, person, agents } = await view(ownerId, read);
      const sources: Record<string, SourcedTool[]> = {};
      const serverSources: Record<string, SourcedTool[]> = {};
      const handOffSources: Record<string, SourcedTool[]> = {};
      for (const record of records) {
        sources[record.slug] ??= sourcedTools(record.slug, shipped, person);
        serverSources[record.slug] ??= sourcedTools(record.slug, shipped, person, 'server');
        handOffSources[record.slug] ??= sourcedTools(record.slug, shipped, person, 'agent');
      }
      return { agents: await withNeeds(ownerId, agents), sources, serverSources, handOffSources };
    },

    versions: () => writes.versions,

    async save(ownerId, agent, how) {
      const { versions, transaction, records } = writes;
      const of = { ownerId, kind: 'agent' as const, id: agent.slug };
      const outcome = await transaction(async (tx): Promise<KeptAgent> => {
        const shown = (await standing(ownerId, tx)).get(agent.slug);
        if (await versions.alreadySaved(of, shown, agentContents(agent), how, tx)) return { kept: true };
        const movedOn = await versions.movedOn(of, shown, how.from, tx);
        if (movedOn) return { kept: false, movedOn };
        if (shown && contentNameOf(shown.contents) === contentNameOf(agentContents(agent))) return { kept: true, unchanged: true };
        const shippedAs = builtIn().find((record) => record.slug === agent.slug);
        await keepingVersions(tx, ownerId, { how, saved: agent.slug }, async () => {
          if (shippedAs && sameDefinition(shippedAs, agent)) await records.remove(ownerId, agent.slug, tx);
          else await records.save(agentRecordOf({ ...agent, ownerId }), tx);
          await setGranted(tx, ownerId, agent.slug, agent.tools, 'tool');
          await setGranted(tx, ownerId, agent.slug, agent.servers ?? [], 'server');
          await setGranted(tx, ownerId, agent.slug, agent.agents ?? [], 'agent');
        });
        return { kept: true };
      });
      if (outcome.kept && !outcome.unchanged) options.onChanged?.(ownerId);
      return outcome;
    },

    remove: (ownerId, slug) => change(ownerId, (removed) => removed, async (tx) => {
      if (!(await options.records.list(ownerId, tx)).some((row) => row.ownerId === ownerId && row.slug === slug)) return false;
      await writes.records.remove(ownerId, slug, tx);
      await options.grants.removeAll(ownerId, { agent: slug }, tx);
      await options.grants.removeAll(ownerId, { tool: slug, kind: 'agent' }, tx);
      return true;
    }, { removed: slug }),

    setTools: (ownerId, slug, wanted, meta) => change(ownerId, (changed) => changed, (tx) => setGranted(tx, ownerId, slug, wanted, 'tool', meta)),

    setServers: (ownerId, slug, wanted, meta) => change(ownerId, (changed) => changed, (tx) => setGranted(tx, ownerId, slug, wanted, 'server', meta)),

    renameServer: (ownerId, from, to) => change(ownerId, some, async (tx) => {
      const moving = (await options.grants.list(ownerId, tx)).filter((grant) => kindOfGrant(grant) === 'server' && grant.tool === from);
      for (const grant of moving) {
        await options.grants.remove(ownerId, grant.agent, from, 'server', tx);
        await options.grants.save({ ...grant, ownerId, tool: to }, tx);
      }
      return moving.length;
    }),

    forgetServer: (ownerId, name) => forget(ownerId, { tool: name, kind: 'server' }),

    forgetTool: (ownerId, tool) => forget(ownerId, { tool, kind: 'tool' }),

    keepAsTheyStand: (ownerId) => writes.transaction(async (tx) => {
      const mine = [...await standing(ownerId, tx)].filter(([, one]) => one.mine);
      for (const [slug, one] of mine) await writes.versions.keepAsItStands({ ownerId, kind: 'agent', id: slug }, one, tx);
      return mine.length;
    }),
  };
}

export type AgentDatabase = Pick<Database, 'transaction' | 'engine'>;
export type AgentDirectoryExtras = Omit<AgentDirectoryOptions, 'records' | 'grants' | 'heads' | 'writes'>;

export function directoryFromDatabase(db: AgentDatabase, extra: AgentDirectoryExtras = {}): AgentDirectory {
  return createAgentDirectory({
    records: { list: (ownerId, tx) => db.engine.getEnginePersonas(ownerId, tx) },
    grants: grantStoreFrom(db.engine),
    heads: (ownerId, tx) => db.engine.getDefinitionHeads(ownerId, 'agent', tx),
    writes: {
      versions: new DefinitionVersions(db.engine, extra.now),
      transaction: (work) => db.transaction(work),
      records: {
        save: (record, tx) => db.engine.saveEnginePersona(record, tx),
        remove: (ownerId, slug, tx) => db.engine.deleteEnginePersona(ownerId, slug, tx),
      },
    },
    ...extra,
  });
}

export function grantStoreFrom(db: Pick<Database['engine'], 'getToolGrants' | 'saveToolGrant' | 'deleteToolGrant' | 'deleteToolGrantsFor'>): ToolGrantStore {
  return {
    list: (ownerId, tx) => db.getToolGrants(ownerId, tx),
    save: (grant, tx) => db.saveToolGrant(grant, tx),
    remove: (ownerId, agent, tool, kind, tx) => db.deleteToolGrant(ownerId, agent, tool, kind, tx),
    removeAll: (ownerId, of, tx) => db.deleteToolGrantsFor(ownerId, of, tx),
  };
}
