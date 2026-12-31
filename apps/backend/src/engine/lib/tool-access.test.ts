import { describe, expect, it } from 'vitest';
import { BUILDER_TOOLS } from '@koala/agent-engine';
import { INSTALLED_EXTENSIONS } from '../../extensions/installed.js';
import { asPerson, COLLABORATOR_ROLE, PROJECT_ASKS, projectResource, ruleFor, type Actions, type Principal } from '../../platform/lib/permissions.js';
import { accessOf, accessProblem, callTellsOfBuilds, offerable, OWN_TOOL_ACCESS, resourceFor, sourceOf, TOOL_ACCESS, TOOL_SOURCES, withheldWhy } from './tool-access.js';

const owner: Principal = { kind: 'person', id: 'owner', claims: [{ role: 'person' }, { role: 'operator' }] };
const someoneElse = asPerson('cy');
const P1 = projectResource({ id: 'p1', ownerId: 'owner', roles: [COLLABORATOR_ROLE] });
const theirs = { project: P1 };

describe('what every tool declares it needs', () => {
  it('covers every tool the platform ships, so a new one is refused to everyone but its owner until it says what it reaches', () => {
    const shipped = [...INSTALLED_EXTENSIONS.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)), ...BUILDER_TOOLS.map((tool) => tool.name)];
    expect(shipped.filter((name) => TOOL_ACCESS[name] === undefined)).toEqual([]);
    expect(accessOf('a_tool_nobody_classified', undefined, false)).toEqual(OWN_TOOL_ACCESS);
    expect(offerable(OWN_TOOL_ACCESS, someoneElse, 'owner', P1)).toBe(false);
  });

  it('says where every shipped tool\'s result comes from, beside what it reaches', () => {
    const shipped = [...INSTALLED_EXTENSIONS.flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)), ...BUILDER_TOOLS.map((tool) => tool.name)];
    expect(shipped.filter((name) => TOOL_SOURCES[name] === undefined)).toEqual([]);
    expect(Object.keys(TOOL_ACCESS).filter((name) => TOOL_SOURCES[name] === undefined)).toEqual([]);
    expect(Object.keys(TOOL_SOURCES).filter((name) => TOOL_ACCESS[name] === undefined)).toEqual([]);
    expect(sourceOf('github__get_issue', true)).toBe('mcp');
    expect(sourceOf('research', false)).toBe('agent');
  });

  it('names an action the permissions table has a row for', () => {
    for (const [name, access] of Object.entries(TOOL_ACCESS)) {
      const target = resourceFor(access, 'owner', {}, {});
      if (!target || 'outside' in target) continue;
      expect(ruleFor(target.resource.kind, target.action as Actions[typeof target.resource.kind]), name).toBeDefined();
    }
  });

  it('reads an MCP tool as seeing the project and a writing one as changing it', () => {
    expect(accessOf('shop__list', { effect: 'read' }, true)).toEqual({ on: 'project', action: 'see' });
    expect(accessOf('shop__delete', { effect: 'write' }, true)).toEqual({ on: 'project', action: 'change' });
  });
});

describe('what a call is refused', () => {
  it('lets the owner do everything, and refuses someone else what is the owner\'s', () => {
    expect(accessProblem('save_memory', TOOL_ACCESS.save_memory!, owner, 'owner', {}, {})).toBeUndefined();
    expect(accessProblem('list_infrastructure', TOOL_ACCESS.list_infrastructure!, owner, 'owner', {}, {})).toBeUndefined();
    expect(accessProblem('get_project_url', TOOL_ACCESS.get_project_url!, owner, 'owner', {}, theirs)).toBeUndefined();
    expect(accessProblem('mark_done', TOOL_ACCESS.mark_done!, someoneElse, 'owner', { taskId: 'k1' }, theirs)).toBe('mark_done was not run: Project not found');
    expect(accessProblem('request_cluster_access', TOOL_ACCESS.request_cluster_access!, asPerson('owner'), 'owner', {}, {})).toMatch(/Only the operator/);
    expect(accessProblem('search_web', TOOL_ACCESS.search_web!, someoneElse, 'owner', {}, {})).toBeUndefined();
  });

  it('reads a project\'s environment with its own permission, which everyone who may see its secrets holds too', () => {
    expect(TOOL_ACCESS.get_project_env).toEqual({ on: 'project', action: 'see-env' });
    expect(ruleFor('project', 'see-env').who).toEqual(expect.arrayContaining([...ruleFor('project', 'see-secrets').who]));
    expect(accessProblem('get_project_env', TOOL_ACCESS.get_project_env!, owner, 'owner', {}, theirs)).toBeUndefined();
    expect(accessProblem('get_project_env', TOOL_ACCESS.get_project_env!, someoneElse, 'owner', {}, theirs)).toBe('get_project_env was not run: Project not found');
    const member: Principal = { kind: 'person', id: 'cy', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };
    expect(accessProblem('get_project_env', TOOL_ACCESS.get_project_env!, member, 'owner', {}, theirs)).toMatch(/Your role on this project does not let you see its environment\.$/);
  });

  it('takes a project no one can resolve as the owner\'s, and names nothing outside it in a refusal', () => {
    expect(accessProblem('get_project_url', TOOL_ACCESS.get_project_url!, owner, 'owner', {}, {})).toBeUndefined();
    const refusal = accessProblem('read_tree', TOOL_ACCESS.read_tree!, owner, 'owner', { treeId: 'secret-tree' }, { outside: 'treeId' })!;
    expect(refusal).toBe('read_tree may not be given that treeId: it names nothing of yours.');
  });
});

