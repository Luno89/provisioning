import { describe, expect, it } from 'vitest';
import type { InviteMetadata } from '../../platform/index.js';
import { appInviteMail, appRoleLowered, collaboratorInviteOf, invitationState, joinRefusal, joinLink, peopleView, projectInviteMail, removedMail, deletedMail, removedEverywhereMail, sharedInviteOf } from './project-people.js';

const now = new Date('2026-12-18T12:00:00.000Z');
const project = { instanceId: 'inst-ann', projectId: 'p1', name: 'Shop', role: 'collaborator' as const };
const invite = (over: Partial<InviteMetadata> = {}): InviteMetadata => ({
  id: 'i1', createdBy: 'ann', createdAt: '2026-12-18T08:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z', email: 'cy@example.com', project, ...over,
});

describe('a project invite', () => {
  it('is a collaborator invite only when it names a Koala and a project; the hub\'s old ones are not', () => {
    expect(collaboratorInviteOf(invite())).toEqual(project);
    expect(collaboratorInviteOf(invite({ project: { name: 'Shop', role: 'client', join: 'j' } }))).toBeUndefined();
    expect(collaboratorInviteOf(invite({ project: undefined }))).toBeUndefined();
  });

  it('names what it shares: a project, or an app with the role it gives', () => {
    expect(sharedInviteOf(invite())).toEqual({ instanceId: 'inst-ann', to: { kind: 'project', id: 'p1', name: 'Shop' } });
    expect(sharedInviteOf(invite({ project: undefined, app: { instanceId: 'inst-ann', app: 'odoo-2', name: 'Books', as: 'user' } }))).toEqual({ instanceId: 'inst-ann', to: { kind: 'app', id: 'odoo-2', name: 'Books' }, as: 'user' });
    expect(sharedInviteOf(invite({ project: { name: 'Shop', role: 'client', join: 'j' } }))).toBeUndefined();
    expect(invitationState(invite({ project: undefined, app: { instanceId: 'inst-ann', app: 'odoo-2', name: 'Books', as: 'user' } }), now)).toBe('open');
  });

  it('says whether it is open, used, expired, withdrawn, or the hub\'s', () => {
    expect(invitationState(invite(), now)).toBe('open');
    expect(invitationState(invite({ usedBy: 'cy' }), now)).toBe('used');
    expect(invitationState(invite({ expiresAt: '2026-12-01T00:00:00.000Z' }), now)).toBe('expired');
    expect(invitationState(invite({ withdrawnAt: '2026-12-18T09:00:00.000Z' }), now)).toBe('withdrawn');
    expect(invitationState(invite({ project: { name: 'Shop', role: 'client', join: 'j' } }), now)).toBe('hub');
  });

  it('lets in only the address it was sent to, while open, saying why not otherwise', () => {
    expect(joinRefusal(invite(), ' CY@example.com', now)).toBeUndefined();
    expect(joinRefusal(invite(), 'eve@example.com', now)).toBe('This invite is for cy@example.com; sign in with that address');
    expect(joinRefusal(invite({ usedBy: 'cy' }), 'cy@example.com', now)).toBe('This invite has already been used; ask whoever sent it for a new one');
    expect(joinRefusal(invite({ expiresAt: '2026-12-01T00:00:00.000Z' }), 'cy@example.com', now)).toBe('This invite has expired; ask whoever sent it for a new one');
    expect(joinRefusal(invite({ withdrawnAt: 'x' }), 'cy@example.com', now)).toBe('This invite was withdrawn; ask whoever sent it for a new one');
    expect(joinRefusal(invite({ project: { name: 'Shop', role: 'client', join: 'j' } }), 'cy@example.com', now)).toBe('This invite was for the hub, which is gone');
    expect(joinRefusal(undefined, 'cy@example.com', now)).toBe('There is no such invite');
  });

  it('lists who is on a project and the invites still waiting there, and nothing of another project', () => {
    const members = [
      { id: 'm1', instanceId: 'inst-ann', to: { kind: 'project' as const, id: 'p1', name: 'Shop' }, ownerId: 'ann', personId: 'cy', email: 'cy@example.com', joinedAt: '2026-12-18T10:00:00.000Z' },
      { id: 'm2', instanceId: 'inst-ann', to: { kind: 'project' as const, id: 'p2', name: 'Blog' }, ownerId: 'ann', personId: 'eve', email: 'eve@example.com', joinedAt: '2026-12-18T10:00:00.000Z' },
    ];
    const invites = [
      invite({ id: 'w', email: 'dee@example.com' }),
      invite({ id: 'u', usedBy: 'cy' }),
      invite({ id: 'other', project: { ...project, projectId: 'p2' } }),
      invite({ id: 'gone', withdrawnAt: 'x' }),
    ];
    expect(peopleView(members, invites, 'inst-ann', 'p1', now)).toEqual({
      members: [{ personId: 'cy', email: 'cy@example.com', joinedAt: '2026-12-18T10:00:00.000Z' }],
      invites: [{ id: 'w', email: 'dee@example.com', createdAt: '2026-12-18T08:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' }],
    });
  });
});

