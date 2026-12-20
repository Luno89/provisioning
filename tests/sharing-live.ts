import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser } from '@playwright/test';
import { devKoalaApi, devKoalaEnv, devKoalaPage, devMailpitApi, devOwner, devOwnerSignIn, devRootApi, devRootPage, type DevOwner } from './lib/dev-stack.js';
import { codeFromMailpit, mailFromMailpit } from './lib/sign-up.js';
import { fetchSide, type Side } from './lib/handoff.js';
import { madeHere } from './lib/made-here.js';
import { nothingWentWrong, pressed, reached, seen, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { until, waiting } from './lib/until.js';
import { liveSteps, made as got } from './lib/live-steps.js';

const NAME = `share-${Date.now().toString(36)}`;
const EMAIL = `shared-${randomBytes(4).toString('hex')}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');
const KOALA = new URL(devKoalaPage).origin;
const ROOT = new URL(devRootPage).origin;

const BOOKS = `${NAME}-books`;

interface BooksSession { user: { username: string; type: string; accessToken: string } }

interface Deployed { id: string; name: string; status: string; failure?: string; localExposureUrl?: string; publicExposureUrl?: string; signInStatus?: string; signInReason?: string }

const json = <T>(hop: { body: string }): T => JSON.parse(hop.body) as T;

const answering = (who: string, api: string): Ended => async () =>
  await fetch(`${api}/api/auth/me`).then(() => undefined, (err: Error) => `${who} at ${api} stopped answering: ${err.message}`);
const koalaDown = answering('your Koala', devKoalaApi);
const rootDown = answering('root', devRootApi);

const settled = (watching: Watched): Ended => async () => {
  const down = (await koalaDown()) ?? (await rootDown());
  if (down) return down;
  const refusal = watching.page.getByRole('alert').first();
  return (await refusal.isVisible()) ? `the page says no: ${await refusal.innerText()}` : undefined;
};

const either = (...ends: Ended[]): Ended => async () => {
  for (const end of ends) {
    const why = await end();
    if (why) return why;
  }
  return undefined;
};

async function main(): Promise<void> {
  const owner: DevOwner = await devOwner();
  const asOwner: Side = fetchSide(devKoalaApi, owner.cookie);
  const machineId = (await devKoalaEnv()).INSTANCE_MACHINE_ID;
  assert.ok(machineId, 'dev\'s Koala names no INSTANCE_MACHINE_ID, so it runs on no machine of its own');
  const deployments = madeHere<Deployed>({ name: 'deployments', list: async () => json<Deployed[]>(await asOwner('/api/deployments')), idOf: (dep) => dep.id, stampOf: () => undefined });
  await deployments.before();
  let browser: Browser | undefined;
  let owners: Watched | undefined;
  let theirs: Watched | undefined;
  let appId: string | undefined;
  let appAt: string | undefined;
  let link: string | undefined;
  const pages = () => ({ owners: got(owners, 'the owner\'s page'), theirs: got(theirs, 'the person\'s page') });
  const deployed = async (): Promise<Deployed | undefined> => json<Deployed[]>(await asOwner('/api/deployments')).find((dep) => dep.id === appId);
  const failedOf = (what: string, find: () => Promise<Deployed | undefined>): Ended => async () => {
    const app = await find();
    if (app?.status === 'failed') return `${what} failed: ${app.failure ?? 'no reason given'}`;
    return app?.signInStatus === 'failed' ? `${what}'s sign-in through root failed: ${app.signInReason ?? 'no reason given'}` : undefined;
  };
  const appFailed = failedOf('the app', deployed);
  let booksId: string | undefined;
  let booksAt: string | undefined;
  let booksToken: string | undefined;
  const books = async (): Promise<Deployed | undefined> => json<Deployed[]>(await asOwner('/api/deployments')).find((dep) => dep.id === booksId);
  const booksFailed = failedOf('Audiobookshelf', books);
  const steps = liveSteps('sharing-live', {
    whenFailed: async () => {
      for (const [who, watching] of [['the owner', owners], ['the person', theirs]] as const) {
        if (!watching) continue;
        const shot = `${process.env.SHARING_LIVE_SHOTS ?? '/tmp'}/sharing-live-${who.replace(/\W+/g, '-')}-${Date.now()}.png`;
        await watching.page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
        console.error(`\n── ${who}'s page at ${watching.page.url()} (screenshot ${shot}) ──\n${(await watching.page.locator('body').innerText().catch(() => '')).slice(0, 2000)}`);
        console.error(`── what it reported ──\n${watching.problems.join('\n')}`);
      }
    },
  });
  try {
    browser = await chromium.launch();
    owners = await watched(await browser.newContext());
    theirs = await watched(await browser.newContext());

    steps.dependent('app-deployed', `the owner deploys an Odoo of its own, outside any project, and it runs at an address with its sign-in through root applied: ${NAME}`, async () => {
      const asked = await asOwner('/api/deployments', { method: 'POST', body: { name: NAME, clusterId: `machine-${machineId}`, appType: 'odoo', strategy: 'native' } });
      assert.ok(asked.status < 300, `the app was not deployed: ${asked.status} ${asked.body}`);
      appId = json<{ id: string }>(asked).id;
      deployments.made(appId);
      await until('the app running', async () => ((await deployed())?.status === 'running' ? true : waiting(`the app: ${JSON.stringify((await deployed()) ?? null)}`)), appFailed);
      const exposed = await asOwner(`/api/deployments/${appId}/expose`, { method: 'POST', body: { mode: 'local' } });
      assert.equal(exposed.status, 200, `the app was not exposed: ${exposed.body}`);
      appAt = await until('the app at an address with its sign-in applied', async () => {
        const app = await deployed();
        const address = app?.publicExposureUrl ?? app?.localExposureUrl;
        return address && app?.signInStatus === 'applied' ? new URL(address).origin : waiting(`the app: ${JSON.stringify(app ?? null)}`);
      }, appFailed);
      console.log(`  ${NAME} runs at ${appAt}`);
    });

    steps.dependent('shared', 'the owner shares the app on its own with an address, giving its normal role, and root emails them the link', async () => {
      const id = got(appId, 'the app');
      const sent = Date.now();
      const shared = await asOwner(`/api/koala-people/apps/${id}`, { method: 'POST', body: { email: EMAIL } });
      assert.equal(shared.status, 201, `the app was not shared: ${shared.status} ${shared.body}`);
      const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: sent, subject: new RegExp(` shared ${NAME} with you on Koala$`), ended: appFailed });
      link = /(\S+\/#\/join\?code=\S+)/.exec(mail)?.[1];
      assert.ok(link, `the email holds no link to take the app: ${mail}`);
      assert.equal(new URL(link).origin, ROOT, `the link is not root's: ${link}`);
      const { page } = pages().owners;
      const { email, password } = devOwnerSignIn();
      await page.goto(devRootPage);
      await (await seen(pages().owners, 'root\'s sign-in form', page.getByLabel('Email Address'), settled(pages().owners))).fill(email);
      await page.getByLabel('Password').fill(password);
      await pressed(pages().owners, 'root\'s Sign in', page.getByRole('button', { name: /^sign in$/i }), settled(pages().owners));
      await reached(pages().owners, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(pages().owners));
      await page.goto(`${devKoalaPage}/#/settings`);
      await seen(pages().owners, `the invite to ${EMAIL} on ${NAME} waiting in People`, page.getByText(`invited to ${NAME} as user`), settled(pages().owners));
      nothingWentWrong(pages().owners, 'sharing the app');
      console.log(`  ${EMAIL} invited to ${NAME} as user; the email carries ${link}`);
    });

    steps.dependent('takes-it', 'the person opens the link, makes their account at root and takes the app, which root opens at its address', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(got(link, 'the link'));
      await seen(watching, 'the invite naming the app', page.getByText(`Open ${NAME}`), settled(watching));
      await pressed(watching, 'Sign in or make your account', page.getByRole('button', { name: 'Sign in or make your account' }), settled(watching));
      const password = await seen(watching, 'root\'s sign-up form, the invite filled in', page.getByLabel('Password'), settled(watching));
      assert.equal(await page.getByLabel('Email Address').inputValue(), EMAIL, 'root\'s sign-up form does not hold the invited address');
      await password.fill(PASSWORD);
      const asked = Date.now();
      await pressed(watching, 'Create Account', page.getByRole('button', { name: 'Create Account' }), settled(watching));
      const codeBox = await seen(watching, 'root asking for the code it emailed', page.getByLabel('Code from the email'), settled(watching));
      await codeBox.fill(await codeFromMailpit(devMailpitApi, EMAIL, asked, settled(watching)));
      await pressed(watching, 'Verify', page.getByRole('button', { name: 'Verify' }), settled(watching));
      await pressed(watching, 'the invite again, now to take it', page.getByRole('button', { name: 'Take it' }), settled(watching));
      const opening = await seen(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
      assert.equal(new URL((await opening.getAttribute('href'))!).origin, got(appAt, 'the app\'s address'), 'root opens the app somewhere other than its address');
      nothingWentWrong(watching, 'taking the app');
      console.log(`  ${EMAIL} has an account and the app ${NAME}`);
    });

    steps.dependent('lands-in-it', 'they open the app and land in it as themselves with its normal role, through root\'s sign-in and no second one', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(appAt, 'the app\'s address');
      await pressed(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
      await reached(watching, 'their page inside the app', (url) => url.origin === at && /^\/(odoo|web)(\/|$)/.test(url.pathname) && !url.searchParams.has('oauth_error'), settled(watching));
      const info = await page.request.post(`${at}/web/session/get_session_info`, { data: { jsonrpc: '2.0', method: 'call', params: {} } });
      const session = ((await info.json()) as { result?: { username?: string; is_system?: boolean; is_internal_user?: boolean } }).result;
      assert.equal(session?.username, EMAIL, `the app signed them in as ${JSON.stringify(session?.username)}`);
      assert.equal(session?.is_internal_user, true, 'the app did not make them one of its users');
      assert.equal(session?.is_system, false, 'the app made them its admin, though the share gives its normal role');
      nothingWentWrong(watching, 'landing in the app');
      console.log(`  they are in ${NAME} as ${EMAIL}, a user and not its admin`);
    });

    steps.dependent('straight-to-it', 'with only the app shared and no Koala of their own, root\'s page sends them straight to it, and the owner\'s Koala does not let them in', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(appAt, 'the app\'s address');
      await page.goto(devRootPage);
      await reached(watching, 'the app', (url) => url.origin === at, settled(watching));
      const me = await page.request.get(`${KOALA}/api/auth/me`);
      assert.equal(me.status(), 401, `the owner's Koala answered them ${me.status()} though only an app is shared with them`);
      nothingWentWrong(watching, 'going straight to the app');
      console.log('  root sent them straight to the app; the Koala answers 401');
    });

    steps.dependent('role-changed', 'the owner gives them the app\'s admin role in People, which list it at once', async () => {
      const { page } = pages().owners;
      await page.goto(`${devKoalaPage}/#/settings`);
      const role = await seen(pages().owners, `${EMAIL}'s role on ${NAME}`, page.getByRole('combobox', { name: `Role of ${EMAIL} on ${NAME}` }), settled(pages().owners));
      assert.equal(await role.inputValue(), 'user', 'People do not list the app\'s normal role as theirs');
      await role.selectOption('admin');
      await until('their role on the app admin at root', async () => {
        const listed = json<{ people: Array<{ email: string; apps: Array<{ app: string; as: string }> }> }>(await asOwner('/api/koala-people'));
        const held = listed.people.find((person) => person.email === EMAIL)?.apps.find((app) => app.app === appId)?.as;
        return held === 'admin' ? true : waiting(`root holds ${JSON.stringify(held)}`);
      }, settled(pages().owners));
      nothingWentWrong(pages().owners, 'changing their role on the app');
      console.log(`  ${EMAIL} holds admin on ${NAME}`);
    });

    steps.dependent('role-lowered', 'signed in to the app again as its admin, they lose that role when the owner gives them the normal one back: their open session in the app ends at once, and they come back as a user', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(appAt, 'the app\'s address');
      const inTheApp = async (): Promise<{ username?: string; is_system?: boolean } | undefined> => {
        await page.goto(devRootPage);
        await reached(watching, 'their page inside the app', (url) => url.origin === at && /^\/(odoo|web)(\/|$)/.test(url.pathname) && !url.searchParams.has('oauth_error'), settled(watching));
        const info = await page.request.post(`${at}/web/session/get_session_info`, { data: { jsonrpc: '2.0', method: 'call', params: {} } });
        return ((await info.json()) as { result?: { username?: string; is_system?: boolean } }).result;
      };
      await page.goto(`${at}/web/session/logout`);
      const asAdmin = await inTheApp();
      assert.equal(asAdmin?.is_system, true, `signing in again after the owner gave them admin did not make them the app's admin: ${JSON.stringify(asAdmin)}`);

      const owners = pages().owners;
      const role = await seen(owners, `${EMAIL}'s role on ${NAME}`, owners.page.getByRole('combobox', { name: `Role of ${EMAIL} on ${NAME}` }), settled(owners));
      await role.selectOption('user');
      await until('their role on the app the normal one at root', async () => {
        const listed = json<{ people: Array<{ email: string; apps: Array<{ app: string; as: string }> }> }>(await asOwner('/api/koala-people'));
        const held = listed.people.find((person) => person.email === EMAIL)?.apps.find((app) => app.app === appId)?.as;
        return held === 'user' ? true : waiting(`root holds ${JSON.stringify(held)}`);
      }, settled(owners));
      await until('their session at the app ended', async () => {
        const asked = await page.request.get(`${at}/odoo`, { headers: { accept: 'application/json' }, maxRedirects: 0 });
        return asked.status() === 401 ? true : waiting(`the app still answers them ${asked.status()}`);
      }, either(settled(owners), appFailed));
      const back = await inTheApp();
      assert.equal(back?.username, EMAIL, `the app signed them back in as ${JSON.stringify(back?.username)}`);
      assert.equal(back?.is_system, false, 'their open session in the app outlived the lowering: they are still its admin');
      const infra = json<{ appLogouts?: { waiting: unknown[]; unread?: string } }>(await asOwner('/api/infrastructure'));
      assert.deepEqual(infra.appLogouts, { waiting: [] }, `the owner's Needs attention lists a logout the app did not take: ${JSON.stringify(infra.appLogouts)}`);
      nothingWentWrong(owners, 'lowering their role on the app');
      nothingWentWrong(watching, 'coming back to the app after the lowering');
      console.log(`  their admin session in ${NAME} ended when the role was lowered; they are back as a user`);
    });

    steps.dependent('unshared', 'the owner removes them from the app in People; their next request at the app is refused, and root lists nothing for them', async () => {
      const { page } = pages().owners;
      await pressed(pages().owners, `Remove ${EMAIL} from ${NAME}`, page.getByRole('button', { name: `Remove ${EMAIL} from ${NAME}` }), settled(pages().owners));
      await until(`${EMAIL} gone from People`, async () => ((await page.getByRole('group', { name: EMAIL }).count()) === 0 ? true : waiting('People still list them')), settled(pages().owners));
      const at = got(appAt, 'the app\'s address');
      const theirPage = pages().theirs.page;
      await until('the app refusing them', async () => {
        const asked = await theirPage.request.get(`${at}/odoo`, { headers: { accept: 'application/json' }, maxRedirects: 0 });
        return asked.status() === 401 ? true : waiting(`the app still answers them ${asked.status()}`);
      }, either(settled(pages().owners), appFailed));
      const on = await theirPage.request.get(`${ROOT}/api/people/projects`);
      assert.deepEqual(await on.json(), { projects: [], apps: [] }, 'root still lists something shared with them');
      nothingWentWrong(pages().owners, 'removing them from the app');
      console.log('  the edge answers 401 at the app, and root lists nothing for them');
    });

    steps.dependent('books-deployed', `the owner deploys an Audiobookshelf of its own, which Koala sets up through its API to sign people in through root: ${BOOKS}`, async () => {
      const asked = await asOwner('/api/deployments', { method: 'POST', body: { name: BOOKS, clusterId: `machine-${machineId}`, appType: 'audiobookshelf', strategy: 'native' } });
      assert.ok(asked.status < 300, `Audiobookshelf was not deployed: ${asked.status} ${asked.body}`);
      booksId = json<{ id: string }>(asked).id;
      deployments.made(booksId);
      await until('Audiobookshelf running', async () => ((await books())?.status === 'running' ? true : waiting(`Audiobookshelf: ${JSON.stringify((await books()) ?? null)}`)), booksFailed);
      const exposed = await asOwner(`/api/deployments/${booksId}/expose`, { method: 'POST', body: { mode: 'local' } });
      assert.equal(exposed.status, 200, `Audiobookshelf was not exposed: ${exposed.body}`);
      booksAt = await until('Audiobookshelf at an address with its sign-in applied', async () => {
        const app = await books();
        const address = app?.publicExposureUrl ?? app?.localExposureUrl;
        return address && app?.signInStatus === 'applied' ? new URL(address).origin : waiting(`Audiobookshelf: ${JSON.stringify(app ?? null)}`);
      }, booksFailed);
      console.log(`  ${BOOKS} runs at ${booksAt}`);
    });

    steps.dependent('books-shared', 'the owner shares the Audiobookshelf with the same person, who takes it from the email signed in at root already', async () => {
      const id = got(booksId, 'the Audiobookshelf');
      const sent = Date.now();
      const shared = await asOwner(`/api/koala-people/apps/${id}`, { method: 'POST', body: { email: EMAIL } });
      assert.equal(shared.status, 201, `Audiobookshelf was not shared: ${shared.status} ${shared.body}`);
      const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: sent, subject: new RegExp(` shared ${BOOKS} with you on Koala$`), ended: booksFailed });
      const booksLink = /(\S+\/#\/join\?code=\S+)/.exec(mail)?.[1];
      assert.ok(booksLink, `the email holds no link to take Audiobookshelf: ${mail}`);
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(booksLink);
      await pressed(watching, 'the invite, to take it', page.getByRole('button', { name: 'Take it' }), settled(watching));
      const opening = await seen(watching, `the way into ${BOOKS}`, page.getByRole('link', { name: `Open ${BOOKS}` }), settled(watching));
      assert.equal(new URL((await opening.getAttribute('href'))!).origin, got(booksAt, 'Audiobookshelf\'s address'), 'root opens Audiobookshelf somewhere other than its address');
      nothingWentWrong(watching, 'taking Audiobookshelf');
    });

    steps.dependent('books-lands', 'they open the Audiobookshelf and land in it as themselves, an ordinary user, through root\'s sign-in and no second one', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(booksAt, 'Audiobookshelf\'s address');
      await pressed(watching, `the way into ${BOOKS}`, page.getByRole('link', { name: `Open ${BOOKS}` }), settled(watching));
      await reached(watching, 'their page inside Audiobookshelf', (url) => url.origin === at && url.pathname.startsWith('/audiobookshelf') && !url.searchParams.has('error'), either(settled(watching), booksFailed));
      const held = await until('Audiobookshelf holding their session', async () => {
        const asked = await page.request.post(`${at}/auth/refresh`);
        return asked.status() === 200 ? (await asked.json()) as BooksSession : waiting(`Audiobookshelf answers their session ${asked.status()}`);
      }, either(settled(watching), booksFailed));
      assert.equal(held.user.username, EMAIL, `Audiobookshelf signed them in as ${JSON.stringify(held.user.username)}`);
      assert.equal(held.user.type, 'user', `Audiobookshelf made them a ${held.user.type}, though the share gives its normal role`);
      booksToken = held.user.accessToken;
      nothingWentWrong(watching, 'landing in Audiobookshelf');
      console.log(`  they are in ${BOOKS} as ${EMAIL}, an ordinary user`);
    });

    steps.dependent('books-unshared', 'the owner removes them from the Audiobookshelf; their open session there ends at once', async () => {
      const owners = pages().owners;
      await owners.page.goto(`${devKoalaPage}/#/settings`);
      await pressed(owners, `Remove ${EMAIL} from ${BOOKS}`, owners.page.getByRole('button', { name: `Remove ${EMAIL} from ${BOOKS}` }), settled(owners));
      const at = got(booksAt, 'Audiobookshelf\'s address');
      const theirPage = pages().theirs.page;
      await until('Audiobookshelf refusing their session', async () => {
        const refreshed = await theirPage.request.post(`${at}/auth/refresh`);
        const me = await theirPage.request.get(`${at}/api/me`, { headers: { authorization: `Bearer ${got(booksToken, 'their access token')}` } });
        return refreshed.status() === 401 && me.status() === 401 ? true : waiting(`Audiobookshelf answers their refresh ${refreshed.status()} and their access token ${me.status()}`);
      }, either(settled(owners), booksFailed));
      nothingWentWrong(owners, 'removing them from Audiobookshelf');
      console.log(`  ${BOOKS} refuses their session`);
    });

    await steps.run();
  } finally {
    if (owners) await watchingEnded(owners);
    if (theirs) await watchingEnded(theirs);
    await browser?.close();
    await deployments.removeMade(async (id) => {
      const gone = await asOwner(`/api/deployments/${id}`, { method: 'DELETE' });
      if (gone.status >= 300) throw new Error(`the suite's app ${id} could not be destroyed: ${gone.status} ${gone.body}`);
    });
    await deployments.untouched();
  }
  console.log('\nsharing live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
