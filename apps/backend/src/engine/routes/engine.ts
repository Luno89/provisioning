import type { ExtensionService, ExtensionState } from '../services/ExtensionService.js';
import { attachmentScope, readAttachments, type AttachableFile } from '../lib/attachments.js';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { asyncRoute, fieldsOf, principalFrom } from '../../platform/index.js';
import { collaboratorAgent, conversationReach, NoNoteToAskError, type Conversation, type ConversationProject } from '../lib/conversations.js';
import type { ApprovalService } from '../services/ApprovalService.js';
import {
  EngineUnavailableError,
  UnknownAgentError,
  UnknownProcedureError,
  MachineUnavailableError,
  type RunStarter,
  type StartRunRequest,
  type AgentRegistry,
  blockedBy,
  isReady,
  type Task,
  type TaskStatus,
} from '../../engine-host/index.js';
import type { StoredNodeTrace } from '../lib/run-traces.js';
import type { UsedByRun } from '../services/RunCopies.js';
import { decideTask,type TaskAccess } from '../services/TaskDecisions.js';
import type { WorkspaceImage } from '../../engine-host/sandboxes/warm-images.js';
import type { PruneReport } from '../../engine-host/sandboxes/prune-images.js';
import { SwitchedOffError } from '../lib/extension-settings.js';
import { samplingAt, temperatureProblem } from '../lib/run-knobs.js';
import type { RunEnding } from '../store.js';

export type { TaskAccess } from '../services/TaskDecisions.js';

export interface TraceAccess {
  list(ownerId: string, runId: string): Promise<StoredNodeTrace[]>;
  used(ownerId: string, runId: string): Promise<UsedByRun | undefined>;
}

export interface WorkspaceImageAccess {
  standing(ownerId?: string): Promise<WorkspaceImage[]>;
  prune(): Promise<PruneReport | undefined>;
}

export interface EngineRouterDeps {
  runs: RunStarter;
  conversations: () => Promise<Pick<Conversation, 'id' | 'ownerId' | 'projectId' | 'agentSlug'>[]>;
  projects: () => Promise<Array<ConversationProject & { name: string }>>;
  attachable?: ((ownerId: string, fileId: string) => Promise<AttachableFile | undefined>) | undefined;
  approvals: Pick<ApprovalService, 'approve' | 'answer' | 'cancel'>;
  registry: AgentRegistry;
  traces?: TraceAccess | undefined;
  endings?: { list(ownerId: string, runIds: readonly string[]): Promise<RunEnding[]> } | undefined;
  tasks?: TaskAccess | undefined;
  accepted?: ((ownerId: string, task: Task) => Promise<{ waiting: string[] } | undefined>) | undefined;
  images?: WorkspaceImageAccess | undefined;
  admin?: RequestHandler | undefined;
  extensions?: Pick<ExtensionService, 'list' | 'setEnabled' | 'create' | 'update' | 'remove' | 'publish' | 'removeOperation'> | undefined;
}

const ENDINGS_AT_ONCE = 100;

const userOf = (req: Request): { id: string; email?: string | undefined } =>
  (req as unknown as { user: { id: string; email?: string | undefined } }).user;

const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const fail = (res: Response, err: unknown): Response => {
  if (err instanceof EngineUnavailableError) return res.status(503).json({ error: err.message });
  if (err instanceof UnknownAgentError) return res.status(404).json({ error: err.message });
  if (err instanceof UnknownProcedureError) return res.status(404).json({ error: err.message });
  if (err instanceof MachineUnavailableError) return res.status(409).json({ error: err.message, code: 'MACHINE_UNAVAILABLE' });
  if (err instanceof SwitchedOffError) return res.status(409).json({ error: err.message, code: 'SWITCHED_OFF' });
  if (err instanceof NoNoteToAskError) return res.status(409).json({ error: err.message });
  throw err;
};

