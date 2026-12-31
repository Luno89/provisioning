import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import type { Database } from '../../platform/lib/db-interface.js';
import { asPerson, type LocalAgentDeviceMetadata } from '../../platform/index.js';
import { MACHINE_MODELS_LIST, MACHINE_MODELS_REMOVE } from '@koala/engine-core/downloaded-models';
import { MachineClusters } from '../services/MachineClusters.js';
import { MachineService, type MachineAccountSide, type MachineDevices, type MachineDeps } from '../services/MachineService.js';
import { machineSignInKey } from '../../instances/testing/registration-code.js';

export function machineServiceBehaviour(make: () => Promise<Database>): void {
  const A = 'a'.repeat(64);
  const B = 'b'.repeat(64);

  let db: Database;
  let devices: ReturnType<typeof mock<MachineDevices>>;
  let projects: ReturnType<typeof mock<Required<MachineDeps['projects']>>>;
  let accounts: ReturnType<typeof mock<MachineAccountSide>>;
  let clock: Date;

  const service = (over: Partial<MachineDeps> = {}) => new MachineService({
    store: db.machines,
    devices,
    projects,
    accounts,
    now: () => clock,
    ...over,
  });

  const device = (over: Partial<LocalAgentDeviceMetadata> = {}): LocalAgentDeviceMetadata => ({
    id: 'dev-1', ownerId: 'bo', name: 'Desk', rootDir: '/x', createdAt: '2026-01-01T00:00:00Z', ...over,
  });

  const stored = async (id: string) => (await db.machines.getLocalAgentDevices()).find((candidate) => candidate.id === id);

  beforeEach(async () => {
    db = await make();
    clock = new Date('2026-10-30T12:00:00Z');
    devices = mock<MachineDevices>();
    devices.status.mockReturnValue({ online: false });
    projects = mock<Required<MachineDeps['projects']>>();
    projects.register.mockResolvedValue({ id: 'proj-1' } as never);
    accounts = mock<MachineAccountSide>();
  });

  describe('what Machines shows of a machine', () => {
    it('lists only the person\'s own machines, with whether each is connected, and never a token', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine', lastSeenAt: '2026-10-30T11:00:00Z', os: 'Linux', agentsAt: '2026-10-30T11:00:00Z', signIn: machineSignInKey() }));
      await db.machines.saveLocalAgentDevice(device({ id: 'theirs', ownerId: 'cy' }));
      devices.status.mockImplementation((id) => (id === 'mine' ? { online: true, connectedAt: '2026-10-30T10:00:00Z' } : { online: false }));
      const listed = await service().list('bo');
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ id: 'mine', online: true, connectedAt: '2026-10-30T10:00:00Z', os: 'Linux', lastSeenAt: '2026-10-30T11:00:00Z', agents: [], manualAgents: [] });
      expect(JSON.stringify(listed)).not.toContain('signIn');
    });

    it('shows each machine\'s GPUs and any problem reading them, from the report its cluster keeps, and nothing for one that has not reported', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'rig', name: 'rig' }));
      await db.machines.saveLocalAgentDevice(device({ id: 'old', name: 'old' }));
      const clusters = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: 'machine-service-key', io: { to: () => ({ emit: () => true }) } });
      await clusters.reported({ id: 'rig', ownerId: 'bo', name: 'rig' }, 'stopped', { gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 2, runtime: true }], problems: ['the AMD kernel driver does not answer'], withoutDriver: [] });
      const listed = await service({ clusters }).list('bo');
      expect(listed.find((entry) => entry.id === 'rig')).toMatchObject({ gpus: [{ vendor: 'nvidia', model: 'RTX 3090', memoryMiB: 24576, count: 2, runtime: true }], gpuProblems: ['the AMD kernel driver does not answer'] });
      expect(listed.find((entry) => entry.id === 'old')).not.toHaveProperty('gpus');
    });

    it('says where each agent stands against the bundle Koala serves', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'old', lastSeenAt: '2026-10-30T11:00:00Z', agentBundle: A }));
      const served = service({ bundle: { sha256: async () => B } });
      expect((await served.list('bo'))[0]!.agentUpdate).toMatchObject({ state: 'behind', current: B, running: A });
      const plain = service();
      expect((await plain.list('bo'))[0]!.agentUpdate).toBeUndefined();
    });

    it('says which bundle Koala serves, or that it is not known, saying why', async () => {
      expect(await service().currentBundle()).toBeUndefined();
      expect(await service({ bundle: { sha256: async () => A } }).currentBundle()).toBe(A);
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(await service({ bundle: { sha256: async () => { throw new Error('no tarball'); } } }).currentBundle()).toBeUndefined();
      expect(warned).toHaveBeenCalledWith(expect.stringContaining('no tarball'));
      warned.mockRestore();
    });

    it('refuses a choice of a machine that is not the person\'s, one without the agent, and one that is not ready or connected', async () => {
      const machines = service();
      await db.machines.saveLocalAgentDevice(device({ id: 'mine', agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found' }, { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found' }] }));
      expect(await machines.choiceProblem('cy', { deviceId: 'mine', agent: 'gemini' })).toBe('that machine is not one of yours any more; pick another on Machines or in the model list');
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'goose' })).toBe('Desk has no agent called goose');
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'claude' })).toContain('is not ready');
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'gemini' })).toBe('Desk is not connected, so Gemini CLI cannot answer');
      devices.status.mockReturnValue({ online: true });
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'gemini' })).toBeUndefined();
    });

    it('records the agents a machine found, as many as are well formed, and when', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      await machines.recordAgents('mine', { agents: [
        { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found', command: '/usr/bin/gemini', args: ['--acp'], name: 'Gemini CLI', version: '0.61.0' },
        { id: 'Not An Id', title: 'x', state: 'ready', source: 'found' },
      ] });
      const saved = (await stored('mine'))!;
      expect(saved.agents?.map((agent) => agent.id)).toEqual(['gemini']);
      expect(saved.agentsAt).toBe(clock.toISOString());
      await machines.recordAgents('gone', { agents: [] });
      expect(await stored('gone')).toBeUndefined();
    });

    it('refuses a report of agents that does not parse, saying why, and keeps the agents recorded before', async () => {
      const before = [{ id: 'gemini', title: 'Gemini CLI', state: 'ready' as const, source: 'found' as const }];
      await db.machines.saveLocalAgentDevice(device({ id: 'mine', agents: before }));
      const machines = service();
      for (const report of [null, 'nonsense', { agents: 'nonsense' }, {}]) {
        await expect(machines.recordAgents('mine', report)).rejects.toThrow(/Desk's report of its agents was refused, so the agents recorded before are kept: /);
        expect((await stored('mine'))?.agents).toEqual(before);
      }
    });

    it('shows a machine\'s coding agents as not set up, and why, as long as its own report says so', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      devices.status.mockReturnValue({ online: true });
      await machines.recordAgents('mine', { agents: [], notSetUp: 'the ACP registry could not be reached' });
      expect((await machines.list('bo'))[0]).toMatchObject({ agents: [], agentsAt: clock.toISOString(), agentsNotSetUp: 'the ACP registry could not be reached' });
      await machines.recordAgents('mine', { agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found' }] });
      const [after] = await machines.list('bo');
      expect(after?.agents.map((agent) => agent.id)).toEqual(['gemini']);
      expect(after).not.toHaveProperty('agentsNotSetUp');
    });

    it('shows whether a machine runs its agents inside bubblewrap, or why it runs none, as its last report says, and neither for a machine that says neither', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      devices.status.mockReturnValue({ online: true });
      const why = 'bubblewrap is not installed here, and coding agents run only inside it. Install it with: sudo dnf install -y bubblewrap';
      await machines.recordAgents('mine', { refused: why, agents: [{ id: 'gemini', title: 'Gemini CLI', state: 'refused', source: 'found', reason: why }] });
      const [refused] = await machines.list('bo');
      expect(refused).toMatchObject({ agentsRefused: why, agents: [{ id: 'gemini', state: 'refused', reason: why }] });
      expect(refused).not.toHaveProperty('agentsConfined');
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'gemini' })).toBe(`Gemini CLI on Desk is not ready: ${why}`);
      await machines.recordAgents('mine', { confined: true, agents: [] });
      const [confined] = await machines.list('bo');
      expect(confined).toMatchObject({ agentsConfined: true });
      expect(confined).not.toHaveProperty('agentsRefused');
      await machines.recordAgents('mine', { agents: [] });
      const [older] = await machines.list('bo');
      expect(older).not.toHaveProperty('agentsConfined');
      expect(older).not.toHaveProperty('agentsRefused');
    });

    it('notes when a machine was last connected here', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      await service().seen('mine');
      expect((await stored('mine'))?.lastSeenAt).toBe(clock.toISOString());
    });

    it('records the bundle an agent runs, forgetting it when the agent names none, and what its self-update reported', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      await machines.recordAgentBundle('mine', { bundle: A });
      expect((await stored('mine'))?.agentBundle).toBe(A);
      await machines.recordAgentBundle('mine', {});
      expect((await stored('mine'))?.agentBundle).toBeUndefined();

      await machines.recordAgentUpdate('mine', { state: 'failed', bundle: B, reason: 'npm ci failed' });
      expect((await stored('mine'))?.agentUpdate).toMatchObject({ state: 'failed', bundle: B, reason: 'npm ci failed', at: clock.toISOString() });
      await machines.recordAgentUpdate('mine', { state: 'nonsense', bundle: B });
      await machines.recordAgentUpdate('mine', null);
      expect((await stored('mine'))?.agentUpdate?.state).toBe('failed');
    });
  });

  describe('the agents added to a machine by hand', () => {
    it('keeps them, tells the machine to look again, and shows them at once', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      devices.status.mockReturnValue({ online: true });
      const machines = service();
      const outcome = await machines.setManualAgents('bo', 'mine', [{ id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] }]);
      expect(outcome).toMatchObject({ ok: true, value: { manualAgents: [{ id: 'antigravity', title: 'Antigravity', command: '/opt/agy/agy_acp_server.par', args: ['--uid='] }] } });
      expect(devices.tell).toHaveBeenCalledWith('mine', 'agents:changed');
      expect((await machines.agentSettings('mine')).manual).toHaveLength(1);
      expect((await machines.agentSettings('gone')).manual).toEqual([]);
    });

    it('refuses ones it cannot run, and a machine that is not the person\'s', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      expect(await machines.setManualAgents('bo', 'mine', [{ id: 'antigravity', command: '' }])).toEqual({ ok: false, status: 400, error: 'antigravity needs the command that starts it' });
      expect(await machines.setManualAgents('bo', 'mine', [{ id: 'a', command: 'x' }, { id: 'a', command: 'y' }])).toMatchObject({ ok: false, status: 400 });
      expect(await machines.setManualAgents('cy', 'mine', [])).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(devices.tell).not.toHaveBeenCalled();
    });
  });

  describe('what of a home the agents of a machine reach', () => {
    it('is shown as the machine last said it, and not at all once it says it runs none', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      const reach = { hidden: ['~/.ssh'], writable: ['~/.npm'] };
      await machines.recordAgents('mine', { confined: true, agents: [], reach });
      expect((await machines.list('bo'))[0]).toMatchObject({ agentsReach: reach, hiddenFolders: [] });
      await machines.recordAgents('mine', { refused: 'bubblewrap is not installed here', agents: [] });
      expect((await machines.list('bo'))[0]).not.toHaveProperty('agentsReach');
    });

    it('leaves out the folders the person hides, which are kept, handed to the machine and told to it at once', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      expect(await machines.setHiddenFolders('bo', 'mine', ['~/clients/', '~/clients'])).toMatchObject({ ok: true, value: { hiddenFolders: ['~/clients'] } });
      expect(devices.tell).toHaveBeenCalledWith('mine', 'agents:changed');
      expect(await machines.agentSettings('mine')).toEqual({ manual: [], signIns: {}, hiddenFolders: ['~/clients'] });
      expect((await machines.list('bo'))[0]?.hiddenFolders).toEqual(['~/clients']);
      expect(await machines.setHiddenFolders('bo', 'mine', [])).toMatchObject({ ok: true, value: { hiddenFolders: [] } });
    });

    it('is changed by its owner alone, and never to hide what every program needs', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine' }));
      const machines = service();
      expect(await machines.setHiddenFolders('cy', 'mine', ['~/clients'])).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(await machines.setHiddenFolders('bo', 'mine', ['/usr'])).toEqual({ ok: false, status: 400, error: '/usr cannot be hidden: every program on the machine needs it' });
      expect(devices.tell).not.toHaveBeenCalled();
      expect((await stored('mine'))?.hiddenFolders).toBeUndefined();
    });
  });

  describe('choosing how an agent signs in on a machine', () => {
    const signsIn = () => device({ id: 'mine', name: 'desk', agents: [
      { id: 'antigravity', title: 'Antigravity', state: 'ready', source: 'found', signIn: [{ id: 'oauth-personal', name: 'Log in with Google' }, { id: 'gemini-api-key', name: 'Use Gemini API key' }], noSession: 'Authentication required' },
      { id: 'goose', title: 'Goose', state: 'ready', source: 'found' },
    ] });

    it('keeps the choice on the machine, tells the machine to look again, shows it at once and hands it to the machine', async () => {
      await db.machines.saveLocalAgentDevice(signsIn());
      const machines = service();
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'antigravity' })).toBe('choose how Antigravity signs in on desk, on Machines');
      expect(await machines.setAgentSignIn('bo', 'mine', 'antigravity', 'oauth-personal')).toMatchObject({ ok: true, value: { agentSignIns: { antigravity: 'oauth-personal' } } });
      expect(devices.tell).toHaveBeenCalledWith('mine', 'agents:changed');
      expect((await machines.list('bo'))[0]?.agentSignIns).toEqual({ antigravity: 'oauth-personal' });
      expect(await machines.agentSettings('mine')).toEqual({ manual: [], signIns: { antigravity: 'oauth-personal' }, hiddenFolders: [] });
      expect(await machines.agentSettings('gone')).toEqual({ manual: [], signIns: {}, hiddenFolders: [] });
      devices.status.mockReturnValue({ online: true });
      expect(await machines.choiceProblem('bo', { deviceId: 'mine', agent: 'antigravity' })).toBeUndefined();
    });

    it('refuses a way the agent does not offer, an agent with none, and a machine that is not the person\'s', async () => {
      await db.machines.saveLocalAgentDevice(signsIn());
      const machines = service();
      expect(await machines.setAgentSignIn('bo', 'mine', 'antigravity', 'vertex')).toEqual({ ok: false, status: 400, error: 'Antigravity on desk does not sign in with vertex (it offers Log in with Google, Use Gemini API key)' });
      expect(await machines.setAgentSignIn('bo', 'mine', 'goose', 'oauth-personal')).toEqual({ ok: false, status: 400, error: 'Goose on desk has no way to sign in to choose from' });
      expect(await machines.setAgentSignIn('cy', 'mine', 'antigravity', 'oauth-personal')).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(devices.tell).not.toHaveBeenCalled();
      expect((await stored('mine'))?.agentSignIns).toBeUndefined();
    });
  });

  describe('installing an adapter on a machine', () => {
    const waiting = () => device({ id: 'mine', name: 'Adapter', agents: [
      { id: 'claude', title: 'Claude Code', state: 'needs-adapter', source: 'found', adapter: '@agentclientprotocol/claude-agent-acp' },
      { id: 'gemini', title: 'Gemini CLI', state: 'ready', source: 'found' },
    ] });

    it('asks the machine to install it, and says what the machine answered', async () => {
      await db.machines.saveLocalAgentDevice(waiting());
      devices.status.mockReturnValue({ online: true });
      devices.ask.mockResolvedValue({ ok: true, output: 'added 1 package' });
      expect(await service().installAdapter('bo', 'mine', 'claude')).toEqual({ ok: true, value: { ok: true, output: 'added 1 package' } });
      expect(devices.ask).toHaveBeenCalledWith('mine', 'bo', 'agents:install', { id: 'claude' });
    });

    it('reports a machine that answers with nothing useful as having installed nothing', async () => {
      await db.machines.saveLocalAgentDevice(waiting());
      devices.status.mockReturnValue({ online: true });
      devices.ask.mockResolvedValue(undefined);
      expect(await service().installAdapter('bo', 'mine', 'claude')).toEqual({ ok: true, value: { ok: false, output: '' } });
    });

    it('refuses a machine that is not the person\'s, an agent that needs nothing, and a machine that is not connected', async () => {
      await db.machines.saveLocalAgentDevice(waiting());
      const machines = service();
      expect(await machines.installAdapter('cy', 'mine', 'claude')).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(await machines.installAdapter('bo', 'mine', 'gemini')).toEqual({ ok: false, status: 409, error: 'gemini has nothing waiting to be installed on Adapter' });
      expect(await machines.installAdapter('bo', 'mine', 'claude')).toEqual({ ok: false, status: 409, error: 'Adapter is not connected, so nothing can be installed on it' });
      expect(devices.ask).not.toHaveBeenCalled();
    });
  });


  describe('machines come and go through root', () => {
    it('makes the command and removes a machine through the account side', async () => {
      accounts.createJoinCode.calledWith('bo').mockResolvedValue({ code: 'c', command: 'curl root', expiresAt: 'then' });
      accounts.remove.mockResolvedValue(true);
      expect(await service().createJoinCode('bo')).toEqual({ code: 'c', command: 'curl root', expiresAt: 'then' });
      expect(await service().remove('bo', 'mine', { address: '203.0.113.4' })).toBe(true);
      expect(accounts.remove).toHaveBeenCalledWith('bo', 'mine', { address: '203.0.113.4' });
    });

    it('says which projects go with a machine of the person\'s, and nothing of someone else\'s machine', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'mine', name: 'laptop', ownerId: 'bo' }));
      projects.keptOnlyOn.calledWith('bo', 'mine').mockResolvedValue([{ id: 'p1', name: 'laptop - koala' }, { id: 'p2', name: 'Notes' }]);
      expect(await service().goesWith('bo', 'mine')).toEqual({ projects: [{ id: 'p1', name: 'laptop - koala' }, { id: 'p2', name: 'Notes' }] });
      expect(await service().goesWith('ann', 'mine')).toBeUndefined();
    });

    it('makes a machine that arrives its project, and forgets one that leaves: closes its connection, deletes its project and its cluster\'s records, root having told the machine', async () => {
      const machine = { id: 'mine', ownerId: 'bo', name: 'laptop', rootDir: '/home/me/koala', createdAt: '2026-01-01T00:00:00Z' };
      await service().adopt(machine);
      expect(projects.register).toHaveBeenCalledWith('bo', 'laptop - koala', { executionTarget: { kind: 'local-device', deviceId: 'mine' } });
      projects.removeFor.mockResolvedValue(undefined);
      const forgotten: string[] = [];
      const clusters = new MachineClusters({ store: db.infrastructure, accounts: db.accounts, dataKey: 'machine-service-key', io: { to: () => ({ emit: () => true }) } });
      await clusters.reported({ ...machine, meshIp: '100.64.0.7' }, 'stopped');
      await db.infrastructure.saveDeployment({ id: 'shop', name: 'shop', clusterId: 'machine-mine', ownerId: 'bo', strategy: 'native', status: 'running' });
      const machines = service({ clusters });
      machines.onForgotten((id) => forgotten.push(id));
      await machines.forget(machine);
      expect((await db.infrastructure.getClusters()).some((cluster) => cluster.id === 'machine-mine')).toBe(false);
      expect((await db.infrastructure.getDeployments()).some((app) => app.id === 'shop')).toBe(false);
      expect(devices.tell).not.toHaveBeenCalled();
      expect(devices.drop).toHaveBeenCalledWith('mine');
      expect(forgotten).toEqual(['mine']);
      expect(projects.removeFor).toHaveBeenCalledWith('bo', 'mine');
    });

    it('tells its caller when a machine\'s project or cluster cannot be deleted, rather than calling it forgotten', async () => {
      const gone = { id: 'mine', ownerId: 'bo', name: 'laptop', rootDir: '/x', createdAt: 'then' };
      projects.removeFor.mockRejectedValue(new Error('no project'));
      await expect(service().forget(gone)).rejects.toThrow('no project');
      expect(devices.drop).toHaveBeenCalledWith('mine');
      projects.removeFor.mockResolvedValue(undefined);
      await expect(service({ clusters: { forget: async () => { throw new Error('no cluster'); }, gpuReports: async () => new Map() } }).forget(gone)).rejects.toThrow('no cluster');
    });
  });

  describe('downloaded models on a machine', () => {
    it('lists downloaded models annotated with apps using them and refuses offline machines or other people\'s machines', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'desk', name: 'Desk', ownerId: 'bo' }));
      await db.infrastructure.saveDeployment({
        id: 'app-1', name: 'qwen-main', clusterId: 'machine-desk', ownerId: 'bo',
        strategy: 'native', status: 'running', appType: 'vllm', vllmModel: 'acme/tiny',
      });
      const machines = service({ deployments: () => db.infrastructure.getDeployments() });

      expect(await machines.listDownloadedModels(asPerson('cy'), 'desk')).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(await machines.listDownloadedModels(asPerson('bo'), 'desk')).toEqual({ ok: false, status: 409, error: 'Desk is not connected, so its downloaded models cannot be read' });

      devices.status.mockReturnValue({ online: true });
      devices.ask.mockResolvedValue({
        ok: true,
        models: [
          { cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 1000, complete: true },
          { cache: 'vllm-model-cache', folder: 'acme-old', sizeBytes: 500, complete: false },
        ],
      });
      expect(await machines.listDownloadedModels(asPerson('bo'), 'desk')).toEqual({
        ok: true,
        value: {
          totalBytes: 1500,
          models: [
            { cache: 'vllm-model-cache', folder: 'acme-tiny', sizeBytes: 1000, complete: true, source: { repo: 'acme/tiny' }, usedBy: [{ id: 'app-1', name: 'qwen-main', appType: 'vllm', model: 'acme/tiny' }] },
            { cache: 'vllm-model-cache', folder: 'acme-old', sizeBytes: 500, complete: false, usedBy: [] },
          ],
        },
      });
      expect(devices.ask).toHaveBeenCalledWith('desk', 'bo', MACHINE_MODELS_LIST, { extraCaches: [] });
    });

    it('removes an unused model and notifies the owner, while refusing models in use, traversal names, offline machines and agent errors', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'desk', name: 'Desk', ownerId: 'bo' }));
      await db.infrastructure.saveDeployment({
        id: 'app-1', name: 'qwen-main', clusterId: 'machine-desk', ownerId: 'bo',
        strategy: 'native', status: 'running', appType: 'vllm', vllmModel: 'acme/tiny',
      });
      const changed: Array<{ ownerId: string; deviceId: string }> = [];
      const machines = service({
        deployments: () => db.infrastructure.getDeployments(),
        onModelsChanged: (ownerId, deviceId) => { changed.push({ ownerId, deviceId }); },
      });

      expect(await machines.removeDownloadedModel(asPerson('cy'), 'desk', 'vllm-model-cache', 'acme-old')).toEqual({ ok: false, status: 404, error: 'no such machine' });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', '../etc', 'acme-old')).toMatchObject({ ok: false, status: 400 });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', 'vllm-model-cache', '../escape')).toMatchObject({ ok: false, status: 400 });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', 'vllm-model-cache', 'acme-tiny')).toEqual({
        ok: false,
        status: 409,
        error: 'acme-tiny is still used by qwen-main on Desk; destroy that app first',
      });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', 'vllm-model-cache', 'acme-old')).toEqual({
        ok: false,
        status: 409,
        error: 'Desk is not connected, so acme-old cannot be removed from it',
      });

      devices.status.mockReturnValue({ online: true });
      devices.ask.mockResolvedValueOnce({ ok: false, error: 'acme-old was not found in vllm-model-cache on this machine' });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', 'vllm-model-cache', 'acme-old')).toEqual({
        ok: false,
        status: 404,
        error: 'acme-old was not found in vllm-model-cache on this machine',
      });

      devices.ask.mockResolvedValueOnce({ ok: true, removed: true });
      expect(await machines.removeDownloadedModel(asPerson('bo'), 'desk', 'vllm-model-cache', 'acme-old')).toEqual({ ok: true, value: { removed: true } });
      expect(devices.ask).toHaveBeenLastCalledWith('desk', 'bo', MACHINE_MODELS_REMOVE, { cache: 'vllm-model-cache', folder: 'acme-old' });
      expect(changed).toEqual([{ ownerId: 'bo', deviceId: 'desk' }]);
    });

    it('removes a destroyed model-server app\'s cached model only when no other app on the machine still uses it', async () => {
      await db.machines.saveLocalAgentDevice(device({ id: 'desk', name: 'Desk', ownerId: 'bo' }));
      devices.status.mockReturnValue({ online: true });
      const machines = service({ deployments: () => db.infrastructure.getDeployments() });
      const destroyed = {
        id: 'app-1', name: 'qwen-a', clusterId: 'machine-desk', ownerId: 'bo',
        strategy: 'native' as const, status: 'running' as const, appType: 'vllm', vllmModel: 'acme/tiny',
      };

      await db.infrastructure.saveDeployment({ ...destroyed, id: 'app-2', name: 'qwen-b' });
      expect(await machines.removeModelOfDestroyedApp(destroyed, 'desk')).toEqual({
        removed: false,
        kept: 'qwen-b on Desk still uses acme/tiny',
      });
      expect(devices.ask).not.toHaveBeenCalled();

      await db.infrastructure.deleteDeployment('app-2');
      devices.ask.mockResolvedValueOnce({ ok: true, removed: true });
      expect(await machines.removeModelOfDestroyedApp(destroyed, 'desk')).toEqual({ removed: true });
      expect(devices.ask).toHaveBeenCalledWith('desk', 'bo', MACHINE_MODELS_REMOVE, { cache: 'vllm-model-cache', folder: 'acme-tiny' });
    });
  });
}
