import { describe, expect, it } from 'vitest';
import { loadedMessages, storedCompaction } from './conversation-nodes.js';
import { NOTICE_PREFIX, noticeMessage, type ConversationMessage, type NoticeKind } from '../../engine/lib/conversations.js';

const said = (role: 'user' | 'assistant', content: string): ConversationMessage => ({ role, content, at: 't' });
const notice = (kind: NoticeKind, text: string): ConversationMessage => noticeMessage({ key: kind, kind, text, refs: {}, actions: [] }, 't');

describe('what Koala hears of messages people reacted to, changed or deleted', () => {
  const room = {
    kind: 'channel' as const,
    messages: [
      { ...said('user', 'ship it monday'), id: 'm1', author: { kind: 'person' as const, id: 'bo' }, editedAt: 't2', reactions: [{ emoji: '👍', by: 'ann' }] },
      { ...said('user', ''), id: 'm2', author: { kind: 'person' as const, id: 'bo' }, deletedAt: 't3' },
      { ...said('assistant', 'noted'), id: 'm3', runId: 'r1' },
    ],
  };

  it('hears the changed words with the reactions on them, nothing of the deleted message, and still knows where each stored message ends', () => {
    const { messages, history } = loadedMessages(room, undefined, { bo: 'bo@example.com', ann: 'ann@example.com' });
    expect(messages).toEqual([
      { role: 'user', content: 'bo@example.com posted, not to you: ship it monday\n[Reactions people added to this message: 👍 ann@example.com]' },
      { role: 'assistant', content: 'noted' },
    ]);
    expect(history).toEqual({ base: 0, ends: [1, 1, 2] });
  });

  it('counts a message that is only a picture as one it heard, so a summary covers the messages it read and no more', () => {
    const { messages, history } = loadedMessages({ messages: [
      { ...said('user', ''), attachments: [{ fileId: 'f1', name: 'party.gif', type: 'image/gif' }] },
      said('assistant', 'nice'),
    ] });
    expect(messages).toHaveLength(2);
    expect(history).toEqual({ base: 0, ends: [1, 2] });
  });
});

describe('what Koala hears of a room when the one asking cannot see builds', () => {
  const stored = [
    said('user', 'is the footer done?'),
    notice('preview-ready', 'A preview of abcdef12 is ready.'),
    said('assistant', 'it is on the board'),
    notice('release-live', 'abcdef12 is live.'),
    notice('tree-quiet', 'Work on Shop finished: 1 story landed.'),
    said('user', 'thanks'),
  ];

  it('hears every notice when they can, as before', () => {
    expect(loadedMessages({ messages: stored }).messages.map((message) => message.content)).toEqual([
      'is the footer done?', `${NOTICE_PREFIX}A preview of abcdef12 is ready.`, 'it is on the board', `${NOTICE_PREFIX}abcdef12 is live.`, `${NOTICE_PREFIX}Work on Shop finished: 1 story landed.`, 'thanks',
    ]);
  });

  it('hears no notice of a preview or a release, and still every other notice and everything said', () => {
    const heard = loadedMessages({ messages: stored }, undefined, undefined, { builds: false });
    expect(heard.messages.map((message) => message.content)).toEqual(['is the footer done?', 'it is on the board', `${NOTICE_PREFIX}Work on Shop finished: 1 story landed.`, 'thanks']);
  });

  it('says where each stored message ends among what was heard, so a summary made in that turn covers the stored messages it read and the notices left out between them', () => {
    const { history } = loadedMessages({ messages: stored }, undefined, undefined, { builds: false });
    expect(history).toEqual({ base: 0, ends: [1, 1, 2, 2, 3, 4] });
    expect(storedCompaction({ summary: 's', through: 2 }, history)).toEqual({ summary: 's', through: 4 });
  });

  it('starts from no summary that was made of a build notice: it reads those messages themselves, without the notice', () => {
    const summarised = { messages: stored, compaction: { summary: 'the footer is in preview abcdef12', through: 3 } };
    expect(loadedMessages(summarised).messages[0]!.content).toContain('the footer is in preview abcdef12');
    const heard = loadedMessages(summarised, undefined, undefined, { builds: false });
    expect(heard.messages.map((message) => message.content)).toEqual(['is the footer done?', 'it is on the board', `${NOTICE_PREFIX}Work on Shop finished: 1 story landed.`, 'thanks']);
    expect(heard.history.base).toBe(0);
  });

  it('hears none of Koala\'s own answers that were about builds, and says when what it gives tells of them', () => {
    const talk = [said('user', 'did it pass?'), { ...said('assistant', 'abcdef12 failed'), aboutBuilds: true as const }, said('user', 'and the footer?')];
    expect(loadedMessages({ messages: talk }, undefined, undefined, { builds: false }).messages.map((message) => message.content)).toEqual(['did it pass?', 'and the footer?']);
    expect(loadedMessages({ messages: talk }, undefined, undefined, { builds: false }).tellsBuilds).toBe(false);
    expect(loadedMessages({ messages: talk })).toMatchObject({ tellsBuilds: true });
    expect(loadedMessages({ messages: talk, compaction: { summary: 'it failed', through: 2 } })).toMatchObject({ tellsBuilds: true });
    expect(loadedMessages({ messages: talk, compaction: { summary: 'they asked', through: 2, withoutBuilds: true } })).toMatchObject({ tellsBuilds: false });
    expect(loadedMessages({ messages: [said('user', 'and the footer?')] })).toMatchObject({ tellsBuilds: false });
  });

  it('starts from the summary it made without builds rather than reading everything again each time', () => {
    const next = loadedMessages({ messages: stored, compaction: { summary: 'the footer is on the board', through: 4, withoutBuilds: true } }, undefined, undefined, { builds: false });
    expect(next.messages.map((message) => message.content)).toEqual([expect.stringContaining('the footer is on the board'), `${NOTICE_PREFIX}Work on Shop finished: 1 story landed.`, 'thanks']);
  });

  it('starts from a summary of messages that held no build notice', () => {
    const summarised = { messages: stored, compaction: { summary: 'they asked about the footer', through: 1 } };
    const heard = loadedMessages(summarised, undefined, undefined, { builds: false });
    expect(heard.messages.map((message) => message.content)).toEqual([expect.stringContaining('they asked about the footer'), 'it is on the board', `${NOTICE_PREFIX}Work on Shop finished: 1 story landed.`, 'thanks']);
    expect(heard.history).toEqual({ base: 1, ends: [1, 2, 2, 3, 4] });
  });
});
