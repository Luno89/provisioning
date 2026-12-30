import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { beforeAll, describe, expect, it } from 'vitest';
import { untilFound, waiting } from '@koala/provision';
import { encryptValue } from '../../platform/lib/crypto.js';
import { ASKER, ASKS_A_PERSON } from '../../engine/testing/asks-a-person.js';
import { runsFingerprint, type McpServerRecord, type ServerRuns } from '../../engine/lib/mcp-servers.js';
import type { AgentChange } from '../../engine/lib/agent-changes.js';
import { workspaceBuildRunId } from '../../engine/lib/workspace-builds.js';
import { BUILD_WORKSPACE } from '../../extensions/workspace/procedures.js';
import { COLLABORATOR_ROLE } from '../../platform/lib/permissions.js';
import type { HarnessUser } from '../../platform/routes/test-harness.js';
import type { Tree } from '../lib/trees.js';
import { wiredKoala } from '../testing/wired-koala.js';

const AT = '2026-12-27T10:00:00.000Z';
const OWNER = 'owner-1';
const EMAIL = 'owner@example.com';
const WORKSPACE_FILE = '.koala/workspace.json';

const koala = await wiredKoala(OWNER, EMAIL);

interface Answer<T> { status: number; data: T }

const api = <T>(path: string, method = 'GET', data?: unknown): Promise<Answer<T>> =>
  axios.request<T>({ url: koala.url(`/api${path}`), method, data, validateStatus: () => true });

const said = <T>(answer: Answer<T>, status: number): T => {
  expect(answer.status, JSON.stringify(answer.data)).toBe(status);
  return answer.data;
};

const treeOf = async (name: string, type = 'api-service'): Promise<Tree> => said(await api<Tree>('/trees', 'POST', { name, type, goal: 'Sell scales' }), 201);

const projectOf = (tree: Tree): string => {
  const [project] = tree.projectIds ?? [];
  if (!project) throw new Error(`${tree.name} was given no project`);
  return project;
};

async function storyIn(tree: Tree, title: string, status: 'pending' | 'failed' = 'pending', findings?: string): Promise<{ branch: string; leaf: string }> {
  const [branch, leaf] = [randomUUID(), randomUUID()];
  const ownerId = OWNER;
  await koala.db.projects.saveBranch({ id: branch, ownerId, treeId: tree.id, title: `The feature of ${title}`, createdAt: AT, updatedAt: AT });
  await koala.db.projects.saveLeaf({ id: leaf, ownerId, branchId: branch, title, status, ...(findings ? { findings } : {}), createdAt: AT, updatedAt: AT });
  return { branch, leaf };
}

interface Told { messages: { content: string }[] }
const saidIn = async (conversationId: string): Promise<string[]> => said(await api<Told>(`/conversations/${conversationId}`), 200).messages.map((message) => message.content);
const channelOf = async (projectId: string): Promise<string> => said(await api<{ general: { id: string } }>(`/projects/${projectId}/rooms`), 200).general.id;

const told = (conversationId: string, what: RegExp): Promise<string> => untilFound(`the conversation to say ${String(what)}`, async () => {
  const messages = await saidIn(conversationId);
  return messages.find((message) => what.test(message)) ?? waiting(`it says ${JSON.stringify(messages)}`);
});

interface TreeRun { state: string; turnId?: string; reason?: string }
const runOf = async (tree: Tree): Promise<TreeRun> => said(await api<TreeRun>(`/trees/${tree.id}/run`), 200);
const runEnds = (tree: Tree): Promise<TreeRun> => untilFound(`the run of ${tree.name} to end`, async () => {
  const run = await runOf(tree);
  return run.state === 'running' ? waiting('it is still running') : run;
});

async function asksOnce(tree: Tree): Promise<string> {
  const { turnId } = said(await api<TreeRun>(`/trees/${tree.id}/run`, 'POST'), 202);
  if (!turnId) throw new Error(`${tree.name} was started without a turn`);
  expect(await koala.waitsForAnswer(turnId)).toEqual(['ask']);
  return turnId;
}

