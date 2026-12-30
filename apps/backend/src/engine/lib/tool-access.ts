import { authorize, allowed, PROJECT_ASKS, type Actions, type Principal, type ProjectResource, type Resource } from '../../platform/lib/permissions.js';

export const PROJECT_REFS = ['projectId', 'project', 'treeId', 'branchId', 'leafId', 'leafIds', 'taskId'] as const;
export type ProjectRef = typeof PROJECT_REFS[number];

export type ToolAccess =
  | { on: 'nothing' }
  | { on: 'install'; action: Actions['install'] }
  | { on: 'self'; action: 'see' | 'change'; noun: string }
  | { on: 'deployment'; action: Actions['deployment'] }
  | { on: 'cluster'; action: Actions['cluster'] }
  | { on: 'project'; action: Actions['project']; ownerOnlyWhen?: readonly string[] | undefined };

const self = (action: 'see' | 'change', noun: string): ToolAccess => ({ on: 'self', action, noun });
const project = (action: Actions['project'], ownerOnlyWhen?: readonly string[]): ToolAccess => ({ on: 'project', action, ...(ownerOnlyWhen ? { ownerOnlyWhen } : {}) });
const NOTHING: ToolAccess = { on: 'nothing' };
const DEPLOYMENT: ToolAccess = { on: 'deployment', action: 'see' };
const CLUSTER: ToolAccess = { on: 'cluster', action: 'see' };

export const TOOL_ACCESS: Readonly<Record<string, ToolAccess>> = {
  search_web: NOTHING,
  fetch_web_page: NOTHING,
  record_verdict: NOTHING,
  leave_handover_note: NOTHING,

  request_cluster_access: { on: 'install', action: 'open-platform-namespaces' },

  list_infrastructure: CLUSTER,
  cluster_capacity: CLUSTER,
  cluster_health: CLUSTER,
  monitoring_overview: CLUSTER,
  propose_deploy_app: { on: 'cluster', action: 'deploy-to' },
  get_logs: DEPLOYMENT,
  get_events: DEPLOYMENT,
  inspect_resources: DEPLOYMENT,
  app_health: DEPLOYMENT,
  propose_alert: { on: 'deployment', action: 'change' },

  list_files: project(PROJECT_ASKS.readFiles),
  read_stored_file: project(PROJECT_ASKS.readFiles),
  store_file: project(PROJECT_ASKS.changeFiles),
  remove_stored_file: project(PROJECT_ASKS.changeFiles),
  get_project_pipeline: project(PROJECT_ASKS.readBuilds),
  get_project_url: project(PROJECT_ASKS.readBuilds),
  project_releases: project(PROJECT_ASKS.readBuilds),
  read_project_path: project(PROJECT_ASKS.readFiles),
  app_drift: project(PROJECT_ASKS.readLiveChanges),
  read_tree: project(PROJECT_ASKS.readBoard),
  ready_leaves: project(PROJECT_ASKS.readBoard),
  next_leaf_task: project(PROJECT_ASKS.readBoard),
  list_tasks: project(PROJECT_ASKS.readBoard),
  task_status: project(PROJECT_ASKS.readBoard),
  list_dir: project(PROJECT_ASKS.readFiles),
  read_file: project(PROJECT_ASKS.readFiles),
  list_project_secrets: project('see-secrets'),
  get_project_env: project('see-env'),
  request_secret: project('propose'),
  propose_work: project('propose'),
  propose_leaf_plan: project('propose'),
  propose_plan: project('propose', ['tree']),
  propose_points: project(PROJECT_ASKS.workBoard),
  show_design: project('ask'),
  propose_stories: project('propose'),
  propose_story_cancel: project('propose'),
  propose_story_change: project('propose'),
  propose_tree_model: project('propose'),
  propose_project_env: project('propose'),
  propose_project_dependency: project('propose'),
  propose_deploy_project: project('propose'),
  propose_adopt_customizations: project(PROJECT_ASKS.adoptLiveChanges),
  propose_release_change: project('propose', ['treeType']),
  start_task: project(PROJECT_ASKS.workBoard),
  mark_done: project(PROJECT_ASKS.workBoard),
  mark_failed: project(PROJECT_ASKS.workBoard),
  mark_waiting: project(PROJECT_ASKS.workBoard),
  claim_leaf: project(PROJECT_ASKS.workBoard),
  settle_leaf: project(PROJECT_ASKS.workBoard),
  run_tree: project(PROJECT_ASKS.workBoard),
  change_workspace: project('change'),
  export_customizations: project('change'),
  run_command: project('change'),
  write_file: project(PROJECT_ASKS.changeFiles),
  delete_file: project(PROJECT_ASKS.changeFiles),

  list_tree_types: self('see', 'tree type'),
  describe_tree_type: self('see', 'tree type'),
  propose_app_spec: self('change', 'app spec'),
  list_mcp_servers: self('see', 'MCP server'),
  enable_mcp_server: self('change', 'MCP server'),
  propose_mcp_server: self('change', 'MCP server'),
  request_egress: self('change', 'egress'),
  read_run: self('see', 'run'),
  search_memories: self('see', 'memory'),
  save_memory: self('change', 'memory'),
  forget_memory: self('change', 'memory'),
  propose_practice: self('change', 'practice'),
  propose_tool_note: self('change', 'tool note'),
  propose_scenario: self('change', 'check'),
  list_checks: self('see', 'check'),
  read_check: self('see', 'check'),
  read_check_result: self('see', 'check'),
  write_check: self('change', 'check'),
  update_check: self('change', 'check'),
  run_check: self('change', 'check'),
  delete_check: self('change', 'check'),
  propose_prompt_change: self('change', 'agent'),
  request_procedure_change: self('change', 'procedure'),
  list_references: self('see', 'procedure'),
  read_procedure: self('see', 'procedure'),
  check_procedure: self('see', 'procedure'),
  save_procedure: self('change', 'procedure'),
};

