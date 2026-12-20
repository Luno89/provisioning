import { describe, expect, it } from 'vitest';
import { memoryDatabase } from '../../platform/testing/memory-database.js';
import { joinCodeIn as linkIn, peopleAtRoot } from '../testing/people.js';
import { inviteCodeHash } from '../../platform/lib/invite-codes.js';
import type { AppOnKoala, People } from './People.js';

const now = new Date('2026-12-18T12:00:00.000Z');
const shop = { instanceId: 'inst-ann', ownerId: 'ann', projectId: 'p1', projectName: 'Shop' };

const blog = { ...shop, projectId: 'p2', projectName: 'Blog' };

async function setUp(mail: 'sends' | 'none' | 'fails' = 'sends', apps: AppOnKoala[] = []) {
  const db = memoryDatabase();
  for (const user of [{ id: 'ann', email: 'ann@example.com' }, { id: 'bo', email: 'bo@example.com' }, { id: 'cy', email: 'cy@example.com' }, { id: 'dee', email: 'dee@example.com' }]) {
    await db.accounts.saveUser({ twoFactorEnabled: false, createdAt: 't', emailVerified: true, ...user });
  }
  return { db, ...peopleAtRoot(db, { mail, now, apps: { 'inst-ann': apps } }) };
}

async function joined(people: People, sent: { message: { text: string } }[], project: typeof shop, personId: string): Promise<void> {
  const invited = await people.invite({ ...project, email: `${personId}@example.com` });
  if (!invited.ok) throw new Error(invited.error);
  const outcome = await people.join(linkIn(sent.at(-1)!.message.text), { id: personId, email: `${personId}@example.com` });
  if (!outcome.ok) throw new Error(outcome.error);
}