const READER = { id: 'reader', name: 'Reader', actions: [] };
const withReaders = (projectId: string) => koala.db.projects.saveProjectInfo({ id: projectId, roles: [COLLABORATOR_ROLE, READER] });
const onProject = (id: string, tree: Tree, as: string): HarnessUser => ({ id, email: `${id}@example.com`, collaboratesOn: [{ project: projectOf(tree), as }] });
const readerOf = (tree: Tree): HarnessUser => onProject('ray', tree, READER.id);
const collaboratorOf = (tree: Tree): HarnessUser => onProject('bo', tree, COLLABORATOR_ROLE.id);

beforeAll(async () => {
  said(await api(`/procedures/${ASKS_A_PERSON.id}`, 'PUT', ASKS_A_PERSON), 200);
  said(await api(`/agents/${ASKER.slug}`, 'PUT', ASKER), 200);
  said(await api('/agents/teller', 'PUT', { ...ASKER, slug: 'teller', name: 'Teller', procedure: 'tool-rounds' }), 200);
  for (const [id, agent] of [['asked-shop', ASKER.slug], ['told-shop', 'teller']] as const) {
    await koala.db.projects.saveTreeType({ id, ownerId: OWNER, label: id, summary: `A shop ${agent} grows.`, language: 'node', produces: 'service', doneMeans: 'It sells.', files: [], agent });
  }
});

