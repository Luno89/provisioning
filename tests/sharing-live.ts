import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser } from '@playwright/test';
import { devKoalaApi, devKoalaEnv, devKoalaPage, devKubectl, devMailpitApi, devOwner, devOwnerSignIn, devRootApi, devRootPage, type DevOwner } from './lib/dev-stack.js';
import { codeFromMailpit, mailFromMailpit } from './lib/sign-up.js';
import { fetchSide, type Side } from './lib/handoff.js';
import { madeHere } from './lib/made-here.js';
import { drawn, filled, nothingWentWrong, pressed, reached, refusedBy, returning, seen, sessionOver, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { until, waiting } from './lib/until.js';
import { shownUrl } from './lib/shown-url.js';
import { firstModelAsked } from './lib/first-model.js';
import { liveSteps, made as got } from './lib/live-steps.js';

const NAME = `share-${Date.now().toString(36)}`;
const PHOTOS = `photos-${Date.now().toString(36)}`;
const CLOUD = `cloud-${Date.now().toString(36)}`;
const MUSIC = `music-${Date.now().toString(36)}`;
const EMAIL = `shared-${randomBytes(4).toString('hex')}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');
const KOALA = new URL(devKoalaPage).origin;
const ROOT = new URL(devRootPage).origin;

const BOOKS = `${NAME}-books`;

interface BooksSession { user: { username: string; type: string; accessToken: string } }

interface Deployed { id: string; name: string; namespace?: string; status: string; failure?: string; localExposureUrl?: string; publicExposureUrl?: string; signInStatus?: string; signInReason?: string }

const json = <T>(hop: { body: string }): T => JSON.parse(hop.body) as T;

const answering = (who: string, api: string): Ended => async () =>
  await fetch(`${api}/api/auth/me`).then(() => undefined, (err: Error) => `${who} at ${api} stopped answering: ${err.message}`);
const koalaDown = answering('your Koala', devKoalaApi);
const rootDown = answering('root', devRootApi);

const settled = (watching: Watched): Ended => async () => {
  const down = (await koalaDown()) ?? (await rootDown());
  if (down) return down;
  return refusedBy(watching);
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
  let photosId: string | undefined;
  let photosAt: string | undefined;
  let cloudId: string | undefined;
  let cloudAt: string | undefined;
  let theirCloudAccount: string | undefined;
  const pages = () => ({ owners: got(owners, 'the owner\'s page'), theirs: got(theirs, 'the person\'s page') });
  let musicId: string | undefined;
  let musicAt: string | undefined;
  let booksId: string | undefined;
  let booksAt: string | undefined;
  let booksToken: string | undefined;
  const deployedOf = async (id: string | undefined): Promise<Deployed | undefined> => json<Deployed[]>(await asOwner('/api/deployments')).find((dep) => dep.id === id);
  const failedOf = (id: () => string | undefined): Ended => async () => {
    const app = await deployedOf(id());
    if (app?.status === 'failed') return `the app failed: ${app.failure ?? 'no reason given'}`;
    return app?.signInStatus === 'failed' ? `the app's sign-in through root failed: ${app.signInReason ?? 'no reason given'}` : undefined;
  };
  const deployed = (): Promise<Deployed | undefined> => deployedOf(appId);
  const appFailed = failedOf(() => appId);
  const photosFailed = failedOf(() => photosId);
  const booksFailed = failedOf(() => booksId);
  const cloudFailed = failedOf(() => cloudId);
  const musicFailed = failedOf(() => musicId);
  const appAddresses = new Set<string>();
  const deployedAt = async (name: string, appType: string, failed: Ended): Promise<{ id: string; at: string }> => {
    const asked = await asOwner('/api/deployments', { method: 'POST', body: { name, clusterId: `machine-${machineId}`, appType, strategy: 'native' } });
    assert.ok(asked.status < 300, `${name} was not deployed: ${asked.status} ${asked.body}`);
    const id = json<{ id: string }>(asked).id;
    deployments.made(id);
    await until(`${name} running`, async () => ((await deployedOf(id))?.status === 'running' ? true : waiting(`${name}: ${JSON.stringify((await deployedOf(id)) ?? null)}`)), failed);
    const exposed = await asOwner(`/api/deployments/${id}/expose`, { method: 'POST', body: { mode: 'local' } });
    assert.equal(exposed.status, 200, `${name} was not exposed: ${exposed.body}`);
    const at = await until(`${name} at an address with its sign-in applied`, async () => {
      const app = await deployedOf(id);
      const address = app?.publicExposureUrl ?? app?.localExposureUrl;
      return address && app?.signInStatus === 'applied' ? new URL(address).origin : waiting(`${name}: ${JSON.stringify(app ?? null)}`);
    }, failed);
    appAddresses.add(at);
    console.log(`  ${name} runs at ${at}`);
    return { id, at };
  };
  const shareTaken = async (id: string, name: string, at: string, failed: Ended): Promise<void> => {
    const sent = Date.now();
    const shared = await asOwner(`/api/koala-people/apps/${id}`, { method: 'POST', body: { email: EMAIL } });
    assert.equal(shared.status, 201, `${name} was not shared: ${shared.status} ${shared.body}`);
    const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: sent, subject: new RegExp(` shared ${name} with you on Koala$`), ended: failed });
    const taking = /(\S+\/#\/join\?code=\S+)/.exec(mail)?.[1];
    assert.ok(taking, `the email holds no link to take ${name}: ${mail}`);
    const watching = pages().theirs;
    await watching.page.goto(taking);
    await pressed(watching, 'the invite, to take it', watching.page.getByRole('button', { name: 'Take it' }), settled(watching));
    const opening = await drawn(watching, `the way into ${name}`, watching.page.getByRole('link', { name: `Open ${name}` }), settled(watching));
    assert.equal(new URL((await opening.getAttribute('href'))!).origin, at, `root opens ${name} somewhere other than its address`);
    nothingWentWrong(watching, `taking ${name}`);
  };
  const roleOnAppAtRoot =async (id: string): Promise<string | undefined> =>
    json<{ people: Array<{ email: string; apps: Array<{ app: string; as: string }> }> }>(await asOwner('/api/koala-people')).people.find((person) => person.email === EMAIL)?.apps.find((app) => app.app === id)?.as;
  const roleGiven = async (id: string, name: string, from: string, as: string): Promise<void> => {
    const owners = pages().owners;
    await owners.page.goto(`${devKoalaPage}/#/settings/people`);
    const role = await seen(owners, `${EMAIL}'s role on ${name}`, owners.page.getByRole('combobox', { name: `Role of ${EMAIL} on ${name}` }), settled(owners));
    assert.equal(await role.inputValue(), from, `People do not list ${from} as their role on ${name}`);
    await role.selectOption(as);
    await until(`their role on ${name} ${as} at root`, async () => {
      const held = await roleOnAppAtRoot(id);
      return held === as ? true : waiting(`root holds ${JSON.stringify(held)}`);
    }, settled(owners));
  };
  interface PhotosMe { email: string; isAdmin: boolean }
  const FIRST_VISIT = {
    admin: ['Theme', 'Language', 'Server Privacy', 'User Privacy', 'Storage Template', 'Backups', 'Mobile App', 'Done'],
    user: ['Theme', 'Language', 'User Privacy', 'Mobile App', 'Done'],
  } as const;
  const inPhotos = async (watching: Watched): Promise<PhotosMe> => {
    const at = got(photosAt, 'Immich\'s address');
    await watching.page.goto(`${at}/auth/login`);
    const inTheirPhotos = (url: URL) => url.origin === at && url.pathname.startsWith('/photos');
    const landed = await reached(watching, 'their photos in Immich, or its questions on a first visit', (url) => inTheirPhotos(url) || (url.origin === at && url.pathname === '/auth/onboarding'), either(settled(watching), photosFailed));
    const answer = await watching.page.request.get(`${at}/api/users/me`);
    assert.equal(answer.status(), 200, `Immich did not know them once they landed: ${answer.status()}`);
    const me = (await answer.json()) as PhotosMe;
    if (!inTheirPhotos(landed)) {
      const news = watching.page.getByRole('button', { name: 'Acknowledge', exact: true });
      const newsRead = async (): Promise<string | undefined> => {
        if (await news.isVisible()) await news.click();
        return either(settled(watching), photosFailed)();
      };
      for (const next of me.isAdmin ? FIRST_VISIT.admin : FIRST_VISIT.user) {
        await pressed(watching, `"${next}" in Immich's questions on a first visit`, watching.page.getByRole('button', { name: next, exact: true }), newsRead);
      }
      await reached(watching, 'their photos in Immich', inTheirPhotos, either(settled(watching), photosFailed));
    }
    return me;
  };
  const photosAnswers = async (watching: Watched): Promise<number> =>
    (await watching.page.request.get(`${got(photosAt, 'Immich\'s address')}/api/users/me`, { maxRedirects: 0 })).status();
  interface CloudMe { id: string; email: string; groups: string[] }
  const OCS = { 'OCS-APIREQUEST': 'true', accept: 'application/json' };
  const cloudAnswers = async (watching: Watched, path: string) =>
    watching.page.request.get(`${got(cloudAt, 'Nextcloud\'s address')}${path}`, { headers: OCS, maxRedirects: 0 });
  const inCloud = async (watching: Watched): Promise<CloudMe> => {
    const at = got(cloudAt, 'Nextcloud\'s address');
    await watching.page.goto(`${at}/index.php/login`);
    await reached(watching, 'their files in Nextcloud', (url) => url.origin === at && /^\/(index\.php\/)?apps\//.test(url.pathname) && !url.pathname.startsWith('/apps/user_oidc'), either(settled(watching), cloudFailed));
    const me = await cloudAnswers(watching, '/ocs/v2.php/cloud/user?format=json');
    assert.equal(me.status(), 200, `Nextcloud did not know them once they landed: ${me.status()}`);
    return ((await me.json()) as { ocs: { data: CloudMe } }).ocs.data;
  };
  const cloudReachesRoot = async (): Promise<void> => {
    const namespace = got((await deployedOf(cloudId))?.namespace, 'the Nextcloud\'s namespace');
    const { items } = JSON.parse(await devKubectl(namespace, 'get', 'pods', '-o', 'json')) as { items: { metadata: { name: string; deletionTimestamp?: string } }[] };
    const pods = items.filter(({ metadata }) => /^nextcloud-(?!db-)/.test(metadata.name) && !metadata.deletionTimestamp);
    assert.equal(pods.length, 1, `Nextcloud runs in ${pods.length} pods`);
    const pod = pods[0]!.metadata.name;
    const root = new URL(devRootPage);
    await devKubectl(namespace, 'debug', pod, '--image=busybox:1.37', '--container=root-on-loopback', '--profile=general', '--', 'nc', '-lk', '-s', '127.0.0.1', '-p', root.port, '-e', 'nc', root.hostname, root.port);
    const asks = `$c = curl_init("${ROOT}/oidc/.well-known/openid-configuration"); curl_setopt($c, CURLOPT_RETURNTRANSFER, true); curl_exec($c); echo curl_getinfo($c, CURLINFO_HTTP_CODE);`;
    await until('Nextcloud reaching dev\'s root, whose .localhost name its curl always takes for its own pod', async () => {
      const status = (await devKubectl(namespace, 'exec', pod, '-c', 'nextcloud', '--', 'php', '-r', asks)).trim();
      return status === '200' ? true : waiting(`root answers it ${status}`);
    }, either(rootDown, cloudFailed));
  };
  const cloudRefuses = async (watching: Watched, what: string): Promise<void> => {
    await until(what, async () => {
      const status = (await cloudAnswers(watching, '/ocs/v2.php/cloud/user?format=json')).status();
      return status === 401 ? true : waiting(`Nextcloud still answers them ${status}`);
    }, either(settled(pages().owners), cloudFailed));
  };
  interface MusicSession { username: string; role: string; token: string }
  const inMusic = async (watching: Watched): Promise<MusicSession> => {
    const at = got(musicAt, 'Navidrome\'s address');
    await watching.page.goto(`${at}/app/`);
    await reached(watching, 'their music in Navidrome', (url) => url.origin === at && url.pathname === '/app/' && url.hash.startsWith('#/album'), either(settled(watching), musicFailed));
    return watching.page.evaluate<MusicSession>('({ username: localStorage.getItem("username"), role: localStorage.getItem("role"), token: localStorage.getItem("token") })');
  };
  const musicAnswers = async (watching: Watched, session: MusicSession): Promise<number> =>
    (await watching.page.request.get(`${got(musicAt, 'Navidrome\'s address')}/api/song?_start=0&_end=1`, { headers: { accept: 'application/json', 'x-nd-authorization': `Bearer ${session.token}` }, maxRedirects: 0 })).status();
  const steps = liveSteps('sharing-live', {
    whenFailed: async () => {
      for (const [who, watching] of [['the owner', owners], ['the person', theirs]] as const) {
        if (!watching) continue;
        const shot = `${process.env.SHARING_LIVE_SHOTS ?? '/tmp'}/sharing-live-${who.replace(/\W+/g, '-')}-${Date.now()}.png`;
        await watching.page.screenshot({ path: shot, fullPage: true }).catch(() => undefined);
        console.error(`\n── ${who}'s page at ${shownUrl(watching.page.url())} (screenshot ${shot}) ──\n${(await watching.page.locator('body').innerText().catch(() => '')).slice(0, 2000)}`);
        console.error(`── what it reported ──\n${watching.problems.join('\n')}`);
      }
    },
  });
  try {
    browser = await chromium.launch();
    owners = await watched(await browser.newContext(), process.env, appAddresses);
    theirs = await watched(await browser.newContext(), process.env, appAddresses);

    steps.dependent('app-deployed', `the owner deploys an Odoo of its own, outside any project, and it runs at an address with its sign-in through root applied: ${NAME}`, async () => {
      ({ id: appId, at: appAt } = await deployedAt(NAME, 'odoo', appFailed));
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
      await filled(pages().owners, 'root\'s sign-in form', page.getByLabel('Email Address'), email, settled(pages().owners));
      await page.getByLabel('Password').fill(password);
      await pressed(pages().owners, 'root\'s Sign in', page.getByRole('button', { name: /^sign in$/i }), settled(pages().owners));
      await reached(pages().owners, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(pages().owners));
      console.log(`  ${await firstModelAsked(pages().owners, json<{ defaultModelId: string | null }>(await asOwner('/api/models/default')).defaultModelId, settled(pages().owners))}`);
      await page.goto(`${devKoalaPage}/#/settings/people`);
      await drawn(pages().owners, `the invite to ${EMAIL} on ${NAME} waiting in People`, page.getByText(`invited to ${NAME} as user`), settled(pages().owners));
      nothingWentWrong(pages().owners, 'sharing the app');
      console.log(`  ${EMAIL} invited to ${NAME} as user; the email carries ${shownUrl(link)}`);
    });

    steps.dependent('takes-it', 'the person opens the link, makes their account at root and takes the app, which root opens at its address', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(got(link, 'the link'));
      await drawn(watching, 'the invite naming the app', page.getByText(`Open ${NAME}`), settled(watching));
      await pressed(watching, 'Sign in or make your account', page.getByRole('button', { name: 'Sign in or make your account' }), settled(watching));
      const password = await drawn(watching, 'root\'s sign-up form, the invite filled in', page.getByLabel('Password'), settled(watching));
      assert.equal(await page.getByLabel('Email Address').inputValue(), EMAIL, 'root\'s sign-up form does not hold the invited address');
      await password.fill(PASSWORD);
      const asked = Date.now();
      await pressed(watching, 'Create Account', page.getByRole('button', { name: 'Create Account' }), settled(watching));
      const codeBox = await drawn(watching, 'root asking for the code it emailed', page.getByLabel('Code from the email'), settled(watching));
      await codeBox.fill(await codeFromMailpit(devMailpitApi, EMAIL, asked, settled(watching)));
      await pressed(watching, 'Verify', page.getByRole('button', { name: 'Verify' }), settled(watching));
      await pressed(watching, 'the invite again, now to take it', page.getByRole('button', { name: 'Take it' }), settled(watching));
      const opening = await drawn(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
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

    steps.dependent('straight-to-it', 'with only the app shared and no Koala of their own, root\'s page sends them straight to it, and so does the owner\'s Koala, which gives them nothing of its own', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(appAt, 'the app\'s address');
      await page.goto(devRootPage);
      await reached(watching, 'the app', (url) => url.origin === at, settled(watching));
      nothingWentWrong(watching, 'going straight to the app');
      await page.goto(devKoalaPage);
      await reached(watching, 'the app again, from the owner\'s Koala', (url) => url.origin === at, settled(watching));
      const me = await page.request.get(`${KOALA}/api/auth/me`);
      assert.equal(me.status(), 200, `the owner's Koala answered them ${me.status()}: ${await me.text()}`);
      assert.deepEqual(((await me.json()) as { claims?: unknown[] }).claims, [{ role: 'person' }, { role: 'app', app: got(appId, 'the app'), as: 'user' }], 'their sign-in on the owner\'s Koala is for more than the one app');
      const projects = await page.request.get(`${KOALA}/api/projects`);
      assert.deepEqual([projects.status(), await projects.json()], [200, []], 'the owner\'s Koala lists them projects though none is shared with them');
      for (const path of ['/api/infrastructure', '/api/deployments', `/api/deployments/${got(appId, 'the app')}`, '/api/conversations']) {
        const asked = await page.request.get(`${KOALA}${path}`);
        assert.equal(asked.status(), 403, `the owner's Koala answered them ${path} ${asked.status()} though only an app is shared with them`);
      }
      console.log('  root sent them straight to the app, and so did the Koala, which knows them for that app alone, lists no project and refuses the rest');
    });

    steps.dependent('role-changed', 'the owner gives them the app\'s admin role in People, which list it at once', async () => {
      await roleGiven(got(appId, 'the app'), NAME, 'user', 'admin');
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
      const signedOut = await page.request.post(`${at}/web/session/destroy`, { data: { jsonrpc: '2.0', method: 'call', params: {} } });
      assert.equal(signedOut.status(), 200, `the app answered their signing out ${signedOut.status()}`);
      assert.equal(((await signedOut.json()) as { error?: unknown }).error, undefined, 'the app did not sign them out');
      const asAdmin = await inTheApp();
      assert.equal(asAdmin?.is_system, true, `signing in again after the owner gave them admin did not make them the app's admin: ${JSON.stringify(asAdmin)}`);

      const owners = pages().owners;
      nothingWentWrong(watching, 'using the app as its admin');
      await roleGiven(got(appId, 'the app'), NAME, 'admin', 'user');
      await until('their session at the app ended', async () => {
        const asked = await page.request.get(`${at}/odoo`, { headers: { accept: 'application/json' }, maxRedirects: 0 });
        return asked.status() === 401 ? true : waiting(`the app still answers them ${asked.status()}`);
      }, either(settled(owners), appFailed));
      await sessionOver(watching, 'their admin session in the app');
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
      await sessionOver(pages().theirs, 'their session in the app');
      const on = await theirPage.request.get(`${ROOT}/api/people/projects`);
      assert.deepEqual(await on.json(), { projects: [], apps: [] }, 'root still lists something shared with them');
      nothingWentWrong(pages().owners, 'removing them from the app');
      console.log('  the edge answers 401 at the app, and root lists nothing for them');
    });

    steps.dependent('photos-deployed', `the owner deploys an Immich of their own, set up through its API to take root's sign-in alone, and lands in it as its admin: ${PHOTOS}`, async () => {
      ({ id: photosId, at: photosAt } = await deployedAt(PHOTOS, 'immich', photosFailed));
      const owner = await inPhotos(pages().owners);
      assert.equal(owner.email, devOwnerSignIn().email, `Immich signed the owner in as ${owner.email}`);
      assert.equal(owner.isAdmin, true, 'Immich did not make its owner its admin');
      nothingWentWrong(pages().owners, 'landing in their own Immich');
    });

    steps.dependent('photos-shared', 'the owner shares the Immich with the same person, who takes it from the email with the account they already have', async () => {
      await shareTaken(got(photosId, 'the Immich'), PHOTOS, got(photosAt, 'Immich\'s address'), photosFailed);
    });

    steps.dependent('photos-lands', 'they open the Immich and land in it as themselves, an ordinary user, Immich making their account on that first sign-in', async () => {
      const them = await inPhotos(pages().theirs);
      assert.equal(them.email, EMAIL, `Immich signed them in as ${them.email}`);
      assert.equal(them.isAdmin, false, 'Immich made them its admin, though the share gives its normal role');
      nothingWentWrong(pages().theirs, 'landing in the Immich');
    });

    steps.dependent('photos-role-lowered', 'given Immich\'s admin role they come back as its admin; when it is lowered root\'s back-channel logout ends their Immich session at once, and they come back as a user', async () => {
      const id = got(photosId, 'the Immich');
      const watching = pages().theirs;
      await roleGiven(id, PHOTOS, 'user', 'admin');
      await watching.page.request.post(`${got(photosAt, 'Immich\'s address')}/api/auth/logout`);
      assert.equal((await inPhotos(watching)).isAdmin, true, 'signing in again after the owner gave them admin did not make them Immich\'s admin');
      nothingWentWrong(watching, 'using the Immich as its admin');
      await roleGiven(id, PHOTOS, 'admin', 'user');
      await until('their Immich session ended', async () => {
        const status = await photosAnswers(watching);
        return status === 401 ? true : waiting(`Immich still answers them ${status}`);
      }, either(settled(pages().owners), photosFailed));
      await sessionOver(watching, 'their admin session in Immich');
      assert.equal((await returning(watching, () => inPhotos(watching))).isAdmin, false, 'their open session in Immich outlived the lowering: they are still its admin');
      const infra = json<{ appLogouts?: { waiting: unknown[]; unread?: string } }>(await asOwner('/api/infrastructure'));
      assert.deepEqual(infra.appLogouts, { waiting: [] }, `the owner's Needs attention lists a logout Immich did not take: ${JSON.stringify(infra.appLogouts)}`);
      await inPhotos(watching);
      nothingWentWrong(watching, 'coming back to the Immich after the lowering');
    });

    steps.dependent('photos-unshared', 'the owner removes them from the Immich; their session there ends and the edge refuses them, and their Immich account is kept for if it is shared again', async () => {
      const { page } = pages().owners;
      await page.goto(`${devKoalaPage}/#/settings/people`);
      await pressed(pages().owners, `Remove ${EMAIL} from ${PHOTOS}`, page.getByRole('button', { name: `Remove ${EMAIL} from ${PHOTOS}` }), settled(pages().owners));
      await until('Immich refusing them', async () => {
        const status = await photosAnswers(pages().theirs);
        return status === 401 ? true : waiting(`Immich still answers them ${status}`);
      }, either(settled(pages().owners), photosFailed));
      await sessionOver(pages().theirs, 'their session in Immich');
      const people = await pages().owners.page.request.get(`${got(photosAt, 'Immich\'s address')}/api/admin/users`);
      assert.ok(((await people.json()) as Array<{ email: string }>).some((one) => one.email === EMAIL), 'Immich no longer holds their account, though they were only removed from the share');
      nothingWentWrong(pages().owners, 'removing them from the Immich');
    });

    steps.dependent('books-deployed', `the owner deploys an Audiobookshelf of its own, which Koala sets up through its API to sign people in through root: ${BOOKS}`, async () => {
      ({ id: booksId, at: booksAt } = await deployedAt(BOOKS, 'audiobookshelf', booksFailed));
    });

    steps.dependent('books-shared', 'the owner shares the Audiobookshelf with the same person, who takes it from the email signed in at root already', async () => {
      await shareTaken(got(booksId, 'the Audiobookshelf'), BOOKS, got(booksAt, 'Audiobookshelf\'s address'), booksFailed);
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
      await owners.page.goto(`${devKoalaPage}/#/settings/people`);
      const removes = owners.page.getByRole('button', { name: `Remove ${EMAIL} from ${BOOKS}` });
      await seen(owners, `${EMAIL} on ${BOOKS}, which they took while this page was open`, removes, settled(owners));
      await pressed(owners, `Remove ${EMAIL} from ${BOOKS}`, removes, settled(owners));
      const at = got(booksAt, 'Audiobookshelf\'s address');
      const theirPage = pages().theirs.page;
      await until('Audiobookshelf refusing their session', async () => {
        const refreshed = await theirPage.request.post(`${at}/auth/refresh`);
        const me = await theirPage.request.get(`${at}/api/me`, { headers: { authorization: `Bearer ${got(booksToken, 'their access token')}` } });
        return refreshed.status() === 401 && me.status() === 401 ? true : waiting(`Audiobookshelf answers their refresh ${refreshed.status()} and their access token ${me.status()}`);
      }, either(settled(owners), booksFailed));
      await sessionOver(pages().theirs, 'their session in Audiobookshelf');
      nothingWentWrong(owners, 'removing them from Audiobookshelf');
      console.log(`  ${BOOKS} refuses their session`);
    });

    steps.dependent('cloud-deployed', `the owner deploys a Nextcloud of their own, set up with its own occ to take root's sign-in alone, and lands in it as its admin: ${CLOUD}`, async () => {
      ({ id: cloudId, at: cloudAt } = await deployedAt(CLOUD, 'nextcloud', cloudFailed));
      await cloudReachesRoot();
      const owner = await inCloud(pages().owners);
      assert.equal(owner.email, devOwnerSignIn().email, `Nextcloud signed the owner in as ${owner.email}`);
      assert.ok(owner.groups.includes('admin'), `Nextcloud did not make its owner its admin: ${JSON.stringify(owner.groups)}`);
      nothingWentWrong(pages().owners, 'landing in their own Nextcloud');
    });

    steps.dependent('cloud-shared', 'the owner shares the Nextcloud with the same person, who takes it from the email with the account they already have, and lands in it as an ordinary user', async () => {
      await shareTaken(got(cloudId, 'the Nextcloud'), CLOUD, got(cloudAt, 'Nextcloud\'s address'), cloudFailed);
      const watching = pages().theirs;
      const them = await inCloud(watching);
      assert.equal(them.email, EMAIL, `Nextcloud signed them in as ${them.email}`);
      assert.ok(!them.groups.includes('admin'), 'Nextcloud made them its admin, though the share gives its normal role');
      theirCloudAccount = them.id;
      nothingWentWrong(watching, 'landing in the Nextcloud');
    });

    steps.dependent('cloud-role-lowered', 'given Nextcloud\'s admin role they come back as its admin; when it is lowered their Nextcloud session ends at once, and they come back as a user', async () => {
      const id = got(cloudId, 'the Nextcloud');
      const watching = pages().theirs;
      await roleGiven(id, CLOUD, 'user', 'admin');
      await watching.page.context().clearCookies({ domain: new URL(got(cloudAt, 'Nextcloud\'s address')).hostname });
      assert.ok((await inCloud(watching)).groups.includes('admin'), 'signing in again after the owner gave them admin did not make them Nextcloud\'s admin');
      nothingWentWrong(watching, 'using the Nextcloud as its admin');
      await roleGiven(id, CLOUD, 'admin', 'user');
      await cloudRefuses(watching, 'their Nextcloud session ended');
      await sessionOver(watching, 'their admin session in Nextcloud');
      assert.ok(!(await inCloud(watching)).groups.includes('admin'), 'their open session in Nextcloud outlived the lowering: they are still its admin');
      const infra = json<{ appLogouts?: { waiting: unknown[]; unread?: string } }>(await asOwner('/api/infrastructure'));
      assert.deepEqual(infra.appLogouts, { waiting: [] }, `the owner's Needs attention lists a logout Nextcloud did not take: ${JSON.stringify(infra.appLogouts)}`);
      nothingWentWrong(watching, 'coming back to the Nextcloud after the lowering');
    });

    steps.dependent('cloud-unshared', 'the owner removes them from the Nextcloud; their session there ends and the edge refuses them, and their Nextcloud account is kept for if it is shared again', async () => {
      const { page } = pages().owners;
      await page.goto(`${devKoalaPage}/#/settings/people`);
      await pressed(pages().owners, `Remove ${EMAIL} from ${CLOUD}`, page.getByRole('button', { name: `Remove ${EMAIL} from ${CLOUD}` }), settled(pages().owners));
      await cloudRefuses(pages().theirs, 'Nextcloud refusing them');
      await sessionOver(pages().theirs, 'their session in Nextcloud');
      const kept = await cloudAnswers(pages().owners, `/ocs/v2.php/cloud/users/${encodeURIComponent(got(theirCloudAccount, 'their Nextcloud account'))}?format=json`);
      assert.equal(kept.status(), 200, `Nextcloud no longer holds their account, though they were only removed from the share: ${kept.status()}`);
      nothingWentWrong(pages().owners, 'removing them from the Nextcloud');
    });

    steps.dependent('music-deployed', `the owner deploys a Navidrome of their own, where Koala makes the accounts, and lands in it as its admin with no login of its own: ${MUSIC}`, async () => {
      ({ id: musicId, at: musicAt } = await deployedAt(MUSIC, 'navidrome', musicFailed));
      const owner = await inMusic(pages().owners);
      assert.equal(owner.username, devOwnerSignIn().email, `Navidrome signed the owner in as ${owner.username}`);
      assert.equal(owner.role, 'admin', 'Navidrome did not make its owner its admin');
      nothingWentWrong(pages().owners, 'landing in their own Navidrome');
    });

    steps.dependent('music-shared', 'the owner shares the Navidrome with the same person, who takes it from the email and lands in it as themselves, an ordinary user', async () => {
      await shareTaken(got(musicId, 'the Navidrome'), MUSIC, got(musicAt, 'Navidrome\'s address'), musicFailed);
      const watching = pages().theirs;
      const them = await inMusic(watching);
      assert.equal(them.username, EMAIL, `Navidrome signed them in as ${them.username}`);
      assert.equal(them.role, 'regular', 'Navidrome made them its admin, though the share gives its normal role');
      assert.equal(await musicAnswers(watching, them), 200, 'Navidrome did not know them once they landed');
      nothingWentWrong(watching, 'landing in the Navidrome');
    });

    steps.dependent('music-role-lowered', 'given Navidrome\'s admin role they come back as its admin; when it is lowered they come back as a user, and Navidrome no longer takes the admin session they had', async () => {
      const id = got(musicId, 'the Navidrome');
      const watching = pages().theirs;
      await roleGiven(id, MUSIC, 'user', 'admin');
      await watching.page.context().clearCookies({ domain: new URL(got(musicAt, 'Navidrome\'s address')).hostname });
      const raised = await inMusic(watching);
      assert.equal(raised.role, 'admin', 'signing in again after the owner gave them admin did not make them Navidrome\'s admin');
      nothingWentWrong(watching, 'using the Navidrome as its admin');
      await roleGiven(id, MUSIC, 'admin', 'user');
      await until('their admin session in Navidrome ended', async () => {
        const status = await musicAnswers(watching, raised);
        return status === 401 ? true : waiting(`Navidrome still answers it ${status}`);
      }, either(settled(pages().owners), musicFailed));
      await sessionOver(watching, 'their admin session in Navidrome');
      const lowered = await inMusic(watching);
      assert.equal(lowered.role, 'regular', 'their open session in Navidrome outlived the lowering: they are still its admin');
      assert.equal(await musicAnswers(watching, lowered), 200, 'Navidrome did not know them once they came back');
      assert.equal(await musicAnswers(watching, raised), 401, 'Navidrome itself still takes the admin session they had');
      nothingWentWrong(watching, 'coming back to the Navidrome after the lowering');
    });

    steps.dependent('music-unshared', 'the owner removes them from the Navidrome; their open session there ends', async () => {
      const { page } = pages().owners;
      const session = await inMusic(pages().theirs);
      await page.goto(`${devKoalaPage}/#/settings/people`);
      await pressed(pages().owners, `Remove ${EMAIL} from ${MUSIC}`, page.getByRole('button', { name: `Remove ${EMAIL} from ${MUSIC}` }), settled(pages().owners));
      await until('Navidrome refusing them', async () => {
        const status = await musicAnswers(pages().theirs, session);
        return status === 401 ? true : waiting(`Navidrome still answers them ${status}`);
      }, either(settled(pages().owners), musicFailed));
      await sessionOver(pages().theirs, 'their session in Navidrome');
      nothingWentWrong(pages().owners, 'removing them from the Navidrome');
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
