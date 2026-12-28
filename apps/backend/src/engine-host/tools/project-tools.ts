import { randomUUID } from 'node:crypto';
import { GPU_VENDOR_LABELS, refuse, textArgument, type ToolHandler, type ToolOutcome } from '@koala/engine-core';
import type { ActionKind, ActionProposal } from '../../engine/index.js';
import { envChanges, parseEnv, pickStrategy, sameAction } from '../../engine/lib/action-proposals.js';
import { deploymentForProject, rollupProjectStatus } from '../../projects/lib/project-status.js';
import { deployRequestFrom, type DeployPlan, type DeployRequest } from '../../infrastructure/index.js';
import { explainSpecProblems, validateSpec } from '../../infrastructure/lib/app-spec-validate.js';
import type { ClusterMetadata, DeploymentMetadata, PipelineRunMetadata, ProjectMetadata } from '../../platform/index.js';
import { projectFor, type ProjectScopeStores } from './project-scope.js';
import { projectAppOf } from '../../releases/lib/project-app.js';
import type { OdooRelease } from '../../releases/index.js';
import { code, fields, section, sectionLines, text, type ProposalSection } from '../../projects/lib/proposal-sections.js';
import { changesSentence } from '../../releases/lib/release-compare.js';

export interface ProjectToolStores extends ProjectScopeStores {
  runs(): Promise<PipelineRunMetadata[]>;
  deployments(): Promise<DeploymentMetadata[]>;
  clusters(ownerId: string): Promise<ClusterMetadata[]>;
  ownClusterId(): string | undefined;
  appTypes(ownerId: string): Promise<{ id: string; label?: string | undefined; strategies?: readonly string[] | undefined; builtIn?: boolean | undefined }[]>;
  readPath(project: ProjectMetadata, path: string): Promise<unknown>;
  releases?: ((ownerId: string, projectId: string) => Promise<OdooRelease[]>) | undefined;
  bindingCheck(ownerId: string, service: string, as?: string): Promise<{ name: string; type: string } | { problem: string }>;
  proposals: {
    list(ownerId: string): Promise<ActionProposal[]>;
    save(proposal: ActionProposal): Promise<void>;
  };
  planDeploy?: ((config: DeployRequest, ownerId: string) => Promise<DeployPlan>) | undefined;
}

const asString = textArgument;

const answer = (digest: string, content: string): ToolOutcome => ({ ok: true, digest, content });

const DEPLOYMENT_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/i;

