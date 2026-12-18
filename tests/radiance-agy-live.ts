import assert from 'node:assert/strict';
import axios, { type AxiosInstance } from 'axios';
import { machineChoiceId } from '@koala/agent-engine/procedure';
import type { MachineAgent } from '@koala/engine-core/external-agent';
import { EMPTY_WIZARD_DATA, type WizardData } from '../apps/frontend/src/features/infrastructure/lib/wizard-defaults';
import { deployPayloadOf } from '../apps/frontend/src/features/infrastructure/lib/deploy-payload';
import { devKoalaApi, devKoalaDatabase, devKoalaEnv, devKoalaTemporal, devOwner } from './lib/dev-stack.js';
import { forgetWhatRunsLeft } from './lib/forget-test-runs.js';
import { Hopeless, until, waiting } from './lib/until.js';

const RADIANCE = {
  name: 'radiance-agy-live',
  model: 'StillDeadcode/minicpm5-2b-iq8r',
  file: 'minicpm5-2b-iq8r.rad',
  gpus: 1,
  gpuVendor: 'amd',
} as const;

const ANTIGRAVITY = { id: 'antigravity', signIn: 'Log in with Google' } as const;
const KEEP = process.argv.includes('--keep');

interface Deployment { id: string; name: string; status: string; failure?: string }
interface Gpu { vendor: string; count: number; runtime: boolean }
interface Cluster { id: string; gpus?: Gpu[]; gpuProblems?: string[] }
interface Device { id: string; name: string; online: boolean; agents: MachineAgent[]; agentsAt?: string; agentSignIns: Record<string, string> }
interface TurnEvent { type: string; runId: string; outcome?: string; reason?: string; url?: string }

const listed = async (api: AxiosInstance): Promise<Deployment[]> => (await api.get('/api/deployments')).data as Deployment[];
const devices = async (api: AxiosInstance): Promise<Device[]> => (await api.get('/api/mesh/local-agents')).data as Device[];

async function removed(api: AxiosInstance, id: string): Promise<void> {
  const answer = await api.delete(`/api/deployments/${id}`);
  assert.ok(answer.status < 300, `removing ${RADIANCE.name} answered ${answer.status}: ${JSON.stringify(answer.data)}`);
  await until(`${RADIANCE.name} gone`, async () => {
    const left = (await listed(api)).find((entry) => entry.id === id);
    return left ? waiting(`it is still listed, ${left.status}`) : true;
  }, async () => {
    const left = (await listed(api)).find((entry) => entry.id === id);
    return left?.status === 'failed' ? `removing it failed: ${left.failure ?? 'and its record says no reason'}` : undefined;
  });
}

async function chatTurn(api: AxiosInstance, runIds: Set<string>, conversationId: string, message: string, modelId: string, what: string): Promise<string> {
  const started = await api.post('/api/engine/runs', { agent: 'koala', message, inputs: { conversationId }, conversationId, modelId });
  assert.equal(started.status, 201, `starting ${what}'s turn answered ${started.status}: ${JSON.stringify(started.data)}`);
  const runId = (started.data as { runId: string }).runId;
  runIds.add(runId);
  const eventsOf = async (): Promise<TurnEvent[]> => ((await api.get(`/api/turns/${runId}`)).data as { entries: { events: TurnEvent[] }[] }).entries.flatMap((entry) => entry.events);
  const ended = await until(`${what}'s turn ending`, async () => {
    const events = await eventsOf();
    const finished = events.find((event) => event.type === 'run.finished' && event.runId === runId);
    return finished ?? waiting(`${events.length} events so far`);
  }, async () => {
    const signIn = (await eventsOf()).find((event) => event.type === 'sign-in');
    return signIn ? `${what} asked for a browser sign-in on this machine (${signIn.url ?? 'no link'}); sign in there and run the suite again` : undefined;
  });
  assert.equal(ended.outcome, 'ok', `${what}'s turn ended ${JSON.stringify(ended)}`);
  const reply = ((await api.get(`/api/conversations/${conversationId}`)).data as { messages: { role: string; content: string }[] }).messages.filter((entry) => entry.role === 'assistant').at(-1)?.content.trim() ?? '';
  assert.ok(reply.length > 0, `${what}'s turn saved no answer`);
  return reply;
}

