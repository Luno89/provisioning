import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type Locator } from '@playwright/test';
import { serveScript, type ScriptedModelServer } from './lib/scripted-model-server.js';
import { SCRIPTED_MODEL, type CheckScript } from '../apps/backend/src/checks/index.js';
import { NO_ADDRESS_YET } from '../apps/backend/src/instances/index.js';
import { devKoalaApi, devKoalaDatabase, devKoalaEnv, devKoalaPage, devMailpitApi, devOwner, devOwnerSignIn, devRootApi, devRootPage, type DevOwner } from './lib/dev-stack.js';
import { DROP_TYPE, dropBody } from '../apps/backend/src/files/lib/drops.js';
import { ODOO_ADDONS_FILES } from '../apps/backend/src/projects/lib/project-templates.js';
import { renderStarterFiles, versionVars } from '../apps/backend/src/projects/lib/tree-types.js';
import { ODOO_TREE_TYPE, TREE_TYPE_SEEDS } from '../apps/backend/src/projects/lib/tree-type-seeds.js';
import { codeFromMailpit, mailFromMailpit } from './lib/sign-up.js';
import { fetchSide, type Side } from './lib/handoff.js';
import { madeHere } from './lib/made-here.js';
import { problemOf, projectRemoved } from './lib/project-removal.js';
import { drawn, filled, nothingWentWrong, pressed, reached, refusedBy, seen, watched, watchingEnded, type Ended, type Watched } from './lib/watched-page.js';
import { until, waiting } from './lib/until.js';
import { shownUrl } from './lib/shown-url.js';
import { firstModelAsked } from './lib/first-model.js';
import { liveSteps, made as got } from './lib/live-steps.js';

