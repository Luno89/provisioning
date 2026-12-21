import type { Database } from '../../platform/index.js';
import type { RunningRecords } from '../../infrastructure/index.js';
import type { Level2Service } from '../../checks/index.js';
import type { AgentDirectory } from '../../engine-host/registries/agent-directory.js';

export interface RunningRecordsDeps {
  db: Pick<Database, 'projects' | 'engine' | 'releases'>;
  checks: () => Pick<Level2Service, 'list'> | undefined;
  agents: Pick<AgentDirectory, 'agents'>;
}

export const runningRecordsOf = (deps: RunningRecordsDeps) => async (ownerId: string): Promise<RunningRecords> => {
  const checks = deps.checks();
  if (!checks) throw new Error('the checks are not wired yet');
  const { db } = deps;
  const [trees, projects, conversations, checkRuns, releases, agents] = await Promise.all([
    db.projects.getTrees(), db.projects.getProjects(), db.engine.getConversations(), checks.list(ownerId), db.releases.getOdooReleases(ownerId), deps.agents.agents(ownerId),
  ]);
  return {
    trees: trees.filter((entry) => entry.ownerId === ownerId),
    projects: projects.filter((entry) => entry.ownerId === ownerId),
    conversations: conversations.filter((entry) => entry.ownerId === ownerId),
    checkRuns: checkRuns.map((run) => ({ id: run.id, trigger: run.trigger as { kind?: string; agents?: string[] } | undefined, finished: run.finished, scenarios: run.scenarios })),
    releases,
    agentName: (slug) => agents.find((agent) => agent.slug === slug)?.name,
  };
};
