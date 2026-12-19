import { describe, it, expect } from 'vitest';
import { chatFraming, heardAs, openTurn, peopleIn, personMessage, postedNotToYou, titleFrom } from './conversations.js';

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

  it('keeps the id the person\'s chat gave their message, and gives none when it gave none', () => {
    expect(openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'howdy', now: 't', messageId: 'm-1' }).messages[0]).toMatchObject({ id: 'm-1', content: 'howdy' });
    expect(openTurn(undefined, { ownerId: 'bo', conversationId: 'c1', runId: 'r1', message: 'howdy', now: 't' }).messages[0]).not.toHaveProperty('id');
  });

  it('refuses an empty message', async () => {
    const { personMessage } = await import('./conversations.js');
    expect(personMessage('bo', '', 't')).toEqual({ problem: 'the message is empty' });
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
