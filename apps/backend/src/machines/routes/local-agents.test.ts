import { beforeEach, describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { PERSON, routesInProcess } from '../../platform/testing/routes.js';
import type { MachineService, MachineView } from '../services/MachineService.js';
import { localAgentsRouter } from './local-agents.js';

type Machines = Pick<MachineService, 'list' | 'createJoinCode' | 'setManualAgents' | 'setHiddenFolders' | 'setAgentSignIn' | 'installAdapter' | 'goesWith' | 'remove' | 'listDownloadedModels' | 'removeDownloadedModel'>;

let machines: ReturnType<typeof mock<Machines>>;

const view = (id: string): MachineView => ({ id, name: id, rootDir: '/x', createdAt: 't', online: false, agents: [], manualAgents: [], agentSignIns: {}, hiddenFolders: [] });

const PREFIX = '/api/mesh/local-agents';

const app = {
  get: (path: string) => call('GET', path),
  post: (path: string, body?: unknown) => call('POST', path, body),
  put: (path: string, body?: unknown) => call('PUT', path, body),
  delete: (path: string) => call('DELETE', path),
};

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) {
  const routes = await routesInProcess({ prefix: PREFIX, router: () => localAgentsRouter({ machines }), user: PERSON });
  const answer = await routes.request(method, path, { body });
  return { status: answer.status, data: answer.data };
}

beforeEach(() => {
  machines = mock<Machines>();
});

