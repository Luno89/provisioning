import { v4 as uuidv4 } from 'uuid';
import { askedFrom, askedName, askedPlan } from '../lib/asked-work.js';
import { groveAgentOf } from '../lib/tree-types.js';
import type { Tree } from '../lib/trees.js';
import type { ProjectsStore } from '../store.js';
import type { PlanService } from './PlanService.js';
import { readyTree } from './tree-making.js';

export type AskedOutcome = { ok: true; tree: Tree } | { ok: false; status: 400 | 409 | 503; error: string };

export class AskedWorkService {
  constructor(private readonly deps: {
    store: Pick<ProjectsStore, 'getTreeTypes' | 'saveTree' | 'deleteTree' | 'savePlanProposal' | 'deletePlanProposal'>;
    plans: Pick<PlanService, 'approve'>;
    agentRuns: (ownerId: string, agent: string) => Promise<boolean>;
  }) {}

  async ask(ownerId: string, raw: Record<string, unknown>): Promise<AskedOutcome> {
    const asked = askedFrom(raw);
    if ('problem' in asked) return { ok: false, status: 400, error: asked.problem };
    const { question, ...kind } = asked;
    const ready = await readyTree(this.deps.store, ownerId, { ...kind, name: askedName(question), goal: question });
    if (!ready.ok) return { ok: false, status: 400, error: ready.error };
    const { tree, type } = ready;
    if (type.produces === 'service') return { ok: false, status: 400, error: `${type.label} is built and deployed from a repository, so it needs a project.` };
    const agent = groveAgentOf(type);
    if (!(await this.deps.agentRuns(ownerId, agent))) return { ok: false, status: 409, error: `${type.label} is worked by the agent "${agent}", which is not one of your agents or is switched off under Agents, Extensions.` };

    const planId = uuidv4();
    await this.deps.store.saveTree(tree);
    await this.deps.store.savePlanProposal({ id: planId, ownerId, status: 'proposed', plan: askedPlan({ treeId: tree.id, question, type }), createdAt: tree.createdAt, updatedAt: tree.createdAt });
    const begun = await this.deps.plans.approve(ownerId, planId);
    if (begun.ok) return { ok: true, tree };
    await this.deps.store.deletePlanProposal(ownerId, planId);
    await this.deps.store.deleteTree(tree.id);
    return { ok: false, status: 503, error: `Koala could not begin: ${begun.why ?? begun.error}. Nothing was kept, so you can ask again.` };
  }
}
