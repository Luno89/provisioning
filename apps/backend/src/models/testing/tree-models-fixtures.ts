import type { PlacedNode, Procedure } from '@koala/agent-engine/procedure';
import type { ChosenMachine } from '../../machines/index.js';
import type { ModelProvider } from '../lib/model-registry.js';
import type { TreeAgent } from '../lib/tree-models.js';

const node = (id: string, kind: string, settings: Record<string, unknown> = {}): PlacedNode =>
  ({ id, kind, settings, position: [0, 0] }) as unknown as PlacedNode;
export const proc = (nodes: PlacedNode[]): Procedure => ({ id: 'p', name: 'p', describe: '', nodes, groups: [] }) as unknown as Procedure;

export const treeAgents: Record<string, TreeAgent> = {
  grove: { slug: 'grove', name: 'Grove', procedure: proc([node('work', 'fan-out', { agent: 'grove-leaf' }), node('judge', 'fan-out', { agent: 'leaf-judge' }), node('plan', 'fan-out', { agent: 'planner' })]) },
  'grove-leaf': { slug: 'grove-leaf', name: 'Grove leaf', procedure: proc([node('do', 'delegate', { agent: 'executor' })]) },
  executor: { slug: 'executor', name: 'Executor', describe: 'Does the tasks', endpointId: 'tabby', procedure: proc([node('where', 'where-it-runs'), node('m', 'call-model')]) },
  'leaf-judge': { slug: 'leaf-judge', name: 'Leaf judge', procedure: proc([node('m', 'choose-model'), node('c', 'call-model')]) },
  planner: { slug: 'planner', name: 'Planner', endpointId: 'machine:dev-1:gemini', procedure: proc([node('m', 'call-model')]) },
};

export const treeProviders = [{ id: 'tabby', name: 'Tabby' }, { id: 'vllm', name: 'vLLM' }] as ModelProvider[];

export const treeMachinesOf = async (owner: string): Promise<readonly (ChosenMachine & { id: string })[]> => (owner === 'u1' ? [{
  id: 'dev-1',
  name: 'OZ-001',
  online: false,
  agentSignIns: {},
  agents: [
    { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found' },
    { id: 'gemini', title: 'Gemini CLI', state: 'not-answering', source: 'found', reason: 'Google refuses personal sign-ins' },
  ],
}] : []);