const TELLS_WHAT_IS_LIVE: ReadonlySet<string> = new Set(['app_drift']);

export const tellsOfBuilds = (tool: string): boolean => {
  const access = TOOL_ACCESS[tool];
  return TELLS_WHAT_IS_LIVE.has(tool) || (access?.on === 'project' && access.action === PROJECT_ASKS.readBuilds);
};

const THROUGH_KOALAS_SERVER = /^(?:mcp__koala__|koala[_./])(\w+)$/;

export function callTellsOfBuilds({ name, args }: { name: string; args: string }): boolean {
  if (tellsOfBuilds(name)) return true;
  const served = name in TOOL_ACCESS ? undefined : THROUGH_KOALAS_SERVER.exec(args.trim().split(/\s/)[0] ?? '')?.[1];
  return served !== undefined && tellsOfBuilds(served);
}

export const OWN_TOOL_ACCESS: ToolAccess = self('change', 'tool');

export const mcpToolAccess = (tool: { effect?: string | undefined }): ToolAccess => project(tool.effect === 'read' ? 'see' : 'change');

export const accessOf = (name: string, tool: { effect?: string | undefined } | undefined, mcp: boolean): ToolAccess =>
  TOOL_ACCESS[name] ?? (mcp ? mcpToolAccess(tool ?? {}) : OWN_TOOL_ACCESS);

export type ResolvedProject = ProjectResource;

export interface ProjectResolution {
  project?: ResolvedProject | undefined;
  outside?: string | undefined;
}

export const projectRefsIn = (args: Readonly<Record<string, unknown>>): Partial<Record<ProjectRef, unknown>> =>
  Object.fromEntries(PROJECT_REFS.filter((name) => args[name] !== undefined && args[name] !== null && args[name] !== '').map((name) => [name, args[name]]));

export function resourceFor(access: ToolAccess, ownerId: string, args: Readonly<Record<string, unknown>>, resolved: ProjectResolution): { resource: Resource; action: string } | { outside: string } | undefined {
  switch (access.on) {
    case 'nothing': return undefined;
    case 'install': return { resource: { kind: 'install' }, action: access.action };
    case 'self': return { resource: { kind: 'record', noun: access.noun, ownerId }, action: access.action };
    case 'deployment': return { resource: { kind: 'record', noun: 'deployment', ownerId }, action: access.action === 'see' ? 'see' : 'change' };
    case 'cluster': return { resource: { kind: 'record', noun: 'cluster', ownerId }, action: access.action === 'see' || access.action === 'see-everything' ? 'see' : 'change' };
    case 'project': {
      if (access.ownerOnlyWhen?.some((name) => args[name] !== undefined)) return { resource: { kind: 'record', noun: 'project', ownerId }, action: 'change' };
      if (resolved.outside) return { outside: resolved.outside };
      if (resolved.project) return { resource: resolved.project, action: access.action };
      return { resource: { kind: 'record', noun: 'project', ownerId }, action: access.action === 'see' ? 'see' : 'change' };
    }
  }
}

export function accessProblem(
  tool: string,
  access: ToolAccess,
  principal: Principal,
  ownerId: string,
  args: Readonly<Record<string, unknown>>,
  resolved: ProjectResolution,
): string | undefined {
  const target = resourceFor(access, ownerId, args, resolved);
  if (!target) return undefined;
  const asker = answersCollaborator(principal, ownerId);
  if ('outside' in target) {
    return asker
      ? `${FOR_COLLABORATOR}, so ${tool} may not be given that ${target.outside}: it names something outside the project.`
      : `${tool} may not be given that ${target.outside}: it names nothing of yours.`;
  }
  const decision = authorize(principal, target.action as never, target.resource);
  if (decision.allowed) return undefined;
  if (!asker) return `${tool} was not run: ${decision.error}`;
  if (target.resource.kind === 'project' && decision.status === 403) return `${FOR_COLLABORATOR}, so it may not use ${tool} here: ${decision.error}`;
  const named = PROJECT_REFS.find((name) => args[name] !== undefined && args[name] !== null && args[name] !== '');
  if (target.resource.kind === 'project' && named) return `${FOR_COLLABORATOR}, so ${tool} may not be given that ${named}: it names something outside the project.`;
  return `${FOR_COLLABORATOR}, so it may not use ${tool}, which reaches beyond the project.`;
}

