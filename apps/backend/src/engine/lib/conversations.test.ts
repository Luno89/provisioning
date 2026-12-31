import { describe, it, expect } from 'vitest';
import { aboutBuilds, changedMessage, chatFraming, closeTurn, heard, heardAs, MAX_POSTED, MAX_REACTION_EMOJI, noticeMessage, openTurn, peopleIn, personMessage, postedNotToYou, seenWithoutBuilds, seesBuilds, titleFrom, viewedBy, withoutBuilds, type ConversationMessage, type NoticeKind } from './conversations.js';
import { COLLABORATOR_ROLE, type Principal } from '../../platform/lib/permissions.js';

describe('naming a thread', () => {
  it('uses the first thing the user said', () => {
    expect(titleFrom('  help me build a\n  weather service ')).toBe('help me build a weather service');
  });

  it('never returns a blank row', () => {
    expect(titleFrom('')).toBe('New conversation');
    expect(titleFrom('   ')).toBe('New conversation');
  });

  it('truncates rather than storing an essay', () => {
    expect(titleFrom('x'.repeat(400)).length).toBeLessThanOrEqual(120);
  });
});

describe('who said what in a conversation', () => {
  it('records the person on what they ask and the agent on what it answers', async () => {
    const { openTurn, closeTurn } = await import('./conversations.js');
    const opened = openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'hi', now: 't' });
    expect(opened.messages[0]).toMatchObject({ role: 'user', author: { kind: 'person', id: 'bo' } });
    expect(closeTurn(opened, 'r1', { author: { kind: 'agent', slug: 'koala' }, content: 'hello', at: 't' }, 't').messages[1]).toMatchObject({ role: 'assistant', author: { kind: 'agent', slug: 'koala' } });
  });

  it('keeps the id the person\'s chat gave their message, and gives one of its own when it gave none', () => {
    expect(openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'howdy', now: 't', messageId: 'm-1' }).messages[0]).toMatchObject({ id: 'm-1', content: 'howdy' });
    expect(openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'howdy', now: 't' }).messages[0]!.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('refuses an empty message', async () => {
    const { personMessage } = await import('./conversations.js');
    expect(personMessage('bo', '', 't')).toEqual({ problem: 'the message is empty' });
  });
});

describe('what a room says of builds to someone whose role cannot see them', () => {
  const notice = (kind: NoticeKind): ConversationMessage => noticeMessage({ key: kind, kind, text: `about ${kind}`, refs: {}, actions: [] }, 't');
  const said: ConversationMessage = { role: 'user', author: { kind: 'person', id: 'bo' }, content: 'is it live?', at: 't' };
  const answered: ConversationMessage = { role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'ask the owner', at: 't' };
  const every: NoticeKind[] = ['preview-ready', 'release-live', 'release-failed', 'client-database-awaited', 'tree-quiet', 'leaf-failed', 'secret-needed', 'workspace-ready', 'workspace-waiting', 'workspace-failed', 'alert-firing', 'alert-resolved', 'run-revoked'];
  const project = { id: 'p1', ownerId: 'ann', roles: [COLLABORATOR_ROLE, { id: 'reviewer', name: 'Reviewer', actions: ['message', 'ask'] as const }] };
  const on = (share: { as?: string; minus?: ['see-builds'] } = {}): Principal => ({ kind: 'person', id: 'bo', claims: [{ role: 'person' }, { role: 'collaborator', project: 'p1', ...share }] });
  const room = { ownerId: 'ann', projectId: 'p1' };

  it('leaves out the notices of a preview, a release and a build that waits, and keeps every other notice and everything people and Koala said', () => {
    const messages = [said, ...every.map(notice), answered];
    expect(withoutBuilds(messages).map((message) => message.notice?.kind ?? message.role)).toEqual(['user', 'tree-quiet', 'leaf-failed', 'secret-needed', 'workspace-ready', 'workspace-waiting', 'workspace-failed', 'alert-firing', 'alert-resolved', 'run-revoked', 'assistant']);
    expect(every.filter((kind) => aboutBuilds(notice(kind)))).toEqual(['preview-ready', 'release-live', 'release-failed', 'client-database-awaited']);
    expect(aboutBuilds(said)).toBe(false);
  });

  it('says that Koala answered about builds in place of an answer that is about them, keeping no word, tool, file or reaction of it', () => {
    const about: ConversationMessage = { ...answered, id: 'a1', runId: 'r1', aboutBuilds: true, content: 'abcdef12 failed', reasoning: 'the build', toolCalls: [{ id: 'c1', name: 'project_releases', args: '{}', ok: true, digest: 'failed' }], attachments: [{ name: 'log.txt', fileId: 'f1' }], interruptedReason: 'the build', reactions: [{ emoji: '👍', by: 'ann' }] };
    expect(aboutBuilds(about)).toBe(true);
    expect(withoutBuilds([said, about, answered])).toEqual([said, { id: 'a1', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, at: 't', runId: 'r1', content: '', hidden: 'builds' }, answered]);
  });

  it('keeps from them a summary made of builds and which run is answering about builds, and keeps a summary made without them', () => {
    const talk = { messages: [said, notice('release-live'), said], compaction: { summary: 'abcdef12 is live', through: 2 }, liveTurn: { runId: 'r2', startedAt: 't' } };
    expect(seenWithoutBuilds(talk, true)).toEqual({ messages: [said, said], liveTurn: { runId: 'r2', startedAt: 't', hidden: 'builds' } });
    expect(seenWithoutBuilds({ ...talk, compaction: { summary: 'they asked', through: 2, withoutBuilds: true } }, false)).toEqual({ messages: [said, said], compaction: { summary: 'they asked', through: 2, withoutBuilds: true }, liveTurn: { runId: 'r2', startedAt: 't' } });
    expect(seenWithoutBuilds({ messages: [said, notice('release-live')], compaction: { summary: 'they asked', through: 1 } }, false)).toEqual({ messages: [said], compaction: { summary: 'they asked', through: 1 } });
  });

  it('shows builds to the owner, to a role that sees them, and to nobody whose role or own share leaves them out', () => {
    expect(seesBuilds({ kind: 'person', id: 'ann', claims: [{ role: 'person' }] }, room, [project])).toBe(true);
    expect(seesBuilds(on(), room, [project])).toBe(true);
    expect(seesBuilds(on({ as: 'reviewer' }), room, [project])).toBe(false);
    expect(seesBuilds(on({ minus: ['see-builds'] }), room, [project])).toBe(false);
  });

  it('shows them to nobody else when the room\'s project is gone or is another person\'s, and to its owner in a chat with no project', () => {
    expect(seesBuilds(on(), room, [])).toBe(false);
    expect(seesBuilds(on(), room, [{ ...project, ownerId: 'cy' }])).toBe(false);
    expect(seesBuilds({ kind: 'person', id: 'ann', claims: [{ role: 'person' }] }, { ownerId: 'ann' }, [])).toBe(true);
  });
});