export const extensionSummary = ({ extension, enabled, alwaysOn, authored, latest }: ExtensionState) => ({
  id: extension.id,
  title: extension.title,
  describe: extension.describe,
  version: extension.version,
  enabled,
  alwaysOn,
  authored,
  ...(latest ? { latest } : {}),
  requires: extension.requires ?? [],
  operations: extension.operations ?? [],
  groups: extension.groups ?? [],
  tools: (extension.tools ?? []).map((tool) => tool.name),
  personas: (extension.personas ?? []).map((persona) => persona.slug),
  procedures: (extension.procedures ?? []).map((procedure) => procedure.id),
});

export function engineRouter(deps: EngineRouterDeps): Router {
  const router = Router();

  const summary = extensionSummary;

  router.get('/extensions', asyncRoute(async (req: Request, res: Response) => {
    res.json(deps.extensions ? (await deps.extensions.list(userOf(req).id)).map(summary) : []);
  }));

  type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
  const answer = <T>(res: Response, outcome: Outcome<T>, shape: (value: T) => unknown = (value) => value) =>
    (outcome.ok ? res.json(shape(outcome.value)) : res.status(outcome.status).json({ error: outcome.error }));
  const listed = (states: ExtensionState[]) => states.map(summary);
  const own = (res: Response) => {
    if (deps.extensions) return deps.extensions;
    res.status(503).json({ error: 'extensions are not available here' });
    return undefined;
  };

  router.post('/extensions', asyncRoute(async (req: Request, res: Response) => {
    const extensions = own(res);
    if (!extensions) return;
    const body = (req.body ?? {}) as { id?: unknown; title?: unknown; describe?: unknown };
    answer(res, await extensions.create(userOf(req).id, { id: String(body.id ?? ''), title: String(body.title ?? ''), describe: typeof body.describe === 'string' ? body.describe : undefined }), listed);
  }));

  router.put('/extensions/:id', asyncRoute(async (req: Request, res: Response) => {
    const extensions = own(res);
    if (!extensions) return;
    answer(res, await extensions.update(userOf(req).id, String(req.params.id), (req.body ?? {}) as never), listed);
  }));

  router.delete('/extensions/:id', asyncRoute(async (req: Request, res: Response) => {
    const extensions = own(res);
    if (!extensions) return;
    answer(res, await extensions.remove(userOf(req).id, String(req.params.id)), listed);
  }));

  router.post('/extensions/:id/operations', asyncRoute(async (req: Request, res: Response) => {
    const extensions = own(res);
    if (!extensions) return;
    const body = (req.body ?? {}) as { name?: unknown; group?: unknown };
    if (!body.group || typeof body.group !== 'object') return res.status(400).json({ error: 'send the group to publish as "group"' });
    return answer(res, await extensions.publish(userOf(req).id, String(req.params.id), String(body.name ?? ''), body.group as never));
  }));

  router.delete('/extensions/:id/operations/:name', asyncRoute(async (req: Request, res: Response) => {
    const extensions = own(res);
    if (!extensions) return;
    answer(res, await extensions.removeOperation(userOf(req).id, String(req.params.id), String(req.params.name)), listed);
  }));

  router.put('/extensions/:id/enabled', asyncRoute(async (req: Request, res: Response) => {
    if (!deps.extensions) return res.status(503).json({ error: 'extensions are not available here' });
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'say whether the extension is enabled, as true or false' });
    const outcome = await deps.extensions.setEnabled(userOf(req).id, String(req.params.id), enabled);
    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });
    return res.json(outcome.value.map(summary));
  }));

  router.get('/agents', asyncRoute(async (req: Request, res: Response) => {
    const agents = await deps.registry.agents(userOf(req).id);
    res.json(agents.map((agent) => ({
      slug: agent.slug,
      name: agent.name,
      description: agent.description,
      loop: agent.procedure,
      tools: agent.tools,
      canDelegateTo: agent.agents ?? [],
      inputs: agent.interface?.inputs ?? null,
      mine: agent.ownerId !== undefined,
    })));
  }));

  router.get('/chat-model', asyncRoute(async (req: Request, res: Response) => {
    const agent = typeof req.query.agent === 'string' ? req.query.agent.trim() : '';
    if (!agent) return res.status(400).json({ error: 'agent is required' });
    const modelId = typeof req.query.modelId === 'string' && req.query.modelId ? req.query.modelId : undefined;
    try {
      return res.json(await deps.runs.chatModel(userOf(req).id, agent, modelId));
    } catch (err) {
      return fail(res, err);
    }
  }));

  router.get('/tasks', asyncRoute(async (req: Request, res: Response) => {
    if (!deps.tasks) return res.json([]);

    const all = await deps.tasks.list(userOf(req).id);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const shown = status ? all.filter((task) => task.status === status) : all;

    return res.json(shown.map((task) => ({
      ...task,
      ready: isReady(task, all),
      waitingOn: blockedBy(task, all).map((dependency) => ({
        id: dependency.id,
        title: dependency.title,
        status: dependency.status,
      })),
    })));
  }));

  const decide = (status: Extract<TaskStatus, 'accepted' | 'dropped'>) => asyncRoute(async (req: Request, res: Response) => {
    if (!deps.tasks) return res.status(503).json({ error: 'Work is not being tracked on this server.' });
    const decided = await decideTask(deps.tasks, deps.accepted, userOf(req).id, String(req.params.taskId), status);
    if (!decided) return res.status(404).json({ error: 'No such task' });
    return res.json(decided);
  });

  router.post('/tasks/:taskId/accept', decide('accepted'));
  router.post('/tasks/:taskId/drop', decide('dropped'));

  router.post('/runs', asyncRoute(async (req: Request, res: Response) => {
    const { agent, message, inputs, conversationId, modelId, modelReach, temperature, procedure, asks, attachments, messageId } = fieldsOf(req.body);

    if (typeof agent !== 'string' || !agent.trim()) {
      return res.status(400).json({ error: 'agent is required' });
    }
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'message is required' });
    }
    const knobProblem = temperatureProblem(temperature);
    if (knobProblem) return res.status(400).json({ error: knobProblem });
    if (asks !== undefined && (typeof asks !== 'string' || !asks || typeof conversationId !== 'string')) {
      return res.status(400).json({ error: 'asks names the time of a posted message, and needs its conversationId' });
    }
    if (messageId !== undefined && (typeof messageId !== 'string' || !MESSAGE_ID.test(messageId))) {
      return res.status(400).json({ error: 'messageId names the message the chat sent: up to 64 letters, digits, dashes and underscores' });
    }

    const principal = principalFrom(req);
    const projects = await deps.projects();
    const reached = typeof conversationId === 'string' ? conversationReach(await deps.conversations(), projects, principal, conversationId, 'ask') : undefined;
    if (reached && !('found' in reached)) return res.status(reached.status).json({ error: reached.error });
    const conversation = reached?.found;
    const asking = conversation && conversation.ownerId !== principal.id ? conversation : undefined;
    const ownerId = conversation?.ownerId ?? principal.id;
    const scope = attachmentScope(conversation ?? { ownerId }, principal.id, attachments === undefined ? [] : projects);
    const find = deps.attachable;
    const attached = await readAttachments(attachments, find ? (fileId) => find(ownerId, fileId) : undefined, scope?.projects ?? [], scope?.onlyIn);
    if (!attached.ok) return res.status(400).json({ error: attached.why });

    const pickers: Pick<StartRunRequest, 'agentSlug' | 'inputs' | 'modelId' | 'modelReach' | 'sampling' | 'procedureId'> = asking ?{ agentSlug: collaboratorAgent(asking) } : {
      agentSlug: agent,
      ...(inputs && typeof inputs === 'object' ? { inputs: inputs as Record<string, unknown> } : {}),
      ...(typeof modelId === 'string' && modelId ? { modelId } : {}),
      ...(modelReach === 'handoffs' || modelReach === 'chat' ? { modelReach } : {}),
      ...(typeof temperature === 'number' ? { sampling: samplingAt(temperature) } : {}),
      ...(typeof procedure === 'string' && procedure.trim() ? { procedureId: procedure.trim() } : {}),
    };

    try {
      const started = await deps.runs.start({
        ownerId,
        startedBy: 'person',
        ...(asking?.projectId ? { asker: principal, projectId: asking.projectId } : {}),
        ...(attached.attachments.length ? { attachments: attached.attachments } : {}),
        ...pickers,
        message,
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
        ...(typeof asks === 'string' ? { asks } : {}),
        ...(typeof messageId === 'string' ? { messageId } : {}),
      });
      return res.status(201).json(started);
    } catch (err) {
      return fail(res, err);
    }
  }));

  router.get('/runs/endings', asyncRoute(async (req: Request, res: Response) => {
    const ids = String(req.query.ids ?? '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, ENDINGS_AT_ONCE);
    const endings = deps.endings && ids.length ? await deps.endings.list(userOf(req).id, ids) : [];
    return res.json({ endings });
  }));

  router.get('/runs/:runId/traces', asyncRoute(async (req: Request, res: Response) => {
    const traces = deps.traces ? await deps.traces.list(userOf(req).id, String(req.params.runId)) : [];
    return res.json({ traces });
  }));

  router.get('/runs/:runId/used', asyncRoute(async (req: Request, res: Response) => {
    const used = await deps.traces?.used(userOf(req).id, String(req.params.runId));
    return res.json({ used: used ?? null });
  }));

  router.post('/runs/:runId/answer', asyncRoute(async (req: Request, res: Response) => {
    const { nodeId, value } = fieldsOf(req.body);
    if (typeof nodeId !== 'string') return res.status(400).json({ error: 'nodeId is required' });

    try {
      if (await deps.approvals.answer(userOf(req).id, String(req.params.runId), nodeId, value) === 'not-yours') return res.status(404).json({ error: 'You have no run with that id' });
      return res.json({ ok: true });
    } catch (err) {
      return fail(res, err);
    }
  }));

  router.post('/runs/:runId/approve', asyncRoute(async (req: Request, res: Response) => {
    const { callId, allowed, forRun, conversationId, tool, auto } = fieldsOf(req.body);
    if (typeof callId !== 'string') return res.status(400).json({ error: 'callId is required' });
    if (typeof allowed !== 'boolean') return res.status(400).json({ error: 'allowed must be true or false' });
    if (auto !== undefined && auto !== 'agent' && auto !== 'tree') return res.status(400).json({ error: 'auto is agent or tree' });
    const conversation = typeof conversationId === 'string' && typeof tool === 'string' && tool ? { id: conversationId, tool } : undefined;

    try {
      const outcome = await deps.approvals.approve(userOf(req).id, String(req.params.runId), { callId, allowed, forRun: forRun === true, conversation, ...(auto ? { auto } : {}) });
      if (typeof outcome === 'object') return res.status(409).json({ error: outcome.refused });
      if (outcome === 'not-yours') return res.status(404).json({ error: 'You have no run with that id' });
      if (outcome === 'no-such-conversation') return res.status(404).json({ error: 'You have no conversation with that id' });
      return res.json({ ok: true });
    } catch (err) {
      return fail(res, err);
    }
  }));

  router.post('/runs/:runId/cancel', asyncRoute(async (req: Request, res: Response) => {
    try {
      if (await deps.approvals.cancel(userOf(req).id, String(req.params.runId), userOf(req).email) === 'not-yours') return res.status(404).json({ error: 'You have no run with that id' });
      return res.json({ ok: true });
    } catch (err) {
      return fail(res, err);
    }
  }));

  router.get('/images', asyncRoute(async (req: Request, res: Response) => {
    if (!deps.images) return res.status(404).json({ error: 'Workspace images are not wired here' });
    return res.json({ images: await deps.images.standing(userOf(req).id) });
  }));

  if (deps.images && deps.admin) {
    const images = deps.images;
    router.post('/images/prune', deps.admin, asyncRoute(async (_req: Request, res: Response) => {
      const report = await images.prune();
      if (!report) return res.status(501).json({ error: 'There is no registry account, so there is nothing to sweep' });
      return res.json({ report });
    }));
  }

  return router;
}
