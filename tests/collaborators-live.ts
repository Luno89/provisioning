import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser } from '@playwright/test';
import { devKoalaApi, devKoalaPage, devOwner, devOwnerSignIn, devRootApi, devRootPage, type DevOwner } from './lib/dev-stack.js';
import { fetchSide, type Side } from './lib/handoff.js';
import { madeHere } from './lib/made-here.js';
import { nothingWentWrong, reached, seen, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { until, waiting } from './lib/until.js';
import { liveSteps, made as got } from './lib/live-steps.js';

const NAME = `collaborators-check-${Date.now().toString(36)}`;
const EMAIL = `collaborator-${randomBytes(4).toString('hex')}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');
const MESSAGE = `Here is where the shop stands, ${randomBytes(3).toString('hex')}.`;
const KOALA = new URL(devKoalaPage).origin;
const ROOT = new URL(devRootPage).origin;

const json = <T>(hop: { body: string }): T => JSON.parse(hop.body) as T;

const answering = (who: string, api: string): Ended => async () =>
  await fetch(`${api}/api/auth/me`).then(() => undefined, (err: Error) => `${who} at ${api} stopped answering: ${err.message}`);
const koalaDown = answering('your Koala', devKoalaApi);
const rootDown = answering('root', devRootApi);

const shown = async (watching: Watched, text: string): Promise<string | undefined> =>
  (await watching.page.getByText(text).first().isVisible()) ? (await watching.page.getByText(text).first().innerText()) : undefined;

const FOR_GOOD: readonly (readonly [string, string])[] = [
  ['There is nothing here: it may have been deleted.', 'the page says the project is not there'],
  ['Koala could not sign you in', 'the Koala refused the sign-in'],
];

const settled = (watching: Watched): Ended => async () => {
  const down = (await koalaDown()) ?? (await rootDown());
  if (down) return down;
  for (const [text, what] of FOR_GOOD) {
    const said = await shown(watching, text);
    if (said) return `${what}: ${said}`;
  }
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
  const projects = madeHere<{ id: string }>({ name: 'projects', list: async () => json<{ id: string }[]>(await asOwner('/api/projects')), idOf: (project) => project.id, stampOf: () => undefined });
  await projects.before();
  let browser: Browser | undefined;
  let owners: Watched | undefined;
  let theirs: Watched | undefined;
  let projectId: string | undefined;
  let link: string | undefined;
  const pages = () => ({ owners: got(owners, 'the owner\'s page'), theirs: got(theirs, 'the invited person\'s page') });
  const steps = liveSteps('collaborators-live', {
    whenFailed: async () => {
      for (const [who, watching] of [['the owner', owners], ['the invited person', theirs]] as const) {
        if (!watching) continue;
        const shot = `${process.env.COLLABORATORS_LIVE_SHOTS ?? '/tmp'}/collaborators-live-${who.replace(/\W+/g, '-')}-${Date.now()}.png`;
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

    steps.dependent('owner-signs-in', 'the owner signs in on root\'s page and lands on their own Koala', async () => {
      const { page } = pages().owners;
      const { email, password } = devOwnerSignIn();
      await page.goto(devRootPage);
      await (await seen(pages().owners, 'root\'s sign-in form', page.getByLabel('Email Address'), settled(pages().owners))).fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: /^sign in$/i }).click();
      await reached(pages().owners, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(pages().owners));
      nothingWentWrong(pages().owners, 'signing the owner in');
    });

    steps.dependent('project-made', `the owner has a project with a message in its channel: ${NAME}`, async () => {
      const madeProject = await asOwner('/api/projects', { method: 'POST', body: { name: NAME, giteaRepo: NAME, createRepo: true } });
      assert.ok(madeProject.status < 300, `the project was not made: ${madeProject.status} ${madeProject.body}`);
      projectId = json<{ id: string }>(madeProject).id;
      projects.made(projectId);
      const channel = json<{ channel: { id: string } }>(await asOwner(`/api/projects/${projectId}/channel`)).channel;
      const posted = await asOwner(`/api/conversations/${channel.id}/messages`, { method: 'POST', body: { content: MESSAGE } });
      assert.ok(posted.status < 300, `the owner's message did not reach the channel: ${posted.status} ${posted.body}`);
      console.log(`  project ${projectId}, its channel ${channel.id} holding the owner's message`);
    });

    steps.dependent('invited', 'the owner invites an address from the project\'s People, which list it waiting and hand over the link the email would carry', async () => {
      const { page } = pages().owners;
      const id = got(projectId, 'the project');
      await page.goto(`${devKoalaPage}/#/projects/project/${id}/settings`);
      await (await seen(pages().owners, 'People\'s address box', page.getByLabel('Email address to invite'), settled(pages().owners))).fill(EMAIL);
      await page.getByRole('button', { name: 'Invite' }).click();
      await seen(pages().owners, `the invite to ${EMAIL} waiting`, page.getByRole('button', { name: `Withdraw the invite to ${EMAIL}` }), settled(pages().owners));
      const emailed: Ended = async () => (await settled(pages().owners)()) ?? (
        (await page.getByRole('button', { name: `Withdraw the invite to ${EMAIL}` }).isVisible()) && !(await page.getByText(/^The email did not go/).isVisible())
          ? 'the invite was emailed, so People hand over no link: this suite takes the link from People because dev\'s root sends no mail'
          : undefined);
      const handed = await seen(pages().owners, 'the link People hands over, since dev\'s root sends no mail', page.locator('code').filter({ hasText: '/#/join?code=' }), emailed);
      link = (await handed.innerText()).trim();
      assert.equal(new URL(link).origin, ROOT, `the invite's link is not root's: ${link}`);
      nothingWentWrong(pages().owners, 'inviting');
      console.log(`  ${EMAIL} invited; the link is ${link}`);
    });

    steps.dependent('joins', 'the invited person opens the link, makes their account at root with it, and joins the project', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(got(link, 'the invite\'s link'));
      await seen(watching, 'the invite naming the project', page.getByText(`Join ${NAME}`), settled(watching));
      await page.getByRole('button', { name: 'Sign in or make your account' }).click();
      const password = await seen(watching, 'root\'s sign-up form, the invite filled in', page.getByLabel('Password'), settled(watching));
      assert.equal(await page.getByLabel('Email Address').inputValue(), EMAIL, 'root\'s sign-up form does not hold the invited address');
      await password.fill(PASSWORD);
      await page.getByRole('button', { name: 'Create Account' }).click();
      const given = await seen(watching, 'the sign-up code dev\'s root shows, since it sends no mail', page.getByText(/^This server sends no email, so here is the code: \d{6}$/), settled(watching));
      const code = /(\d{6})$/.exec(await given.innerText())?.[1];
      assert.ok(code, 'the sign-up page showed no code');
      await page.getByLabel('Code from the email').fill(code);
      await page.getByRole('button', { name: 'Verify' }).click();
      await (await seen(watching, 'the invite again, now to join', page.getByRole('button', { name: 'Join' }), settled(watching))).click();
      await seen(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
      nothingWentWrong(watching, 'joining');
      console.log(`  ${EMAIL} has an account and is on ${NAME}`);
    });

    steps.dependent('sees-the-project', 'they open the project on the owner\'s Koala and see its board, its files and the owner\'s message, and nothing that is the owner\'s alone', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const id = got(projectId, 'the project');
      await page.getByRole('link', { name: `Open ${NAME}` }).click();
      await reached(watching, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(watching));
      const views = page.getByRole('tablist', { name: 'Project view' });
      await seen(watching, 'the project\'s board', views.getByRole('tab', { name: 'Board' }), settled(watching));
      await seen(watching, 'the owner\'s message in the channel', page.getByText(MESSAGE), settled(watching));
      assert.deepEqual(await views.getByRole('tab').allInnerTexts(), ['Board', 'Files'], 'a collaborator is offered the owner\'s tabs');
      for (const owners of ['Infrastructure', 'Studio']) assert.equal(await page.getByRole('button', { name: owners }).count(), 0, `the sidebar offers ${owners} to a collaborator`);
      const me = await page.request.get(`${KOALA}/api/auth/me`);
      assert.deepEqual(((await me.json()) as { projects: unknown[] }).projects, [{ id, role: 'collaborator' }]);
      nothingWentWrong(watching, 'seeing the project');
      console.log('  the board, the files tab and the owner\'s message, and none of the owner\'s pages');
    });

    steps.dependent('refused-infrastructure', 'Infrastructure is refused them: they are told why, back on the projects they are on, and the Koala answers 403', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(`${devKoalaPage}/#/infrastructure`);
      await seen(watching, 'why they are back on their projects', page.getByText('/infrastructure is only for this Koala\'s owner; here are the projects you are on.'), settled(watching));
      assert.match(new URL(page.url()).hash, /^#\/projects/, `the page stayed at ${page.url()}`);
      const asked = await page.request.get(`${KOALA}/api/infrastructure`);
      assert.equal(asked.status(), 403, `the Koala answered a collaborator's Infrastructure ${asked.status()}`);
      console.log('  told why, on Projects, and the Koala answers 403');
    });

    steps.dependent('removed', 'the owner removes them in People; the page they have open on the Koala loses its session, and root lists nothing for them', async () => {
      const { page } = pages().owners;
      const id = got(projectId, 'the project');
      await page.goto(`${devKoalaPage}/#/projects/project/${id}/settings`);
      await (await seen(pages().owners, `${EMAIL} among the project's people`, page.getByRole('button', { name: `Remove ${EMAIL}` }), settled(pages().owners))).click();
      await until(`${EMAIL} gone from People`, async () => ((await page.getByRole('button', { name: `Remove ${EMAIL}` }).count()) === 0 ? true : waiting('People still list them')), settled(pages().owners));
      const theirPage = pages().theirs.page;
      await until('the collaborator\'s session on the Koala ending', async () => {
        const me = await theirPage.request.get(`${KOALA}/api/auth/me`);
        return me.status() === 401 ? true : waiting(`the Koala still answers them ${me.status()}`);
      }, either(settled(pages().owners), settled(pages().theirs)));
      await reached(pages().theirs, 'their page leaving the Koala for root', (url) => url.origin === ROOT, settled(pages().theirs));
      const on = await theirPage.request.get(`${ROOT}/api/people/projects`);
      assert.deepEqual(((await on.json()) as { projects: unknown[] }).projects, [], 'root still lists the project for them');
      await seen(pages().theirs, 'root saying the Koala did not let them in', theirPage.getByRole('status').filter({ hasText: 'That Koala did not let you in: you are not on any of its projects.' }), settled(pages().theirs));
      console.log('  the Koala answers 401, their page is back on root saying the Koala did not let them in, and root lists nothing for them');
    });

    await steps.run();
  } finally {
    if (owners) await watchingEnded(owners);
    if (theirs) await watchingEnded(theirs);
    await browser?.close();
    await projects.removeMade(async (id) => {
      const gone = await asOwner(`/api/projects/${id}`, { method: 'DELETE', body: { confirm: NAME, mode: 'permanent' } });
      if (gone.status >= 300) throw new Error(`the suite's project ${id} could not be deleted: ${gone.status} ${gone.body}`);
    });
    await projects.untouched();
  }
  console.log('\ncollaborators live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
