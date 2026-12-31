import { ignore } from '@koala/engine-core/failures';
import type { Procedure } from '@koala/agent-engine/procedure';
import type { RunBudget } from '@koala/agent-engine';
import type { RunEffort } from '@koala/agent-engine/procedure';
import type { AgentRegistry } from './registry.js';
import { registryFor } from './run-registry.js';
import type { EndpointResolverOptions } from './endpoints.js';

export interface RunLimitsArgs {
  ownerId: string;
  agentSlug: string;
  procedure: Procedure;
  modelId?: string | undefined;
  copy?: string | undefined;
}

export interface RunLimits {
  modelKey: string;
  modelLabel: string;
  limits: RunBudget;
}

export const UNRESOLVED_MODEL = 'unresolved';

export interface EffortTrackerOptions {
  models: EndpointResolverOptions['models'];
  registry: Pick<AgentRegistry, 'agent' | 'ofRun'>;
  store: {
    save(effort: RunEffort): Promise<void>;
  };
}

export function createEffortTracker(options: EffortTrackerOptions) {
  return {
    async limits(args: RunLimitsArgs): Promise<RunLimits> {
      const reads = await registryFor(options.registry, args);
      const agent = await reads.agent(args.ownerId, args.agentSlug);
      const resolved = await options.models
        .resolveBaseUrl(args.ownerId, args.modelId ?? reads.copied?.modelOf(args.agentSlug),agent?.model?.endpointId ?? undefined)
        .catch(ignore('a run whose model cannot be resolved is told why when it chooses one; until then its limits are those of its procedure'));

      if (!resolved) return { modelKey: UNRESOLVED_MODEL, modelLabel: 'no model', limits: { ...args.procedure.budget } };

      return {
        modelKey: resolved.provider.id,
        modelLabel: resolved.provider.name,
        limits: { ...args.procedure.budget },
      };
    },

    async record(effort: RunEffort): Promise<void> {
      await options.store.save(effort);
    },
  };
}

export type EffortTracker = ReturnType<typeof createEffortTracker>;
