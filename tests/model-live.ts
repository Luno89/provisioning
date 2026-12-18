import assert from 'node:assert/strict';
import axios, { type AxiosInstance } from 'axios';
import { workflowOfRun } from '../apps/backend/src/engine-host/temporal/contracts.js';
import { EMPTY_WIZARD_DATA, type WizardData } from '../apps/frontend/src/features/infrastructure/lib/wizard-defaults';
import { deployPayloadOf } from '../apps/frontend/src/features/infrastructure/lib/deploy-payload';
import { devKoalaApi, devKoalaDatabase, devKoalaEnv, devKoalaTemporal, devOwner } from './lib/dev-stack.js';
import { forgetWhatRunsLeft } from './lib/forget-test-runs.js';
import { SHARED_MODEL, sharedModelState } from './lib/shared-model.js';
import { radianceGenerated, type GenerationCount } from './lib/served-tokens.js';
import { Hopeless, until, waiting } from './lib/until.js';

const ASKED = 'In one short sentence, what are you?';
const LOCAL_PORT = 19125;

interface Deployment { id: string; name: string; clusterId: string; namespace?: string; status: string; failure?: string }
interface Gpu { vendor: string; count: number; runtime: boolean }
interface Cluster { id: string; gpus?: Gpu[]; gpuProblems?: string[] }
interface TurnEvent { type: string; runId: string; outcome?: string; reason?: string }

const listed = async (api: AxiosInstance): Promise<Deployment[]> => (await api.get('/api/deployments')).data as Deployment[];
const defaultModel = async (api: AxiosInstance): Promise<string | null> => ((await api.get('/api/models/default')).data as { defaultModelId: string | null }).defaultModelId;

