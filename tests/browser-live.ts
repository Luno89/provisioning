import assert from 'node:assert/strict';
import { chromium, type Browser } from '@playwright/test';
import { startModelStandIn, type ModelStandIn } from '../apps/backend/src/models/testing/model-stand-in.js';
import { drawn, filled, nothingWentWrong, pressed, reached, seen, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { shownUrl } from './lib/shown-url.js';
import { containerNotRunning } from './lib/dead-states.js';
import { startSplitStack, type SplitStack } from './lib/split-stack.js';
import { liveSteps } from './lib/live-steps.js';

const stackDown = (stack: SplitStack): Ended => async () =>
  (await containerNotRunning(stack.names.containers.root)) || (await containerNotRunning(stack.names.containers.instance)) || undefined;

async function signsIn(stack: SplitStack, watching: Watched): Promise<void> {
  const { page } = watching;
  const down = stackDown(stack);
  const refused: Ended = async () => (await down()) ?? ((await page.getByText(/^Koala could not sign you in/).first().isVisible()) ? (await page.getByText(/^Koala could not sign you in/).first().innerText()) : undefined);
  await page.goto(stack.rootUrl);
  await filled(watching, 'root\'s sign-in form', page.getByLabel('Email Address'), stack.owner.email, down);
  await page.getByLabel('Password').fill(stack.owner.password);
  await pressed(watching, 'root\'s Sign in', page.getByRole('button', { name: /^sign in$/i }), down);
  await reached(watching, 'the instance', (url) => url.origin === new URL(stack.instanceUrl).origin, refused);
  await drawn(watching, 'Home\'s first steps asking for a model', page.getByRole('list', { name: 'First steps' }).getByText('Give Koala a model to think with', { exact: true }), refused);
  console.log(`  on ${new URL(page.url()).origin}, on Home, asked first for a model to think with`);
  nothingWentWrong(watching, 'signing in');
}

const ANSWER = 'The stand-in heard you and answers through the engine.';

async function chats(stack: SplitStack, watching: Watched, model: ModelStandIn): Promise<void> {
  const { page } = watching;
  const down = stackDown(stack);
  await pressed(watching, 'the way to paste a key', page.getByRole('list', { name: 'First steps' }).getByRole('link', { name: 'Paste a key' }), down);
  const custom = page.getByTestId('model-provider').filter({ hasText: 'Custom Endpoint' });
  await pressed(watching, 'the custom endpoint\'s Connect', custom.getByRole('button', { name: 'Connect' }), down);
  await filled(watching, 'the custom endpoint\'s Base URL', custom.getByLabel('Base URL'), model.baseUrl, down);
  await filled(watching, 'the custom endpoint\'s Model Name', custom.getByLabel('Model Name'), model.model, down);
  await pressed(watching, 'Connect and fetch models', custom.getByRole('button', { name: 'Connect and fetch models' }), down);
  await seen(watching, 'the custom endpoint connected', custom.getByText(/^[1-9]\d* models? connected$/), down);
  await page.goto(`${new URL(page.url()).origin}/#/models`);
  await filled(watching, 'the fetched models\' filter', page.getByLabel('Filter models').first(), model.model, down);
  await pressed(watching, `${model.model} among the models`, page.getByRole('button', { name: new RegExp(model.model) }), down);
  await seen(watching, `${model.model} as the default`, page.getByText(/^Currently:/).filter({ hasText: model.model }), down);
  console.log(`  ${model.model} at ${model.baseUrl} is the default`);

  await page.goto(`${new URL(page.url()).origin}/#/chat`);
  await filled(watching, 'the chat\'s message box', page.getByPlaceholder(/^Message/), 'Are you there, Koala?', down);
  await pressed(watching, 'Send message', page.getByRole('button', { name: 'Send message' }), down);
  await seen(watching, 'Koala\'s answer', page.getByText(ANSWER), down);
  assert.ok(model.asked.some((text) => text.includes('Are you there, Koala?')), `the model was asked ${JSON.stringify(model.asked)}`);
  console.log('  the answer streamed back from the model through the engine');
  nothingWentWrong(watching, 'chatting');
}

async function seesHome(stack: SplitStack, watching: Watched): Promise<void> {
  const { page } = watching;
  const down = stackDown(stack);
  await pressed(watching, 'Home in the sidebar', page.getByRole('button', { name: /^Home/ }), down);
  await drawn(watching, 'Home', page.getByTestId('home'), down);
  await drawn(watching, 'what needs the person, checked', page.getByText(/^checked /), down);
  for (const title of [/^Needs you/, /^Running now/, 'Koala thinks with']) await drawn(watching, `Home's ${String(title)}`, page.getByRole('heading', { name: title }), down);
  assert.equal(await page.getByRole('button', { name: 'Infrastructure' }).count(), 0, 'the menu still offers Infrastructure');
  await pressed(watching, 'the way to everything that ran', page.getByRole('link', { name: 'Everything that ran' }), down);
  await drawn(watching, 'Everything that ran', page.getByRole('heading', { level: 1, name: 'Everything that ran' }), down);
  assert.equal(await page.getByText('Your own hardware', { exact: true }).count(), 0, 'the instance shows the mesh only root has');
  console.log('  Home rendered what needs the person, what runs and what they have, and leads to everything that ran');
  nothingWentWrong(watching, 'Home');
}

async function settingsThenSignsOut(stack: SplitStack, watching: Watched): Promise<void> {
  const { page } = watching;
  const down = stackDown(stack);
  const instance = new URL(stack.instanceUrl).origin;
  const root = new URL(stack.rootUrl).origin;
  await pressed(watching, 'Settings in the sidebar', page.getByRole('button', { name: 'Settings' }), down);
  await drawn(watching, 'the Settings page', page.getByRole('heading', { level: 1, name: 'Settings' }), down);
  await drawn(watching, 'the account\'s email', page.getByText(stack.owner.email), down);
  const sections = page.getByRole('navigation', { name: 'Settings' });
  for (const [section, shows] of [['This Koala', ['Updates']], ['Alerts', ['Notifications', 'Alerts set', 'Alert history']]] as const) {
    await pressed(watching, `${section} among the sections of Settings`, sections.getByRole('link', { name: section }), down);
    for (const title of shows) await drawn(watching, `${title} under ${section}`, page.getByText(title, { exact: true }), down);
  }
  console.log('  the account, this Koala\'s updates, and under Alerts the notifications, the alerts set and their history');
  nothingWentWrong(watching, 'Settings');

  const before = watching.navigations ?? 0;
  const signedBackIn: Ended = async () => (await down()) ?? (
    (watching.navigations ?? 0) > before && new URL(page.url()).origin === instance && await page.getByRole('button', { name: 'Sign out', exact: true }).isVisible()
      ? `the browser is back on the instance at ${shownUrl(page.url())}, signed in again without a password`
      : undefined);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await seen(watching, 'root asking for the password again, or saying this browser is signed out', page.getByLabel('Password').or(page.getByText('This browser is signed out of Koala.')), signedBackIn);
  assert.equal(new URL(page.url()).origin, root, `the browser ended at ${shownUrl(page.url())}, not on root`);
  const me = await page.request.get(`${instance}/api/auth/me`);
  assert.equal(me.status(), 401, 'the instance still took the browser\'s session after logging out');
  console.log(`  signed out: the instance answers 401, and the browser is on root at ${shownUrl(page.url())}, signed out`);
}

async function main(): Promise<void> {
  let stack: SplitStack | undefined;
  let model: ModelStandIn | undefined;
  let browser: Browser | undefined;
  let watching: Watched | undefined;
  const started = () => {
    if (!stack || !model || !watching) throw new Error('the stack, the model stand-in and the browser were not started');
    return { stack, model, watching };
  };
  const steps = liveSteps('browser-live', {
    whenFailed: async () => {
      if (watching) {
        const shot = `${process.env.BROWSER_LIVE_SHOTS ?? '/tmp'}/browser-live-${Date.now()}.png`;
        await watching.page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
        console.error(`\n── the page at ${shownUrl(watching.page.url())} (screenshot ${shot}) ──\n${(await watching.page.locator('body').innerText().catch(() => '')).slice(0, 2000)}`);
        console.error(`── what the page reported ──\n${watching.problems.join('\n')}`);
      }
      if (stack) for (const side of ['root', 'instance'] as const) console.error(`\n── ${side}'s last lines ──\n${await stack.logs(side, 40)}`);
    },
  });
  steps.dependent('stack-starts', 'a root and an instance with its engine worker start in containers from this commit\'s image', async () => {
    stack = await startSplitStack({ engine: true });
    console.log(`  root ${stack.rootUrl}, instance ${stack.instanceUrl}`);
    model = await startModelStandIn(ANSWER);
    browser = await chromium.launch();
    watching = await watched(await browser.newContext());
  });
  steps.dependent('signs-in', 'the owner signs in on root\'s page with their password and lands on their instance, signed in', async () => { const s = started(); await signsIn(s.stack, s.watching); });
  steps.dependent('chats', 'the owner connects a model under Settings → Connections, makes it the default on Models, and Koala answers in a chat', async () => { const s = started(); await chats(s.stack, s.watching, s.model); });
  steps.independent('home', 'Home shows what needs the person, what runs and what they have, and leads to everything that ran, asking nothing that fails', async () => { const s = started(); await seesHome(s.stack, s.watching); });
  steps.independent('settings-signs-out', 'Settings shows the account and the instance\'s own settings, and logging out ends the session', async () => { const s = started(); await settingsThenSignsOut(s.stack, s.watching); });
  try {
    await steps.run();
  } finally {
    if (watching) await watchingEnded(watching);
    await browser?.close();
    await model?.close();
    await stack?.stop();
  }
  console.log('\nbrowser live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