describe('every message has an id from when it is written', () => {
  it('gives one to a person\'s post, a notice, what a person asks and what Koala answers, each its own', () => {
    const posted = personMessage('bo', 'hi', 't') as ConversationMessage;
    const told = noticeMessage({ key: 'k', kind: 'tree-quiet', text: 'done', refs: {}, actions: [] }, 't');
    const opened = openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'hi', now: 't' });
    const closed = closeTurn(opened, 'r1', { author: { kind: 'agent', slug: 'koala' }, content: 'hello', at: 't' }, 't');
    const ids = [posted.id, told.id, closed.messages[0]!.id, closed.messages[1]!.id];
    for (const id of ids) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(new Set(ids).size).toBe(4);
  });

  it('keeps the id of a turn that is opened or closed a second time', () => {
    const opened = openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'hi', now: 't' });
    expect(openTurn(opened, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'hi', now: 't2' }).messages[0]!.id).toBe(opened.messages[0]!.id);
    const closed = closeTurn(opened, 'r1', { content: 'hello', at: 't' }, 't');
    expect(closeTurn(closed, 'r1', { content: 'hello', at: 't' }, 't2').messages[1]!.id).toBe(closed.messages[1]!.id);
  });
});

describe('a reaction on a message', () => {
  const said: ConversationMessage = { id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'ship it friday', at: 't' };
  const answer: ConversationMessage = { id: 'm2', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'done', at: 't', runId: 'r' };
  const react = (message: ConversationMessage, emoji: string, by: string) => changedMessage(message, { kind: 'react', emoji, by }) as ConversationMessage;

  it('is kept as the emoji with who added it, once for each person, on anyone\'s message and on Koala\'s', () => {
    const twice = react(react(react(said, '👍', 'ann'), '👍', 'cy'), '👍', 'ann');
    expect(twice.reactions).toEqual([{ emoji: '👍', by: 'ann' }, { emoji: '👍', by: 'cy' }]);
    expect(react(answer, '🎉', 'bo').reactions).toEqual([{ emoji: '🎉', by: 'bo' }]);
    expect(react(twice, '👍', 'ann')).toBe(twice);
  });

  it('is taken away by the one who added it, leaving the others\'', () => {
    const both = react(react(said, '👍', 'ann'), '👍', 'cy');
    expect((changedMessage(both, { kind: 'unreact', emoji: '👍', by: 'ann' }) as ConversationMessage).reactions).toEqual([{ emoji: '👍', by: 'cy' }]);
    expect(changedMessage(both, { kind: 'unreact', emoji: '🎉', by: 'ann' })).toBe(both);
    expect(changedMessage(said, { kind: 'unreact', emoji: '👍', by: 'ann' })).toBe(said);
  });

  it('is one emoji: words, two emoji and nothing are refused, and a flag, a skin tone and a family are each one', () => {
    for (const bad of ['', 'ok', '+1', '👍👍', '👍 ', 'a👍', '<script>']) {
      expect(changedMessage(said, { kind: 'react', emoji: bad, by: 'ann' }), bad).toEqual({ status: 400, error: 'A reaction is one emoji.' });
    }
    for (const good of ['👍', '👍🏽', '🇵🇹', '👨‍👩‍👧', '❤️', '🎉']) expect(react(said, good, 'ann').reactions, good).toEqual([{ emoji: good, by: 'ann' }]);
  });

  it('is refused on a notice, on a deleted message, and past twenty different emoji on one message', () => {
    const notice = { ...noticeMessage({ key: 'k', kind: 'tree-quiet', text: 'done', refs: {}, actions: [] }, 't'), id: 'n1' };
    expect(changedMessage(notice, { kind: 'react', emoji: '👍', by: 'ann' })).toEqual({ status: 409, error: 'A notice takes no reactions.' });
    expect(changedMessage({ ...said, content: '', deletedAt: 't2' }, { kind: 'react', emoji: '👍', by: 'ann' })).toEqual({ status: 409, error: 'That message was deleted.' });
    const twenty = ['😀', '😁', '😂', '😃', '😄', '😅', '😆', '😉', '😊', '😋', '😎', '😍', '😘', '🙂', '🤗', '🤔', '😐', '😑', '😶', '🙄'];
    const full = twenty.reduce((message, emoji) => react(message, emoji, 'ann'), said);
    expect(full.reactions).toHaveLength(MAX_REACTION_EMOJI);
    expect(changedMessage(full, { kind: 'react', emoji: '👍', by: 'cy' })).toEqual({ status: 409, error: 'A message takes at most 20 different reactions.' });
    expect(react(full, '😀', 'cy').reactions).toHaveLength(21);
  });

  it('is told to whoever reads the room as a count, whether they added it, and who else did', () => {
    const stored = { messages: [{ ...said, reactions: [{ emoji: '👍', by: 'ann' }, { emoji: '🎉', by: 'cy' }, { emoji: '👍', by: 'cy' }, { emoji: '👍', by: 'gone' }] }, answer] };
    const seen = viewedBy(stored, 'ann', { bo: 'bo@example.com', cy: 'cy@example.com' });
    expect(seen.messages[0]).toMatchObject({ authorName: 'bo@example.com', reactions: [{ emoji: '👍', count: 3, mine: true, names: ['cy@example.com', 'Someone'] }, { emoji: '🎉', count: 1, mine: false, names: ['cy@example.com'] }] });
    expect(seen.messages[1]).not.toHaveProperty('reactions');
    expect(viewedBy(stored, 'bo', {}).messages[0]).not.toHaveProperty('authorName');
  });

  it('names whoever reacted among the people of a conversation', () => {
    expect(peopleIn([{ ...said, reactions: [{ emoji: '👍', by: 'ann' }, { emoji: '🎉', by: 'bo' }] }])).toEqual(['bo', 'ann']);
  });

  it('is heard by Koala as context on the message, with who added it in a shared room and without in a person\'s own chat', () => {
    const reacted = { ...said, reactions: [{ emoji: '👍', by: 'ann' }, { emoji: '👍', by: 'cy' }, { emoji: '🎉', by: 'ann' }] };
    expect(heardAs(reacted, 'channel', { bo: 'bo@example.com', ann: 'ann@example.com' }))
      .toBe(`${postedNotToYou('bo@example.com')}ship it friday\n[Reactions people added to this message: 👍 ann@example.com, Someone · 🎉 ann@example.com]`);
    expect(heardAs({ ...answer, reactions: [{ emoji: '👍', by: 'ann' }] }, 'channel', { ann: 'ann@example.com' })).toBe('done\n[Reactions people added to this message: 👍 ann@example.com]');
    expect(heardAs(reacted, undefined, {})).toBe('ship it friday\n[Reactions people added to this message: 👍 · 🎉]');
    expect(heardAs({ ...said, reactions: [] }, undefined, {})).toBe('ship it friday');
  });
});