async function removed(api: AxiosInstance, id: string): Promise<void> {
  const answer = await api.delete(`/api/deployments/${id}`);
  assert.ok(answer.status < 300, `removing ${SHARED_MODEL.name} answered ${answer.status}: ${JSON.stringify(answer.data)}`);
  await until(`${SHARED_MODEL.name} gone`, async () => {
    const left = (await listed(api)).find((entry) => entry.id === id);
    return left ? waiting(`it is still listed, ${left.status}`) : true;
  }, async () => {
    const left = (await listed(api)).find((entry) => entry.id === id);
    return left?.status === 'failed' ? `removing it failed: ${left.failure ?? 'and its record says no reason'}` : undefined;
  });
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
  let conversationId: string | undefined;
  let deploymentId: string | undefined;
  let provisioned = false;
  let generation: GenerationCount | undefined;
  try {
    const earlier = (await listed(api)).find((entry) => entry.name === SHARED_MODEL.name);
    if (earlier) {
      console.log(`[1] an earlier run's ${SHARED_MODEL.name} (${earlier.id}, ${earlier.status}) is removed first: each run provisions it from nothing`);
      await removed(api, earlier.id);
      console.log('    it is gone');
    } else {
      console.log(`[1] this Koala has no ${SHARED_MODEL.name} yet, so the run provisions it from nothing`);
    }
    const before = await defaultModel(api);

    console.log(`[2] ${SHARED_MODEL.app} serving ${SHARED_MODEL.model} (${SHARED_MODEL.file}), on ${SHARED_MODEL.gpus} ${SHARED_MODEL.gpuVendor} GPU of this machine, deployed with what the deploy wizard sends`);
    const cluster = ((await api.get('/api/clusters')).data as Cluster[]).find((entry) => entry.id === clusterId);
    assert.ok(cluster, `${clusterId} is not among the owner's clusters`);
    const usable = (cluster.gpus ?? []).filter((gpu) => gpu.vendor === SHARED_MODEL.gpuVendor && gpu.runtime).reduce((sum, gpu) => sum + gpu.count, 0);
    assert.ok(usable >= SHARED_MODEL.gpus, `${clusterId} reports ${usable} usable ${SHARED_MODEL.gpuVendor} GPUs, and ${SHARED_MODEL.name} needs ${SHARED_MODEL.gpus}: ${JSON.stringify(cluster.gpuProblems ?? [])}`);
    const wizard: WizardData = {
      ...EMPTY_WIZARD_DATA,
      appType: SHARED_MODEL.appType,
      strategy: 'native',
      name: SHARED_MODEL.name,
      clusterId,
      radianceModel: SHARED_MODEL.model,
      radianceFile: SHARED_MODEL.file,
      radianceGpuCount: String(SHARED_MODEL.gpus),
    };
    const deployed = await api.post('/api/deployments', deployPayloadOf(wizard));
    assert.equal(deployed.status, 202, `the deploy answered ${deployed.status}: ${JSON.stringify(deployed.data)}`);
    deploymentId = (deployed.data as { id: string }).id;
    console.log(`    deploying ${SHARED_MODEL.name} (${deploymentId}) on ${clusterId}`);
    const running = await until(`${SHARED_MODEL.name} running`, async () => {
      const found = (await listed(api)).find((entry) => entry.id === deploymentId);
      if (!found) throw new Hopeless('the deployment is gone from the list');
      if (found.status === 'failed') throw new Hopeless(`the app failed to deploy: ${found.failure ?? 'and its record says no reason'}`);
      return found.status === 'running' ? found : waiting(`${SHARED_MODEL.name} is ${found.status}`);
    });
    const namespace = running.namespace ?? SHARED_MODEL.name;
    console.log(`    running in ${namespace}`);

    console.log('[3] it is made the Koala\'s default model, and the suites that need a model find it ready');
    await until(`Koala listing ${SHARED_MODEL.name} among the models`, async () => {
      const models = (await api.get('/api/models')).data as { id: string }[];
      return models.some((entry) => entry.id === deploymentId) ? true : waiting(`${models.length} models listed, not it`);
    }, async () => ((await listed(api)).find((entry) => entry.id === deploymentId)?.status === 'running' ? undefined : `${SHARED_MODEL.name} stopped running`));
    const chosen = await api.put('/api/models/default', { modelId: deploymentId });
    assert.equal(chosen.status, 200, `making it the default answered ${chosen.status}: ${JSON.stringify(chosen.data)}`);
    const state = sharedModelState(await listed(api), await defaultModel(api));
    assert.ok(state.ready, `the shared model is not ready: ${'why' in state ? state.why : ''}`);
    console.log(`    the default was ${before ?? 'none'} and is now ${SHARED_MODEL.name}; it is ready`);

    console.log(`[4] it answers: a Koala chat turn gets a reply, and ${SHARED_MODEL.app} generated the tokens`);
    const counting = await radianceGenerated(api, deploymentId, namespace, LOCAL_PORT);
    generation = counting;
    const tokensBefore = await until(`${SHARED_MODEL.app}'s generation count`, async () => counting.tokens(), async () => {
      const found = (await listed(api)).find((entry) => entry.id === deploymentId);
      return found?.status === 'running' ? undefined : `${SHARED_MODEL.name} is ${found?.status ?? 'gone'}, so it will not report tokens`;
    });
    const opened = await api.post('/api/conversations', { title: `${SHARED_MODEL.provisionedBy} asks the shared model` });
    assert.ok(opened.status < 300, `making a chat answered ${opened.status}: ${JSON.stringify(opened.data)}`);
    conversationId = (opened.data as { id: string }).id;
    const started = await api.post('/api/engine/runs', { agent: 'koala', message: ASKED, inputs: { conversationId }, conversationId });
    assert.equal(started.status, 201, `starting the turn answered ${started.status}: ${JSON.stringify(started.data)}`);
    const runId = (started.data as { runId: string }).runId;
    runIds.add(runId);
    await temporal.client.workflow.getHandle(workflowOfRun(runId)).result();
    const events = ((await api.get(`/api/turns/${runId}`)).data as { entries: { events: TurnEvent[] }[] }).entries.flatMap((entry) => entry.events);
    const ended = events.find((event) => event.type === 'run.finished' && event.runId === runId);
    assert.equal(ended?.outcome, 'ok', `the turn ended ${JSON.stringify(ended)}`);
    const reply = ((await api.get(`/api/conversations/${conversationId}`)).data as { messages: { role: string; content: string }[] }).messages.filter((message) => message.role === 'assistant').at(-1)?.content.trim() ?? '';
    assert.ok(reply.length > 0, 'the turn saved no answer');
    const tokensAfter = await counting.tokens();
    assert.ok(tokensAfter > tokensBefore, `${SHARED_MODEL.app} generated no tokens for the turn (${tokensBefore} before, ${tokensAfter} after)`);
    console.log(`    it answered ${JSON.stringify(reply.slice(0, 160))}; ${SHARED_MODEL.app} generated ${tokensAfter - tokensBefore} tokens`);
    provisioned = true;
  } finally {
    generation?.stop();
    if (conversationId) {
      for await (const workflow of temporal.client.workflow.list({ query: `WorkflowId STARTS_WITH "memory-conversation-${conversationId.replace(/[^A-Za-z0-9_-]+/g, '-')}-"` })) runIds.add(workflow.workflowId);
      const gone = await api.delete(`/api/conversations/${conversationId}`);
      console.log(`    the suite's chat removed: ${gone.status}`);
    }
    await forgetWhatRunsLeft(db, owner.id, new Set([...runIds, ...[...runIds].map((id) => `memory-run-${id}`)]));
    if (!provisioned && deploymentId) {
      console.log(`[5] the run stopped early: removing ${SHARED_MODEL.name}`);
      const wasDefault = (await defaultModel(api)) === deploymentId;
      await removed(api, deploymentId).catch((err: Error) => console.log(`    ${err.message}`));
      if (wasDefault) {
        const cleared = await api.put('/api/models/default', { modelId: null });
        console.log(`    the default no longer names it: ${cleared.status}`);
      }
    }
    await temporal.close();
    await db.close();
  }
  console.log(`[5] ${SHARED_MODEL.name} stays up as the default model: the suites that need a model run on it`);
  console.log('model live — PASS');
}

main().then(() => process.exit(0), (err: unknown) => {
  console.error(err);
  process.exit(1);
});