describe('inviting someone to a project', () => {
  it('emails the address a link to root\'s join page, and lists the invite as waiting', async () => {
    const { people, sent, changes } = await setUp();
    const outcome = await people.invite({ ...shop, email: ' CY@example.com ' });
    expect(outcome).toMatchObject({ ok: true, value: { emailed: true, invite: { email: 'cy@example.com', expiresAt: '2027-01-01T12:00:00.000Z' } } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'cy@example.com', message: { subject: 'ann@example.com invited you to Shop on Koala' } });
    expect(await people.peopleOf('inst-ann', 'p1')).toMatchObject({ members: [], invites: [{ email: 'cy@example.com' }] });
    expect(changes).toEqual([{ instanceId: 'inst-ann', projectId: 'p1', people: [] }]);
  });

  it('still makes the invite when root sends no email, giving the link to pass on and why', async () => {
    const { people } = await setUp('none');
    const outcome = await people.invite({ ...shop, email: 'cy@example.com' });
    expect(outcome).toMatchObject({ ok: true, value: { emailed: false, why: 'this root sends no email' } });
    if (!outcome.ok) throw new Error('refused');
    expect(outcome.value.link).toMatch(/^https:\/\/koala\.example\.com\/#\/join\?code=/);
  });

  it('says why the email did not go when the mail server refuses it', async () => {
    const { people } = await setUp('fails');
    expect(await people.invite({ ...shop, email: 'cy@example.com' })).toMatchObject({ ok: true, value: { emailed: false, why: 'the mail server refused it' } });
  });

  it('refuses an address that is not one, the owner\'s own, and anyone already on the project', async () => {
    const { people, sent } = await setUp();
    expect(await people.invite({ ...shop, email: 'not an address' })).toMatchObject({ ok: false, status: 400 });
    expect(await people.invite({ ...shop, email: 'ann@example.com' })).toEqual({ ok: false, status: 400, error: 'You own this project already' });
    const first = await people.invite({ ...shop, email: 'bo@example.com' });
    if (!first.ok) throw new Error('refused');
    await people.join(linkIn(sent[0]!.message.text), { id: 'bo', email: 'bo@example.com' });
    expect(await people.invite({ ...shop, email: 'bo@example.com' })).toEqual({ ok: false, status: 409, error: 'bo@example.com is on this project already' });
  });

  it('refuses past the invite limits, the same whether or not the address has an account', async () => {
    const { db, people } = await setUp();
    await db.accounts.saveInviteLimits({ accounts: 1, perHour: 20 });
    expect(await people.invite({ ...shop, email: 'new@example.com' })).toMatchObject({ ok: true });
    const forNew = await people.invite({ ...shop, email: 'other@example.com' });
    const forExisting = await people.invite({ ...shop, email: 'bo@example.com' });
    expect(forNew).toMatchObject({ ok: false, status: 429 });
    expect(forExisting).toEqual(forNew);
  });

  it('withdraws an invite still waiting, after which its link no longer joins', async () => {
    const { people, sent, changes } = await setUp();
    const made = await people.invite({ ...shop, email: 'bo@example.com' });
    if (!made.ok) throw new Error('refused');
    expect(await people.withdraw('inst-ann', 'p1', made.value.invite.id)).toEqual({ ok: true, value: {} });
    expect(changes.at(-1)).toEqual({ instanceId: 'inst-ann', projectId: 'p1', people: [] });
    expect(await people.withdraw('inst-ann', 'p1', made.value.invite.id)).toEqual({ ok: false, status: 404, error: 'There is no invite waiting with that id on this project' });
    expect(await people.join(linkIn(sent[0]!.message.text), { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: false, status: 410, error: 'This invite was withdrawn; ask whoever sent it for a new one' });
    expect((await people.peopleOf('inst-ann', 'p1')).invites).toEqual([]);
  });
});

describe('joining a project', () => {
  it('names the project and who invited them, and lets the invited account join once', async () => {
    const { people, sent, changes } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    const code = linkIn(sent[0]!.message.text);
    expect(await people.invitation(code)).toEqual({ projectName: 'Shop', inviterEmail: 'ann@example.com', email: 'bo@example.com', state: 'open' });
    expect(await people.join(code, { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: true, value: { instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' } });
    expect(await people.invitation(code)).toMatchObject({ state: 'used' });
    expect(await people.sharesOf('bo')).toMatchObject([{ instanceId: 'inst-ann', to: { kind: 'project', id: 'p1', name: 'Shop' }, ownerId: 'ann' }]);
    expect((await people.peopleOf('inst-ann', 'p1')).members).toEqual([{ personId: 'bo', email: 'bo@example.com', joinedAt: now.toISOString() }]);
    expect(changes).toEqual([{ instanceId: 'inst-ann', projectId: 'p1', people: [] }, { instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] }]);
  });

  it('lets whoever made their account with the invite join with it after, telling nobody twice, and refuses anyone else it', async () => {
    const { people, sent, changes, db } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    const code = linkIn(sent[0]!.message.text);
    expect(await db.accounts.claimInviteByHash(inviteCodeHash(code), 'bo', now.toISOString())).toBe(true);
    const told = changes.length;
    expect(await people.join(code, { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: true, value: { instanceId: 'inst-ann', projectId: 'p1', projectName: 'Shop' } });
    expect(changes).toHaveLength(told);
    expect(await people.join(code, { id: 'bo-again', email: 'bo@example.com' })).toEqual({ ok: false, status: 410, error: 'This invite has already been used; ask whoever sent it for a new one' });
    expect(await people.remove('inst-ann', 'p1', 'bo')).toMatchObject({ ok: true });
    expect(await people.join(code, { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: false, status: 410, error: 'This invite has already been used; ask whoever sent it for a new one' });
  });

  it('refuses a second join with an invite that was spent joining, not making the account', async () => {
    const { people, sent } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    const code = linkIn(sent[0]!.message.text);
    expect(await people.join(code, { id: 'bo', email: 'bo@example.com' })).toMatchObject({ ok: true });
    expect(await people.join(code, { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: false, status: 410, error: 'This invite has already been used; ask whoever sent it for a new one' });
  });

  it('refuses another address, and a code that names no invite', async () => {
    const { people, sent } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    expect(await people.join(linkIn(sent[0]!.message.text), { id: 'eve', email: 'eve@example.com' })).toEqual({ ok: false, status: 403, error: 'This invite is for bo@example.com; sign in with that address' });
    expect(await people.join('nonsense', { id: 'bo', email: 'bo@example.com' })).toEqual({ ok: false, status: 404, error: 'There is no such invite' });
    expect(await people.invitation('nonsense')).toBeUndefined();
  });
});

describe('a person\'s role on a project', () => {
  it('keeps the role and their own additions and removals, shows them among the people, and tells their Koala at once that widened, or ends their sign-in there when narrowed', async () => {
    const { people, sent, narrowed, changes } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    await people.join(linkIn(sent[0]!.message.text), { id: 'bo', email: 'bo@example.com' });
    expect(await people.setShare('inst-ann', 'p1', 'bo', { share: { as: 'builder', plus: ['see-env'] }, narrowed: false })).toEqual({ ok: true, value: { personId: 'bo', email: 'bo@example.com', joinedAt: now.toISOString(), as: 'builder', plus: ['see-env'] } });
    expect(changes.at(-1)).toEqual({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] });
    expect(narrowed).toEqual([]);
    expect((await people.peopleOf('inst-ann', 'p1')).members).toEqual([{ personId: 'bo', email: 'bo@example.com', joinedAt: now.toISOString(), as: 'builder', plus: ['see-env'] }]);

    const before = changes.length;
    expect(await people.setShare('inst-ann', 'p1', 'bo', { share: { as: 'builder', minus: ['work'] }, narrowed: true })).toMatchObject({ ok: true, value: { as: 'builder', minus: ['work'] } });
    const narrowedShare = expect.objectContaining({ personId: 'bo', to: { kind: 'project', id: 'p1', name: 'Shop' }, minus: ['work'] }) as unknown;
    expect(narrowed).toEqual([{ share: narrowedShare, at: now.toISOString() }]);
    expect(changes.length).toBe(before + 1);
    expect(await people.setShare('inst-ann', 'p1', 'cy', { share: {}, narrowed: false })).toEqual({ ok: false, status: 404, error: 'That person is not on this project' });
  });
});

describe('removing someone from a project', () => {
  it('ends their membership, ends their sign-in on that Koala, and tells them', async () => {
    const { people, sent, removed, changes } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    await people.join(linkIn(sent[0]!.message.text), { id: 'bo', email: 'bo@example.com' });
    expect(await people.remove('inst-ann', 'p1', 'bo')).toEqual({ ok: true, value: {} });
    expect(changes.at(-1)).toEqual({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] });
    expect(await people.sharesOf('bo')).toEqual([]);
    expect(removed.map((entry) => entry.share.personId)).toEqual(['bo']);
    expect(sent.at(-1)).toEqual({ to: 'bo@example.com', message: { subject: 'You were removed from Shop on Koala', text: 'You are no longer a collaborator on the project "Shop" on Koala; it no longer opens for you.' } });
    expect(await people.remove('inst-ann', 'p1', 'bo')).toEqual({ ok: false, status: 404, error: 'That person is not on this project' });
  });

  it('when the project is deleted, ends everyone\'s membership, withdraws what waits, and tells each', async () => {
    const { people, sent, removed, changes } = await setUp();
    await people.invite({ ...shop, email: 'bo@example.com' });
    await people.join(linkIn(sent[0]!.message.text), { id: 'bo', email: 'bo@example.com' });
    const waiting = await people.invite({ ...shop, email: 'dee@example.com' });
    if (!waiting.ok) throw new Error('refused');
    expect(await people.projectDeleted('inst-ann', 'p1')).toEqual({ ok: true, value: { removed: 1 } });
    expect(changes.at(-1)).toEqual({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] });
    expect(removed.map((entry) => entry.share.personId)).toEqual(['bo']);
    expect(sent.at(-1)).toMatchObject({ to: 'bo@example.com', message: { subject: 'Shop was deleted on Koala' } });
    expect(await people.peopleOf('inst-ann', 'p1')).toEqual({ members: [], invites: [] });
  });

  it('removes them from everything on that Koala at once, ending each share, telling them once, and leaves what they hold elsewhere', async () => {
    const { people, sent, removed, changes } = await setUp();
    await joined(people, sent, shop, 'bo');
    await joined(people, sent, blog, 'bo');
    await joined(people, sent, { ...shop, instanceId: 'inst-dee', ownerId: 'dee' }, 'bo');
    expect(await people.removeEverywhere('inst-ann', 'bo')).toEqual({ ok: true, value: { removed: 2 } });
    expect(removed.map((entry) => entry.share.to.id)).toEqual(['p1', 'p2']);
    expect((await people.sharesOf('bo')).map((share) => share.instanceId)).toEqual(['inst-dee']);
    expect(sent.at(-1)).toEqual({ to: 'bo@example.com', message: { subject: 'You were removed from ann@example.com\'s Koala', text: 'You are no longer on Blog and Shop on ann@example.com\'s Koala; they no longer open for you.' } });
    expect(changes.slice(-2)).toEqual([{ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] }, { instanceId: 'inst-ann', projectId: 'p2', people: ['bo'] }]);
    expect(await people.removeEverywhere('inst-ann', 'bo')).toEqual({ ok: false, status: 404, error: 'Nothing on this Koala is shared with that person' });
  });
});

describe('leaving something shared with you', () => {
  it('ends the share and their sign-in on that Koala as a removal does, emails nobody, and refuses what they are not on', async () => {
    const { people, sent, removed, changes } = await setUp();
    await joined(people, sent, shop, 'bo');
    const mailed = sent.length;
    expect(await people.leave('bo', 'inst-ann', 'p1')).toEqual({ ok: true, value: {} });
    expect(removed.map((entry) => [entry.share.personId, entry.share.to.id])).toEqual([['bo', 'p1']]);
    expect(sent).toHaveLength(mailed);
    expect(changes.at(-1)).toEqual({ instanceId: 'inst-ann', projectId: 'p1', people: ['bo'] });
    expect(await people.sharesOf('bo')).toEqual([]);
    expect(await people.leave('bo', 'inst-ann', 'p1')).toEqual({ ok: false, status: 404, error: 'You are not on that project' });
  });
});

describe('everyone a Koala shares something with', () => {
  it('lists each person once with the projects they are on and their role there, the project apps that come with them, and every invite waiting', async () => {
    const { people, sent } = await setUp('sends', [{ app: 'odoo-1', name: 'Shop Odoo', projectId: 'p1', as: 'admin', address: 'https://shop.ann.example' }]);
    await joined(people, sent, shop, 'bo');
    await joined(people, sent, blog, 'bo');
    await people.setShare('inst-ann', 'p2', 'bo', { share: { as: 'builder', minus: ['work'] }, narrowed: true });
    await people.invite({ ...blog, email: 'dee@example.com' });
    await joined(people, sent, { ...shop, instanceId: 'inst-dee', ownerId: 'dee' }, 'cy');
    const view = await people.everyoneOn('inst-ann');
    expect(view.people).toEqual([{
      personId: 'bo',
      email: 'bo@example.com',
      projects: [
        { projectId: 'p1', name: 'Shop', joinedAt: now.toISOString() },
        { projectId: 'p2', name: 'Blog', joinedAt: now.toISOString(), as: 'builder', minus: ['work'] },
      ],
      apps: [{ app: 'odoo-1', name: 'Shop Odoo', projectId: 'p1', as: 'admin' }],
    }]);
    expect(view.invites).toEqual([{ id: expect.any(String) as unknown, email: 'dee@example.com', projectId: 'p2', projectName: 'Blog', createdAt: now.toISOString(), expiresAt: '2027-01-01T12:00:00.000Z' }]);
  });
});

describe('what is shared with a person, across every Koala', () => {
  it('lists each project they are on and each app that comes with it, with its address, by whose Koala', async () => {
    const { people, sent } = await setUp('sends', [
      { app: 'odoo-1', name: 'Shop Odoo', projectId: 'p1', as: 'admin', address: 'https://shop.ann.example' },
      { app: 'wp-1', name: 'Blog site', projectId: 'p2', as: 'admin' },
    ]);
    await joined(people, sent, shop, 'bo');
    expect(await people.sharedWith('bo')).toEqual({
      projects: [{ instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', ownerEmail: 'ann@example.com' }],
      apps: [{ instanceId: 'inst-ann', app: 'odoo-1', name: 'Shop Odoo', address: 'https://shop.ann.example', ownerEmail: 'ann@example.com' }],
    });
    expect(await people.sharedWith('nobody')).toEqual({ projects: [], apps: [] });
  });
});