async function main(): Promise<void> {
  const owner = await devOwner();
  const api = axios.create({ baseURL: devKoalaApi, proxy: false, maxRedirects: 0, headers: { Cookie: owner.cookie }, validateStatus: () => true });
  const machineId = (await devKoalaEnv()).INSTANCE_MACHINE_ID;
  assert.ok(machineId, 'dev\'s Koala names no INSTANCE_MACHINE_ID, so it runs on no machine of its own');
  const clusterId = `machine-${machineId}`;
  const db = await devKoalaDatabase();
  await db.init();
  const temporal = await devKoalaTemporal();
  const runIds = new Set<string>();
  const conversations: string[] = [];
  let deploymentId: string | undefined;
  try {
    const earlier = (await listed(api)).find((entry) => entry.name === RADIANCE.name);
    if (earlier) {
      console.log(`[1] an earlier run's ${RADIANCE.name} (${earlier.id}, ${earlier.status}) is removed first: each run deploys it from nothing`);
      await removed(api, earlier.id);
    } else {
      console.log(`[1] this Koala has no ${RADIANCE.name}, so the run deploys it from nothing`);
    }

    console.log(`[2] Radiance serving ${RADIANCE.model} (${RADIANCE.file}) on ${RADIANCE.gpus} ${RADIANCE.gpuVendor} GPU of this machine, deployed with what the deploy wizard sends`);
    const cluster = ((await api.get('/api/clusters')).data as Cluster[]).find((entry) => entry.id === clusterId);
    assert.ok(cluster, `${clusterId} is not among the owner's clusters`);
    const usable = (cluster.gpus ?? []).filter((gpu) => gpu.vendor === RADIANCE.gpuVendor && gpu.runtime).reduce((sum, gpu) => sum + gpu.count, 0);
    assert.ok(usable >= RADIANCE.gpus, `${clusterId} reports ${usable} usable ${RADIANCE.gpuVendor} GPUs, and ${RADIANCE.name} needs ${RADIANCE.gpus}: ${JSON.stringify(cluster.gpuProblems ?? [])}`);
    const wizard: WizardData = {
      ...EMPTY_WIZARD_DATA,
      appType: 'radiance',
      strategy: 'native',
      name: RADIANCE.name,
      clusterId,
      radianceModel: RADIANCE.model,
      radianceFile: RADIANCE.file,
      radianceGpuCount: String(RADIANCE.gpus),
    };
    const deployed = await api.post('/api/deployments', deployPayloadOf(wizard));
    assert.equal(deployed.status, 202, `the deploy answered ${deployed.status}: ${JSON.stringify(deployed.data)}`);
    const deployment = (deployed.data as { id: string }).id;
    deploymentId = deployment;
    console.log(`    deploying ${RADIANCE.name} (${deployment}) on ${clusterId}`);
    await until(`${RADIANCE.name} running`, async () => {
      const found = (await listed(api)).find((entry) => entry.id === deployment);
      if (!found) throw new Hopeless('the deployment is gone from the list');
      if (found.status === 'failed') throw new Hopeless(`the app failed to deploy: ${found.failure ?? 'and its record says no reason'}`);
      return found.status === 'running' ? true : waiting(`${RADIANCE.name} is ${found.status}`);
    });
    await until(`Koala listing ${RADIANCE.name} among the models`, async () => {
      const models = (await api.get('/api/models')).data as { id: string }[];
      return models.some((entry) => entry.id === deployment) ? true : waiting(`${models.length} models listed, not it`);
    }, async () => ((await listed(api)).find((entry) => entry.id === deployment)?.status === 'running' ? undefined : `${RADIANCE.name} stopped running`));
    console.log('    it runs, and the chat\'s model picker lists it');

    console.log('[3] a Koala chat on it gets an answer');
    const radianceChat = await api.post('/api/conversations', { title: 'radiance-agy-live asks Radiance' });
    assert.ok(radianceChat.status < 300, `making a chat answered ${radianceChat.status}: ${JSON.stringify(radianceChat.data)}`);
    const radianceChatId = (radianceChat.data as { id: string }).id;
    conversations.push(radianceChatId);
    const answer = await chatTurn(api, runIds, radianceChatId, 'In one short sentence, what are you?', deployment, RADIANCE.name);
    console.log(`    it answered ${JSON.stringify(answer.slice(0, 160))}`);

    console.log(`[4] Antigravity on this machine signs in the way the person chose on My Machines: "${ANTIGRAVITY.signIn}"`);
    const here = (await devices(api)).find((device) => device.id === machineId);
    assert.ok(here?.online, `this machine (${machineId}) is not online at the Koala`);
    const agent = here.agents.find((entry) => entry.id === ANTIGRAVITY.id);
    assert.ok(agent, `this machine reports no Antigravity among ${here.agents.map((entry) => entry.id).join(', ') || 'no agents'}`);
    const method = agent.signIn?.find((entry) => entry.name === ANTIGRAVITY.signIn);
    assert.ok(method, `Antigravity offers no "${ANTIGRAVITY.signIn}" among ${JSON.stringify(agent.signIn ?? [])}`);
    const chosenAt = Date.now();
    const chose = await api.put(`/api/mesh/local-agents/${encodeURIComponent(machineId)}/agents/${ANTIGRAVITY.id}/sign-in`, { method: method.id });
    assert.equal(chose.status, 200, `choosing the sign-in answered ${chose.status}: ${JSON.stringify(chose.data)}`);
    await until('Antigravity ready, checked with the chosen sign-in', async () => {
      const now = (await devices(api)).find((device) => device.id === machineId);
      const found = now?.agents.find((entry) => entry.id === ANTIGRAVITY.id);
      if (now?.agentSignIns[ANTIGRAVITY.id] !== method.id) return waiting('the machine has not recorded the choice');
      if (!now.agentsAt || Date.parse(now.agentsAt) <= chosenAt) return waiting('the machine has not reported its agents since the choice');
      if (found?.state === 'ready' && !found.noSession) return true;
      return waiting(`Antigravity is ${found?.state ?? 'gone'}${found?.noSession ? `: ${found.noSession}` : ''}`);
    }, async () => {
      const found = (await devices(api)).find((device) => device.id === machineId)?.agents.find((entry) => entry.id === ANTIGRAVITY.id);
      return found?.state === 'not-answering' ? `Antigravity does not answer: ${found.reason ?? 'no reason given'}` : undefined;
    });
    console.log(`    the machine signs Antigravity in with ${method.id}`);

    console.log('[5] a chat run by Antigravity on this machine, in auto mode, gets an answer');
    const agyChat = await api.post('/api/conversations', { title: 'radiance-agy-live asks Antigravity' });
    assert.ok(agyChat.status < 300, `making a chat answered ${agyChat.status}: ${JSON.stringify(agyChat.data)}`);
    const agyChatId = (agyChat.data as { id: string }).id;
    conversations.push(agyChatId);
    const auto = await api.put(`/api/auto-mode/conversations/${encodeURIComponent(agyChatId)}`, { on: true });
    assert.equal(auto.status, 200, `turning auto mode on answered ${auto.status}: ${JSON.stringify(auto.data)}`);
    const agyAnswer = await chatTurn(api, runIds, agyChatId, 'In one short sentence, what are you? Answer without using any tools.', machineChoiceId({ deviceId: machineId, agent: ANTIGRAVITY.id }), 'Antigravity');
    console.log(`    it answered ${JSON.stringify(agyAnswer.slice(0, 160))}`);
  } finally {
    for (const id of conversations) {
      for await (const workflow of temporal.client.workflow.list({ query: `WorkflowId STARTS_WITH "memory-conversation-${id.replace(/[^A-Za-z0-9_-]+/g, '-')}-"` })) runIds.add(workflow.workflowId);
      const gone = await api.delete(`/api/conversations/${id}`);
      console.log(`    the suite's chat ${id} removed: ${gone.status}`);
    }
    await forgetWhatRunsLeft(db, owner.id, new Set([...runIds, ...[...runIds].map((id) => `memory-run-${id}`)]));
    if (deploymentId && !KEEP) {
      console.log(`[6] ${RADIANCE.name} is removed (--keep leaves it running)`);
      await removed(api, deploymentId).catch((err: Error) => console.log(`    ${err.message}`));
    }
    await temporal.close();
    await db.close();
  }
  console.log('radiance-agy live — PASS');
}

main().then(() => process.exit(0), (err: unknown) => {
  console.error(err);
  process.exit(1);
});