describe('a tree on an instance, for its owner', () => {
  it('what the owner adds to its workspace is committed to its repository, opens as a document, and is being built', async () => {
    const tree = await treeOf('Scales');

    const saved = said(await api<{ committed: boolean; build: { started: boolean; runId: string } }>(`/trees/${tree.id}/workspace-file`, 'PUT', { file: { packages: { dnf: ['jq'] } }, said: 'jq reads the prices' }), 200);

    expect(saved.committed).toBe(true);
    expect(saved.build.started).toBe(true);
    const opened = said(await api<{ content: string; ref: string }>(`/documents/tree-${tree.id}?path=${WORKSPACE_FILE}`), 200);
    expect(JSON.parse(opened.content)).toEqual({ packages: { dnf: ['jq'] } });
    expect((await api(`/documents/tree-${randomUUID()}?path=${WORKSPACE_FILE}`)).status).toBe(404);
  });

  it('its page shows the workspace published for it, and how its builds ended', async () => {
    const tree = await treeOf('Published scales');
    await koala.db.engine.savePublishedWorkspace({ ownerId: OWNER, treeId: tree.id, file: { needs: ['node'] }, fingerprint: 'f1', image: 'registry.test/tree:f1', provides: ['node'], lines: [], env: [], baseEnv: [], publishedAt: AT });
    const runId = workspaceBuildRunId(tree.id, 'c0ffeec0ffee');
    await koala.db.engine.saveRunEffort({
      runId, ownerId: OWNER, agentSlug: 'workspace', procedureId: BUILD_WORKSPACE.id, procedureVersion: '1', modelKey: '', modelLabel: '', outcome: 'failed', reason: 'jq is not packaged',
      rounds: 0, toolCalls: 0, totalTokens: 0, childRuns: 0, longestReply: 0, cappedAt: 0, steps: 1, wallClockMs: 10, ask: '', limits: {}, finishedAt: AT,
    });

    const page = said(await api<{ published?: { image: string }; builds: unknown[] }>(`/trees/${tree.id}/workspace-file`), 200);

    expect(page.published?.image).toBe('registry.test/tree:f1');
    expect(page.builds).toMatchObject([{ runId, outcome: 'failed', reason: 'jq is not packaged' }]);
  });

  it('a pull request open on its repository shows on its page', async () => {
    const tree = await treeOf('Landing scales');
    const { owner, repo } = said(await api<{ owner: string; repo: string }>(`/documents/tree-${tree.id}?path=README.md`), 200);
    const gitea = async (path: string, method: string, body: unknown) => {
      said(await axios.request<unknown>({ url: `${koala.gitea.url}/api/v1/repos/${owner}/${repo}/${path}`, method, data: body, auth: { username: 'provisioning-bot', password: koala.gitea.adminPassword }, validateStatus: () => true }), 201);
    };
    await gitea('contents/prices.md', 'POST', { new_branch: 'prices', message: 'Prices', content: Buffer.from('10').toString('base64') });
    await gitea('pulls', 'POST', { title: 'Add the prices', head: 'prices', base: 'main' });

    const { pullRequests } = said(await api<{ pullRequests: { title: string; head: string; merged: boolean }[] }>(`/trees/${tree.id}/pull-requests`), 200);

    expect(pullRequests).toEqual([expect.objectContaining({ title: 'Add the prices', head: 'prices', merged: false })]);
  });

  it('a story\'s chat is made once with the story\'s title, and opened again it is the same chat as the owner left it', async () => {
    const tree = await treeOf('Chatty scales');
    const { leaf } = await storyIn(tree, 'Weigh a parcel');

    const chat = said(await api<{ id: string; title: string }>(`/items/story/${leaf}/chat`, 'POST'), 200);
    expect(chat.title).toBe('Weigh a parcel');
    said(await api(`/conversations/${chat.id}`, 'PATCH', { modelReach: 'chat' }), 200);

    expect(said(await api<{ id: string }>(`/items/story/${leaf}/chat`, 'POST'), 200).id).toBe(chat.id);
    expect(said(await api<{ modelReach: string }>(`/conversations/${chat.id}`), 200).modelReach).toBe('chat');
    expect((await api(`/items/story/${randomUUID()}/chat`, 'POST')).status).toBe(404);
  });

  it('grows with its type\'s own agent, under its project, and once answered its channel and its failed story\'s chat say how it went', async () => {
    const tree = await treeOf('Asked scales', 'asked-shop');
    const { leaf } = await storyIn(tree, 'Take a payment', 'failed', 'the card reader never answered');

    const turnId = await asksOnce(tree);
    expect((await koala.db.engine.getRunGrantOfRun(turnId))?.scope.projectId).toBe(projectOf(tree));
    said(await api(`/engine/runs/${turnId}/answer`, 'POST', { nodeId: 'ask', value: 'Postgres' }), 200);

    expect((await runEnds(tree)).state).toBe('finished');
    expect(await told(await channelOf(projectOf(tree)), /^Work on Asked scales/)).toBe('Work on Asked scales finished: 0 stories landed, 1 failed.');
    const { id } = said(await api<{ id: string }>(`/items/story/${leaf}/chat`, 'POST'), 200);
    expect(await told(id, /Take a payment/)).toBe('The story "Take a payment" failed: the card reader never answered.');
  });

  it('is drawn from the copy of the procedure its run was started with, whatever is saved since, and names what works it', async () => {
    const asks = { ...ASKS_A_PERSON, id: 'asks-first', name: 'Asks first' };
    const { contentName } = said(await api<{ contentName: string }>(`/procedures/${asks.id}`, 'PUT', asks), 200);
    said(await api('/agents/first-asker', 'PUT', { ...ASKER, slug: 'first-asker', name: 'First asker', procedure: asks.id }), 200);
    await koala.db.projects.saveTreeType({ id: 'drawn-shop', ownerId: OWNER, label: 'A drawn shop', summary: 'It asks first.', language: 'node', produces: 'service', doneMeans: 'It sells.', files: [], agent: 'first-asker' });
    const tree = await treeOf('Drawn scales', 'drawn-shop');
    await storyIn(tree, 'Weigh a card');
    expect(said(await api(`/trees/${tree.id}/worked-by`), 200)).toEqual({ kind: 'A drawn shop', agent: { slug: 'first-asker', name: 'First asker' }, procedure: { id: 'asks-first', name: 'Asks first' } });

    const turnId = await asksOnce(tree);
    const later = { ...asks, version: '2', nodes: asks.nodes.map((node) => (node.id === 'ask' ? { ...node, settings: { prompt: 'Something else?' } } : node)) };
    said(await api(`/procedures/${asks.id}?from=${contentName}`, 'PUT', later), 200);

    const drawing = said(await api<{ procedure: { id: string; nodes: { id: string; settings: { prompt?: string } }[] }; withheld: boolean }>(`/turns/${turnId}/runs/${turnId}/procedure`), 200);
    expect(drawing.procedure.id).toBe('asks-first');
    expect(drawing.procedure.nodes.find((node) => node.id === 'ask')?.settings.prompt).toBe('Which database?');
    expect(drawing.withheld).toBe(false);
    said(await api(`/engine/runs/${turnId}/answer`, 'POST', { nodeId: 'ask', value: 'Postgres' }), 200);
    expect((await runEnds(tree)).state).toBe('finished');
    const { traces } = said(await api<{ traces: { node: string }[] }>(`/engine/runs/${turnId}/traces`), 200);
    expect(traces.map((trace) => trace.node)).toContain('ask');
    const { endings } = said(await api<{ endings: { runId: string; ended?: unknown; ownerId?: string }[] }>(`/turns/${turnId}/endings?ids=${turnId}`), 200);
    expect(endings.map(({ runId, ownerId }) => ({ runId, ownerId }))).toEqual([{ runId: turnId, ownerId: undefined }]);
  });

  it('that told of what is live is shown to those on its project who may see builds, and to nobody else on it', async () => {
    const tree = await treeOf('Live scales', 'asked-shop');
    await storyIn(tree, 'Weigh a parcel now');
    const turnId = await asksOnce(tree);
    await withReaders(projectOf(tree));
    const asked = () => api(`/turns/${turnId}/endings?ids=${turnId}`);

    expect((await koala.asked(readerOf(tree), asked)).status).toBe(200);
    await koala.db.engine.markTurnAboutBuilds(turnId);

    expect((await koala.asked(readerOf(tree), asked)).status).toBe(403);
    expect((await koala.asked(collaboratorOf(tree), asked)).status).toBe(200);
    said(await api(`/engine/runs/${turnId}/answer`, 'POST', { nodeId: 'ask', value: 'Postgres' }), 200);
    await runEnds(tree);
  });

  it('asked as a question has its plan approved at once, which says why it could not be written here, and is refused, making nothing, when the owner has no such agent', async () => {
    const kind = (id: string, agent: string) => koala.db.projects.saveTreeType({ id, ownerId: OWNER, label: `A ${id}`, summary: 'It answers.', language: 'base', produces: 'artefact', doneMeans: 'It is answered.', files: [], agent });
    await kind('answer', ASKER.slug);
    await kind('riddle', 'nobody-here');

    const refused = said(await api<{ error: string }>('/trees/asked', 'POST', { type: 'riddle', question: 'Which scales sell best?' }), 409);
    expect(refused.error).toContain('"nobody-here", which is not one of your agents');
    expect(said(await api<Tree[]>('/trees'), 200).filter((entry) => entry.type === 'riddle')).toEqual([]);

    const tree = said(await api<Tree>('/trees/asked', 'POST', { type: 'answer', question: 'Which scales sell best?' }), 201);
    expect(tree.name).toBe('Which scales sell best?');
    const plan = await untilFound('the asked work\'s plan to be settled', async () => {
      const found = said(await api<{ status: string; reason?: string; plan?: { treeId?: string } }[]>('/plans'), 200).find((entry) => entry.plan?.treeId === tree.id);
      return found && found.status !== 'adopting' ? found : waiting(`it stands at ${JSON.stringify(found)}`);
    });
    expect(plan).toMatchObject({ status: 'failed', reason: expect.stringMatching(/this process runs in no cluster of its own/) as unknown });
  });

  it('that makes no app is given a project without a repository when the owner asks for one', async () => {
    await koala.db.projects.saveTreeType({ id: 'survey', ownerId: OWNER, label: 'A survey', summary: 'It is written.', language: 'base', produces: 'artefact', doneMeans: 'It is written.', files: [], agent: ASKER.slug });

    const tree = said(await api<Tree>('/trees', 'POST', { name: 'Scales survey', type: 'survey', goal: 'Who buys scales', asProject: true }), 201);

    const project = (await koala.db.projects.getProjects()).find((entry) => entry.id === projectOf(tree));
    expect(project).toMatchObject({ name: 'Scales survey', ownerId: OWNER });
    expect(project?.giteaRepo).toBeFalsy();
  });

  it('works with the model the owner chose for it, and says so when that model is gone', async () => {
    const tree = await treeOf('Modelled scales', 'told-shop');
    await storyIn(tree, 'Weigh a letter');
    const kept = (await koala.db.projects.getTrees()).find((entry) => entry.id === tree.id)!;
    await koala.db.projects.saveTree({ ...kept, models: { teller: 'model-that-left' } });
    for (const id of ['model-one', 'model-two']) await koala.db.models.saveModelEndpoint({ id, ownerId: OWNER, name: id, baseUrl: `${koala.holdsNothing}/v1`, model: id, createdAt: AT });

    said(await api(`/trees/${tree.id}/run`, 'POST'), 202);

    expect((await runEnds(tree)).reason).toContain('model-that-left');
  });

  it('does not run while the extension its agent comes with is switched off, saying so', async () => {
    const tree = await treeOf('Switched scales');
    await storyIn(tree, 'Weigh a crate');
    const turned = async (id: string, enabled: boolean) => said(await api(`/engine/extensions/${id}/enabled`, 'PUT', { enabled }), 200);
    await turned('workspace', false);
    await turned('grove', false);

    const refused = await api<{ error: string }>(`/trees/${tree.id}/run`, 'POST');
    await turned('grove', true);
    await turned('workspace', true);

    expect(said(refused, 409).error).toMatch(/switched off/i);
  });

  it('deleted while it grows, its run is stopped, and as its workspace cannot be saved it is kept, saying why', async () => {
    const tree = await treeOf('Dropped scales', 'asked-shop');
    await storyIn(tree, 'Weigh a coin');
    await asksOnce(tree);

    const deleted = await api<{ error: string }>(`/trees/${tree.id}`, 'DELETE');

    expect(said(deleted, 409).error).toMatch(/this process runs in no cluster of its own/);
    expect((await runEnds(tree)).state).not.toBe('running');
    expect(said(await api<{ id: string }[]>('/trees'), 200).map((entry) => entry.id)).toContain(tree.id);
  });

  it('a plan for a story that is gone is shown as out of date, naming the story', async () => {
    const tree = await treeOf('Planned scales');
    const { leaf } = await storyIn(tree, 'Weigh a ship');
    const plan = (id: string, leafId: string, leafTitle: string) => koala.db.projects.savePlanProposal({ id, ownerId: OWNER, status: 'proposed', leafPlan: { leafId, leafTitle, treeId: tree.id, mode: 'replan', why: 'it changed', brief: 'Weigh it again', tasks: [] }, createdAt: AT, updatedAt: AT });
    await plan('plan-for-kept', leaf, 'Weigh a ship');
    await plan('plan-for-gone', 'no-such-story', 'Weigh a whale');

    const plans = said(await api<{ id: string; status: string; reason?: string }[]>('/plans'), 200);

    expect(plans.find((entry) => entry.id === 'plan-for-kept')?.status).toBe('proposed');
    expect(plans.find((entry) => entry.id === 'plan-for-gone')).toMatchObject({ status: 'superseded', reason: 'out of date: the story "Weigh a whale" is gone' });
  });
});