export function createProjectTools(options: {
  stores: ProjectToolStores;
  now?: (() => string) | undefined;
  newId?: (() => string) | undefined;
}): Record<string, ToolHandler> {
  const { stores } = options;
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? randomUUID;

  const scoped = (ownerId: string, parsed: Record<string, unknown>, caller: { projectId?: string | undefined; conversationId?: string | undefined }) =>
    projectFor(stores, ownerId, asString(parsed, 'projectId') ?? asString(parsed, 'project'), caller);

  const succeededRuns = async (project: ProjectMetadata) => (await stores.runs())
    .filter((run) => run.projectId === project.id && run.status === 'succeeded' && Boolean(run.imageTag))
    .sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));

  const propose = async (
    caller: { ownerId?: string | undefined; conversationId?: string | undefined; runId?: string | undefined },
    kind: ActionKind,
    params: Record<string, string>,
    summary: string,
    sections: ProposalSection[],
    treeId?: string,
  ): Promise<ToolOutcome> => {
    const ownerId = caller.ownerId!;
    const open = (await stores.proposals.list(ownerId)).find((entry) => entry.status === 'proposed' && sameAction(entry, kind, params));
    if (open) return answer(`already proposed: ${open.summary}`, `This is already waiting for the person on a card (${open.summary}); nothing new was proposed.`);

    const stamp = now();
    const proposal: ActionProposal = {
      id: newId(),
      ownerId,
      kind,
      summary,
      sections,
      detail: sectionLines(sections),
      params,
      status: 'proposed',
      ...(caller.conversationId ? { conversationId: caller.conversationId } : {}),
      ...(treeId ? { treeId } : {}),
      ...(caller.runId ? { runId: caller.runId } : {}),
      createdAt: stamp,
      updatedAt: stamp,
    };
    await stores.proposals.save(proposal);
    return answer(`proposed: ${summary}`, `Proposed on a card for the person: ${summary}. Nothing happens until they apply it.`);
  };

  return {
    async get_project_pipeline({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner whose projects to read');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const { project } = found;
      const [runs, deployments] = await Promise.all([stores.runs(), stores.deployments()]);
      const status = rollupProjectStatus(project, runs, deploymentForProject(project, deployments));
      const mine = runs.filter((run) => run.projectId === project.id).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
      const latest = mine[0];
      const lines = [
        `${project.name}: ${status.status}${status.reason ? ` — ${status.reason}` : ''}`,
        `repo ${project.giteaOwner ?? '?'}/${project.giteaRepo ?? '?'}, deploys to ${project.targetClusterId ?? 'no cluster yet'}${project.autoDeployOnBuild ? ', automatically after each build' : ''}`,
        latest
          ? `latest build ${latest.id}: ${latest.status}, ${latest.ref ?? ''} ${latest.commitSha?.slice(0, 8) ?? ''}${latest.imageTag ? `, image ${latest.imageTag}` : ''}${latest.errorMessage ? ` — ${latest.errorMessage}` : ''}`
          : 'no builds yet',
        `${mine.length} builds in all`,
      ];
      return answer(`${project.name}: ${status.status}`, lines.join('\n'));
    },

    async get_project_url({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner whose projects to read');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const deployments = await stores.deployments();
      const deployment = deploymentForProject(found.project, deployments);
      if (!deployment) return answer(`${found.project.name}: not deployed`, `${found.project.name} is not deployed yet.`);
      const app = projectAppOf(found.project, deployments);
      const addresses = [
        app?.local.app ? `on this machine at ${app.local.app}` : '',
        app?.public.app ? `publicly at ${app.public.app}` : '',
        app?.local.preview ? `its preview on this machine at ${app.local.preview}` : '',
        app?.public.preview ? `its preview publicly at ${app.public.preview}` : '',
      ].filter(Boolean);
      const url = deployment.url;
      const reached = addresses.length > 0
        ? `It is reached ${addresses.join('; ')}.`
        : url ? `It is reached at ${url}.` : 'It is not exposed yet: the person opens it with "Open app" on the project\'s card, on this machine or publicly.';
      return answer(
        `${found.project.name}: ${deployment.status}`,
        `${found.project.name} runs as ${deployment.name} on ${deployment.clusterId}, ${deployment.status}${deployment.healthReason ? ` — ${deployment.healthReason}` : ''}. ${reached}`,
      );
    },

    async project_releases({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner whose projects to read');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const { project } = found;
      if (!stores.releases) return refuse('releases cannot be read here');
      const releases = [...await stores.releases(caller.ownerId, project.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      if (releases.length === 0) return answer(`${project.name}: no releases`, `${project.name} has no releases: it is not released by chart, or nothing has built yet — get_project_pipeline says which.`);
      const live = releases.find((release) => release.state === 'live');
      const waiting = releases.find((release) => release.state === 'preview');
      const line = (release: OdooRelease) => `- ${release.commit.slice(0, 8)}${release.slot ? ` in slot ${release.slot}` : ''}: ${release.state}${release.reason ? ` — ${release.reason}` : ''}${release.e2e ? `; browser tests ${release.e2e.state}${release.e2e.summary ? ` (${release.e2e.summary})` : release.e2e.reason ? ` (${release.e2e.reason})` : ''}` : ''}`;
      const lines = [
        live ? `Live: ${live.commit.slice(0, 8)} in slot ${live.slot ?? '?'}.` : 'Nothing is live yet.',
        waiting
          ? `Waiting for the person: ${waiting.commit.slice(0, 8)} is ready to preview in slot ${waiting.slot ?? '?'}.${waiting.changes ? ` ${changesSentence(waiting.changes)}` : ''} Cutting over or discarding it is theirs, on the project's Builds & Deploys card; tell them it is there rather than doing it.`
          : '',
        'Newest first:',
        ...releases.slice(0, 6).map(line),
      ].filter(Boolean);
      return answer(`${project.name}: ${live ? `live ${live.commit.slice(0, 8)}` : 'nothing live'}${waiting ? ', a preview waits' : ''}`, lines.join('\n'));
    },

    async get_project_env({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner whose projects to read');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const env = parseEnv(found.project.deployEnv);
      if (env.size === 0) return answer(`${found.project.name}: no environment`, `${found.project.name} sets no environment variables of its own. Secrets are separate — list_project_secrets.`);
      return answer(
        `${found.project.name}: ${env.size} variables`,
        `Environment variables ${found.project.name} is deployed with (not secrets — those live in the vault):\n${[...env.entries()].map(([key, value]) => `${key}=${value}`).join('\n')}`,
      );
    },

    async read_project_path({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner whose projects to read');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const path = asString(parsed, 'path') ?? '';
      try {
        const result = await stores.readPath(found.project, path);
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 1);
        return answer(`${found.project.name}:/${path}`, text.length > 20_000 ? `${text.slice(0, 20_000)}\n…[truncated]` : text);
      } catch (err) {
        return refuse(`could not read ${path || 'the repository root'}: ${(err as Error).message}`);
      }
    },

    async propose_deploy_app({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner to deploy for');
      const appType = asString(parsed, 'appType');
      const name = asString(parsed, 'name');
      if (!appType || !name) return refuse('say which app to deploy (appType) and what to call it (name)');
      if (!DEPLOYMENT_NAME.test(name)) return refuse(`"${name}" is not a usable name — letters, digits and dashes, up to 41 characters`);

      const types = await stores.appTypes(caller.ownerId);
      const type = types.find((entry) => entry.id === appType);
      if (!type) return refuse(`"${appType}" is not an app that can be deployed here — the catalogue has: ${types.map((entry) => entry.id).join(', ')}`);

      const clusters = await stores.clusters(caller.ownerId);
      const wanted = asString(parsed, 'cluster');
      const cluster = wanted
        ? clusters.find((entry) => entry.name.toLowerCase() === wanted.toLowerCase() || entry.id === wanted)
        : clusters.find((entry) => entry.id === stores.ownClusterId());
      if (!cluster) return refuse(wanted ? `you have no cluster called "${wanted}" — yours are: ${clusters.map((entry) => entry.name).join(', ')}` : 'there is no cluster to deploy to');
      if ((await stores.deployments()).some((entry) => entry.name === name)) return refuse(`a deployment called ${name} already exists — pick another name`);

      const strategy = pickStrategy(type.strategies);
      const model = asString(parsed, 'model');
      const revision = asString(parsed, 'revision');
      const gpuCount = typeof parsed.gpuCount === 'number' && Number.isInteger(parsed.gpuCount) && parsed.gpuCount > 0 ? parsed.gpuCount : undefined;
      const gpuVendor = asString(parsed, 'gpuVendor');
      const immichGpu = gpuVendor === 'nvidia' || gpuVendor === 'amd' ? gpuVendor : undefined;
      const toolCallParser = asString(parsed, 'toolCallParser');
      const toolCallingEnabled = typeof parsed.toolCallingEnabled === 'boolean' ? parsed.toolCallingEnabled : undefined;

      const requestBody: Record<string, unknown> = { appType, name, clusterId: cluster.id, strategy };
      if (appType === 'vllm') {
        if (model) requestBody.vllmModel = model;
        if (gpuCount !== undefined) requestBody.vllmGpuCount = gpuCount;
        if (gpuVendor === 'nvidia' || gpuVendor === 'amd') requestBody.vllmGpuVendor = gpuVendor;
        if (toolCallParser) requestBody.vllmToolCallParser = toolCallParser;
        if (toolCallingEnabled !== undefined) requestBody.vllmToolCallingEnabled = toolCallingEnabled;
      } else if (appType === 'tabbyapi') {
        if (model) requestBody.tabbyModel = model;
        if (revision) requestBody.tabbyRevision = revision;
        if (gpuCount !== undefined) requestBody.tabbyGpuCount = gpuCount;
        if (toolCallParser) requestBody.tabbyToolFormat = toolCallParser;
      } else if (appType === 'radiance') {
        if (model) requestBody.radianceModel = model;
        if (gpuCount !== undefined) requestBody.radianceGpuCount = gpuCount;
      } else if (appType === 'immich') {
        if (gpuCount !== undefined && !gpuVendor) return refuse('say which GPU Immich\'s photo recognition runs on, as gpuVendor nvidia or amd; with none named it runs on the CPU');
        if (gpuCount !== undefined && gpuCount > 1) return refuse(`Immich's photo recognition runs on one GPU, not ${gpuCount}`);
        if (gpuVendor && !immichGpu) return refuse(`Immich's photo recognition runs on an nvidia or amd GPU, or on the CPU, not on "${gpuVendor}"`);
        if (immichGpu) requestBody.immichGpu = immichGpu;
      }

      const checked = deployRequestFrom(requestBody);
      if ('problem' in checked) return refuse(checked.problem);

      const proposalParams: Record<string, string> = { appType, name, clusterId: cluster.id, strategy };
      const cardFields: [string, string][] = [['App', type.label ?? appType], ['Name', name], ['Cluster', cluster.name], ['Strategy', strategy]];
      if (model) cardFields.push(['Model', model]);
      if (appType === 'vllm') {
        if (model) proposalParams.vllmModel = model;
        if (gpuCount !== undefined) proposalParams.vllmGpuCount = String(gpuCount);
        if (gpuVendor === 'nvidia' || gpuVendor === 'amd') proposalParams.vllmGpuVendor = gpuVendor;
        if (toolCallingEnabled !== undefined) proposalParams.vllmToolCallingEnabled = String(toolCallingEnabled);
        if (toolCallParser) proposalParams.vllmToolCallParser = toolCallParser;
      } else if (appType === 'tabbyapi') {
        if (model) proposalParams.tabbyModel = model;
        if (revision) proposalParams.tabbyRevision = revision;
        if (gpuCount !== undefined) proposalParams.tabbyGpuCount = String(gpuCount);
        if (toolCallParser) proposalParams.tabbyToolFormat = toolCallParser;
      } else if (appType === 'radiance') {
        if (model) proposalParams.radianceModel = model;
        if (gpuCount !== undefined) proposalParams.radianceGpuCount = String(gpuCount);
      } else if (appType === 'immich') {
        if (immichGpu) proposalParams.immichGpu = immichGpu;
        cardFields.push(['Photo recognition', immichGpu ? `On one ${GPU_VENDOR_LABELS[immichGpu]} GPU` : 'On the CPU']);
      }

      if (stores.planDeploy && (appType === 'vllm' || appType === 'tabbyapi' || appType === 'radiance')) {
        const plan = await stores.planDeploy(checked.request, caller.ownerId);
        if (plan.context && !plan.context.fits) return refuse(plan.context.reason);
        if (plan.toolParser && appType === 'vllm' && toolCallingEnabled !== false) {
          if (toolCallParser) {
            const supported = plan.toolParser.availableParsers.map((entry) => entry.parser);
            if (supported.length > 0 && !supported.includes(toolCallParser)) {
              return refuse(`${toolCallParser} is not supported by ${plan.toolParser.image} — supported parsers: ${supported.join(', ')}`);
            }
            proposalParams.vllmToolCallingEnabled = 'true';
            proposalParams.vllmToolCallParser = toolCallParser;
            cardFields.push(['Tool parser', `${toolCallParser} (you picked)`]);
          } else if (plan.toolParser.source === 'ask') {
            const valid = plan.toolParser.availableParsers.map((entry) => entry.parser).join(', ');
            return refuse(`${plan.toolParser.problem}${valid ? ` (supported by ${plan.toolParser.image}: ${valid})` : ''}`);
          } else if (plan.toolParser.source !== 'not-needed') {
            proposalParams.vllmToolCallingEnabled = 'true';
            proposalParams.vllmToolCallParser = plan.toolParser.parser;
            cardFields.push(['Tool parser', `${plan.toolParser.parser} (${plan.toolParser.sourceLabel})`]);
          }
        } else if (plan.toolParser && appType === 'tabbyapi' && !toolCallParser && plan.toolParser.source !== 'ask' && plan.toolParser.source !== 'not-needed') {
          proposalParams.tabbyToolFormat = plan.toolParser.parser;
          cardFields.push(['Tool format', `${plan.toolParser.parser} (${plan.toolParser.sourceLabel})`]);
        }
      }

      return propose(caller, 'deploy_app', proposalParams, `deploy ${type.label ?? appType} as ${name} on ${cluster.name}`, [
        section(undefined, [fields(...cardFields)]),
      ]);
    },

    async propose_deploy_project({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner to deploy for');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const { project } = found;
      if (!project.targetClusterId) return refuse(`${project.name} has no cluster to deploy to yet`);
      const runs = await succeededRuns(project);
      const wantedRun = asString(parsed, 'runId');
      const run = wantedRun ? runs.find((entry) => entry.id === wantedRun) : runs[0];
      if (!run?.imageTag) return refuse(`${project.name} has no successful build${wantedRun ? ` called ${wantedRun}` : ''} to deploy — get_project_pipeline says why`);

      return propose(caller, 'deploy_project', { projectId: project.id, runId: run.id }, `deploy ${project.name} from build ${run.id}`, [
        section(undefined, [fields(
          ['Project', project.name],
          ['Build', `${run.id}${run.commitSha ? ` (${run.commitSha.slice(0, 8)})` : ''}`],
          ['Image', run.imageTag, 'code'],
          ['Cluster', project.targetClusterId],
        )]),
      ], found.treeId);
    },

    async propose_project_env({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner to change a project for');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const incoming = parsed.env;
      if (typeof incoming !== 'object' || incoming === null || Array.isArray(incoming)) {
        return refuse('env has to be an object of KEY: value — and never a secret; secrets go through request_secret');
      }
      const change = envChanges(found.project.deployEnv, incoming as Record<string, unknown>);
      if ('problem' in change) return refuse(change.problem);
      return propose(caller, 'set_project_env', { projectId: found.project.id, env: change.merged }, `change ${change.changed.length} environment variable${change.changed.length === 1 ? '' : 's'} of ${found.project.name}`, [
        section(undefined, [fields(['Project', found.project.name])]),
        section('What changes', [code(change.changed.join('\n')), text('Takes effect on the next deploy.'), text('Plain values. Agents can read these. Passwords and tokens go under Secrets.')]),
      ], found.treeId);
    },

    async propose_app_spec({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner to add an app for');
      const raw = typeof parsed.spec === 'string' ? (() => { try { return JSON.parse(parsed.spec as string) as unknown; } catch { return undefined; } })() : parsed.spec;
      if (!raw || typeof raw !== 'object') return refuse('spec has to be the whole app spec as an object');
      const problems = validateSpec(raw);
      if (problems.length) return refuse(`${explainSpecProblems(problems)}\nNothing was proposed — send the whole spec again with that fixed.`);
      const spec = raw as { id: string; image: string; ports?: { name?: string; port: number }[]; env?: { name: string; generate?: unknown; fromSecret?: string }[]; volumes?: { name?: string; size?: string; type?: string }[] };
      const existing = (await stores.appTypes(caller.ownerId)).find((entry) => entry.id === spec.id);
      if (existing?.builtIn) return refuse(`"${spec.id}" ships with the platform and cannot be replaced — pick another id`);

      return propose(caller, 'add_app_spec', { spec: JSON.stringify(raw) }, `${existing ? 'replace' : 'add'} the app "${spec.id}" in the catalogue`, [
        section(undefined, [
          fields(
            ['App', `${spec.id}${existing ? ' (replaces your earlier one)' : ''}`],
            ['Image', spec.image, 'code'],
            ['Ports', spec.ports?.map((port) => `${port.port}${port.name ? ` (${port.name})` : ''}`).join(', ')],
            ['Environment', spec.env?.map((entry) => (entry.generate ? `${entry.name} (generated)` : entry.name)).join(', ')],
            ['Volumes', spec.volumes?.map((volume) => `${volume.name ?? 'data'} ${volume.size ?? ''}`.trim()).join(', ')],
          ),
          text('Deployable from the catalogue once added.'),
        ]),
      ]);
    },

    async propose_project_dependency({ parsed, caller }): Promise<ToolOutcome> {
      if (!caller.ownerId) return refuse('this run has no owner to change a project for');
      const found = await scoped(caller.ownerId, parsed, caller);
      if ('problem' in found) return refuse(found.problem);
      const service = asString(parsed, 'service');
      if (!service) return refuse('name the service the project should be able to use');
      if ((found.project.needs ?? []).some((need) => need.service === service)) {
        return answer(`${found.project.name} already uses ${service}`, `${found.project.name} already depends on ${service}.`);
      }
      const as = asString(parsed, 'as');
      const check = await stores.bindingCheck(caller.ownerId, service, as);
      if ('problem' in check) return refuse(check.problem);
      return propose(caller, 'add_project_dependency', { projectId: found.project.id, service, ...(as ? { as } : {}) }, `let ${found.project.name} use ${service}`, [
        section(undefined, [
          fields(['Project', found.project.name], ['Service', `${service} (${check.type})`], ['Mounted at', `$SERVICE_BINDING_ROOT/${check.name}/`, 'code']),
          text('Takes effect on the next deploy.'),
        ]),
      ], found.treeId);
    },
  };
}
