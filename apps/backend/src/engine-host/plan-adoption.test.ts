import { describe, expect, it } from 'vitest';
import type { Branch, Leaf, PlanProposal, Tree } from '../projects/index.js';
import { createPlanAdoption } from './plan-adoption.js';
import type { Task } from './tools/tasks.js';

type ItemChange = NonNullable<PlanProposal['change']>;

const OWNER = 'user-1';
const at = { createdAt: 'then', updatedAt: 'then' };

const leaf = (id: string, over: Partial<Leaf> = {}): Leaf => ({ id, ownerId: OWNER, branchId: 'branch-c', title: `Story ${id}`, body: `${id} works`, status: 'pending', ...at, ...over });
const briefOf = (id: string, waitsOn: string): string => `# Story ${id}\n\nWaits on: ${waitsOn}\n\n## Brief\n\nWrite ${id} carefully.\n\n## Tasks\n\nNone\n`;

const inWork = (path: string): string => path.replace(/^\/work\//, '');

function world(proposal: Partial<PlanProposal>, options: { reached?: boolean; failing?: string } = {}) {
  const files = new Map<string, string>([
    ['repo/PLAN.md', '# Shop\n'],
    ['repo/leaves/leaf-a.md', briefOf('leaf-a', 'nothing')],
    ['repo/leaves/leaf-b.md', briefOf('leaf-b', '`leaf-a`')],
  ]);
  const commands: string[] = [];
  const parked: string[] = [];
  const brought: string[] = [];
  const reached: string[] = [];
  const leaves = [leaf('leaf-a'), leaf('leaf-b')];
  const tasks = [{ id: 't1', ownerId: OWNER, leafId: 'leaf-a', title: 'Add the field', doneMeans: 'it exists', dependsOn: [], status: 'done', runs: [], ...at } as Task];
  const trees = [{ id: 'tree-c', ownerId: OWNER, name: 'Shop', type: 'odoo-addons', projectIds: ['project-c'], ...at } as Tree];
  const driver = {
    exec: async ({ command }: { command: string }) => {
      commands.push(command);
      const outcome = (stdout: string, exitCode = 0, stderr = '') => ({ stdout, stderr, exitCode });
      if (options.failing && command.includes(options.failing)) return outcome('', 128, 'fatal: the disk is full');
      const looked = /^test -f '(.+)'$/.exec(command);
      if (looked) return outcome('', files.has(inWork(looked[1]!)) ? 0 : 1);
      if (command.includes('grep -l -F')) {
        const ids = [...command.matchAll(/-e '`([^`]+)`'/g)].map((match) => match[1]!);
        return outcome([...files].filter(([path, content]) => path.startsWith('repo/leaves/') && ids.some((id) => content.includes(`\`${id}\``))).map(([path]) => `${path.slice('repo/'.length)}\n`).join(''));
      }
      return outcome(command.includes('rev-parse HEAD') ? 'c0ffee\n' : '');
    },
    readFile: async (path: string) => files.get(inWork(path))!,
    writeFile: async (path: string, content: string) => { files.set(inWork(path), content); },
  };
  const adoption = createPlanAdoption({
    stores: {
      proposals: { get: async (ownerId, id) => (ownerId === OWNER && id === 'p1' ? { id: 'p1', ownerId, status: 'adopting', ...at, ...proposal } : undefined), save: async () => undefined },
      trees: { list: async () => trees, save: async () => undefined },
      branches: { list: async () => [{ id: 'branch-c', ownerId: OWNER, treeId: 'tree-c', title: 'The field', ...at } as Branch], save: async () => undefined },
      leaves: { list: async () => leaves, save: async () => undefined },
      tasks: { list: async () => tasks, save: async () => undefined },
    },
    treeWorkspaces: {
      describe: async ({ treeId }: { treeId: string }) => { reached.push(treeId); return { id: `workspace-${treeId}`, capabilities: {}, workspace: {} }; },
      park: async (treeId: string) => { parked.push(treeId); },
      bring: async (treeId: string, _ownerId: string, from: string) => { brought.push(`${from} -> ${treeId}`); return { brought: [] }; },
    } as never,
    environments: { forRun: async () => (options.reached === false ? undefined : driver as never) },
  });
  const write = (adopted: Partial<{ leafIds: Record<string, string>; branchIds: string[] }> = {}) =>
    adoption.documents(OWNER, 'p1', { adopted: { treeId: 'tree-c', branchIds: [], leafIds: {}, taskIds: {}, ...adopted }, treeName: 'Shop', kind: 'change' });
  return { write, files, commands, parked, brought, reached };
}

const change = (over: Partial<ItemChange>): Partial<PlanProposal> => ({ change: { treeId: 'tree-c', why: 'print it too', before: [], outcome: [], ...over } as ItemChange });

describe('writing an adopted plan into its tree', () => {
  it('writes nothing and wakes no workspace for an estimate', async () => {
    const w = world(change({ points: [{ leafId: 'leaf-a', points: 5 }] }));
    const before = new Map(w.files);
    expect(await w.write()).toBeNull();
    expect(w.reached).toEqual([]);
    expect(w.files).toEqual(before);
  });

  it('rewrites a changed story\'s brief from the one it had, says what changed in the plan, and lets the workspace go', async () => {
    const w = world(change({ edit: { leafId: 'leaf-a', body: 'leaf-a works' } }));
    expect(await w.write()).toBe('c0ffee');
    const brief = w.files.get('repo/leaves/leaf-a.md')!;
    expect(brief).toContain('Write leaf-a carefully.\n\n_Changed: print it too_');
    expect(brief).toContain('### Add the field (`t1`)');
    expect(w.files.get('repo/PLAN.md')).toMatch(/^# Shop\n[^]*\(change `p1`\)\n\nprint it too\n\n- \*\*Story leaf-a\*\* \(`leaf-a`\): its goal changed/);
    expect(w.commands.some((command) => command.includes("commit -q -m 'change: p1'"))).toBe(true);
    expect(w.commands.some((command) => command.includes("git -C '/work/trees/leaf-a' merge"))).toBe(true);
    expect(w.parked).toEqual(['tree-c']);
  });

  it('refuses a change to a story that is no longer there', async () => {
    await expect(world(change({ edit: { leafId: 'gone' } })).write()).rejects.toThrow('story gone no longer exists');
  });

  it('writes a brief for each added story under the id it was given', async () => {
    const w = world(change({ add: { branchId: 'branch-c', branchTitle: 'The field', leaves: [{ key: 'pdf', title: 'Print it', body: 'the order prints it', brief: 'Use the report.', dependsOn: [], tasks: [] }] } }));
    await w.write({ leafIds: { pdf: 'plan-p1-l0' } });
    expect(w.files.get('repo/leaves/plan-p1-l0.md')).toContain('Use the report.');
  });

  it('frees the stories that waited on a cancelled one in their briefs', async () => {
    const w = world(change({ cancel: ['leaf-a'] }));
    await w.write();
    expect(w.files.get('repo/leaves/leaf-b.md')).toContain('Waits on: nothing');
    expect(w.files.get('repo/leaves/leaf-a.md')).toBe(briefOf('leaf-a', 'nothing'));
    expect(w.files.get('repo/PLAN.md')).toContain('- **Story leaf-a** (`leaf-a`): cancelled');
  });

  it('rewrites the brief of a story planned again, with why', async () => {
    const w = world({ leafPlan: { treeId: 'tree-c', leafId: 'leaf-b', leafTitle: 'Story leaf-b', mode: 'replan', why: 'nginx is not here', brief: 'Serve with python.', tasks: [] } });
    expect(await w.write()).toBe('c0ffee');
    expect(w.files.get('repo/leaves/leaf-b.md')).toContain('Serve with python.\n\n_Replanned: nginx is not here_');
    expect(w.commands.some((command) => command.includes("commit -q -m 'replan: Story leaf-b'"))).toBe(true);
    expect(w.parked).toEqual(['tree-c']);
  });

  it('writes a whole plan with a brief for every story, after bringing the talk\'s own files in', async () => {
    const w = world({
      conversationId: 'talk-1',
      plan: { tree: { name: 'Shop', type: 'odoo-addons', goal: 'Sell' }, planDoc: '# Shop\n\nAssumption: Odoo 18.', branches: [{ title: 'Orders', leaves: [{ key: 'form', title: 'The form', body: 'it opens', brief: 'Inherit the view.', dependsOn: [], tasks: [] }] }] },
    } as Partial<PlanProposal>);
    expect(await w.write({ leafIds: { form: 'plan-p1-l0' }, branchIds: ['b0'] })).toBe('c0ffee');
    expect(w.brought).toEqual(['talk-1 -> tree-c']);
    expect(w.files.get('repo/PLAN.md')).toContain('Assumption: Odoo 18.');
    expect(w.files.get('repo/leaves/plan-p1-l0.md')).toContain('Inherit the view.');
    expect(w.parked).toEqual(['tree-c']);
  });

  it('says what went wrong when the plan cannot be committed, and when the workspace is not there', async () => {
    const edit = change({ edit: { leafId: 'leaf-a', body: 'x' } });
    await expect(world(edit, { failing: 'commit -q' }).write()).rejects.toThrow('fatal: the disk is full');
    await expect(world(edit, { reached: false }).write()).rejects.toThrow('the tree sandbox could not be reached to write the plan');
  });
});