describe('/api/mesh/local-agents', () => {
  it('lists the signed-in person\'s machines', async () => {
    machines.list.mockResolvedValue([view('dev-mine')]);
    expect(await app.get('/api/mesh/local-agents')).toMatchObject({ status: 200, data: [{ id: 'dev-mine' }] });
    expect(machines.list).toHaveBeenCalledWith(PERSON.id);
  });

  it('gives a command to add a machine with, answering 201', async () => {
    machines.createJoinCode.mockResolvedValue({ code: 'abc', command: 'curl … | sh -s -- abc', expiresAt: 't' });
    expect(await app.post('/api/mesh/local-agents/join-code')).toMatchObject({ status: 201, data: { code: 'abc', command: 'curl … | sh -s -- abc' } });
    expect(machines.createJoinCode).toHaveBeenCalledWith(PERSON.id);
  });

  it('keeps the agents the body lists on the machine the address names, and answers a refusal with its status and words', async () => {
    machines.setManualAgents.mockResolvedValueOnce({ ok: true, value: view('dev-hand') });
    expect(await app.put('/api/mesh/local-agents/dev-hand/agents', { agents: [{ id: 'pi', command: 'pi' }] })).toMatchObject({ status: 200, data: { id: 'dev-hand' } });
    expect(machines.setManualAgents).toHaveBeenCalledWith(PERSON.id, 'dev-hand', [{ id: 'pi', command: 'pi' }]);
    machines.setManualAgents.mockResolvedValueOnce({ ok: false, status: 400, error: 'pi needs the command that starts it' });
    expect(await app.put('/api/mesh/local-agents/dev-hand/agents', { agents: [{ id: 'pi', command: '' }] })).toMatchObject({ status: 400, data: { error: 'pi needs the command that starts it' } });
    machines.setManualAgents.mockResolvedValueOnce({ ok: false, status: 404, error: 'no such machine' });
    await app.put('/api/mesh/local-agents/dev-theirs/agents');
    expect(machines.setManualAgents).toHaveBeenLastCalledWith(PERSON.id, 'dev-theirs', undefined);
  });

  it('keeps the folders the body hides on the machine the address names, and answers a refusal with its status and words', async () => {
    machines.setHiddenFolders.mockResolvedValueOnce({ ok: true, value: { ...view('dev-hide'), hiddenFolders: ['~/clients'] } });
    expect(await app.put('/api/mesh/local-agents/dev-hide/hidden-folders', { folders: ['~/clients'] })).toMatchObject({ status: 200, data: { hiddenFolders: ['~/clients'] } });
    expect(machines.setHiddenFolders).toHaveBeenCalledWith(PERSON.id, 'dev-hide', ['~/clients']);
    machines.setHiddenFolders.mockResolvedValueOnce({ ok: false, status: 404, error: 'no such machine' });
    expect(await app.put('/api/mesh/local-agents/dev-theirs/hidden-folders')).toMatchObject({ status: 404, data: { error: 'no such machine' } });
    expect(machines.setHiddenFolders).toHaveBeenLastCalledWith(PERSON.id, 'dev-theirs', undefined);
  });

  it('keeps how the agent the address names signs in on the machine it names, and answers a refusal with its status and words', async () => {
    machines.setAgentSignIn.mockResolvedValueOnce({ ok: true, value: view('dev-sign') });
    expect(await app.put('/api/mesh/local-agents/dev-sign/agents/antigravity/sign-in', { method: 'oauth-personal' })).toMatchObject({ status: 200, data: { id: 'dev-sign' } });
    expect(machines.setAgentSignIn).toHaveBeenCalledWith(PERSON.id, 'dev-sign', 'antigravity', 'oauth-personal');
    machines.setAgentSignIn.mockResolvedValueOnce({ ok: false, status: 400, error: 'Antigravity on desk does not sign in with vertex (it offers Log in with Google)' });
    expect(await app.put('/api/mesh/local-agents/dev-sign/agents/antigravity/sign-in', { method: 'vertex' })).toMatchObject({ status: 400, data: { error: 'Antigravity on desk does not sign in with vertex (it offers Log in with Google)' } });
    await app.put('/api/mesh/local-agents/dev-sign/agents/antigravity/sign-in');
    expect(machines.setAgentSignIn).toHaveBeenLastCalledWith(PERSON.id, 'dev-sign', 'antigravity', undefined);
  });

  it('asks the machine to install an agent\'s adapter and says what came of it, or why it would not', async () => {
    machines.installAdapter.mockResolvedValueOnce({ ok: true, value: { ok: true, output: 'added 1 package' } });
    expect(await app.post('/api/mesh/local-agents/dev-adapter/agents/claude/install')).toMatchObject({ status: 200, data: { ok: true, output: 'added 1 package' } });
    expect(machines.installAdapter).toHaveBeenCalledWith(PERSON.id, 'dev-adapter', 'claude');
    machines.installAdapter.mockResolvedValueOnce({ ok: false, status: 409, error: 'Adapter is not connected, so nothing can be installed on it' });
    expect(await app.post('/api/mesh/local-agents/dev-adapter/agents/claude/install')).toMatchObject({ status: 409, data: { error: 'Adapter is not connected, so nothing can be installed on it' } });
  });

  it('removes a machine the person owns, and says when there is none', async () => {
    machines.remove.mockResolvedValueOnce(true);
    expect(await app.delete('/api/mesh/local-agents/dev-delete-me')).toMatchObject({ status: 200, data: { success: true } });
    expect(machines.remove).toHaveBeenCalledWith(PERSON.id, 'dev-delete-me', expect.objectContaining({ address: expect.any(String) as string }));
    machines.remove.mockResolvedValueOnce(false);
    expect(await app.delete('/api/mesh/local-agents/dev-not-mine')).toMatchObject({ status: 404, data: { error: 'Device not found' } });
  });

  it('names every project that goes with a machine before it is removed, and says when there is no such machine', async () => {
    machines.goesWith.mockResolvedValueOnce({ projects: [{ id: 'p1', name: 'laptop - koala' }, { id: 'p2', name: 'Notes' }] });
    expect(await app.get('/api/mesh/local-agents/dev-1/removal')).toMatchObject({ status: 200, data: { projects: [{ id: 'p1', name: 'laptop - koala' }, { id: 'p2', name: 'Notes' }] } });
    expect(machines.goesWith).toHaveBeenCalledWith(PERSON.id, 'dev-1');
    machines.goesWith.mockResolvedValueOnce(undefined);
    expect(await app.get('/api/mesh/local-agents/dev-not-mine/removal')).toMatchObject({ status: 404, data: { error: 'Device not found' } });
  });

  it('lists and removes downloaded models on a machine, forwarding the signed-in principal and refusals', async () => {
    machines.listDownloadedModels.mockResolvedValueOnce({
      ok: true,
      value: { totalBytes: 100, models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 100, complete: true, usedBy: [] }] },
    });
    expect(await app.get('/api/mesh/local-agents/dev-1/models')).toMatchObject({
      status: 200,
      data: { totalBytes: 100, models: [{ cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 100, complete: true, usedBy: [] }] },
    });
    expect(machines.listDownloadedModels).toHaveBeenCalledWith(expect.objectContaining({ id: PERSON.id }), 'dev-1');

    machines.listDownloadedModels.mockResolvedValueOnce({ ok: false, status: 409, error: 'Desk is not connected, so its downloaded models cannot be read' });
    expect(await app.get('/api/mesh/local-agents/dev-1/models')).toMatchObject({
      status: 409,
      data: { error: 'Desk is not connected, so its downloaded models cannot be read' },
    });

    machines.removeDownloadedModel.mockResolvedValueOnce({ ok: true, value: { removed: true } });
    expect(await app.delete('/api/mesh/local-agents/dev-1/models/vllm-model-cache/acme-tiny')).toMatchObject({ status: 200, data: { removed: true } });
    expect(machines.removeDownloadedModel).toHaveBeenCalledWith(expect.objectContaining({ id: PERSON.id }), 'dev-1', 'vllm-model-cache', 'acme-tiny');

    machines.removeDownloadedModel.mockResolvedValueOnce({ ok: false, status: 409, error: 'acme-tiny is still used by qwen on Desk; destroy that app first' });
    expect(await app.delete('/api/mesh/local-agents/dev-1/models/vllm-model-cache/acme-tiny')).toMatchObject({
      status: 409,
      data: { error: 'acme-tiny is still used by qwen on Desk; destroy that app first' },
    });
  });
});
