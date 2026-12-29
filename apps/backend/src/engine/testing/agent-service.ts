import type { Persona } from '@koala/agent-engine';
import { directoryFromDatabase } from '../../engine-host/registries/agent-directory.js';
import { seededProcedures } from '../../extensions/seeds.js';
import type { Database } from '../../platform/lib/db-interface.js';
import type { Principal } from '../../platform/index.js';
import { AgentService, type AgentServiceOptions, type SaveAgentOutcome } from '../services/AgentService.js';
import { ENGINE_TOOL_SEEDS } from '../wiring/engine-tool-seeds.js';
import { byPerson } from './procedure-service.js';

export const agentServiceOn = (db: Database, over: Partial<AgentServiceOptions> & { now?: () => string } = {}): AgentService => {
  const { now, ...options } = over;
  return new AgentService({
    agents: directoryFromDatabase(db, now ? { now } : {}),
    tools: async () => [...ENGINE_TOOL_SEEDS],
    procedures: async () => seededProcedures(),
    ...options,
  });
};

export const saveAgent = async (agents: AgentService, ownerId: string, agent: Persona, granter?: Principal): Promise<SaveAgentOutcome> => {
  const shown = await agents.get(ownerId, agent.slug);
  return agents.save(ownerId, agent, { by: byPerson(ownerId), ...(shown ? { from: shown.contentName } : {}) }, granter);
};
