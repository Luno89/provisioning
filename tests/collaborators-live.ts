import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { devKoalaApi, devOwner, devRootApi, type DevOwner } from './lib/dev-stack.js';
import { fetchSide, handOff, sessionFrom, type Side } from './lib/handoff.js';
import { madeHere } from './lib/made-here.js';
import { sessionCookieOf, signUp } from './lib/sign-up.js';
import { until, waiting } from './lib/until.js';
import { liveSteps, made as got } from './lib/live-steps.js';

const NAME = `collaborators-check-${Date.now().toString(36)}`;
const EMAIL = `collaborator-${randomBytes(4).toString('hex')}@example.com`;
const PASSWORD = randomBytes(18).toString('base64url');

const json = <T>(hop: { body: string }): T => JSON.parse(hop.body) as T;

const koalaDown = async (): Promise<string | undefined> =>
  await fetch(`${devKoalaApi}/api/auth/me`).then(() => undefined, (err: Error) => `your Koala at ${devKoalaApi} stopped answering: ${err.message}`);

async function main(): Promise<void> {
  const owner: DevOwner = await devOwner();
  const asOwner: Side = fetchSide(devKoalaApi, owner.cookie);
  const projects = madeHere<{ id: string }>({ name: 'projects', list: async () => json<{ id: string }[]>(await asOwner('/api/projects')), idOf: (project) => project.id, stampOf: () => undefined });
  await projects.before();
  let projectId: string | undefined;
  let inviteCode: string | undefined;
  let rootCookie: string | undefined;
  let collaborator: { id: string; cookie: string } | undefined;
  const steps = liveSteps('collaborators-live');
  try {
    steps.dependent('project-made', `the owner makes a project on their Koala: ${NAME}`, async () => {
      const madeProject = await asOwner('/api/projects', { method: 'POST', body: { name: NAME, giteaRepo: NAME, createRepo: true } });
      assert.ok(madeProject.status < 300, `the project was not made: ${madeProject.status} ${madeProject.body}`);
      projectId = json<{ id: string }>(madeProject).id;
      projects.made(projectId);
      console.log(`  project ${projectId}`);
    });

    steps.dependent('invited', 'the owner invites an address to the project from its People, and root shows the invite open', async () => {
      const id = got(projectId, 'the project');
      const sent = await asOwner(`/api/projects/${id}/people`, { method: 'POST', body: { email: EMAIL } });
      assert.ok(sent.status < 300, `the invite was not sent: ${sent.status} ${sent.body}`);
      const { link } = json<{ link: string }>(sent);
      const code = /[#&?]code=([^&]+)/.exec(link)?.[1];
      assert.ok(code, `the invite's link names no code: ${link}`);
      inviteCode = decodeURIComponent(code);
      const people = json<{ invites: { email: string }[] }>(await asOwner(`/api/projects/${id}/people`));
      assert.deepEqual(people.invites.map((invite) => invite.email), [EMAIL], 'the project\'s People do not list the invite as waiting');
      const invitation = await fetchSide(devRootApi)(`/api/people/invitation/${encodeURIComponent(inviteCode)}`);
      assert.equal(invitation.status, 200, `root does not show the invite: ${invitation.status} ${invitation.body}`);
      assert.equal(json<{ state: string }>(invitation).state, 'open');
      console.log(`  ${EMAIL} invited; root shows the invite open`);
    });

    steps.dependent('joins', 'the invited person makes their account at root with the invite; root lists the project open, and the owner\'s People list them', async () => {
      const id = got(projectId, 'the project');
      const signedUp = await signUp(`${devRootApi}/api`, { email: EMAIL, password: PASSWORD, inviteCode: got(inviteCode, 'the invite') }, { production: false });
      assert.equal(signedUp.status, 200, `${EMAIL} could not make an account with the invite: ${signedUp.status} ${signedUp.error ?? ''}`);
      rootCookie = sessionCookieOf(signedUp);
      assert.ok(rootCookie, 'making the account at root set no session');
      const on = json<{ projects: { projectId: string; name: string; open: boolean }[] }>(await fetchSide(devRootApi, rootCookie)('/api/people/projects'));
      assert.deepEqual(on.projects.map((project) => ({ projectId: project.projectId, name: project.name, open: project.open })), [{ projectId: id, name: NAME, open: true }]);
      const people = json<{ members: { email: string }[]; invites: unknown[] }>(await asOwner(`/api/projects/${id}/people`));
      assert.deepEqual(people.members.map((member) => member.email), [EMAIL], 'the owner\'s People do not list the person who joined');
      assert.deepEqual(people.invites, [], 'the spent invite still waits in the owner\'s People');
      console.log('  root lists the project, open, and the owner\'s People list them');
    });

    steps.dependent('signs-in', 'root signs them in to the owner\'s Koala for that project alone: the board reads, the owner\'s own pages refuse', async () => {
      const id = got(projectId, 'the project');
      const handed = await handOff(fetchSide(devRootApi, got(rootCookie, 'the root session')), fetchSide(devKoalaApi), `/api/identity/go?project=${encodeURIComponent(id)}`);
      const cookie = sessionFrom(handed.exchange.setCookies);
      assert.ok(cookie, `the owner's Koala gave the collaborator no session: ${handed.exchange.status} ${handed.exchange.body.slice(0, 300)}`);
      const asThem = fetchSide(devKoalaApi, cookie);
      const me = json<{ id: string; projects: { id: string; role: string }[]; permissions: { use: boolean } }>(await asThem('/api/auth/me'));
      assert.deepEqual(me.projects, [{ id, role: 'collaborator' }]);
      assert.equal(me.permissions.use, false, 'the collaborator may use the owner\'s Koala beyond the project');
      collaborator = { id: me.id, cookie };
      const listed = json<{ id: string }[]>(await asThem('/api/projects'));
      assert.deepEqual(listed.map((project) => project.id), [id], 'the collaborator sees projects they are not on');
      for (const path of ['/api/trees', '/api/branches', '/api/leaves']) {
        const read = await asThem(path);
        assert.equal(read.status, 200, `the collaborator cannot read ${path}: ${read.status} ${read.body.slice(0, 200)}`);
      }
      for (const path of ['/api/infrastructure', '/api/conversations', `/api/projects/${id}/people`]) {
        const refused = await asThem(path);
        assert.equal(refused.status, 403, `the collaborator was let into ${path}: ${refused.status} ${refused.body.slice(0, 200)}`);
      }
      console.log('  on the owner\'s Koala as a collaborator: the project reads; Infrastructure, chats and People refuse');
    });

    steps.dependent('removed', 'the owner removes them: their session on the Koala ends, and root lists no project for them', async () => {
      const id = got(projectId, 'the project');
      const them = got(collaborator, 'the collaborator');
      const removed = await asOwner(`/api/projects/${id}/people/${encodeURIComponent(them.id)}`, { method: 'DELETE' });
      assert.ok(removed.status < 300, `the owner could not remove them: ${removed.status} ${removed.body}`);
      await until('the collaborator\'s session on the Koala ending', async () => {
        const me = await fetchSide(devKoalaApi, them.cookie)('/api/auth/me');
        return me.status === 401 ? true : waiting(`the Koala still answers them ${me.status}`);
      }, koalaDown);
      const on = json<{ projects: unknown[] }>(await fetchSide(devRootApi, got(rootCookie, 'the root session'))('/api/people/projects'));
      assert.deepEqual(on.projects, [], 'root still lists the project for them');
      console.log('  the Koala answers them 401, and root lists nothing for them');
    });

    await steps.run();
  } finally {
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