describe('changing or deleting one\'s own message', () => {
  const said: ConversationMessage = { id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: 'ship it friday', at: 't', runId: 'r1', attachments: [{ fileId: 'f1', name: 'x.png' }], reactions: [{ emoji: '👍', by: 'ann' }] };
  const answer: ConversationMessage = { id: 'm2', role: 'assistant', author: { kind: 'agent', slug: 'koala' }, content: 'done', at: 't', runId: 'r1' };

  it('keeps the new words and when they were changed, and everything else of the message', () => {
    expect(changedMessage(said, { kind: 'edit', by: 'bo', content: '  ship it monday ', at: 't2' })).toEqual({ ...said, content: 'ship it monday', editedAt: 't2' });
    expect(changedMessage(said, { kind: 'edit', by: 'bo', content: 'ship it friday', at: 't2' })).toBe(said);
  });

  it('refuses words that are empty on a message with no file, and words too long', () => {
    const { attachments: _none, ...bare } = said;
    expect(changedMessage(bare, { kind: 'edit', by: 'bo', content: '  ', at: 't2' })).toEqual({ status: 400, error: 'the message is empty' });
    expect(changedMessage(said, { kind: 'edit', by: 'bo', content: '', at: 't2' })).toMatchObject({ content: '', editedAt: 't2' });
    expect(changedMessage(said, { kind: 'edit', by: 'bo', content: 'x'.repeat(MAX_POSTED + 1), at: 't2' })).toEqual({ status: 400, error: `a message is at most ${MAX_POSTED} characters` });
  });

  it('leaves a deleted message as a line: no words, no files, no reactions, and when it was deleted', () => {
    expect(changedMessage({ ...said, editedAt: 't2' }, { kind: 'delete', by: 'bo', at: 't3' })).toEqual({ id: 'm1', role: 'user', author: { kind: 'person', id: 'bo' }, content: '', at: 't', runId: 'r1', deletedAt: 't3' });
  });

  it('is for the author alone: not the room\'s owner, not another person, and never Koala\'s words or a notice', () => {
    const notTheirs = { status: 403, error: 'Only the person who wrote a message may change or delete it.' };
    expect(changedMessage(said, { kind: 'edit', by: 'ann', content: 'no', at: 't2' })).toEqual(notTheirs);
    expect(changedMessage(said, { kind: 'delete', by: 'ann', at: 't2' })).toEqual(notTheirs);
    expect(changedMessage(answer, { kind: 'edit', by: 'bo', content: 'no', at: 't2' })).toEqual(notTheirs);
    expect(changedMessage(answer, { kind: 'delete', by: 'bo', at: 't2' })).toEqual(notTheirs);
    expect(changedMessage({ ...noticeMessage({ key: 'k', kind: 'tree-quiet', text: 'done', refs: {}, actions: [] }, 't'), id: 'n1' }, { kind: 'delete', by: 'bo', at: 't2' })).toEqual(notTheirs);
  });

  it('is refused on a message already deleted', () => {
    const gone = changedMessage(said, { kind: 'delete', by: 'bo', at: 't3' }) as ConversationMessage;
    expect(changedMessage(gone, { kind: 'edit', by: 'bo', content: 'back', at: 't4' })).toEqual({ status: 409, error: 'That message was deleted.' });
    expect(changedMessage(gone, { kind: 'delete', by: 'bo', at: 't4' })).toEqual({ status: 409, error: 'That message was deleted.' });
  });

  it('tells whoever reads the room that a message was changed or deleted, and Koala hears the new words and nothing of a deleted one', () => {
    const edited = changedMessage(said, { kind: 'edit', by: 'bo', content: 'ship it monday', at: 't2' }) as ConversationMessage;
    expect(viewedBy({ messages: [edited] }, 'ann', {}).messages[0]).toMatchObject({ content: 'ship it monday', editedAt: 't2' });
    expect(heardAs(edited, 'item', { bo: 'bo@example.com' })).toContain('bo@example.com: ship it monday');
    const gone = changedMessage(said, { kind: 'delete', by: 'bo', at: 't3' }) as ConversationMessage;
    expect(viewedBy({ messages: [gone] }, 'ann', {}).messages[0]).toMatchObject({ content: '', deletedAt: 't3' });
    expect(heard([said, gone, answer])).toEqual([said, answer]);
  });
});