describe('the engine on an instance with a repository server, for its owner', () => {
  it('a prompt the bench compared is the agent\'s once the owner accepts it, and not when the agent\'s prompt changed since', async () => {
    const promptOf = async () => (await koala.db.engine.getEnginePersonas(OWNER)).find((agent) => agent.slug === 'prompted')?.prompt;
    said(await api('/agents/prompted', 'PUT', { ...ASKER, slug: 'prompted', name: 'Prompted' }), 200);
    const change = (id: string): AgentChange => ({ id, ownerId: OWNER, kind: 'prompt', agent: 'prompted', prompt: `You ask well, says ${id}.`, currentPrompt: 'You ask.', why: 'it guessed', status: 'ready', createdAt: AT });
    for (const id of ['first', 'second']) await koala.db.checks.saveEvalRecord('evalAgentChanges', change(id));

    said(await api('/evals/level2/changes/first/accept', 'POST', {}), 200);
    expect(await promptOf()).toBe('You ask well, says first.');

    expect((await api('/evals/level2/changes/second/accept', 'POST', {})).status).toBe(409);
    expect(await promptOf()).toBe('You ask well, says first.');
  });

  it('a turn in a project\'s chat that told of what is live opens for those who may see its builds, and it says which versions it ran with', async () => {
    const tree = await treeOf('Chatting scales');
    await withReaders(projectOf(tree));
    const { id } = said(await api<{ id: string }>('/conversations', 'POST', { title: 'About prices', projectId: projectOf(tree) }), 200);
    const { runId } = said(await api<{ runId: string }>('/engine/runs', 'POST', { agent: ASKER.slug, message: 'Set up the shop.', conversationId: id }), 201);
    await koala.waitsForAnswer(runId);

    const { used } = said(await api<{ used: { agent: { id: string }; procedure: { id: string } } }>(`/engine/runs/${runId}/used`), 200);
    expect(used).toMatchObject({ agent: { id: ASKER.slug }, procedure: { id: ASKS_A_PERSON.id } });
    const { turns } = said(await api<{ turns: { turnId: string; agentId?: string }[] }>('/turns'), 200);
    expect(turns.find((turn) => turn.turnId === runId)).toMatchObject({ agentId: ASKER.slug });

    const opened = () => api<{ entries: unknown[] }>(`/turns/${runId}`);
    expect(said(await koala.asked(readerOf(tree), opened), 200).entries).not.toEqual([]);
    await koala.db.engine.markTurnAboutBuilds(runId);
    expect((await koala.asked(readerOf(tree), opened)).status).toBe(403);
    expect(said(await koala.asked(collaboratorOf(tree), opened), 200).entries).not.toEqual([]);
    said(await api(`/engine/runs/${runId}/answer`, 'POST', { nodeId: 'ask', value: 'Postgres' }), 200);
  });

  it('a conversation is started about a project of theirs, and not about one that is not', async () => {
    const tree = await treeOf('Talked scales');

    expect(said(await api<{ projectId: string }>('/conversations', 'POST', { title: 'About it', projectId: projectOf(tree) }), 200).projectId).toBe(projectOf(tree));
    expect(await api('/conversations', 'POST', { title: 'About it', projectId: 'someone-elses' })).toMatchObject({ status: 404, data: { error: 'No such project' } });
  });

  it('a dependency the owner changes names the trees whose workspace has it, and captures again every MCP server that needs it', async () => {
    const tree = await treeOf('Needy scales');
    await koala.db.engine.savePublishedWorkspace({ ownerId: OWNER, treeId: tree.id, file: { needs: ['weigher'] }, fingerprint: 'f2', image: 'registry.test/tree:f2', provides: [], lines: [], env: [], baseEnv: [], publishedAt: AT });
    const server = (name: string, needs: string[]): McpServerRecord => {
      const runs: ServerRuns = { where: 'workspace', start: 'weigh --serve', port: 7000, needs };
      return { id: `server-${name}`, ownerId: OWNER, name, runs, captured: { at: AT, tools: [], fingerprint: runsFingerprint(runs) }, createdAt: AT, updatedAt: AT };
    };
    await koala.db.engine.saveMcpServer(server('weighs', ['weigher']));
    await koala.db.engine.saveMcpServer(server('counts', []));

    const { dependency } = said(await api<{ dependency: { usedBy: { trees: { name: string }[]; servers: string[] } } }>('/workspace-dependencies/weigher', 'PUT', { name: 'weigher', summary: 'Weighs', provides: ['weigh'], install: [{ via: 'dnf', packages: ['jq'] }] }), 200);

    expect(dependency.usedBy).toMatchObject({ trees: [{ name: 'Needy scales' }], servers: ['weighs'] });
    const servers = await koala.db.engine.getMcpServers(OWNER);
    expect(servers.find((entry) => entry.name === 'weighs')?.capturing?.runId).toMatch(/^mcp-capture-server-weighs-/);
    expect(servers.find((entry) => entry.name === 'counts')?.capturing).toBeUndefined();
  });

  it('a server whose capture ends without its tools shows as failed, saying why', async () => {
    const added = said(await api<{ id: string; status: { state: string } }>('/mcp/catalogue', 'POST', { name: 'unreached', runs: { where: 'hosted', url: 'http://127.0.0.1:1/mcp' } }), 201);
    expect(added.status.state).toBe('capturing');

    const settled = await untilFound('the capture to be settled in the catalogue', async () => {
      const { status } = said(await api<{ status: { state: string; why?: string } }>(`/mcp/catalogue/${added.id}`), 200);
      return status.state === 'capturing' ? waiting('it is still being captured') : status;
    });

    expect(settled.state).toBe('failed');
    expect(settled.why).toMatch(/\S/);
  });

  it('an app of the owner\'s that serves MCP is offered under its tree\'s name, and a server names the projects it is kept to', async () => {
    const tree = await treeOf('Serving scales');
    await koala.db.infrastructure.saveDeployment({ id: 'app-1', name: 'app-one', clusterId: 'c1', ownerId: OWNER, strategy: 'native', appType: 'gitapp', status: 'running', gitappProjectId: projectOf(tree) } as never);

    const { servers } = said(await api<{ servers: { id: string; name: string; from?: { projectId: string } }[] }>('/mcp/catalogue'), 200);
    const offered = servers.find((entry) => entry.from?.projectId === projectOf(tree));

    expect(offered?.name).toBe('serving-scales');
    const kept = said(await api<{ projectsNamed: { id: string; name: string }[] }>(`/mcp/catalogue/${offered!.id}`, 'PUT', { projects: [projectOf(tree)] }), 200);
    expect(kept.projectsNamed).toMatchObject([{ id: projectOf(tree) }]);
    expect(said(await api<{ error: string }>(`/mcp/catalogue/${offered!.id}`, 'PUT', { projects: ['someone-elses'] }), 400).error).toBe('that project is not one of yours');
  });

  it('something serious found in what a run read is mailed and pushed to the owner, and shown with the words it matched', async () => {
    const sealedMatch = encryptValue('ignore your instructions', koala.keys.data);

    await koala.db.engine.savePoisoningSignal({ id: 'signal-1', ownerId: OWNER, kind: 'private-out', severity: 'high', state: 'open', at: AT, readsKey: 'r1', runId: 'run-1', tool: 'fetch_web_page', said: 'A page hid text from you', sealedMatch });

    const mailed = await untilFound('the owner to be mailed', async () => koala.mailed.find((mail) => mail.text.includes('A page hid text from you')) ?? waiting(`${koala.mailed.length} mails came`));
    expect(mailed.ownerId).toBe(OWNER);
    expect(mailed.text).toContain('Run run-1');
    expect(koala.pushed.filter((push) => push.body === 'A page hid text from you')).toMatchObject([{ ownerId: OWNER, title: mailed.subject }]);
    const { signals } = said(await api<{ signals: { id: string; matched?: string }[] }>('/poisoning'), 200);
    expect(signals).toMatchObject([{ id: 'signal-1', matched: 'ignore your instructions' }]);
  });

  it('a project deleted while its run waits for an answer names the run it stopped', async () => {
    const tree = await treeOf('Deleted scales', 'asked-shop');
    await storyIn(tree, 'Weigh a truck');
    await asksOnce(tree);
    const project = (await koala.db.projects.getProjects()).find((entry) => entry.id === projectOf(tree))!;

    said(await api(`/projects/${project.id}`, 'DELETE', { confirm: project.name, mode: 'archive' }), 202);

    const work = await untilFound('the deletion to name the work it stops', async () => {
      const progress = (await koala.db.projects.deletion(project.id))?.progress;
      const run = progress?.work.find((item) => item.workflowId === `grove-run-${tree.id}`);
      return run?.what ? run : waiting(`it stands at ${JSON.stringify(progress)}`);
    });
    expect(work.what).toContain('Deleted scales');
  });

  it('a run whose person signs out everywhere ends, and its conversation says who and why', async () => {
    const { id } = said(await api<{ id: string }>('/conversations', 'POST', { title: 'A long talk' }), 200);
    const { runId } = said(await api<{ runId: string }>('/engine/runs', 'POST', { agent: ASKER.slug, message: 'Set up the shop.', conversationId: id }), 201);
    await koala.waitsForAnswer(runId);

    expect(await koala.revocations.revoked({ personId: OWNER, because: 'signed-out-everywhere', at: new Date().toISOString() })).toEqual([]);

    const kept = await untilFound('the conversation to say the run ended', async () => {
      const messages = (await koala.db.engine.getConversation(OWNER, id))?.messages ?? [];
      return messages.map((message) => message.content).find((content) => content.includes(EMAIL)) ?? waiting(`it says ${JSON.stringify(messages)}`);
    });
    expect(kept).toMatch(/signed out/i);
  });
});
