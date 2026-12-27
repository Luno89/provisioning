import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONCEPTS } from '../coupling/concepts.js';
import { touchesIn } from '../coupling/flows.js';
import { repoGraph } from '../coupling/repo-graph.js';
import { DECISIONS } from './decisions.js';
import { driftOf, type Finding } from './drift.js';
import { traceStep, type StepTrace } from './trace.js';
import { V1_FLOWS } from './v1-flows.js';

const PLANS_DIR = 'docs/plans';
const RULES_DIR = '.claude/rules';

export interface Drift {
  commit: string;
  traces: Map<string, StepTrace>;
  findings: Finding[];
}

export async function currentDrift(root: string): Promise<Drift> {
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const sourceOf = (file: string): string | undefined => {
    const path = join(root, file);
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  };
  const graph = repoGraph(root, undefined, { withinFiles: true, handOffs: true });
  const touches = touchesIn(graph, sourceOf, CONCEPTS);
  const traces = new Map(V1_FLOWS.flatMap((flow) => flow.steps).map((step) => [step.id, traceStep(graph, step, CONCEPTS.map((concept) => concept.id), touches)]));
  return { commit: git('rev-parse', '--short=9', 'HEAD'), traces, findings: driftOf({ flows: V1_FLOWS, decisions: DECISIONS, traces, sourceOf, plans: writingsIn(root) }) };
}

export function writingsIn(root: string): Array<{ file: string; text: string }> {
  const markdownIn = (dir: string): string[] =>
    existsSync(join(root, dir))
      ? readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.md')).sort().map((name) => `${dir}/${name}`)
      : [];
  return ['CLAUDE.md', ...markdownIn(RULES_DIR), ...markdownIn(PLANS_DIR)].map((file) => ({ file, text: readFileSync(join(root, file), 'utf8') }));
}
