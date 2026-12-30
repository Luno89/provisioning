import assert from 'node:assert/strict';
import axios, { type AxiosInstance } from 'axios';
import { chromium, expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { workflowOfRun } from '../apps/backend/src/engine-host/temporal/contracts.js';
import { GPU_PLUGINS, gpuVendorsOf } from '../apps/backend/src/infrastructure/lib/cluster-gpus.js';
import { modelImageOf } from '../apps/backend/src/infrastructure/lib/model-images.js';
import { gpuCountOf, type GpuVendor, type MachineGpu } from '@koala/engine-core/machine-gpus';
import { DEV_NAMESPACE, devKoalaApi, devKoalaDatabase, devKoalaEnv, devKoalaPage, devKoalaTemporal, devKubectl, devKubectlCluster, devOwner, devOwnerSignIn, devPortForward, devRootPage, type DevPortForward } from './lib/dev-stack.js';
import { forgetWhatRunsLeft } from './lib/forget-test-runs.js';
import { madeHere } from './lib/made-here.js';
import { drawn, nothingWentWrong, pressed, seen, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { shownUrl } from './lib/shown-url.js';
import { noAppHoldsAGpu } from './lib/gpus-free.js';
import { forwardedServer, generationTokensOf, servedMetrics, sharedModelGenerated } from './lib/served-tokens.js';
import { SHARED_MODELS, sharedModelOf, type SharedModel } from './lib/shared-model.js';
import { until, Hopeless, waiting } from './lib/until.js';
import { liveSteps, type LiveSteps } from './lib/live-steps.js';
import { destroyFailed, leftByV1Live, notFresh, v1LiveName } from './lib/v1-live-apps.js';

const BEGAN = Date.now();
const LOCAL_PORT = 19124;
const ASKED = 'In one short sentence, what are you?';
const literally = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const onPage = async (watching: Watched, what: string, target: Locator): Promise<Locator> => {
  await drawn(watching, what, target);
  return target;
};
const next = (watching: Watched): Promise<Locator> => onPage(watching, 'the wizard\'s Next', watching.page.getByRole('button', { name: /^Next/ }));
const placed = async (watching: Watched, name: string, clusterId: string): Promise<void> => {
  const { page } = watching;
  await (await onPage(watching, 'Instance Name', page.getByLabel('Instance Name'))).fill(name);
  await (await onPage(watching, 'Target Cluster', page.getByLabel('Target Cluster'))).selectOption(clusterId);
  await (await next(watching)).click();
  await (await onPage(watching, 'Native K8s', page.getByRole('button', { name: /Native K8s/ }))).click();
  await (await next(watching)).click();
};

interface Deployment { id: string; name: string; appType?: string; clusterId: string; namespace?: string; status: string; failure?: string; asked?: { refused?: { why: string } } }
interface Cluster { id: string; name: string; gpus?: MachineGpu[]; gpuProblems?: string[] }
interface Device { id: string; name: string; online: boolean }
interface TurnEvent { type: string; runId: string; outcome?: string; reason?: string }

const client = (cookie: string): AxiosInstance => axios.create({ baseURL: devKoalaApi, proxy: false, maxRedirects: 0, headers: { Cookie: cookie }, validateStatus: () => true });
const mine = async (api: AxiosInstance): Promise<Deployment[]> => (await api.get('/api/deployments')).data as Deployment[];

async function gone(api: AxiosInstance, app: Deployment): Promise<void> {
  await until(`${app.name} gone`, async () => { const left = (await mine(api)).find((entry) => entry.id === app.id); return left ? waiting(`it is still listed, ${left.status}`) : true; }, async () => {
    const found = (await mine(api)).find((entry) => entry.id === app.id);
    return found ? destroyFailed(app, found) : undefined;
  });
}

async function destroyLeftovers(api: AxiosInstance, clusterId: string): Promise<string[]> {
  const left = leftByV1Live(await mine(api), clusterId, Date.now());
  for (const app of left) {
    if (app.status !== 'destroying') {
      const asked = await api.delete(`/api/deployments/${app.id}`);
      assert.equal(asked.status, 202, `destroying ${app.name} answered ${asked.status}: ${JSON.stringify(asked.data)}`);
    }
    await gone(api, app);
    console.log(`  ${app.name} (${app.status} when found) destroyed and gone`);
  }
  return left.map((app) => app.name);
}

interface Served {
  app: 'vLLM' | SharedModel['app'];
  appType: 'vllm' | SharedModel['appType'];
  name: string;
  model: string;
  wizard: (watching: Watched, name: string, clusterId: string, vendor: GpuVendor) => Promise<void>;
  generated: (deployed: { api: AxiosInstance; deploymentId: string; namespace: string }) => Promise<{ tokens: () => Promise<number>; stop: () => void }>;
  window?: () => Promise<number | undefined>;
}

const VLLM: Served = {
  app: 'vLLM',
  appType: 'vllm',
  name: v1LiveName('vllm', BEGAN),
  model: 'Qwen/Qwen2.5-0.5B-Instruct',
  wizard: async (watching, name, clusterId, vendor) => {
    const { page } = watching;
    await placed(watching, name, clusterId);
    await (await onPage(watching, 'the model search', page.getByLabel('Search Hugging Face Models'))).fill(VLLM.model);
    await (await onPage(watching, `${VLLM.model} among what was found`, page.getByRole('button', { name: new RegExp(`${literally(VLLM.model)} ·`) }))).click();
    await (await next(watching)).click();
    await expect(page.getByLabel('HuggingFace Model ID')).toHaveValue(VLLM.model);
    await (await onPage(watching, 'GPU Count', page.getByLabel('GPU Count'))).selectOption('1');
    await (await onPage(watching, 'GPU Vendor', page.getByLabel('GPU Vendor'))).selectOption(vendor);
    await expect(page.getByLabel('Serve tool calling')).toBeChecked();
    await expect(page.getByLabel('Tool Call Parser').locator('option:checked')).toHaveText('Chosen from its chat template: hermes');
    await (await onPage(watching, 'the advanced arguments', page.getByRole('button', { name: /Advanced vLLM Arguments/ }))).click();
    await (await onPage(watching, 'Max Model Length', page.getByLabel(/^Max Model Length/))).fill('32768');
    await (await onPage(watching, 'GPU Memory Utilization', page.getByLabel(/^GPU Memory Utilization/))).fill('0.5');
  },
  generated: async ({ namespace }) => {
    const forward = await forwardedServer(namespace, 8000, LOCAL_PORT);
    return { tokens: async () => generationTokensOf(await servedMetrics(LOCAL_PORT)), stop: forward.stop };
  },
  window: async () => ((await axios.get(`http://127.0.0.1:${LOCAL_PORT}/v1/models`, { proxy: false })).data as { data: { max_model_len?: number }[] }).data[0]?.max_model_len,
};

const TABBY_SHARED = SHARED_MODELS.nvidia;

const TABBY: Served = {
  app: TABBY_SHARED.app,
  appType: TABBY_SHARED.appType,
  name: v1LiveName('tabbyapi', BEGAN),
  model: TABBY_SHARED.model,
  wizard: async (watching, name, clusterId) => {
    const { page } = watching;
    await placed(watching, name, clusterId);
    await (await onPage(watching, 'the model search', page.getByLabel('Search Hugging Face Models'))).fill(TABBY_SHARED.model);
    await (await onPage(watching, `${TABBY_SHARED.model} among what was found`, page.getByRole('button', { name: new RegExp(`${literally(TABBY_SHARED.model)} ·`) }))).click();
    await (await onPage(watching, `${TABBY_SHARED.model}'s ${TABBY_SHARED.revision}`, page.getByRole('button', { name: TABBY_SHARED.revision, exact: true }))).click();
    await (await next(watching)).click();
    await expect(page.getByLabel('HuggingFace Model ID')).toHaveValue(TABBY_SHARED.model);
    await expect(page.getByLabel(/^Revision/)).toHaveValue(TABBY_SHARED.revision);
    await (await onPage(watching, 'GPU Count', page.getByLabel('GPU Count'))).selectOption(String(TABBY_SHARED.gpus));
    await (await onPage(watching, 'the advanced arguments', page.getByRole('button', { name: /Advanced TabbyAPI Arguments/ }))).click();
    await (await onPage(watching, 'Max Sequence Length', page.getByLabel(/^Max Sequence Length/))).fill('32768');
    await expect(page.getByLabel('Tool Call Format').locator('option:checked')).toHaveText('qwen3_coder');
  },
  generated: ({ api, deploymentId, namespace }) => sharedModelGenerated(TABBY_SHARED, api, deploymentId, namespace, LOCAL_PORT),
};

const RADIANCE_SHARED = SHARED_MODELS.amd;

const RADIANCE: Served = {
  app: RADIANCE_SHARED.app,
  appType: RADIANCE_SHARED.appType,
  name: v1LiveName('radiance', BEGAN),
  model: RADIANCE_SHARED.model,
  wizard: async (watching, name, clusterId) => {
    const { page } = watching;
    await placed(watching, name, clusterId);
    await (await onPage(watching, 'the model search', page.getByLabel('Search Hugging Face Models'))).fill(RADIANCE_SHARED.model);
    await (await onPage(watching, `${RADIANCE_SHARED.model} among what was found`, page.getByRole('button', { name: new RegExp(`${literally(RADIANCE_SHARED.model)} ·`) }))).click();
    await (await onPage(watching, `${RADIANCE_SHARED.model}'s ${RADIANCE_SHARED.file}`, page.getByRole('button', { name: new RegExp(`^${literally(RADIANCE_SHARED.file)} ·`) }))).click();
    await expect(page.getByText(`Selected: ${RADIANCE_SHARED.model}, ${RADIANCE_SHARED.file}`)).toBeVisible();
    await (await next(watching)).click();
    await expect(page.getByText(new RegExp(`^Serves ${literally(RADIANCE_SHARED.file)} of ${literally(RADIANCE_SHARED.model)}, a .* download$`))).toBeVisible();
    await (await onPage(watching, 'GPU Count', page.getByLabel('GPU Count'))).selectOption(String(RADIANCE_SHARED.gpus));
  },
  generated: ({ api, deploymentId, namespace }) => sharedModelGenerated(RADIANCE_SHARED, api, deploymentId, namespace, LOCAL_PORT),
};

const SECOND_SERVER: Record<SharedModel['appType'], Served> = { tabbyapi: TABBY, radiance: RADIANCE };

interface OnGpus { vendor: GpuVendor; resource: string }

async function main(): Promise<void> {
  const owner = await devOwner();
  const api = client(owner.cookie);
  const machineId = (await devKoalaEnv()).INSTANCE_MACHINE_ID;
  assert.ok(machineId, 'dev\'s Koala names no INSTANCE_MACHINE_ID, so it runs on no machine of its own');
  const clusterId = `machine-${machineId}`;
  const db = await devKoalaDatabase();
  await db.init();
  const temporal = await devKoalaTemporal();
  const runIds = new Set<string>();
  const chats = madeHere<{ id: string; updatedAt?: string }>({ name: 'conversations', list: async () => (await api.get('/api/conversations')).data as { id: string; updatedAt?: string }[], idOf: (chat) => chat.id, stampOf: (chat) => chat.updatedAt });
  const previousDefault = ((await api.get('/api/models/default')).data as { defaultModelId: string | null }).defaultModelId;
  await chats.before();
  let deploymentId: string | undefined;
  let stopWatching: () => void = () => undefined;
  let failed: unknown;
  const browser = await chromium.launch();
  let watching: Watched | undefined;
  let email = '';
  let reported: MachineGpu[] | undefined;
  let sharedFound: SharedModel | undefined;
  let servers: Served[] | undefined;
  let products: Map<string, number> | undefined;
  let onGpus: OnGpus | undefined;
  const gpusFound = (): { reported: MachineGpu[]; vendor: GpuVendor; second: Served } => {
    if (!reported || !sharedFound) throw new Error('Machines never said which GPUs this computer reports');
    return { reported, vendor: sharedFound.gpuVendor, second: SECOND_SERVER[sharedFound.appType] };
  };
  const serversFound = (): { servers: Served[]; products: Map<string, number>; onGpus: OnGpus } => {
    if (!servers || !products || !onGpus) throw new Error('which model servers run on this computer\'s GPUs, and under which resource, was never worked out');
    return { servers, products, onGpus };
  };

  const servesSteps = (steps: LiveSteps, position: 'first' | 'second', at: number, whileItServes: () => void = () => undefined): void => {
    let served: Served | undefined;
    let NAME = '';
    let appRow: Locator | undefined;
    let generation: { tokens: () => Promise<number>; stop: () => void } | undefined;
    let tokensBefore = 0;
    const serving = (): { served: Served; seen: Watched; page: Page; appRow: Locator; generation: { tokens: () => Promise<number>; stop: () => void } } => {
      if (!served || !appRow || !generation) throw new Error(`the ${position} model server was never deployed`);
      return { served, seen: watching!, page: watching!.page, appRow, generation };
    };
    steps.dependent(`${position}-server-deploys`, `Deploy an app: the ${position} model server that runs on this machine's GPUs, serving its model on one GPU, through the wizard`, async () => {
      const { vendor, resource } = serversFound().onGpus;
      const app = serversFound().servers[at];
      assert.ok(app, `no ${position} model server was chosen for this machine's GPUs`);
      served = app;
      NAME = app.name;
      const seen = watching!;
      const page = seen.page;
      const { label } = GPU_PLUGINS[vendor];
      const image = modelImageOf({ appType: app.appType, vllmGpuVendor: vendor });
      assert.ok(image, `Koala pins no build of ${app.app}`);
      console.log(`  ${app.app} serving ${app.model} on this machine, one ${label} GPU`);
      await page.goto(`${devKoalaPage}/#/chat`);
      await (await onPage(seen, 'Apps in the sidebar', page.getByRole('button', { name: 'Apps', exact: true }))).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Apps' })).toBeVisible();
      await (await onPage(seen, 'Add an app', page.getByRole('link', { name: 'Add an app' }))).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Add an app' })).toBeVisible();
      await (await onPage(seen, `${app.app} in the catalogue`, page.locator(`a[href="#/apps/new/${app.appType}"]`))).click();
      await expect(page.getByRole('heading', { level: 1, name: /^Set up / })).toBeVisible({ timeout: 60_000 });
      await expect(page).toHaveURL(new RegExp(`#/apps/new/${app.appType}$`));
      await app.wizard(seen, NAME, clusterId, vendor);
      await (await next(seen)).click();
      await expect(page.getByText('Ready to Launch')).toBeVisible();
      const launch = await onPage(seen, 'Initiate Deployment', page.getByRole('button', { name: /Initiate Deployment/ }));
      const deployed = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/deployments' && response.request().method() === 'POST');
      await launch.click();
      const answer = await deployed;
      assert.equal(answer.status(), 202, `the deploy answered ${answer.status()}: ${await answer.text()}`);
      deploymentId = ((await answer.json()) as { id: string }).id;
      console.log(`  deploying ${NAME} (${deploymentId})`);
      await expect(page.getByRole('heading', { level: 1, name: NAME }), 'the deploy did not open the new app\'s page').toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole('tab', { name: 'Logs' }), 'the new app\'s page did not open on its logs').toHaveAttribute('aria-selected', 'true');
      await page.goto(`${devKoalaPage}/#/apps`);
      appRow = page.getByTestId('app-row').filter({ hasText: NAME });
      await expect(appRow).toBeVisible({ timeout: 60_000 });
      const running = await until(`${NAME} running`, async () => {
        const found = (await mine(api)).find((entry) => entry.id === deploymentId);
        if (!found) throw new Hopeless('the deployment is gone from the list');
        if (found.status === 'failed') throw new Hopeless(`the app failed to deploy: ${found.failure ?? 'and its record says no reason'}`);
        return found.status === 'running' ? found : waiting(`${NAME} is ${found.status}`);
      });
      await page.reload();
      await expect(appRow.getByText(/running|healthy/i).first()).toBeVisible({ timeout: 60_000 });
      await (await onPage(seen, `Manage ${NAME}`, appRow.getByRole('link', { name: `Manage ${NAME}` }))).click();
      await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
      await (await onPage(seen, 'Back to Apps', page.getByRole('button', { name: 'Back to Apps' }))).click();
      await expect(appRow).toBeVisible({ timeout: 60_000 });
      console.log(`  ${NAME} is running in ${running.namespace ?? NAME}, shown on Apps and its page`);
      const images = (await devKubectl(running.namespace ?? NAME, 'get', 'pods', '-o', 'jsonpath={.items[*].spec.containers[*].image}')).split(/\s+/);
      assert.ok(images.includes(image), `${app.app} runs ${images.join(', ')}, not the build Koala pins for ${label}, ${image}`);
      console.log(`  it runs the build Koala pins for ${label}: ${image}`);
      const pods = JSON.parse(await devKubectl(running.namespace ?? NAME, 'get', 'pods', '-o', 'json')) as { items: { spec: { containers: { resources?: { limits?: Record<string, string> } }[] } }[] };
      const held = pods.items.flatMap((pod) => pod.spec.containers.flatMap((container) => Object.entries(container.resources?.limits ?? {}).filter(([name]) => /^(nvidia|amd)\.com\//.test(name))));
      assert.deepEqual(held, [[resource, '1']], `${app.app}'s pod does not hold exactly the one ${label} GPU asked for, as ${resource}: it holds ${JSON.stringify(held)}`);
      console.log(`  its pod holds one ${label} GPU, as ${resource}`);
      nothingWentWrong(seen, 'deploying');

      generation = await app.generated({ api, deploymentId: running.id, namespace: running.namespace ?? NAME });
      stopWatching = generation.stop;
      if (app.window) {
        const window = await until(`${app.app} saying the window it serves`, async () => (await app.window!()) ?? waiting('its /v1/models names no max_model_len yet'));
        const listed = ((await api.get('/api/models')).data as { id: string; contextTokens?: number }[]).find((entry) => entry.id === deploymentId);
        assert.equal(listed?.contextTokens, window, `Koala lists ${NAME} with a window of ${String(listed?.contextTokens)}, and ${app.app} serves ${window}`);
        console.log(`  Koala lists the window ${app.app} serves: ${window} tokens`);
      }
      const counting = generation;
      tokensBefore = await until('the model\'s generation count', async () => counting.tokens(), async () => {
        const found = (await mine(api)).find((entry) => entry.id === deploymentId);
        return found && found.status !== 'failed' ? undefined : `${NAME} is ${found ? 'failed' : 'gone'}, so it will not report tokens`;
      });
    });

    steps.dependent(`${position}-server-default`, `Models offers the ${position} model server's running model by itself, and the owner makes it the default`, async () => {
      const { served, seen, page } = serving();
      await page.goto(`${devKoalaPage}/#/models`);
      await (await onPage(seen, 'the models\' filter', page.getByLabel('Filter models').first())).fill(served.model);
      const choice = page.getByRole('button', { name: new RegExp(`^${literally(`${served.model} · ${NAME}`)}`) });
      await expect(choice).toBeVisible({ timeout: 60_000 });
      await choice.click();
      await expect(page.getByText(/^Currently:/)).toContainText(`${served.model} · ${NAME}`);
      const chosen = ((await api.get('/api/models/default')).data as { defaultModelId: string | null }).defaultModelId;
      assert.equal(chosen, deploymentId, `the default is ${chosen}, not the model just deployed`);
      console.log(`  the default is ${NAME}'s model`);
      nothingWentWrong(seen, 'choosing the default model');
    });

    steps.independent(`${position}-server-chat`, `a Koala chat answers from the ${position} model server's model, on this machine's GPU`, async () => {
      const { seen, page, generation: counting } = serving();
      await page.goto(`${devKoalaPage}/#/chat`);
      const newChat = await onPage(seen, 'New chat', page.getByRole('button', { name: 'New chat', exact: true }));
      const [opened] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === '/api/conversations' && response.request().method() === 'POST'),
        newChat.click(),
      ]);
      assert.ok(opened.ok(), `making a new chat answered ${opened.status()}: ${await opened.text()}`);
      const conversationId = ((await opened.json()) as { id: string }).id;
      chats.made(conversationId);
      await page.waitForURL((url) => url.hash.includes(conversationId));
      console.log(`  in a new chat of its own, ${conversationId}`);
      await (await onPage(seen, 'the chat\'s message box', page.getByPlaceholder(/^Message/))).fill(ASKED);
      const send = await onPage(seen, 'Send message', page.getByRole('button', { name: 'Send message' }));
      const [run] = await Promise.all([
        page.waitForResponse((response) => new URL(response.url()).pathname === '/api/engine/runs' && response.request().method() === 'POST'),
        send.click(),
      ]);
      assert.equal(run.status(), 201, `starting the turn answered ${run.status()}: ${await run.text()}`);
      const runId = ((await run.json()) as { runId: string }).runId;
      assert.equal((run.request().postDataJSON() as { conversationId?: string }).conversationId, conversationId, 'the turn started in another chat than the one the suite made');
      runIds.add(runId);
      await temporal.client.workflow.getHandle(workflowOfRun(runId)).result();
      const events = ((await api.get(`/api/turns/${runId}`)).data as { entries: { events: TurnEvent[] }[] }).entries.flatMap((entry) => entry.events);
      const ended = events.find((event) => event.type === 'run.finished' && event.runId === runId);
      assert.equal(ended?.outcome, 'ok', `the turn ended ${JSON.stringify(ended)}`);
      const reply = ((await api.get(`/api/conversations/${conversationId}`)).data as { messages: { role: string; content: string }[] }).messages.filter((message) => message.role === 'assistant').at(-1)?.content.trim() ?? '';
      assert.ok(reply.length > 0, 'the turn saved no answer');
      await expect(page.getByText(reply.split('\n')[0]!.slice(0, 60)).first()).toBeVisible({ timeout: 60_000 });
      const tokensAfter = await counting.tokens();
      assert.ok(tokensAfter > tokensBefore, `the model generated no tokens for the turn (${tokensBefore} before, ${tokensAfter} after)`);
      console.log(`  it answered ${JSON.stringify(reply.slice(0, 160))}; the model generated ${tokensAfter - tokensBefore} tokens`);
      nothingWentWrong(seen, 'chatting');
    });

    steps.independent(`${position}-server-asked-alone`, `Projects: a question asked without a project is worked at once by the ${position} model server's model, its document is on its page, and it is kept in the list`, async () => {
      const { seen, page } = serving();
      const question = `Which HTTP status says a resource moved for good? (${NAME})`;
      let treeId: string | undefined;
      try {
        await page.goto(`${devKoalaPage}/#/projects/new`);
        await (await onPage(seen, 'Research paper among the kinds of work', page.getByRole('radio', { name: /^Research paper/ }))).click();
        await (await onPage(seen, 'Just for me', page.getByLabel(/Just for me/))).check();
        await (await onPage(seen, 'What you want', page.getByLabel('What you want'))).fill(question);
        const ask = await onPage(seen, 'Ask Koala', page.getByRole('button', { name: 'Ask Koala' }));
        const [asked] = await Promise.all([
          page.waitForResponse((response) => new URL(response.url()).pathname === '/api/trees/asked' && response.request().method() === 'POST'),
          ask.click(),
        ]);
        assert.equal(asked.status(), 201, `asking answered ${asked.status()}: ${await asked.text()}`);
        treeId = ((await asked.json()) as { id: string }).id;
        await page.waitForURL((url) => url.hash.includes(treeId!));
        await expect(page.getByTestId('alone-question')).toHaveText(question);
        const ended = page.getByTestId('alone-state').filter({ hasText: /^(Done|It failed|You stopped it|Not being worked:|Koala could not begin|Waiting for you)/ });
        await ended.waitFor({ timeout: 0 });
        const { turnId } = (await api.get(`/api/trees/${treeId}/run`)).data as { turnId?: string };
        if (turnId) runIds.add(turnId);
        assert.equal(await ended.innerText(), 'Done', 'the question was not worked to its result');
        await expect(page.getByRole('region', { name: 'The result' }).locator('.kmd')).not.toBeEmpty({ timeout: 60_000 });
        await page.goto(`${devKoalaPage}/#/projects`);
        await expect(page.getByRole('region', { name: 'Work without a project' }).getByRole('button', { name: question })).toContainText('Done');
        nothingWentWrong(seen, 'asking without a project');
      } finally {
        if (treeId) assert.ok((await api.delete(`/api/trees/${treeId}`)).status < 300, `the work asked for, ${treeId}, could not be deleted`);
      }
    });

    whileItServes();

    steps.dependent(`${position}-server-destroyed`, `Apps: the owner destroys the ${position} model server's app, and it is gone`, async () => {
      const { seen, page, appRow: row } = serving();
      console.log(`  destroying ${NAME}`);
      const before = (await mine(api)).find((entry) => entry.id === deploymentId);
      assert.ok(before, `${NAME} was gone from the owner's list before they destroyed it`);
      await page.goto(`${devKoalaPage}/#/apps`);
      await (await onPage(seen, `Destroy ${NAME}`, row.getByRole('button', { name: `Destroy ${NAME}` }))).click();
      await (await onPage(seen, 'Confirm Delete', page.getByRole('button', { name: 'Confirm Delete' }))).click();
      await gone(api, before);
      await expect(row).toHaveCount(0, { timeout: 60_000 });
      await expect(page.getByRole('heading', { level: 1, name: NAME }), 'the destroyed app\'s page stayed open once it was gone').toHaveCount(0, { timeout: 60_000 });
      deploymentId = undefined;
      stopWatching();
      stopWatching = () => undefined;
      console.log(`  ${NAME} is gone from the list and the page`);
      nothingWentWrong(seen, 'destroying');
    });
  };

  const steps = liveSteps('v1-live', {
    whenFailed: async () => {
      if (!watching) return;
      const shot = `${process.env.V1_LIVE_SHOTS ?? '/tmp'}/v1-live-${Date.now()}.png`;
      await watching.page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
      console.error(`\n── the page at ${shownUrl(watching.page.url())} (screenshot ${shot}) ──\n${(await watching.page.locator('body').innerText().catch(() => '')).slice(0, 2000)}`);
      console.error(`── what the page reported ──\n${watching.problems.join('\n')}`);
    },
  });

  try {
    watching = await watched(await browser.newContext());
    const seenPage = watching;
    const { page } = watching;

    steps.dependent('signs-in', 'the owner signs in on root\'s page and lands on their own Koala, signed in through root', async () => {
      const stale = notFresh({
        defaultModelId: ((await api.get('/api/models/default')).data as { defaultModelId: string | null }).defaultModelId,
        models: (await api.get('/api/models')).data as { id: string; name: string; model: string }[],
        apps: await mine(api),
        clusterId,
        now: Date.now(),
      });
      assert.equal(stale, undefined, stale);
      const signIn = devOwnerSignIn();
      email = signIn.email;
      const { password } = signIn;
      await page.goto(devRootPage);
      await page.getByLabel('Email Address').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: /^sign in$/i }).click();
      await page.waitForURL((url) => url.origin === devKoalaPage);
      const me = await page.request.get(`${devKoalaPage}/api/auth/me`);
      assert.equal(me.status(), 200, 'the instance did not take the session root handed it');
      assert.equal(((await me.json()) as { email: string }).email, email);
      console.log(`  on ${devKoalaPage}, signed in as the instance's owner`);
      nothingWentWrong(seenPage, 'signing in');
      await page.waitForURL((url) => url.hash === '#/home');
      const firstSteps = page.getByRole('list', { name: 'First steps' });
      await expect(firstSteps.getByText('Give Koala a model to think with', { exact: true })).toBeVisible();
      await expect(firstSteps.getByRole('link', { name: 'Choose a model' })).toBeVisible();
      console.log('  on Home, asked for a first model as a step, which blocks nothing while the owner deploys their own');
    });

    steps.dependent('my-machines', 'Machines shows this computer online with the GPUs it reports, usable, as does its own page (the join itself is mesh-live\'s, on a VM)', async () => {
      const device = ((await api.get('/api/mesh/local-agents')).data as Device[]).find((entry) => entry.id === machineId);
      assert.ok(device, `this computer, ${machineId}, is not among the owner's machines`);
      const cluster = ((await api.get('/api/clusters')).data as Cluster[]).find((entry) => entry.id === clusterId);
      assert.ok(cluster, `${clusterId} is not among the owner's clusters`);
      assert.deepEqual(cluster.gpuProblems ?? [], [], `this computer reports problems reading its GPUs: ${(cluster.gpuProblems ?? []).join('; ')}`);
      reported = cluster.gpus ?? [];
      const shared = sharedModelOf(cluster.gpus);
      assert.ok(!('why' in shared), `v1 deploys its model servers on this computer's GPUs, and ${'why' in shared ? shared.why : ''}`);
      sharedFound = shared;
      const shown = reported.map((gpu) => new RegExp(`^GPUs: ${gpu.count} × ${literally(gpu.model)}, ${Math.round(gpu.memoryMiB / 1024)} GiB each$`));
      await page.goto(`${devKoalaPage}/#/machines`);
      const card = page.getByTestId('machine-card').filter({ hasText: device.name });
      await expect(card).toBeVisible();
      await expect(card.getByTestId('machine-online')).toHaveText('Online');
      for (const line of shown) await expect(card.getByText(line)).toBeVisible({ timeout: 60_000 });
      await expect(card.getByText(/^GPUs:/)).toHaveCount(shown.length);
      await expect(card.getByText(/not usable yet|could not be read/)).toHaveCount(0);
      const gpusOnMyMachines = (await card.getByText(/^GPUs:/).allInnerTexts()).join('; ');
      await page.goto(`${devKoalaPage}/#/machines/${machineId}`);
      const now = page.getByTestId('machine-now');
      for (const line of shown) await expect(now.getByText(line)).toBeVisible({ timeout: 60_000 });
      await expect(now.getByText(/^GPUs:/)).toHaveCount(shown.length);
      await expect(now.getByText(/not usable yet|could not be read/)).toHaveCount(0);
      const contents = (await api.get(`/api/infrastructure/clusters/${clusterId}`)).data as { workloads: Array<{ namespace: string; name: string; group: string }>; services?: Array<{ id: string; state: string }> };
      const koalasOwn = contents.workloads.filter((workload) => workload.namespace === DEV_NAMESPACE);
      assert.ok(koalasOwn.length > 0, `the cluster page lists none of Koala's own pods in ${DEV_NAMESPACE}`);
      assert.deepEqual(koalasOwn.filter((workload) => workload.group !== 'platform').map((workload) => `${workload.name} (${workload.group})`), [], 'Koala\'s own pods are listed as something other than the platform');
      console.log(`  ${device.name} online; ${gpusOnMyMachines}, on Machines and its own page`);
      nothingWentWrong(seenPage, 'Machines and the machine\'s page');
    });

    steps.dependent('earlier-runs-removed', 'the model servers an earlier v1-live run left on this machine are destroyed the way Infrastructure destroys an app, and gone, and nothing else of the owner\'s is touched', async () => {
      const removed = await destroyLeftovers(api, clusterId);
      console.log(removed.length ? `  destroyed ${removed.join(', ')}` : '  none was left');
    });

    steps.dependent('no-app-holds-gpu', 'no app on this machine asks for its GPUs before the suite deploys, as a reset leaves it', async () => {
      const { reported: gpus, vendor, second } = gpusFound();
      await noAppHoldsAGpu(api, clusterId);
      console.log('  none does');

      const offered = [VLLM, second];
      for (const served of offered) assert.ok(gpuVendorsOf(served.appType).includes(vendor), `${served.app} does not run on ${GPU_PLUGINS[vendor].label} GPUs`);
      console.log(`  the model servers deployed on its ${GPU_PLUGINS[vendor].label} GPUs: ${offered.map((served) => served.app).join(', ')}`);

      const cards = gpus.filter((gpu) => gpu.vendor === vendor && gpu.runtime);
      const byResource = new Map<string, number>();
      for (const gpu of cards) {
        assert.ok(gpu.resource, `this computer reports its ${gpu.model} without the resource its device plugin offers it under`);
        byResource.set(gpu.resource, (byResource.get(gpu.resource) ?? 0) + gpu.count);
      }
      const [resource] = [...byResource].reduce((best, next) => (next[1] > best[1] ? next : best));
      servers = offered;
      products = byResource;
      onGpus = { vendor, resource };
    });

    servesSteps(steps, 'first', 0);

    steps.independent('node-advertises-gpus', 'the machine\'s node advertises the GPUs it reports to the scheduler, each under the resource it reports, readied by Koala for the first app that asked for one', async () => {
      const { reported: gpus, vendor } = gpusFound();
      const { products: byResource } = serversFound();
      const { label } = GPU_PLUGINS[vendor];
      const usable = gpuCountOf(gpus, vendor);
      console.log(`  it reports ${usable} ${label} GPU${usable === 1 ? '' : 's'}`);
      const allocatable = (JSON.parse(await devKubectlCluster('get', 'nodes', '-o', 'json')) as { items: { status: { allocatable: Record<string, string> } }[] }).items.map((node) => node.status.allocatable);
      for (const [product, count] of byResource) {
        const advertised = allocatable.reduce((sum, node) => sum + Number(node[product] ?? 0), 0);
        assert.equal(advertised, count, `the machine's node advertises ${advertised} ${label} GPUs as ${product} to the scheduler, not the ${count} it reports`);
        console.log(`  the node advertises ${advertised} ${label} GPU${advertised === 1 ? '' : 's'} as ${product}`);
      }
    });

    const homeStep = (): void => steps.independent('home', 'Home, once Koala has a model to think with, shows what needs the person, what runs and what they have, and leads to everything that ran, asking nothing that fails, and none of the mesh only root has', async () => {
      await page.goto(`${devKoalaPage}/#/chat`);
      await pressed(seenPage, 'Home in the sidebar', page.getByRole('button', { name: /^Home/ }));
      await drawn(seenPage, 'Home', page.getByTestId('home'));
      await drawn(seenPage, 'what needs the person, checked', page.getByText(/^checked /));
      for (const title of [/^Needs you/, /^Running now/, 'Koala thinks with']) await drawn(seenPage, `Home's ${String(title)}`, page.getByRole('heading', { name: title }));
      assert.equal(await page.getByRole('button', { name: 'Infrastructure' }).count(), 0, 'the menu still offers Infrastructure');
      await pressed(seenPage, 'the way to everything that ran', page.getByRole('link', { name: 'Everything that ran' }));
      await drawn(seenPage, 'Everything that ran', page.getByRole('heading', { level: 1, name: 'Everything that ran' }));
      assert.equal(await page.getByText('Your own hardware', { exact: true }).count(), 0, 'the instance shows the mesh only root has');
      console.log('  Home rendered what needs the person, what runs and what they have, and none of the mesh that only root has');
      nothingWentWrong(seenPage, 'Home');
    });

    servesSteps(steps, 'second', 1, homeStep);

    steps.independent('settings', 'Settings shows the account and the instance\'s own settings', async () => {
      await pressed(seenPage, 'Settings in the sidebar', page.getByRole('button', { name: 'Settings' }));
      await drawn(seenPage, 'the Settings page', page.getByRole('heading', { level: 1, name: 'Settings' }));
      await drawn(seenPage, 'the account\'s email', page.getByText(email));
      const sections = page.getByRole('navigation', { name: 'Settings' });
      for (const [section, shows] of [['This Koala', ['Updates']], ['Alerts', ['Notifications', 'Alerts set', 'Alert history']]] as const) {
        await pressed(seenPage, `${section} among the sections of Settings`, sections.getByRole('link', { name: section }));
        for (const title of shows) await drawn(seenPage, `${title} under ${section}`, page.getByText(title, { exact: true }));
      }
      console.log('  the account, this Koala\'s updates, and under Alerts the notifications, the alerts set and their history');
      nothingWentWrong(seenPage, 'Settings');
    });

    steps.independent('logs-out', 'logging out ends the session: the browser lands on root signed out, and the instance no longer takes it', async () => {
      const instance = new URL(devKoalaPage).origin;
      const root = new URL(devRootPage).origin;
      const before = seenPage.navigations ?? 0;
      const signedBackIn: Ended = async () => ((seenPage.navigations ?? 0) > before && new URL(page.url()).origin === instance && await page.getByRole('button', { name: 'Sign out', exact: true }).isVisible()
        ? `the browser is back on the instance at ${shownUrl(page.url())}, signed in again without a password`
        : undefined);
      await page.getByRole('button', { name: 'Sign out', exact: true }).click();
      await seen(seenPage, 'root asking for the password again, or saying this browser is signed out', page.getByLabel('Password').or(page.getByText('This browser is signed out of Koala.')), signedBackIn);
      assert.equal(new URL(page.url()).origin, root, `the browser ended at ${shownUrl(page.url())}, not on root`);
      const after = await page.request.get(`${instance}/api/auth/me`);
      assert.equal(after.status(), 401, 'the instance still took the browser\'s session after logging out');
      console.log(`  signed out: the instance answers 401, and the browser is on root at ${shownUrl(page.url())}`);
    });

    await steps.run();
  } catch (err) {
    failed = err;
    throw err;
  } finally {
    stopWatching();
    await watchingEnded(watching);
    await browser.close();
    const leftHere = await destroyLeftovers(api, clusterId).then((names) => {
      if (names.length) console.log(`  what this run left is destroyed: ${names.join(', ')}`);
      return undefined;
    }, (err: unknown) => err);
    const restored = await api.put('/api/models/default', { modelId: previousDefault });
    console.log(restored.status === 200 ? `  the default is back to ${previousDefault ?? 'none'}` : `  THE DEFAULT COULD NOT BE PUT BACK to ${previousDefault}: ${JSON.stringify(restored.data)}`);
    for (const id of chats.madeIds()) for await (const workflow of temporal.client.workflow.list({ query: `WorkflowId STARTS_WITH "memory-conversation-${id.replace(/[^A-Za-z0-9_-]+/g, '-')}-"` })) runIds.add(workflow.workflowId);
    await chats.removeMade(async (id) => { await api.delete(`/api/conversations/${id}`); });
    await forgetWhatRunsLeft(db, owner.id, new Set([...runIds, ...[...runIds].map((id) => `memory-run-${id}`)]));
    await temporal.close();
    await db.close?.();
    if (leftHere) throw failed ? new AggregateError([failed, leftHere], 'the run failed, and what it left could not be destroyed') : leftHere;
  }
  console.log('\n▶ the stack is as the suite found it: every conversation there before untouched, the default model back');
  await chats.untouched();
  const defaultNow = ((await api.get('/api/models/default')).data as { defaultModelId: string | null }).defaultModelId;
  assert.equal(defaultNow, previousDefault, `the default model is ${defaultNow}, not ${previousDefault ?? 'none'} as before`);
  console.log('  untouched');
  console.log('\nv1 live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