describe('what root writes to a collaborator', () => {
  it('sends a link to root\'s join page, naming who invited them and to what', () => {
    expect(joinLink('https://koala.example.com/', 'c0de')).toBe('https://koala.example.com/#/join?code=c0de');
    const mail = projectInviteMail({ inviterEmail: 'ann@example.com', projectName: 'Shop\r\nBcc: x', link: 'https://koala.example.com/#/join?code=c0de' });
    expect(mail.subject).toBe('ann@example.com invited you to Shop Bcc: x on Koala');
    expect(mail.text).toContain('as a collaborator, who sees it and works on it with them');
    expect(mail.text).toContain('https://koala.example.com/#/join?code=c0de');
  });

  it('tells them when they were removed, or the project was deleted', () => {
    expect(removedMail({ kind: 'project', id: 'p1', name: 'Shop' })).toEqual({ subject: 'You were removed from Shop on Koala', text: 'You are no longer a collaborator on the project "Shop" on Koala; it no longer opens for you.' });
    expect(deletedMail({ kind: 'project', id: 'p1', name: 'Shop' })).toEqual({ subject: 'Shop was deleted on Koala', text: 'The project "Shop" you were a collaborator on was deleted by its owner; it no longer opens for you.' });
  });

  it('tells them an app was shared with them, that it no longer is, or that it was deleted', () => {
    const mail = appInviteMail({ inviterEmail: 'ann@example.com', appName: 'Books\r\nBcc: x', link: 'https://koala.example.com/#/join?code=c0de' });
    expect(mail.subject).toBe('ann@example.com shared Books Bcc: x with you on Koala');
    expect(mail.text).toContain('shared the app "Books Bcc: x" with you on Koala');
    expect(mail.text).toContain('https://koala.example.com/#/join?code=c0de');
    expect(removedMail({ kind: 'app', id: 'odoo-2', name: 'Books' })).toEqual({ subject: 'You were removed from Books on Koala', text: 'The app "Books" on Koala is no longer shared with you; it no longer opens for you.' });
    expect(deletedMail({ kind: 'app', id: 'odoo-2', name: 'Books' })).toEqual({ subject: 'Books was deleted on Koala', text: 'The app "Books" shared with you was deleted by its owner; it no longer opens for you.' });
  });

  it('tells them once when they were removed from everything on someone\'s Koala, naming each thing', () => {
    expect(removedEverywhereMail('ann@example.com', ['Shop'])).toEqual({ subject: 'You were removed from ann@example.com\'s Koala', text: 'You are no longer on Shop on ann@example.com\'s Koala; it no longer opens for you.' });
    expect(removedEverywhereMail('ann@example.com', ['Shop', 'Blog\nBcc: x', 'Archive'])).toEqual({ subject: 'You were removed from ann@example.com\'s Koala', text: 'You are no longer on Archive, Blog Bcc: x and Shop on ann@example.com\'s Koala; they no longer open for you.' });
  });
});

describe('whether a new role on an app lowers someone there', () => {
  const books = { normal: 'user', admin: 'admin', choices: ['guest', 'user', 'admin', 'reader'] };

  it('lowers them when they lose the admin role, or the normal one for another, and not when they are raised or keep it', () => {
    expect(appRoleLowered(books, 'admin', 'user')).toBe(true);
    expect(appRoleLowered(books, 'user', 'guest')).toBe(true);
    expect(appRoleLowered(books, 'admin', 'guest')).toBe(true);
    expect(appRoleLowered(books, 'user', 'admin')).toBe(false);
    expect(appRoleLowered(books, 'guest', 'user')).toBe(false);
    expect(appRoleLowered(books, 'user', 'user')).toBe(false);
  });

  it('counts a move between two roles that are neither normal nor admin as lowering, since which gives less cannot be told', () => {
    expect(appRoleLowered(books, 'guest', 'reader')).toBe(true);
  });
});