describe('saying who is talking, and to whom', () => {
  const note = { role: 'user' as const, author: { kind: 'person' as const, id: 'p1' }, content: 'ship it friday' };

  it('marks a channel post nobody asked Koala about, and names whoever wrote it', () => {
    expect(heardAs(note, 'channel', { p1: 'bo@example.com' })).toBe(`${postedNotToYou('bo@example.com')}ship it friday`);
    expect(heardAs({ ...note, runId: 'r' }, 'channel', { p1: 'bo@example.com' })).toBe('bo@example.com: ship it friday');
    expect(heardAs(note, 'item', {})).toBe('Someone: ship it friday');
  });

  it('leaves a plain chat, Koala\'s own words and notices as they were', () => {
    expect(heardAs(note, undefined, { p1: 'bo@example.com' })).toBe('ship it friday');
    expect(heardAs({ role: 'assistant', content: 'done', runId: 'r' }, 'channel', {})).toBe('done');
    expect(heardAs({ role: 'notice', author: { kind: 'platform' }, content: 'live' }, 'channel', {})).toBe('live');
  });

  it('lists each person once', () => {
    expect(peopleIn([note, { author: { kind: 'platform' } }, note, { author: { kind: 'person', id: 'p2' } }, {}])).toEqual(['p1', 'p2']);
  });

  it('tells Koala which chat it is in and who is asking', () => {
    const channel = chatFraming({ kind: 'channel' }, 'bo@example.com')!;
    expect(channel).toContain('This is the project\'s channel');
    expect(channel).toContain('"<who> posted, not to you:"');
    expect(channel).toContain('do not act on them unless you are asked to');
    expect(channel).toContain('bo@example.com is asking you now.');
    expect(chatFraming({ kind: 'item', item: 'feature' }, 'bo@example.com')).toBe('This is the chat about the feature below. Every message here is to you; each says who wrote it. bo@example.com is talking with you now.');
    expect(chatFraming({ kind: undefined }, 'bo@example.com')).toBeUndefined();
  });
});

