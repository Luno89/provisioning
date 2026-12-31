import type { ModelProvider } from '@koala/agent-engine';
import { ENGINE_TOOL_SEEDS } from '../../engine/index.js';
import type { Database } from '../../platform/lib/db-interface.js';
import { directoryFromDatabase } from '../registries/agent-directory.js';
import { createStoredAgentRegistry, type AgentRegistry } from '../registries/registry.js';

const provider = (id: string) => ({ id, name: id, source: 'endpoint', model: id, contextTokens: 32_000 }) as unknown as ModelProvider;

export function modelsStartingWith(model: string) {
  const chosen = { model };
  return {
    chosen,
    models: {
      route: async (_ownerId: string, modelId?: string | null) => ({ provider: provider(modelId ?? chosen.model) }),
      resolveBaseUrl: async (_ownerId: string, modelId?: string | null) => ({ provider: provider(modelId ?? chosen.model), baseUrl: 'http://models.test/v1' }),
    },
  };
}

export const registryWithCopies = (db: Database): AgentRegistry => createStoredAgentRegistry({
  agents: directoryFromDatabase(db),
  procedures: { list: (ownerId) => db.engine.getProcedures(ownerId) },
  tools: { list: async (ownerId) => [...ENGINE_TOOL_SEEDS, ...await db.engine.getEngineTools(ownerId)] },
  copies: { contents: db.engine },
});