const NAME = `collaborators-check-${Date.now().toString(36)}`;
const SECOND = `${NAME}-second`;
const EMAIL = `collaborator-${randomBytes(4).toString('hex')}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');
const MESSAGE = `Here is where the shop stands, ${randomBytes(3).toString('hex')}.`;
const POSTED = `The card form looks right to me, ${randomBytes(3).toString('hex')}.`;
const CHANGED = `The card form needs its expiry field moved, ${randomBytes(3).toString('hex')}.`;
const NOTES = `card-notes-${randomBytes(3).toString('hex')}.txt`;
const ASKED = 'does the card form match these notes?';
const ANSWER = `It matches the notes, ${randomBytes(3).toString('hex')}.`;
const DESIGN = `Card form look ${randomBytes(3).toString('hex')}`;
const LOOKS = 'how could the card form look?';
const SHOWN = `Two ways it could look are on the card, ${randomBytes(3).toString('hex')}.`;
const CHANNEL_BOX ='Post to the channel — start with @koala to ask Koala';
const KOALA = new URL(devKoalaPage).origin;
const ROOT = new URL(devRootPage).origin;

const json = <T>(hop: { body: string }): T => JSON.parse(hop.body) as T;
const ODOO_TYPE = TREE_TYPE_SEEDS.find((type) => type.id === ODOO_TREE_TYPE)!;
const ODOO_VERSION = versionVars(ODOO_TYPE, { version: ODOO_TYPE.versions?.default });

const answering = (who: string, api: string): Ended => async () =>
  await fetch(`${api}/api/auth/me`).then(() => undefined, (err: Error) => `${who} at ${api} stopped answering: ${err.message}`);
const koalaDown = answering('your Koala', devKoalaApi);
const rootDown = answering('root', devRootApi);

const shown = async (watching: Watched, text: string): Promise<string | undefined> =>
  (await watching.page.getByText(text).first().isVisible()) ? (await watching.page.getByText(text).first().innerText()) : undefined;

const FOR_GOOD: readonly (readonly [string, string])[] = [
  ['There is nothing here: it may have been deleted.', 'the page says the project is not there'],
  ['There is no project here: it may have been deleted', 'the page says the project is not there'],
  ['Koala could not sign you in', 'the Koala refused the sign-in'],
];

const settledBeneath = (watching: Watched): Ended => async () => {
  const down = (await koalaDown()) ?? (await rootDown());
  if (down) return down;
  for (const [text, what] of FOR_GOOD) {
    const said = await shown(watching, text);
    if (said) return `${what}: ${said}`;
  }
  return refusedBy(watching);
};

const settled = (watching: Watched): Ended => async () => {
  const beneath = await settledBeneath(watching)();
  if (beneath) return beneath;
  const dialog = watching.page.getByRole('dialog').first();
  return (await dialog.isVisible()) ? `a dialog the suite does not expect covers the page: ${(await dialog.getAttribute('aria-label')) ?? (await dialog.innerText()).slice(0, 160)}` : undefined;
};

const either = (...ends: Ended[]): Ended => async () => {
  for (const end of ends) {
    const why = await end();
    if (why) return why;
  }
  return undefined;
};

const channelOf = (watching: Watched): Locator => watching.page.getByTestId('project-channel');

const typedInChannel = (watching: Watched, words: string, ended: Ended): Promise<void> =>
  filled(watching, 'the channel\'s message box', channelOf(watching).getByPlaceholder(CHANNEL_BOX), words, ended);

const sent = async (watching: Watched, what: string, ended: Ended): Promise<void> => {
  const send = channelOf(watching).getByRole('button', { name: 'Send message' });
  await seen(watching, `${what}, which stands there once Koala is not answering`, send, ended);
  await pressed(watching, what, send, ended);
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
  let secondId: string | undefined;
  let designId: string | undefined;
  let link: string | undefined;
  let odooAt: string | undefined;
  const appAddresses = new Set<string>();
  const pages = () => ({ owners: got(owners, 'the owner\'s page'), theirs: got(theirs, 'the invited person\'s page') });
  const steps = liveSteps('collaborators-live', {
    whenFailed: async () => {
      for (const [who, watching] of [['the owner', owners], ['the invited person', theirs]] as const) {
        if (!watching) continue;
        const shot = `${process.env.COLLABORATORS_LIVE_SHOTS ?? '/tmp'}/collaborators-live-${who.replace(/\W+/g, '-')}-${Date.now()}.png`;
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

    steps.dependent('owner-signs-in', 'the owner signs in on root\'s page and lands on their own Koala', async () => {
      const { page } = pages().owners;
      const { email, password } = devOwnerSignIn();
      await page.goto(devRootPage);
      await filled(pages().owners, 'root\'s sign-in form', page.getByLabel('Email Address'), email, settled(pages().owners));
      await page.getByLabel('Password').fill(password);
      await pressed(pages().owners, 'root\'s Sign in', page.getByRole('button', { name: /^sign in$/i }), settled(pages().owners));
      await reached(pages().owners, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(pages().owners));
      const asked = await firstModelAsked(pages().owners, json<{ defaultModelId: string | null }>(await asOwner('/api/models/default')).defaultModelId, settled(pages().owners));
      nothingWentWrong(pages().owners, 'signing the owner in');
      console.log(`  ${asked}`);
    });

    steps.dependent('project-made', `the owner has a project with a message in its channel: ${NAME}`, async () => {
      const madeProject = await asOwner('/api/projects', { method: 'POST', body: { name: NAME, giteaRepo: NAME, createRepo: true } });
      assert.ok(madeProject.status < 300, `the project was not made: ${madeProject.status} ${madeProject.body}`);
      projectId = json<{ id: string }>(madeProject).id;
      projects.made(projectId);
      const channel = json<{ general: { id: string } }>(await asOwner(`/api/projects/${projectId}/rooms`)).general;
      const posted = await asOwner(`/api/conversations/${channel.id}/messages`, { method: 'POST', body: { content: MESSAGE } });
      assert.ok(posted.status < 300, `the owner's message did not reach the channel: ${posted.status} ${posted.body}`);
      console.log(`  project ${projectId}, its channel ${channel.id} holding the owner's message`);
    });

    steps.dependent('invited', 'the owner invites an address from the project\'s People, which list it waiting, and root emails it the link', async () => {
      const { page } = pages().owners;
      const id = got(projectId, 'the project');
      await page.goto(`${devKoalaPage}/#/projects/${id}/people`);
      await filled(pages().owners, 'People\'s address box', page.getByLabel('Email address to invite'), EMAIL, settled(pages().owners));
      const asked = Date.now();
      await pressed(pages().owners, 'People\'s Invite', page.getByRole('button', { name: 'Invite' }), settled(pages().owners));
      await drawn(pages().owners, `the invite to ${EMAIL} waiting`, page.getByRole('button', { name: `Withdraw the invite to ${EMAIL}` }), settled(pages().owners));
      const notSent: Ended = async () => (await settled(pages().owners)()) ?? (
        (await page.getByText(/^The email did not go/).isVisible()) ? `People say the invite was not emailed: ${await page.getByText(/^The email did not go/).innerText()}` : undefined);
      const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: asked, subject: new RegExp(` invited you to ${NAME} on Koala$`), ended: notSent });
      link = /(\S+\/#\/join\?code=\S+)/.exec(mail)?.[1];
      assert.ok(link, `the invite email holds no link to join: ${mail}`);
      assert.equal(new URL(link).origin, ROOT, `the invite's link is not root's: ${link}`);
      nothingWentWrong(pages().owners, 'inviting');
      console.log(`  ${EMAIL} invited; the email in Mailpit carries ${shownUrl(link)}`);
    });

    steps.dependent('joins', 'the invited person opens the link, makes their account at root with it, and joins the project', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(got(link, 'the invite\'s link'));
      await drawn(watching, 'the invite naming the project', page.getByText(`Join ${NAME}`), settled(watching));
      await pressed(watching, 'Sign in or make your account', page.getByRole('button', { name: 'Sign in or make your account' }), settled(watching));
      const password = await drawn(watching, 'root\'s sign-up form, the invite filled in', page.getByLabel('Password'), settled(watching));
      assert.equal(await page.getByLabel('Email Address').inputValue(), EMAIL, 'root\'s sign-up form does not hold the invited address');
      await password.fill(PASSWORD);
      const asked = Date.now();
      await pressed(watching, 'Create Account', page.getByRole('button', { name: 'Create Account' }), settled(watching));
      const codeBox = await drawn(watching, 'root asking for the code it emailed', page.getByLabel('Code from the email'), settled(watching));
      await codeBox.fill(await codeFromMailpit(devMailpitApi, EMAIL, asked, settled(watching)));
      await pressed(watching, 'Verify', page.getByRole('button', { name: 'Verify' }), settled(watching));
      await pressed(watching, 'the invite again, now to join', page.getByRole('button', { name: 'Join' }), settled(watching));
      await drawn(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
      nothingWentWrong(watching, 'joining');
      console.log(`  ${EMAIL} has an account and is on ${NAME}`);
    });

    steps.dependent('sees-the-project', 'they open the project on the owner\'s Koala and see its board, its files and the owner\'s message, and nothing that is the owner\'s alone', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const id = got(projectId, 'the project');
      await pressed(watching, `the way into ${NAME}`, page.getByRole('link', { name: `Open ${NAME}` }), settled(watching));
      await reached(watching, 'the owner\'s Koala', (url) => url.origin === KOALA, settled(watching));
      const views = page.getByRole('tablist', { name: 'Project view' });
      await drawn(watching, 'the project\'s board', views.getByRole('tab', { name: 'Board' }), settled(watching));
      await seen(watching, 'the owner\'s message in the channel', page.getByText(MESSAGE), settled(watching));
      assert.deepEqual(await views.getByRole('tab').allInnerTexts(), ['Talk', 'Board', 'Files', 'People'], 'a collaborator is offered the owner\'s tabs');
      for (const owners of [/^Home/, /^Agents$/]) assert.equal(await page.getByRole('button', { name: owners }).count(), 0, `the sidebar offers ${owners} to a collaborator`);
      const me = await page.request.get(`${KOALA}/api/auth/me`);
      assert.deepEqual(((await me.json()) as { projects: unknown[] }).projects, [{ id, role: 'collaborator' }]);
      nothingWentWrong(watching, 'seeing the project');
      console.log('  the board, the files tab and the owner\'s message, and none of the owner\'s pages');
    });

    steps.dependent('sign-ins-told', 'the owner sees when and from where they signed in, and a sign-in of theirs from a browser root has not seen is emailed to them, not one from the browser it has', async () => {
      const owners = pages().owners;
      await owners.page.goto(`${devKoalaPage}/#/settings/people`);
      const signIns = owners.page.getByTestId('collaborator-sign-ins');
      await drawn(owners, `${EMAIL}'s sign-in among those of the people here`, signIns.getByText(new RegExp(`^${EMAIL} · `)).first(), settled(owners));
      nothingWentWrong(owners, 'reading the sign-ins of the people here');

      const before = await fetch(`${devMailpitApi}/api/v1/messages`).then((answer) => answer.json()) as { messages: Array<{ Subject: string; To: Array<{ Address: string }> }> };
      const NEW_BROWSER = 'Your Koala account was used in a new browser';
      assert.deepEqual(before.messages.filter((message) => message.Subject === NEW_BROWSER && message.To.some((to) => to.Address === EMAIL)), [], 'they were emailed about the browser they made their account in');

      const elsewhere = await watched(await got(browser, 'the browser').newContext(), process.env, appAddresses);
      try {
        const { page } = elsewhere;
        const asked = Date.now();
        await page.goto(`${devRootPage}/#/account`);
        await filled(elsewhere, 'root\'s sign-in form', page.getByLabel('Email Address'), EMAIL, settled(elsewhere));
        await page.getByLabel('Password').fill(PASSWORD);
        await pressed(elsewhere, 'root\'s Sign in', page.getByRole('button', { name: /^sign in$/i }), settled(elsewhere));
        const account = await drawn(elsewhere, 'the page of their account, where the email\'s link goes', page.getByTestId('account-page'), settled(elsewhere));
        await seen(elsewhere, 'the sign-in in its Security list', account.getByText('Your Koala account was signed in to from a browser it had not been used in before.').first(), settled(elsewhere));
        const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: asked, subject: NEW_BROWSER, ended: settled(elsewhere) });
        assert.ok(mail.includes(`${ROOT}/#/account`), `the email does not link to their account's page: ${mail}`);
        nothingWentWrong(elsewhere, 'signing in from a new browser');
      } finally {
        await watchingEnded(elsewhere);
        await elsewhere.page.context().close();
      }
      console.log(`  the owner sees ${EMAIL}'s sign-ins, and ${EMAIL} was emailed about the new browser`);
    });

    steps.dependent('straight-to-the-one', 'with exactly one thing shared and no Koala of their own, root\'s page sends them straight to it', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(devRootPage);
      await reached(watching, `${NAME} on the owner's Koala`, (url) => url.origin === KOALA, settled(watching));
      await drawn(watching, 'the project\'s board', page.getByRole('tablist', { name: 'Project view' }).getByRole('tab', { name: 'Board' }), settled(watching));
      nothingWentWrong(watching, 'going straight to the one project');
      console.log(`  root sent them straight on to ${NAME}`);
    });

    steps.dependent('author-names', 'each sees who wrote each message: the owner\'s address on the owner\'s message on their page, and theirs on the message they post on the owner\'s', async () => {
      const id = got(projectId, 'the project');
      const mine = pages().theirs;
      const ownerEmail = devOwnerSignIn().email;
      const theirChannel = mine.page.getByTestId('project-channel');
      await seen(mine, `the owner's address, ${ownerEmail}, on the owner's message`, theirChannel.getByText(ownerEmail).first(), settled(mine));
      await typedInChannel(mine, POSTED, settled(mine));
      await sent(mine, 'Send message', settled(mine));
      await seen(mine, 'their message in the channel', theirChannel.getByText(POSTED), settled(mine));
      const owners = pages().owners;
      await owners.page.goto(`${devKoalaPage}/#/projects/${id}`);
      const ownersChannel = owners.page.getByTestId('project-channel');
      await seen(owners, 'their message on the owner\'s page', ownersChannel.getByText(POSTED), settled(owners));
      await seen(owners, `their address, ${EMAIL}, on their message`, ownersChannel.getByText(EMAIL).first(), settled(owners));
      nothingWentWrong(mine, 'posting in the channel');
      nothingWentWrong(owners, 'reading the channel');
      console.log(`  ${ownerEmail} on the owner's message for them, ${EMAIL} on theirs for the owner`);
    });

    steps.dependent('reacts-and-changes', 'two people in one room: a reaction one adds shows on the other\'s open page; they change the words of their own message and then delete it, and the owner sees each; neither can change the other\'s', async () => {
      const mine = pages().theirs;
      const owners = pages().owners;
      const theirChannel = mine.page.getByTestId('project-channel');
      const ownersChannel = owners.page.getByTestId('project-channel');
      const rowOf = (channel: typeof theirChannel, words: string) => channel.getByTestId('chat-message').filter({ hasText: words });

      const ownersMessage = rowOf(theirChannel, MESSAGE);
      await (await drawn(mine, 'the owner\'s message, to react to', ownersMessage, settled(mine))).hover();
      await pressed(mine, 'Add a reaction, on the owner\'s message', ownersMessage.getByRole('button', { name: 'Add a reaction' }), settled(mine));
      await pressed(mine, 'the thumbs-up in the picker', mine.page.getByRole('group', { name: 'Pick a reaction' }).getByRole('button', { name: '👍' }), settled(mine));
      await seen(mine, 'their own reaction, marked as theirs', ownersMessage.getByRole('button', { name: '👍 1', pressed: true }), settled(mine));
      const onOwners = rowOf(ownersChannel, MESSAGE).getByRole('button', { name: '👍 1', pressed: false });
      await seen(owners, 'their reaction on the owner\'s open page, with no reload', onOwners, settled(owners));
      assert.equal(await onOwners.getAttribute('title'), `${EMAIL} reacted with 👍`, 'who the owner is told reacted');
      await pressed(owners, 'the same reaction, added by the owner', onOwners, settled(owners));
      await seen(mine, 'both reactions counted on their page', ownersMessage.getByRole('button', { name: '👍 2', pressed: true }), settled(mine));
      assert.equal(await ownersMessage.getByRole('button', { name: /Edit message|Delete message/ }).count(), 0, 'they are offered a change to the owner\'s message');
      assert.equal(await rowOf(ownersChannel, POSTED).getByRole('button', { name: /Edit message|Delete message/ }).count(), 0, 'the owner is offered a change to their message');

      const theirs = rowOf(theirChannel, POSTED);
      await (await drawn(mine, 'their own message, to change', theirs, settled(mine))).hover();
      await pressed(mine, 'Edit message, on their own', theirs.getByRole('button', { name: 'Edit message' }), settled(mine));
      await filled(mine, 'Your message, to change its words', mine.page.getByRole('textbox', { name: 'Your message' }), CHANGED, settled(mine));
      await pressed(mine, 'Save', mine.page.getByRole('button', { name: 'Save' }), settled(mine));
      await seen(owners, 'the changed words on the owner\'s page', ownersChannel.getByText(CHANGED), settled(owners));
      await seen(owners, 'the message marked as edited', rowOf(ownersChannel, CHANGED).getByTestId('message-edited'), settled(owners));

      const changed = rowOf(theirChannel, CHANGED);
      await (await seen(mine, 'the changed words on their own page', changed, settled(mine))).hover();
      await pressed(mine, 'Delete message, on their own', changed.getByRole('button', { name: 'Delete message' }), settled(mine));
      await pressed(mine, 'Delete, when asked', changed.getByRole('button', { name: 'Delete', exact: true }), settled(mine));
      await seen(owners, 'the line saying it was deleted, on the owner\'s page', ownersChannel.getByTestId('message-deleted'), settled(owners));
      assert.equal(await ownersChannel.getByText(CHANGED).count(), 0, 'the owner still reads the deleted words');
      nothingWentWrong(mine, 'reacting to, changing and deleting messages');
      nothingWentWrong(owners, 'seeing another person\'s reaction, change and deletion');
      console.log('  a reaction, a change of words and a deletion by one are seen by the other, on an open page');
    });

    steps.dependent('searches-and-kept', 'they search the project\'s talk for the owner\'s words and land on the message in its room, and read what Koala kept from the talk with whose words it came from', async () => {
      const id = got(projectId, 'the project');
      const mine = pages().theirs;
      const { page } = mine;
      const KEPT = `The card form is what the shop waits for, ${randomBytes(3).toString('hex')}.`;
      const channel = json<{ general: { id: string } }>(await asOwner(`/api/projects/${id}/rooms`)).general;
      const at = new Date().toISOString();
      const memory = `kept-${id}`;
      const db = await devKoalaDatabase();
      await db.init();
      try {
        await db.memory.saveMemory({ id: memory, ownerId: owner.id, projectId: id, scope: 'project', category: 'environment_facts', status: 'active', title: 'The card form', text: KEPT, createdAt: at, updatedAt: at, provenance: { talk: { conversationId: channel.id, by: [owner.id], at } } });
        await page.reload();
        const kept = page.getByRole('region', { name: 'Kept from the talk' }).getByRole('listitem').filter({ hasText: KEPT });
        await seen(mine, 'what Koala kept, naming the owner and the room', kept.filter({ hasText: devOwnerSignIn().email }).filter({ hasText: '# general' }), settled(mine));
        await pressed(mine, 'Search, in the room\'s head', page.getByRole('button', { name: 'Search this project’s talk' }), settled(mine));
        const search = page.getByRole('search');
        await filled(mine, 'What to look for', search.getByRole('searchbox', { name: 'What to look for' }), MESSAGE.toUpperCase(), settled(mine));
        await pressed(mine, 'Search', search.getByRole('button', { name: 'Search', exact: true }), settled(mine));
        await pressed(mine, 'the owner\'s message among what was found', search.getByRole('button').filter({ hasText: MESSAGE }), settled(mine));
        await seen(mine, 'the room at the message they looked for', page.getByTestId('project-channel').getByText('The message you looked for'), settled(mine));
      } finally {
        await db.memory.deleteMemory(memory);
        await db.close();
      }
      nothingWentWrong(mine, 'searching the talk and reading what was kept');
      console.log('  the owner\'s words found from the room\'s head, and what Koala kept shown with whose words it came from');
    });

    steps.dependent('works-the-backlog', 'they make an epic, turn points on, add two stories and set their points, and the owner\'s open board shows them; with points off nothing speaks of them', async () => {
      const id = got(projectId, 'the project');
      const mine = pages().theirs;
      const owners = pages().owners;
      const tree = `backlog-${id}`;
      const at = new Date().toISOString();
      const viewOf = (watching: Watched, name: string) => watching.page.getByRole('group', { name: 'View' }).getByRole('button', { name });
      const db = await devKoalaDatabase();
      await db.init();
      try {
        await db.projects.saveTree({ id: tree, ownerId: owner.id, name: 'The shop', type: ODOO_TREE_TYPE, projectIds: [id], createdAt: at, updatedAt: at });
        for (const watching of [mine, owners]) {
          await watching.page.goto(`${devKoalaPage}/#/projects/${id}/board`);
          await watching.page.reload();
        }
        const theirsWorkedBy = await drawn(mine, 'what works the project, on their board', mine.page.getByTestId('worked-by'), settled(mine));
        const ownersWorkedBy = await drawn(owners, 'what works the project, on the owner\'s board', owners.page.getByTestId('worked-by'), settled(owners));
        assert.equal(await theirsWorkedBy.textContent(), await ownersWorkedBy.textContent(), 'the two are told different things of what works the project');
        assert.equal(await theirsWorkedBy.getByRole('link').count(), 0, 'they are led to the owner\'s procedure editor');
        assert.equal(await ownersWorkedBy.getByRole('link').count(), 1, 'the owner is not led to the procedure');
        await pressed(mine, 'See its steps', mine.page.getByRole('button', { name: 'See its steps' }), settled(mine));
        await drawn(mine, 'that it has not been worked yet', mine.page.getByText('It has not been worked yet.'), settled(mine));
        const ownersProcedure = (await ownersWorkedBy.getByRole('link').getAttribute('href'))!.split('/').at(-1)!;
        assert.equal((await mine.page.request.get(`${KOALA}/api/procedures/${ownersProcedure}`)).status(), 403, 'they can read the owner\'s procedure itself');
        await pressed(mine, 'Epics', viewOf(mine, 'Epics'), settled(mine));
        const epic = mine.page.getByRole('form', { name: 'New epic' });
        await filled(mine, 'the new epic\'s name', epic.getByRole('textbox', { name: 'Epic' }), 'Paperwork', settled(mine));
        await pressed(mine, 'New epic', epic.getByRole('button', { name: 'New epic' }), settled(mine));
        await seen(mine, 'the epic they made', mine.page.getByRole('region', { name: 'Paperwork' }), settled(mine));
        await pressed(mine, 'Turn points on', mine.page.getByRole('button', { name: 'Turn points on' }), settled(mine));
        await pressed(mine, 'Backlog', viewOf(mine, 'Backlog'), settled(mine));
        for (const [title, points] of [['Invoice footer', '3'], ['Credit notes', '5']] as const) {
          const form = mine.page.getByRole('form', { name: 'Add a story' });
          await filled(mine, `the name of the story ${title}`, form.getByRole('textbox', { name: 'Story' }), title, settled(mine));
          await pressed(mine, `Add, for ${title}`, form.getByRole('button', { name: 'Add' }), settled(mine));
          const box = await seen(mine, `the points of ${title}`, mine.page.getByRole('textbox', { name: `Points of “${title}”` }), settled(mine));
          await box.fill(points);
          await box.press('Enter');
        }
        await seen(owners, 'their stories and points on the owner\'s open board, with no reload', owners.page.getByTestId('board-summary').getByText('0 of 8 points done'), settled(owners));
        await pressed(owners, 'Turn points off', owners.page.getByRole('button', { name: 'Turn points off' }), settled(owners));
        await seen(mine, 'the way to turn points on again, on their open page', mine.page.getByRole('button', { name: 'Turn points on' }), settled(mine));
        assert.equal(await mine.page.getByRole('textbox', { name: /^Points of/ }).count(), 0, 'points are still shown with points off');
      } finally {
        for (const branch of (await db.projects.getBranches()).filter((held) => held.treeId === tree)) {
          for (const leaf of (await db.projects.getLeaves()).filter((held) => held.branchId === branch.id)) await db.projects.deleteLeaf(leaf.id);
          await db.projects.deleteBranch(branch.id);
        }
        await db.projects.deleteTree(tree);
        await db.close();
      }
      nothingWentWrong(mine, 'working the backlog');
      nothingWentWrong(owners, 'watching the backlog change');
      console.log('  an epic, two stories and their points by a collaborator, seen by the owner, and none of the points once they are off');
    });

    const koalaScripted = async (rules: CheckScript['rules'], use: (scripted: ScriptedModelServer, unanswered: Ended) => Promise<void>): Promise<void> => {
      const db = await devKoalaDatabase();
      await db.init();
      const meshAddresses = (await db.machines.getLocalAgentDevices()).filter((device) => device.ownerId === owner.id && device.meshIp).map((device) => device.meshIp!);
      assert.equal(meshAddresses.length, 1, `the owner should have this computer as their one machine on the mesh, for the Koala to reach the scripted model on: ${JSON.stringify(meshAddresses)}`);
      const scripted = await serveScript({ rules }, { listen: '0.0.0.0', advertise: meshAddresses[0]! });
      const defaultBefore = json<{ defaultModelId: string | null }>(await asOwner('/api/models/default')).defaultModelId;
      let scriptedId: string | undefined;
      try {
        const added = await asOwner('/api/credentials/llm', { method: 'POST', body: { provider: 'custom', baseUrl: scripted.baseUrl, model: SCRIPTED_MODEL, apiKey: scripted.key } });
        assert.equal(added.status, 200, added.body);
        scriptedId = (await db.models.getModelEndpoints()).find((endpoint) => endpoint.ownerId === owner.id && endpoint.baseUrl === scripted.baseUrl)?.id;
        assert.ok(scriptedId, 'the scripted model is not among the owner\'s models');
        const chosen = await asOwner('/api/models/default', { method: 'PUT', body: { modelId: scriptedId } });
        assert.equal(chosen.status, 200, chosen.body);
        await use(scripted, async () => (scripted.misses().length ? `the scripted model had no answer for what Koala asked: ${scripted.misses().join(' / ')}` : undefined));
        assert.deepEqual(scripted.misses(), [], 'the scripted model had no answer for some of what Koala asked');
      } finally {
        const restored = await asOwner('/api/models/default', { method: 'PUT', body: { modelId: defaultBefore } });
        if (restored.status !== 200) console.log(`  the owner's default model could not be put back to ${defaultBefore}: ${restored.body}`);
        if (scriptedId) await db.models.deleteModelEndpoint(scriptedId);
        await scripted.close();
        await db.close();
      }
    };

    steps.dependent('asks-koala','they post with a file attached and ask Koala; a scripted model answers, and both see the answer in the channel', async () => {
      const { owners, theirs: mine } = pages();
      for (const watching of [owners, mine]) {
        await watching.page.goto(`${devKoalaPage}/#/projects/${got(projectId, 'the project')}`);
        await drawn(watching, 'the channel, in the project\'s Talk', channelOf(watching).getByPlaceholder(CHANNEL_BOX), settled(watching));
      }
      await koalaScripted([{ when: { asked: `${ASKED}[\\s\\S]*${NOTES}` }, reply: { say: ANSWER } }], async (scripted, unanswered) => {
        const channel = channelOf(mine);
        await channel.getByLabel('Files to attach').setInputFiles({ name: NOTES, mimeType: 'text/plain', buffer: Buffer.from('The card form takes the number, the expiry and the code.') });
        await seen(mine, `${NOTES} attached`, channel.getByRole('button', { name: `Remove ${NOTES}` }), settled(mine));
        await typedInChannel(mine, `@koala ${ASKED}`, settled(mine));
        await sent(mine, 'Send message, asking Koala', either(settled(mine), unanswered));
        await seen(mine, 'the scripted answer in the channel', channel.getByText(ANSWER), either(settled(mine), unanswered));
        await seen(pages().owners, 'the scripted answer on the owner\'s page', pages().owners.page.getByTestId('project-channel').getByText(ANSWER), either(settled(pages().owners), unanswered));
        nothingWentWrong(mine, 'asking Koala');
        nothingWentWrong(pages().owners, 'watching the collaborator\'s run');
        console.log(`  ${NOTES} went with the question, the scripted model answered ${scripted.answered().length} requests and played the memory keeper ${scripted.keeperTurns()} times, and both pages show the answer`);
      });
    });

    steps.dependent('approves-a-design', 'they ask Koala how the card form could look; it shows two options on a card, they open one in its locked frame and approve it, and the owner\'s open room says who did', async () => {
      const id = got(projectId, 'the project');
      const mine = pages().theirs;
      const owners = pages().owners;
      const page = (name: string, colour: string) => ({ name, html: `<!DOCTYPE html><html><head><style>h1{color:${colour}}</style></head><body><h1>${name}</h1><a href="/api/auth/me">Me</a><script>document.body.innerHTML = 'the script ran'</script></body></html>` });
      const rules: CheckScript['rules'] = [
        { when: { asked: LOOKS, notCalled: ['show_design'] }, reply: { call: [{ tool: 'show_design', arguments: { title: DESIGN, options: [{ name: 'Green', pages: [page('Pay by card', 'green'), page('Paid', 'green')] }, { name: 'Blue', pages: [page('Pay by card', 'blue')] }] } }] } },
        { when: { asked: LOOKS, called: ['show_design'] }, reply: { say: SHOWN } },
      ];
      await koalaScripted(rules, async (_scripted, unanswered) => {
        await typedInChannel(mine, `@koala ${LOOKS}`, settled(mine));
        await sent(mine, 'Send message, asking how it could look', either(settled(mine), unanswered));
        await seen(mine, 'Koala saying the options are on the card', channelOf(mine).getByText(SHOWN), either(settled(mine), unanswered));
      });
      const cardOn = (watching: Watched) => watching.page.getByTestId('project-channel').getByRole('region', { name: `Design ${DESIGN}` });
      const card = await seen(mine, 'the design\'s card', cardOn(mine), settled(mine));
      await seen(owners, 'the card in the owner\'s open room, with no reload', cardOn(owners), settled(owners));

      await pressed(mine, 'Open, on Green', card.getByRole('button', { name: 'Open Green' }), settled(mine));
      const viewer = mine.page.getByRole('dialog', { name: DESIGN });
      const inFrame = viewer.frameLocator('iframe');
      await seen(mine, 'the first page in its frame', inFrame.getByRole('heading', { name: 'Pay by card' }), settledBeneath(mine));
      assert.equal(await inFrame.getByText('the script ran').count(), 0, 'the design\'s script ran');
      assert.equal(await inFrame.locator('a[href]').count(), 0, 'the design holds an address');
      await pressed(mine, 'Next page', viewer.getByRole('button', { name: 'Next page' }), settledBeneath(mine));
      await seen(mine, 'the second page', inFrame.getByRole('heading', { name: 'Paid' }), settledBeneath(mine));
      await pressed(mine, 'Phone', viewer.getByRole('button', { name: 'Phone' }), settledBeneath(mine));
      await pressed(mine, 'Close', viewer.getByRole('button', { name: 'Close' }), settledBeneath(mine));

      await card.getByRole('radio', { name: 'Green' }).check();
      await pressed(mine, 'Approve this design', card.getByRole('button', { name: 'Approve this design' }), settled(mine));
      await seen(mine, 'who approved it, on the card', card.getByTestId('design-approved').filter({ hasText: 'Green, approved by you' }), settled(mine));
      await seen(owners, 'who approved it, on the owner\'s open card', cardOn(owners).getByTestId('design-approved').filter({ hasText: `Green, approved by ${EMAIL}` }), settled(owners));
      await seen(owners, 'the room told who approved it', owners.page.getByTestId('project-channel').getByTestId('chat-notice').filter({ hasText: `${EMAIL} approved “${DESIGN}”, Green.` }), settled(owners));
      const listed = await mine.page.request.get(`${KOALA}/api/projects/${id}/designs`);
      designId = ((await listed.json()) as { designs: Array<{ id: string; title: string }> }).designs.find((design) => design.title === DESIGN)?.id;
      nothingWentWrong(mine, 'approving a design');
      nothingWentWrong(owners, 'watching a design being approved');
      console.log('  two options on a card, one opened with its script gone and approved by a collaborator, and the owner\'s open room says so');
    });

    steps.dependent('changes-a-design', 'they open the design again, retype its heading and colour it by hand, and save it: a second version by them beside Koala\'s, the approval still on the first, and the owner\'s open room says which page changed', async () => {
      const mine = pages().theirs;
      const owners = pages().owners;
      const at = `${KOALA}/api/projects/${got(projectId, 'the project')}/designs`;
      const cardOn = (watching: Watched) => watching.page.getByTestId('project-channel').getByRole('region', { name: `Design ${DESIGN}` });
      await pressed(mine, 'Open, on Green', cardOn(mine).getByRole('button', { name: 'Open Green' }), settled(mine));
      const viewer = mine.page.getByRole('dialog', { name: DESIGN });
      await pressed(mine, 'Edit', viewer.getByRole('button', { name: 'Edit' }), settledBeneath(mine));
      const heading = viewer.getByTestId('page-editor').frameLocator('iframe.gjs-frame').getByRole('heading', { name: 'Pay by card' });
      await seen(mine, 'the page in the editor', heading, settledBeneath(mine));
      await heading.dblclick();
      await mine.page.keyboard.press('Control+a');
      await mine.page.keyboard.type('Pay now');
      await filled(mine, 'Text colour, for the heading they picked', viewer.getByLabel('Text colour'), '#cc0000', settledBeneath(mine));
      await seen(mine, 'the changes said not to be saved', viewer.getByText('Your changes are not saved yet.'), settledBeneath(mine));
      await pressed(mine, 'Save as a new version', viewer.getByRole('button', { name: 'Save as a new version' }), settledBeneath(mine));
      await seen(mine, 'the new version on the card', cardOn(mine).getByText('Green, version 2', { exact: true }), settled(mine));
      await seen(owners, 'the room told which page changed', owners.page.getByTestId('project-channel').getByTestId('chat-notice').filter({ hasText: `${EMAIL} changed “${DESIGN}”, Green: Pay by card. It is kept as version 2, beside every earlier one.` }), settled(owners));
      const listed = ((await (await mine.page.request.get(at)).json()) as { designs: Array<{ id: string; approval?: { version: number }; options: Array<{ id: string; versions: Array<{ by: string }> }> }> }).designs.find((design) => design.id === designId);
      assert.deepEqual([listed?.approval?.version, listed?.options[0]?.versions.map((version) => version.by)], [1, ['Koala', 'You']], 'who made which version, and which one is approved');
      const kept = await mine.page.request.get(`${at}/${got(designId, 'the design')}/pages?option=${listed!.options[0]!.id}&version=2`);
      const [first] = ((await kept.json()) as { pages: Array<{ html: string }> }).pages;
      assert.match(first!.html, /<h1 style="color:#cc0000;">Pay now<\/h1>/, 'the page kept is not the page drawn');
      nothingWentWrong(mine, 'changing a design by hand');
      nothingWentWrong(owners, 'watching a design being changed');
      console.log('  a page retyped and coloured by hand, kept as version 2 beside Koala\'s, the approval still on version 1, and the owner\'s open room says so');
    });

    steps.dependent('refused-home','Home is refused them: they are told why, back on the projects they are on, and the Koala answers 403 for Home and for what is broken', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      await page.goto(`${devKoalaPage}/#/home`);
      await seen(watching, 'why they are back on their projects', page.getByText('/home is only for this Koala\'s owner; here are the projects you are on.'), settled(watching));
      assert.match(new URL(page.url()).hash, /^#\/projects/, `the page stayed at ${shownUrl(page.url())}`);
      for (const owners of ['/api/home', '/api/infrastructure']) {
        const asked = await page.request.get(`${KOALA}${owners}`);
        assert.equal(asked.status(), 403, `the Koala answered a collaborator's ${owners} ${asked.status()}`);
      }
      console.log('  told why, on Projects, and the Koala answers 403');
    });

    steps.dependent('unread-clears', 'the owner names them in the channel while they are on their projects: the count shows on the row and in the menu, the room says what they missed, and the count goes once they have read it', async () => {
      const { owners, theirs } = pages();
      const NAMED = `@${EMAIL} is the card form ready?`;
      await typedInChannel(owners, NAMED, settled(owners));
      await sent(owners, 'Send message, naming them', settled(owners));
      const row = theirs.page.getByRole('region', { name: 'Projects' }).getByRole('button', { name: /1 names you/ });
      await seen(theirs, 'the count on the project\'s row, with no reload', row, settled(theirs));
      await seen(theirs, 'the message on the row, as the last thing said', row.getByTestId('last-said').filter({ hasText: NAMED }), settled(theirs));
      const menu = theirs.page.getByRole('navigation', { name: 'Main' });
      const naming = theirs.page.getByLabel(/names you/);
      await seen(theirs, 'the count in the menu', menu.filter({ has: naming }), settled(theirs));
      await pressed(theirs, 'the project\'s row', row, settled(theirs));
      const line = theirs.page.getByTestId('project-channel').getByTestId('since-last-here');
      await seen(theirs, 'the line saying what they missed', line, settled(theirs));
      await seen(theirs, 'the way to be caught up, which their role has', line.getByRole('button', { name: 'Ask Koala to catch me up' }), settled(theirs));
      await seen(theirs, 'the menu with the count gone', menu.filter({ hasNot: naming }), settled(theirs));
      const talk = json<{ projects: Array<{ id: string; unread: number; lastRoom?: { room: string } }> }>({ body: await (await theirs.page.request.get(`${KOALA}/api/talk`)).text() });
      const [read] = talk.projects.filter((project) => project.id === got(projectId, 'the project'));
      assert.equal(read?.unread, 0, 'the Koala still counts messages they have read');
      assert.equal(read?.lastRoom?.room, 'general', 'the room they were last in');
      nothingWentWrong(theirs, 'reading what they missed');
      nothingWentWrong(owners, 'naming someone in the channel');
      console.log('  counted on the row and in the menu, said in the room, and gone once read');
    });

    steps.dependent('here-and-typing', 'both have the project open: each sees the other here now, the owner sees them typing and that they stopped', async () => {
      const { owners, theirs } = pages();
      for (const [who, at] of [['the owner\'s', owners], ['their', theirs]] as const) {
        await seen(at, `them here now on ${who} page`, at.page.getByRole('list', { name: 'Here now' }).getByRole('listitem').filter({ hasText: EMAIL }), settled(at));
      }
      const box = theirs.page.getByTestId('project-channel').getByPlaceholder(CHANNEL_BOX);
      await box.fill('about the card form');
      const typing = owners.page.getByTestId('project-channel').getByTestId('typing').filter({ hasText: `${EMAIL} is typing…` });
      await seen(owners, 'that they are typing', typing, settled(owners));
      await box.fill('');
      await seen(owners, 'the channel with nobody typing', owners.page.getByTestId('project-channel').filter({ hasNot: owners.page.getByTestId('typing') }), settled(owners));
      nothingWentWrong(theirs, 'having the project open');
      nothingWentWrong(owners, 'seeing who is here');
      console.log('  here now on both pages, and typing seen as it started and stopped');
    });

    const DOT = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
    const postedAndPlaying = async (name: string) => {
      const { owners, theirs } = pages();
      const channel = theirs.page.getByTestId('project-channel');
      await seen(theirs, `${name} attached`, channel.getByRole('button', { name: `Remove ${name}`, exact: true }), settled(theirs));
      await sent(theirs, 'Send message, posting a gif', settled(theirs));
      for (const [who, at] of [['their', theirs], ['the owner\'s', owners]] as const) {
        const gif = await seen(at, `the gif in the channel on ${who} page`, at.page.getByTestId('project-channel').getByRole('img', { name, exact: true }), settled(at));
        const shown = await gif.evaluate(async (img) => { const picture = img as unknown as { decode(): Promise<void>; naturalWidth: number; src: string; baseURI: string }; await picture.decode(); return { width: picture.naturalWidth, from: new URL(picture.src).origin, page: new URL(picture.baseURI).origin }; });
        assert.equal(shown.width, 1, `the gif is not drawn on ${who} page`);
        assert.equal(shown.from, shown.page, `the gif on ${who} page comes from ${shown.from}`);
        nothingWentWrong(at, 'seeing the gif');
      }
    };

    steps.dependent('gif-plays','they post a gif; both see it in place in the channel, from the owner\'s own Koala', async () => {
      const GIF = `party-${Date.now()}.gif`;
      await pages().theirs.page.getByTestId('project-channel').getByLabel('Files to attach').setInputFiles({ name: GIF, mimeType: 'image/gif', buffer: DOT });
      await postedAndPlaying(GIF);
    });

    steps.dependent('uploads-a-gif', 'they upload a gif of their own from the gif picker and post it, post it again from Your gifs, and take it off that list; both messages keep playing for both', async () => {
      const at = Date.now();
      const GIF = `wave-${at}.gif`;
      const own = Buffer.from(DOT);
      own.writeUIntBE(at % 2 ** 24, 13, 3);
      const { theirs } = pages();
      const channel = theirs.page.getByTestId('project-channel');
      const picker = channel.getByRole('group', { name: 'Pick a gif' });
      const openOrClose = () => pressed(theirs, 'Add a gif', channel.getByRole('button', { name: 'Add a gif' }), settled(theirs));
      await openOrClose();
      await drawn(theirs, 'how large a gif may be', picker.getByText('Up to 25.0 MB'), settled(theirs));
      await picker.getByLabel('A gif to upload').setInputFiles({ name: GIF, mimeType: 'image/gif', buffer: own });
      await postedAndPlaying(GIF);
      await openOrClose();
      await pressed(theirs, `${GIF} from Your gifs`, picker.getByRole('button', { name: `Post ${GIF}` }), settled(theirs));
      await postedAndPlaying(`wave-${at} (2).gif`);
      await openOrClose();
      await pressed(theirs, `taking ${GIF} off Your gifs`, picker.getByRole('button', { name: `Remove ${GIF} from your gifs` }), settled(theirs));
      await seen(theirs, 'Your gifs without it', channel.filter({ hasNot: theirs.page.getByRole('button', { name: `Post ${GIF}` }) }), settled(theirs));
      const kept = await theirs.page.request.get(new URL(await channel.getByRole('img', { name: GIF, exact: true }).getAttribute('src') ?? '', theirs.page.url()).toString());
      assert.equal(kept.status(), 200, `the gif posted before it left Your gifs answers ${kept.status()}`);
      await openOrClose();
      nothingWentWrong(theirs, 'taking a gif off the list');
    });

    steps.dependent('sees-builds','their default role lets them see the project\'s builds and what is live, and not build it or put a build live', async () => {
      const id = got(projectId, 'the project');
      const { page } = pages().theirs;
      const listed = await page.request.get(`${KOALA}/api/projects`);
      assert.equal(listed.status(), 200, `the Koala answered a collaborator's projects ${listed.status()}`);
      const theirs = ((await listed.json()) as Array<{ id: string; can?: string[] }>).find((project) => project.id === id);
      assert.deepEqual(theirs?.can, ['see', 'message', 'ask', 'work', 'see-builds', 'approve-designs'], `what the Koala says they may do on ${id}`);
      for (const path of [`/api/projects/${id}/releases`, `/api/projects/${id}/runs`]) {
        const seenThere = await page.request.get(`${KOALA}${path}`);
        assert.equal(seenThere.status(), 200, `the Koala answered a collaborator's ${path} ${seenThere.status()}: ${await seenThere.text()}`);
      }
      console.log('  builds and releases are theirs to see; building and putting live are not among what they may do');
    });

    steps.dependent('role-changed', 'the owner makes a Builder role in Roles and gives it to them in People; the Koala page they have open may build at once, with no new sign-in', async () => {
      const id = got(projectId, 'the project');
      const owners = pages().owners;
      const { page } = owners;
      await page.goto(`${devKoalaPage}/#/projects/${id}/people`);
      await pressed(owners, 'Roles\' way to add a role', page.getByRole('button', { name: 'Add a role' }), settled(owners));
      await filled(owners, 'the new role\'s name', page.getByLabel('Name of the new role'), 'Builder', settled(owners));
      const builder = page.getByRole('group', { name: 'Builder' });
      for (const may of ['Write in it', 'Ask Koala in it', 'Work on its board and plans', 'See its builds and what is live', 'Build it']) await builder.getByRole('checkbox', { name: may }).check();
      await pressed(owners, 'Save the roles', page.getByRole('button', { name: 'Save the roles' }), settled(owners));
      await drawn(owners, 'the roles saved', page.getByText('Saved.'), settled(owners));
      await (await drawn(owners, `${EMAIL}'s role in People`, page.getByRole('combobox', { name: `Role of ${EMAIL}` }), settled(owners))).selectOption({ label: 'Builder' });

      const watching = pages().theirs;
      const sessionBefore = (await watching.page.context().cookies(KOALA)).find((cookie) => cookie.name.endsWith('koala_sid'))?.value;
      assert.ok(sessionBefore, 'their browser holds no session on the Koala');
      await until('their open session on the Koala letting them build', async () => {
        const listed = await watching.page.request.get(`${KOALA}/api/projects`);
        const can = ((await listed.json()) as Array<{ id: string; can?: string[] }>).find((project) => project.id === id)?.can ?? [];
        return can.includes('build') ? true : waiting(`the Koala says they may ${can.join(', ')}`);
      }, either(settled(owners), settled(watching)));
      const sessionAfter = (await watching.page.context().cookies(KOALA)).find((cookie) => cookie.name.endsWith('koala_sid'))?.value;
      assert.equal(sessionAfter, sessionBefore, 'they were signed in to the Koala again to hold their new role');

      const db = await devKoalaDatabase();
      await db.init();
      const at = new Date().toISOString();
      const board = { tree: `${id}-board`, branch: `${id}-board-feature`, leaf: `${id}-board-story` };
      try {
        await db.projects.saveTree({ id: board.tree, ownerId: owner.id, name: 'Board', type: 'api-service', projectIds: [id], createdAt: at, updatedAt: at });
        await db.projects.saveBranch({ id: board.branch, ownerId: owner.id, treeId: board.tree, title: 'A feature', createdAt: at, updatedAt: at });
        await db.projects.saveLeaf({ id: board.leaf, ownerId: owner.id, branchId: board.branch, title: 'A ready story', status: 'pending', createdAt: at, updatedAt: at });
        await watching.page.goto(`${devKoalaPage}/#/projects/${id}/board`);
        await seen(watching, 'the board offering a Builder to work the ready story', watching.page.getByTestId('project-strip').getByRole('button', { name: /Work them/ }), settled(watching));
      } finally {
        await db.projects.deleteLeaf(board.leaf);
        await db.projects.deleteBranch(board.branch);
        await db.projects.deleteTree(board.tree);
        await db.close();
      }
      nothingWentWrong(owners, 'giving them a role');
      nothingWentWrong(watching, 'being given a role');
      console.log('  Builder (write, ask Koala, work the board, see builds, build) made and given; their open session may build, in the same session, and their board offers to work its ready story');
    });

    steps.dependent('design-refused-by-role', 'as a Builder, whose role does not approve designs, they still open the design, are told their role only comments, and the Koala refuses their approval', async () => {
      const id = got(projectId, 'the project');
      const design = got(designId, 'the design they approved');
      const watching = pages().theirs;
      const { page } = watching;
      const at = `${KOALA}/api/projects/${id}/designs/${design}`;
      const opened = await page.request.get(`${at}/pages?option=o2&version=1`);
      assert.equal(opened.status(), 200, `the Koala answered a Builder's opening of the design ${opened.status()}`);
      const refused = await page.request.post(`${at}/approval`, { data: { option: 'o2', version: 1 } });
      assert.equal(refused.status(), 403, `the Koala answered a Builder's approval ${refused.status()}: ${await refused.text()}`);
      assert.deepEqual(await refused.json(), { error: 'Your role on this project does not let you approve its designs.' });
      await page.goto(`${devKoalaPage}/#/projects/${id}/people`);
      await seen(watching, 'People saying their role comments on designs', page.getByText('Your role on this project can comment on designs, not approve them.'), settled(watching));
      console.log('  the pages open for a Builder, the approval is refused, and People says why');
    });

    steps.dependent('builds-by-role','given a role without builds, they see no release notice in the room and are told so in People; given Builder back, they see it', async () => {
      const id = got(projectId, 'the project');
      const owners = pages().owners;
      const watching = pages().theirs;
      const LIVE = `${NAME} abcdef12 is live.`;
      const ABOUT_BUILDS = `${NAME} abcdef12 passed and went live.`;
      const channel = json<{ general: { id: string } }>(await asOwner(`/api/projects/${id}/rooms`)).general;
      const db = await devKoalaDatabase();
      await db.init();
      try {
        const at = new Date().toISOString();
        const key = `release-live:${id}:builds-by-role`;
        const placed = await db.engine.appendNotice(owner.id, channel.id, { role: 'notice', author: { kind: 'platform' }, content: LIVE, at, notice: { key, kind: 'release-live', text: LIVE, refs: { projectId: id }, actions: [] } });
        assert.ok(placed, 'the release notice was not written to the room');
        const turn = { ownerId: owner.id, conversationId: channel.id, runId: `builds-by-role-${id}` };
        await db.engine.saveRunGrant({ id: `grant-${turn.runId}`, ownerId: owner.id, personId: owner.id, runId: turn.runId, principal: { kind: 'person', id: owner.id, claims: [{ role: 'person' }] }, scope: { conversationId: channel.id }, startedBy: 'person', state: 'live', issuedAt: at, aboutBuilds: true });
        await db.engine.openTurn({ ...turn, message: 'did the build pass?', now: at });
        await db.engine.closeTurn({ ...turn, now: at, reply: { author: { kind: 'agent', slug: 'koala' }, content: ABOUT_BUILDS, at } });
      } finally {
        await db.close();
      }
      const kindsTheyRead = async (): Promise<string[]> => {
        const read = await watching.page.request.get(`${KOALA}/api/conversations/${channel.id}`);
        assert.equal(read.status(), 200, `the Koala answered their read of the room ${read.status()}`);
        return ((await read.json()) as { messages: { notice?: { kind: string } }[] }).messages.flatMap((message) => (message.notice ? [message.notice.kind] : []));
      };
      await watching.page.goto(`${devKoalaPage}/#/projects/${id}`);
      await seen(watching, 'the release notice in the room, as a Builder', watching.page.getByTestId('project-channel').getByText(LIVE), settled(watching));
      await seen(watching, 'Koala\'s answer about the build, as a Builder', watching.page.getByTestId('project-channel').getByText(ABOUT_BUILDS), settled(watching));

      await owners.page.goto(`${devKoalaPage}/#/projects/${id}/people`);
      await pressed(owners, 'Roles\' way to add a role', owners.page.getByRole('button', { name: 'Add a role' }), settled(owners));
      await filled(owners, 'the new role\'s name', owners.page.getByLabel('Name of the new role'), 'Reviewer', settled(owners));
      const reviewer = owners.page.getByRole('group', { name: 'Reviewer' });
      for (const may of ['Write in it', 'Ask Koala in it']) await reviewer.getByRole('checkbox', { name: may }).check();
      await pressed(owners, 'Save the roles', owners.page.getByRole('button', { name: 'Save the roles' }), settled(owners));
      await drawn(owners, 'the roles saved', owners.page.getByText('Saved.'), settled(owners));
      await owners.page.getByRole('combobox', { name: `Role of ${EMAIL}` }).selectOption({ label: 'Reviewer' });

      await until('the room leaving the release notice out for a Reviewer', async () => {
        const kinds = await kindsTheyRead();
        return kinds.includes('release-live') ? waiting(`they still read ${kinds.join(', ')}`) : true;
      }, either(settled(owners), settled(watching)));
      await watching.page.goto(`${devKoalaPage}/#/projects/${id}/people`);
      await seen(watching, 'People saying their role leaves builds out', watching.page.getByTestId('builds-left-out'), settled(watching));
      await watching.page.goto(`${devKoalaPage}/#/projects/${id}`);
      await seen(watching, 'the owner\'s message in the room', watching.page.getByTestId('project-channel').getByText(MESSAGE), settled(watching));
      assert.equal(await watching.page.getByTestId('project-channel').getByText(LIVE).count(), 0, 'a Reviewer sees the release notice in the room');
      await seen(watching, 'that Koala answered about builds, in place of its answer', watching.page.getByTestId('project-channel').getByTestId('message-hidden').first(), settled(watching));
      assert.equal(await watching.page.getByTestId('project-channel').getByText(ABOUT_BUILDS).count(), 0, 'a Reviewer sees Koala\'s answer about the build');

      await owners.page.getByRole('combobox', { name: `Role of ${EMAIL}` }).selectOption({ label: 'Builder' });
      await until('the room showing the release notice to a Builder again', async () => {
        const kinds = await kindsTheyRead();
        return kinds.includes('release-live') ? true : waiting('they read no release notice yet');
      }, either(settled(owners), settled(watching)));
      nothingWentWrong(owners, 'changing their role to one without builds and back');
      nothingWentWrong(watching, 'reading the room without builds');
      console.log('  as a Reviewer the room held no release notice and People said why; as a Builder again it does');
    });

    steps.dependent('second-project','added to a second project while signed in, they see it on the Koala page they have open, with no new sign-in', async () => {
      const made = await asOwner('/api/projects', { method: 'POST', body: { name: SECOND, giteaRepo: SECOND, createRepo: true } });
      assert.ok(made.status < 300, `the second project was not made: ${made.status} ${made.body}`);
      secondId = json<{ id: string }>(made).id;
      projects.made(secondId);
      const { page } = pages().owners;
      await page.goto(`${devKoalaPage}/#/projects/${secondId}/people`);
      await filled(pages().owners, 'People\'s address box on the second project', page.getByLabel('Email address to invite'), EMAIL, settled(pages().owners));
      const asked = Date.now();
      await pressed(pages().owners, 'People\'s Invite on the second project', page.getByRole('button', { name: 'Invite' }), settled(pages().owners));
      const mail = await mailFromMailpit(devMailpitApi, { email: EMAIL, after: asked, subject: new RegExp(` invited you to ${SECOND} on Koala$`), ended: settled(pages().owners) });
      const secondLink = /(\S+\/#\/join\?code=\S+)/.exec(mail)?.[1];
      assert.ok(secondLink, `the second invite email holds no link to join: ${mail}`);

      const watching = pages().theirs;
      const koalaPage = watching.page;
      const sessionBefore = (await koalaPage.context().cookies(KOALA)).find((cookie) => cookie.name.endsWith('koala_sid'))?.value;
      assert.ok(sessionBefore, 'their browser holds no session on the Koala');
      const joining = await watched(koalaPage.context(), process.env, appAddresses);
      try {
        await joining.page.goto(secondLink);
        await drawn(joining, 'the second invite naming its project', joining.page.getByText(`Join ${SECOND}`), settled(joining));
        await pressed(joining, 'the second invite, to join', joining.page.getByRole('button', { name: 'Join' }), settled(joining));
        await drawn(joining, `the way into ${SECOND}`, joining.page.getByRole('link', { name: `Open ${SECOND}` }), settled(joining));
        nothingWentWrong(joining, 'joining the second project');
      } finally {
        await watchingEnded(joining);
        await joining.page.close();
      }

      await koalaPage.goto(`${devKoalaPage}/#/projects`);
      await seen(watching, `${SECOND} on the Koala page they had open`, koalaPage.getByText(SECOND).first(), settled(watching));
      const me = await koalaPage.request.get(`${KOALA}/api/auth/me`);
      assert.deepEqual(new Set(((await me.json()) as { projects: Array<{ id: string }> }).projects.map((project) => project.id)), new Set([got(projectId, 'the project'), secondId]));
      const sessionAfter = (await koalaPage.context().cookies(KOALA)).find((cookie) => cookie.name.endsWith('koala_sid'))?.value;
      assert.equal(sessionAfter, sessionBefore, 'they were signed in to the Koala again to see the second project');
      nothingWentWrong(watching, 'seeing the second project');
      console.log(`  ${SECOND} shows on their open Koala page in the same session`);
    });

    steps.dependent('odoo-released', 'the owner drops the Odoo starter on the project\'s repository, its Odoo goes live, and the owner\'s Open app gives it an address of its own on this machine', async () => {
      const id = got(projectId, 'the project');
      const registryHost = (await devKoalaEnv()).REGISTRY_PULL_HOST;
      assert.ok(registryHost, 'your Koala names no REGISTRY_PULL_HOST for its images');
      const starter = renderStarterFiles(ODOO_ADDONS_FILES, { projectName: NAME, registryHost, ...ODOO_VERSION });
      const dropped = await fetch(`${devKoalaApi}/api/projects/${id}/files/drop`, {
        method: 'POST',
        headers: { 'content-type': DROP_TYPE, cookie: owner.cookie },
        body: dropBody({ dir: '', message: 'Scaffold the Odoo project' }, starter.map((file) => ({ path: file.path, bytes: Buffer.from(file.content) }))),
      });
      assert.equal(dropped.status, 201, `the starter was not dropped on the repository: ${dropped.status} ${await dropped.text()}`);
      const releaseFailed: Ended = async () => {
        const failed = json<{ releases: Array<{ state: string; reason?: string }> }>(await asOwner(`/api/projects/${id}/releases`)).releases.find((release) => release.state === 'failed');
        if (failed) return `the project's release failed: ${failed.reason ?? 'no reason given'}`;
        const app = json<Array<{ gitappProjectId?: string; signInStatus?: string; signInReason?: string }>>(await asOwner('/api/deployments')).find((dep) => dep.gitappProjectId === id);
        return app?.signInStatus === 'failed' ? `the project's Odoo sign-in failed: ${app.signInReason ?? 'no reason given'}` : undefined;
      };
      const isLive = async (): Promise<boolean> => json<{ releases: Array<{ state: string }> }>(await asOwner(`/api/projects/${id}/releases`)).releases.some((release) => release.state === 'live');
      const owners = pages().owners;
      await until('the project\'s Odoo live and running', async () => {
        const live = await isLive();
        const app = json<{ app: { status: string } | null }>(await asOwner(`/api/projects/${id}/app`)).app;
        return live && app?.status === 'running' ? true : waiting(`live: ${live}, the app: ${JSON.stringify(app)}`);
      }, either(releaseFailed, settled(owners)));

      await owners.page.goto(`${devKoalaPage}/#/projects/${id}/board`);
      await pressed(owners, 'the project\'s Open app', owners.page.getByRole('button', { name: 'Open app' }), either(releaseFailed, settled(owners)));
      const answered = owners.page.waitForResponse((response) => new URL(response.url()).pathname === `/api/projects/${id}/app/open` && response.request().method() === 'POST', { timeout: 0 });
      await pressed(owners, 'Open app\'s expose on this machine', owners.page.getByRole('menuitem', { name: /Expose on this machine and open/ }), either(releaseFailed, settled(owners)));
      const opened = await answered;
      assert.equal(opened.status(), 200, `Open app answered ${opened.status()}: ${await opened.text()}`);
      for (const tab of owners.page.context().pages()) if (tab !== owners.page) await tab.close();

      type AppRecord = { gitappProjectId?: string; localExposureUrl?: string; publicExposureUrl?: string; signInStatus?: string; signInReason?: string };
      const appRecord = async (): Promise<AppRecord | undefined> => json<AppRecord[]>(await asOwner('/api/deployments')).find((dep) => dep.gitappProjectId === id);
      const signInNeverFollowed: Ended = async () => {
        const app = await appRecord();
        return (app?.publicExposureUrl ?? app?.localExposureUrl) && app?.signInStatus === 'waiting' && app.signInReason === NO_ADDRESS_YET
          ? `the project's Odoo has an address, yet its sign-in still says: ${NO_ADDRESS_YET}`
          : undefined;
      };
      odooAt = await until('the project\'s Odoo live at an address with its sign-in applied', async () => {
        const live = await isLive();
        const app = await appRecord();
        const address = app?.publicExposureUrl ?? app?.localExposureUrl;
        return live && address && app?.signInStatus === 'applied' ? new URL(address).origin : waiting(`live: ${live}, the app: ${JSON.stringify(app ?? null)}`);
      }, either(releaseFailed, signInNeverFollowed, settled(owners)));
      appAddresses.add(odooAt);
      console.log(`  the project's Odoo is live at ${odooAt} with its sign-in through root applied`);
    });

    steps.dependent('lands-in-odoo', 'they open the project\'s Odoo and land in it as themselves, its admin by default, with no second sign-in', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(odooAt, 'the project\'s Odoo address');
      await page.goto(`${at}/web/login`);
      await reached(watching, 'their page inside the project\'s Odoo', (url) => url.origin === at && /^\/(odoo|web)(\/|$)/.test(url.pathname) && !url.searchParams.has('oauth_error'), settled(watching));
      const info = await page.request.post(`${at}/web/session/get_session_info`, { data: { jsonrpc: '2.0', method: 'call', params: {} } });
      const session = ((await info.json()) as { result?: { username?: string; is_system?: boolean; is_internal_user?: boolean } }).result;
      assert.equal(session?.username, EMAIL, `Odoo signed them in as ${JSON.stringify(session?.username)}`);
      assert.equal(session?.is_system, true, 'Odoo did not make them its admin, the role a project\'s people hold on its app by default');
      nothingWentWrong(watching, 'landing in the project\'s Odoo');
      console.log(`  they are in the project's Odoo as ${EMAIL}, its admin`);
    });

    steps.dependent('launcher', 'with more than one thing shared, root\'s page is their launcher: both projects and the project\'s Odoo under the owner\'s Koala, each opening where it lives', async () => {
      const watching = pages().theirs;
      const { page } = watching;
      const at = got(odooAt, 'the project\'s Odoo address');
      await page.goto(devRootPage);
      const koala = await drawn(watching, 'the owner\'s Koala on the launcher', page.getByRole('group', { name: `${devOwnerSignIn().email}'s Koala` }), settled(watching));
      for (const name of [NAME, SECOND]) await drawn(watching, `the way into ${name}`, koala.getByRole('link', { name: `Open ${name}` }), settled(watching));
      const hrefs = (await Promise.all((await koala.getByRole('link').all()).map((link) => link.getAttribute('href')))).filter((href): href is string => href !== null);
      const leads = await Promise.all(hrefs.map(async (href) => {
        const link = new URL(href, page.url());
        if (link.origin !== ROOT) return link;
        const sent = await page.request.get(link.href, { maxRedirects: 0 });
        assert.equal(sent.status(), 302, `root does not send them on from ${href}: ${sent.status()} ${await sent.text()}`);
        return new URL(sent.headers().location!, link);
      }));
      const said = leads.map((lead) => lead.href).join(', ');
      assert.equal(leads.filter((lead) => lead.origin === at).length, 1, `the launcher offers no single way into the project's Odoo at ${at}: ${said}`);
      const opened = leads.filter((lead) => lead.origin === KOALA).map((lead) => lead.searchParams.get('next') ?? '');
      assert.equal(opened.length, 2, `the launcher does not open both projects on the owner's Koala: ${said}`);
      for (const id of [got(projectId, 'the project'), got(secondId, 'the second project')]) assert.ok(opened.some((next) => next.includes(id)), `no way on the launcher leads to project ${id}: ${said}`);
      assert.equal(new URL(page.url()).origin, ROOT, 'root sent them on though more than one thing is shared with them');
      nothingWentWrong(watching, 'the launcher');
      console.log(`  root lists ${NAME}, ${SECOND} and the Odoo at ${at} under the owner's Koala`);
    });

    steps.dependent('removed', 'the owner removes them in People from both projects; the page they have open on the Koala loses its session, and root lists nothing for them', async () => {
      const { page } = pages().owners;
      await pages().theirs.page.goto(`${devKoalaPage}/#/projects/${got(projectId, 'the project')}`);
      await seen(pages().theirs, 'the project open on their page', pages().theirs.page.getByPlaceholder(CHANNEL_BOX), settled(pages().theirs));
      for (const id of [got(secondId, 'the second project'), got(projectId, 'the project')]) {
        await page.goto(`${devKoalaPage}/#/projects/${id}/people`);
        await pressed(pages().owners, `${EMAIL} among the project's people`, page.getByRole('button', { name: `Remove ${EMAIL}` }), settled(pages().owners));
        await until(`${EMAIL} gone from People`, async () => ((await page.getByRole('button', { name: `Remove ${EMAIL}` }).count()) === 0 ? true : waiting('People still list them')), settled(pages().owners));
      }
      const theirPage = pages().theirs.page;
      await until('the collaborator\'s session on the Koala ending', async () => {
        const me = await theirPage.request.get(`${KOALA}/api/auth/me`);
        return me.status() === 401 ? true : waiting(`the Koala still answers them ${me.status()}`);
      }, either(settled(pages().owners), settled(pages().theirs)));
      await reached(pages().theirs, 'their page leaving the Koala for root', (url) => url.origin === ROOT, settled(pages().theirs));
      const on = await theirPage.request.get(`${ROOT}/api/people/projects`);
      assert.deepEqual(await on.json(), { projects: [], apps: [] }, 'root still lists something shared with them');
      await seen(pages().theirs, 'root saying the Koala did not let them in', theirPage.getByRole('status').filter({ hasText: 'That Koala did not let you in: you are not on any of its projects.' }), settled(pages().theirs));
      console.log('  the Koala answers 401, their page is back on root saying the Koala did not let them in, and root lists nothing for them');
    });

    steps.dependent('odoo-refused', 'removed, they are refused at the project\'s Odoo address by the edge in front of it', async () => {
      const at = got(odooAt, 'the project\'s Odoo address');
      const asked = await pages().theirs.page.request.get(`${at}/odoo`, { headers: { accept: 'application/json' }, maxRedirects: 0 });
      assert.equal(asked.status(), 401, `the project's Odoo answered them ${asked.status()} once they were removed`);
      console.log('  the edge answers 401 at the project\'s Odoo');
    });

    await steps.run();
  } finally {
    if (owners) await watchingEnded(owners);
    if (theirs) await watchingEnded(theirs);
    await browser?.close();
    await projects.removeMade(async (id) => {
      const gone = await asOwner(`/api/projects/${id}`, { method: 'DELETE', body: { confirm: id === secondId ? SECOND : NAME, mode: 'permanent' } });
      if (gone.status >= 300) throw new Error(`the suite's project ${id} could not be deleted: ${gone.status} ${gone.body}`);
      await projectRemoved(id, async () => {
        const removal = await asOwner(`/api/projects/${id}/removal`);
        return { status: removal.status, problem: removal.status === 200 ? problemOf(JSON.parse(removal.body)) : undefined };
      });
    });
    await projects.untouched();
  }
  console.log('\ncollaborators live — PASS');
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