describe('a person\'s message with files attached', () => {
  it('keeps them on the message, and the model hears where they are in every later turn', () => {
    const attachments = [{ fileId: 'f1', name: 'x.png' }];
    const opened = openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'look', now: 't', attachments });
    expect(opened.messages[0]).toMatchObject({ content: 'look', attachments });
    expect(heardAs(opened.messages[0]!, undefined, {})).toBe('look\n\nAttached to this message (read each with read_stored_file, giving its file id as fileId):\n- x.png, in the person\'s files, file id f1');
  });

  it('may be all a channel post is', () => {
    expect(personMessage('bo', '  ', 't', [{ fileId: 'f1', name: 'x.png' }])).toMatchObject({ content: '', attachments: [{ fileId: 'f1', name: 'x.png' }] });
    expect(personMessage('bo', '  ', 't')).toEqual({ problem: 'the message is empty' });
  });
});

describe('asking Koala about a note already posted', () => {
  const channel = {
    id: 'channel-p1', ownerId: 'ann', title: 'Shop', createdAt: 't', updatedAt: 't',
    messages: [
      { role: 'user' as const, author: { kind: 'person' as const, id: 'ann' }, content: 'ship it friday', at: 'at-ann' },
      { role: 'user' as const, author: { kind: 'person' as const, id: 'cy' }, content: 'make it green', at: 'at-cy' },
    ],
  };
  const turn = (asks: string, message: string, askedBy?: string) => ({ ownerId: 'ann', conversationId: 'channel-p1', runId: 'run-1', message, now: 'now', asks, ...(askedBy ? { askedBy } : {}) });

  it('answers a member only about their own note, never one in someone else\'s name', () => {
    expect(openTurn(channel, turn('at-cy', 'make it green', 'cy')).messages[1]).toMatchObject({ runId: 'run-1', author: { id: 'cy' } });
    expect(() => openTurn(channel, turn('at-ann', 'ship it friday', 'cy'))).toThrow(/no posted message from at-ann/);
  });

  it('writes a new message in the name of the collaborator who asked, and of the owner when they ask', () => {
    const asked = (askedBy?: string) => openTurn(channel, { ownerId: 'ann', conversationId: 'channel-p1', runId: 'run-1', message: 'what is left?', now: 'now', ...(askedBy ? { askedBy } : {}) }).messages[2];
    expect(asked('cy')).toMatchObject({ author: { kind: 'person', id: 'cy' }, content: 'what is left?', runId: 'run-1' });
    expect(asked()).toMatchObject({ author: { kind: 'person', id: 'ann' } });
  });

  it('lets the owner ask about any note, as before', () => {
    expect(openTurn(channel, turn('at-cy', 'make it green')).messages[1]).toMatchObject({ runId: 'run-1' });
    expect(openTurn(channel, turn('at-ann', 'ship it friday')).messages[0]).toMatchObject({ runId: 'run-1' });
  });
});