const FOR_COLLABORATOR = 'Koala is answering a collaborator on this project';

export const answersCollaborator = (principal: Principal, ownerId: string): boolean =>
  principal.id !== ownerId && principal.claims.some((claim) => claim.role === 'collaborator');

export const withheldWhy = (principal: Principal, ownerId: string): string =>
  answersCollaborator(principal, ownerId) ? 'it reaches beyond the project the collaborator who asked is on' : WITHHELD_WHY;

export function offerable(access: ToolAccess, principal: Principal, ownerId: string, project?: ResolvedProject | undefined): boolean {
  switch (access.on) {
    case 'nothing': return true;
    case 'install': return allowed(principal, access.action, { kind: 'install' });
    case 'self':
    case 'deployment':
    case 'cluster': return principal.id === ownerId;
    case 'project': return principal.id === ownerId || (project !== undefined && project.ownerId === ownerId && allowed(principal, access.action, project));
  }
}

export const WITHHELD_WHY = 'it reaches beyond what this run may do';

export function grantProblem(tool: string, access: ToolAccess, granter: Principal, ownerId: string): string | undefined {
  if (offerable(access, granter, ownerId)) return undefined;
  const target = resourceFor(access, ownerId, {}, {});
  const said = target && !('outside' in target) ? authorize(granter, target.action as never, target.resource) : undefined;
  return `you cannot give an agent ${tool}, which you could not use yourself${said && !said.allowed ? `: ${said.error}` : ''}`;
}

export type SourceClass = 'web' | 'logs' | 'cluster' | 'file' | 'repo' | 'mcp' | 'agent' | 'private' | 'none';

const WEB: SourceClass = 'web';
const PRIVATE: SourceClass = 'private';
const NONE: SourceClass = 'none';

export const TOOL_SOURCES: Readonly<Record<string, SourceClass>> = {
  search_web: WEB,
  fetch_web_page: WEB,
  record_verdict: NONE,
  leave_handover_note: NONE,
  request_cluster_access: NONE,
  list_infrastructure: 'cluster',
  cluster_capacity: 'cluster',
  cluster_health: 'cluster',
  monitoring_overview: 'cluster',
  inspect_resources: 'cluster',
  app_health: 'cluster',
  get_logs: 'logs',
  get_events: 'logs',
  propose_deploy_app: NONE,
  propose_alert: NONE,
  list_files: 'file',
  read_stored_file: 'file',
  store_file: NONE,
  remove_stored_file: NONE,
  read_project_path: 'repo',
  list_dir: 'repo',
  read_file: 'repo',
  run_command: 'repo',
  get_project_pipeline: PRIVATE,
  get_project_url: PRIVATE,
  project_releases: PRIVATE,
  app_drift: PRIVATE,
  read_tree: PRIVATE,
  ready_leaves: PRIVATE,
  next_leaf_task: PRIVATE,
  list_tasks: PRIVATE,
  task_status: PRIVATE,
  list_project_secrets: PRIVATE,
  get_project_env: PRIVATE,
  request_secret: NONE,
  propose_work: NONE,
  propose_leaf_plan: NONE,
  propose_plan: NONE,
  propose_points: NONE,
  show_design: NONE,
  propose_stories: NONE,
  propose_story_cancel: NONE,
  propose_story_change: NONE,
  propose_tree_model: NONE,
  propose_project_env: NONE,
  propose_project_dependency: NONE,
  propose_deploy_project: NONE,
  propose_adopt_customizations: NONE,
  propose_release_change: NONE,
  start_task: NONE,
  mark_done: NONE,
  mark_failed: NONE,
  mark_waiting: NONE,
  claim_leaf: NONE,
  settle_leaf: NONE,
  run_tree: NONE,
  change_workspace: NONE,
  export_customizations: NONE,
  write_file: NONE,
  delete_file: NONE,
  list_tree_types: NONE,
  describe_tree_type: NONE,
  propose_app_spec: NONE,
  list_mcp_servers: NONE,
  enable_mcp_server: NONE,
  propose_mcp_server: NONE,
  request_egress: NONE,
  read_run: PRIVATE,
  search_memories: PRIVATE,
  save_memory: NONE,
  forget_memory: NONE,
  propose_practice: NONE,
  propose_tool_note: NONE,
  propose_scenario: NONE,
  list_checks: NONE,
  read_check: NONE,
  read_check_result: PRIVATE,
  write_check: NONE,
  update_check: NONE,
  run_check: NONE,
  delete_check: NONE,
  propose_prompt_change: NONE,
  request_procedure_change: NONE,
  list_references: NONE,
  read_procedure: NONE,
  check_procedure: NONE,
  save_procedure: NONE,
};

export const sourceOf = (name: string, mcp: boolean): SourceClass => TOOL_SOURCES[name] ?? (mcp ? 'mcp' : 'agent');
