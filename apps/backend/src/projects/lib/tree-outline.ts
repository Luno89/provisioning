import type { Branch, Leaf } from './leaves.js';
import { outlinedPoints } from './points.js';
import type { Task } from './tasks.js';
import type { Tree } from './trees.js';
import { byRank } from './work-order.js';

export type OutlineTree = Pick<Tree, 'id' | 'name' | 'type' | 'goal'> & Partial<Pick<Tree, 'version'>>;
export type OutlineBranch = Pick<Branch, 'id' | 'treeId' | 'title'> & Partial<Pick<Branch, 'priority' | 'createdAt'>>;
export type OutlineLeaf = Pick<Leaf, 'id' | 'branchId' | 'title' | 'body' | 'status' | 'dependsOn'> & Partial<Pick<Leaf, 'priority' | 'points' | 'createdAt'>>;
export type OutlineTask = Pick<Task, 'leafId' | 'status'>;

export const MAX_OUTLINE_LEAVES = 60;

export function treeOutline(
  tree: OutlineTree,
  branches: readonly OutlineBranch[],
  leaves: readonly OutlineLeaf[],
  tasks: readonly OutlineTask[] = [],
  points = false,
): string {
  const own = branches.filter((branch) => branch.treeId === tree.id).sort(byRank);
  const header = [
    `Tree "${tree.name}" (${tree.id}), type ${tree.type}${tree.version ? `, version ${tree.version}` : ''}.`,
    tree.goal ? `Goal: ${tree.goal}` : 'Goal: not written down.',
  ];

  let shown = 0;
  const sections = own.map((branch) => {
    const under = leaves.filter((leaf) => leaf.branchId === branch.id && leaf.status !== 'cancelled').sort(byRank);
    const lines = under.slice(0, Math.max(0, MAX_OUTLINE_LEAVES - shown)).map((leaf) => {
      const live = tasks.filter((task) => task.leafId === leaf.id && task.status !== 'proposed' && task.status !== 'dropped');
      const done = live.filter((task) => task.status === 'done').length;
      const waits = leaf.dependsOn?.length ? `, waits on ${leaf.dependsOn.join(', ')}` : '';
      return `  - ${leaf.title} (${leaf.id}) [${leaf.status}, ${done}/${live.length} tasks done${points ? `, ${outlinedPoints(leaf.points)}` : ''}${waits}]${leaf.body ? ` — ${leaf.body}` : ''}`;
    });
    shown += lines.length;
    const hidden = under.length - lines.length;
    return [`- ${branch.title}`, ...lines, ...(hidden > 0 ? [`  - …and ${hidden} more`] : [])].join('\n');
  });

  return [
    ...header,
    '',
    sections.length > 0 ? `Branches and their leaves:\n${sections.join('\n')}` : 'Nothing is planned in it yet.',
  ].join('\n');
}