describe('what a call is refused in a run a collaborator asked for', () => {
  const collaborator: Principal = { kind: 'person', id: 'cy', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1' }] };

  it('says Koala is answering a collaborator, and names nothing outside the project', () => {
    expect(accessProblem('get_project_url', TOOL_ACCESS.get_project_url!, collaborator, 'owner', {}, theirs)).toBeUndefined();
    expect(accessProblem('get_project_url', TOOL_ACCESS.get_project_url!, collaborator, 'owner', { projectId: 'p2' }, { project: projectResource({ id: 'p2', ownerId: 'owner', roles: [COLLABORATOR_ROLE] }) }))
      .toBe('Koala is answering a collaborator on this project, so get_project_url may not be given that projectId: it names something outside the project.');
    expect(accessProblem('list_infrastructure', TOOL_ACCESS.list_infrastructure!, collaborator, 'owner', {}, {}))
      .toBe('Koala is answering a collaborator on this project, so it may not use list_infrastructure, which reaches beyond the project.');
    expect(accessProblem('save_memory', TOOL_ACCESS.save_memory!, collaborator, 'owner', {}, {})).toMatch(/may not use save_memory, which reaches beyond the project/);
    expect(accessProblem('list_project_secrets', TOOL_ACCESS.list_project_secrets!, collaborator, 'owner', {}, theirs))
      .toMatch(/^Koala is answering a collaborator on this project, so it may not use list_project_secrets here: /);
    const refusal = accessProblem('read_tree', TOOL_ACCESS.read_tree!, collaborator, 'owner', { treeId: 'secret-tree' }, { outside: 'treeId' })!;
    expect(refusal).toBe('Koala is answering a collaborator on this project, so read_tree may not be given that treeId: it names something outside the project.');
    expect(accessProblem('search_web', TOOL_ACCESS.search_web!, collaborator, 'owner', {}, {})).toBeUndefined();
  });

  it('asks of a tool what the page showing the same thing asks', () => {
    const asked = Object.fromEntries(Object.entries(TOOL_ACCESS).flatMap(([name, access]) => (access.on === 'project' ? [[name, access.action]] : [])));
    expect(asked).toMatchObject({
      get_project_pipeline: PROJECT_ASKS.readBuilds, project_releases: PROJECT_ASKS.readBuilds, get_project_url: PROJECT_ASKS.readBuilds,
      app_drift: PROJECT_ASKS.readLiveChanges, propose_adopt_customizations: PROJECT_ASKS.adoptLiveChanges,
      read_project_path: PROJECT_ASKS.readFiles, list_files: PROJECT_ASKS.readFiles, read_stored_file: PROJECT_ASKS.readFiles,
      store_file: PROJECT_ASKS.changeFiles, remove_stored_file: PROJECT_ASKS.changeFiles,
      read_tree: PROJECT_ASKS.readBoard, ready_leaves: PROJECT_ASKS.readBoard,
      run_tree: PROJECT_ASKS.workBoard, settle_leaf: PROJECT_ASKS.workBoard, propose_points: PROJECT_ASKS.workBoard,
      show_design: 'ask',
    });
  });

  it('tells nothing of the builds, the releases or where the app runs to someone whose role does not let them see those', () => {
    const narrowed: Principal = { kind: 'person', id: 'cy', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', minus: ['see-builds'] }] };
    for (const tool of ['get_project_pipeline', 'project_releases', 'get_project_url']) {
      expect(accessProblem(tool, TOOL_ACCESS[tool]!, narrowed, 'owner', {}, theirs), tool)
        .toBe(`Koala is answering a collaborator on this project, so it may not use ${tool} here: Your role on this project does not let you see its builds and what is live.`);
      expect(offerable(TOOL_ACCESS[tool]!, narrowed, 'owner', P1), tool).toBe(false);
      expect(accessProblem(tool, TOOL_ACCESS[tool]!, collaborator, 'owner', {}, theirs), tool).toBeUndefined();
    }
  });

  it('leaves what was changed in the live app to the owner, as its page does', () => {
    expect(accessProblem('app_drift', TOOL_ACCESS.app_drift!, collaborator, 'owner', {}, theirs))
      .toBe('Koala is answering a collaborator on this project, so it may not use app_drift here: Only the owner can change this project.');
    expect(accessProblem('app_drift', TOOL_ACCESS.app_drift!, owner, 'owner', {}, theirs)).toBeUndefined();
  });

  it('says why a tool was held back from the run', () => {
    expect(withheldWhy(collaborator, 'owner')).toBe('it reaches beyond the project the collaborator who asked is on');
    expect(withheldWhy(owner, 'owner')).toBe('it reaches beyond what this run may do');
  });
});

describe('which calls tell of builds', () => {
  it('is a call of a tool that reads builds or what is live, and no other, whatever its arguments mention', () => {
    expect(['project_releases', 'get_project_url', 'get_project_pipeline', 'app_drift'].map((name) => callTellsOfBuilds({ name, args: '{}' }))).toEqual([true, true, true, true]);
    expect(['read_tree', 'search_web', 'store_file'].map((name) => callTellsOfBuilds({ name, args: 'koala.project_releases' }))).toEqual([false, false, false]);
  });

  it('is also a coding agent\'s call of such a tool through Koala\'s own server, however that agent writes its name, and never its other work', () => {
    const called = (title: string) => callTellsOfBuilds({ name: 'claude-code.other', args: title });
    expect(['mcp__koala__project_releases {"projectId":"p1"}', 'koala_project_releases', 'koala.get_project_url', 'koala/app_drift {}'].map(called)).toEqual([true, true, true, true]);
    expect(['mcp__koala__read_tree {"note":"koala.app_drift"}', 'grep koala.project_releases src'].map(called)).toEqual([false, false]);
  });
});

describe('what is offered', () => {
  it('leaves out what the principal could never use', () => {
    expect(offerable(TOOL_ACCESS.save_memory!, owner, 'owner')).toBe(true);
    expect(offerable(TOOL_ACCESS.save_memory!, someoneElse, 'owner', P1)).toBe(false);
    expect(offerable(TOOL_ACCESS.mark_done!, someoneElse, 'owner', P1)).toBe(false);
    expect(offerable(TOOL_ACCESS.search_web!, someoneElse, 'owner', P1)).toBe(true);
    expect(offerable(TOOL_ACCESS.request_cluster_access!, asPerson('owner'), 'owner')).toBe(false);
    expect(offerable(TOOL_ACCESS.request_cluster_access!, owner, 'owner')).toBe(true);
  });

  it('works the board and its tasks with the project\'s work permission', () => {
    for (const tool of ['start_task', 'mark_done', 'mark_failed', 'mark_waiting', 'claim_leaf', 'settle_leaf', 'run_tree']) expect(TOOL_ACCESS[tool], tool).toEqual({ on: 'project', action: 'work' });
  });

  it('offers someone on the project what their role there lets them do, and holds back what it does not', () => {
    const member = (extra: { as?: string; minus?: ('work' | 'see-env')[] } = {}): Principal => ({ kind: 'person', id: 'cy', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', ...extra }] });
    expect(offerable(TOOL_ACCESS.mark_done!, member(), 'owner', P1)).toBe(true);
    expect(offerable(TOOL_ACCESS.mark_done!, member({ minus: ['work'] }), 'owner', P1)).toBe(false);
    expect(offerable(TOOL_ACCESS.get_project_env!, member(), 'owner', P1)).toBe(false);
    expect(offerable(TOOL_ACCESS.get_project_env!, member({ as: 'ops' }), 'owner', projectResource({ id: 'p1', ownerId: 'owner', roles: [COLLABORATOR_ROLE, { id: 'ops', name: 'Ops', actions: ['see-env'] }] }))).toBe(true);
    expect(offerable(TOOL_ACCESS.mark_done!, member(), 'owner')).toBe(false);
  });
});
