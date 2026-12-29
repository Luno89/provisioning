import { describe, expect, it } from 'vitest';
import type { Conversation, ConversationMessage, RunGrant } from '../../engine/index.js';
import { asPerson } from '../../platform/index.js';
import { keptFrom } from './kept-from.js';

const NOW = '2026-12-28T12:00:00.000Z';
const at = (minute: number): string => `2026-12-28T10:0${minute}:00.000Z`;
const said = (author: string | undefined, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage =>
  ({ id: `m${minute}`, role: 'user', content: `said at ${minute}`, at: at(minute), ...(author ? { author: { kind: 'person', id: author } } : {}), ...over });
const koala = (minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `m${minute}`, role: 'assistant', content: 'done', at: at(minute), ...over });

const room = (messages: ConversationMessage[]): Conversation => ({ id: 'c1', ownerId: 'ann', title: 'Shop', projectId: 'p1', messages, createdAt: at(0), updatedAt: at(0) });
const grant = (over: Partial<RunGrant>): RunGrant => ({ id: 'g1', ownerId: 'ann', personId: 'ann', runId: 'r1', principal: asPerson('ann'), scope: {}, startedBy: 'person', state: 'live', issuedAt: at(0), ...over });
const keeper = (from: number, through: number): RunGrant => grant({ remembers: { conversationId: 'c1', from, through, projectId: 'p1' } });

describe('where a memory came from', () => {
  it('is the room and the people whose messages the keeper named, at the time of the last of them', () => {
    const talk = room([said('ann', 1), koala(2), said('bo', 3), said('cy', 4)]);
    expect(keptFrom(keeper(0, 4), talk, [1, 3], NOW)).toEqual({ talk: { conversationId: 'c1', by: ['ann', 'bo'], at: at(3) } });
    expect(keptFrom(keeper(0, 4), talk, [2], NOW)).toEqual({ talk: { conversationId: 'c1', by: [], at: at(2) } });
  });

  it('is the one person who talked when the keeper names no message, a message without an author being the owner\'s', () => {
    expect(keptFrom(keeper(1, 4), room([said('bo', 1), said(undefined, 2), koala(3), said('ann', 4)]), undefined, NOW)).toEqual({ talk: { conversationId: 'c1', by: ['ann'], at: at(4) } });
    expect(keptFrom(keeper(0, 1), room([koala(3)]), [], NOW)).toEqual({ talk: { conversationId: 'c1', by: [], at: at(3) } });
  });

  it('is asked for again when several people talked and no message is named, or when a named one was not handed over', () => {
    const talk = room([said('ann', 1), said('bo', 2), said('cy', 3, { deletedAt: at(5), content: '' })]);
    expect(keptFrom(keeper(0, 2), talk, undefined, NOW)).toEqual({ refused: 'several people talked here: give messages, the numbers of the messages this came from; nothing was saved' });
    expect(keptFrom(keeper(0, 3), talk, [2, 3], NOW)).toEqual({ refused: 'message 3 is not one of the messages you were handed; nothing was saved' });
    expect(keptFrom(keeper(1, 2), talk, [1], NOW)).toEqual({ refused: 'message 1 is not one of the messages you were handed; nothing was saved' });
  });

  it('says it came from talk of builds when any message handed over was about them, named or not', () => {
    expect(keptFrom(keeper(0, 2), room([koala(1, { aboutBuilds: true }), said('bo', 2)]), [2], NOW)).toEqual({ talk: { conversationId: 'c1', by: ['bo'], at: at(2), aboutBuilds: true } });
    expect(keptFrom(keeper(1, 2), room([koala(1, { aboutBuilds: true }), said('bo', 2)]), [2], NOW)).toEqual({ talk: { conversationId: 'c1', by: ['bo'], at: at(2) } });
  });

  it('is whoever asked, now, when Koala saves it while answering them in a chat', () => {
    const asked = grant({ personId: 'bo', scope: { conversationId: 'c1', projectId: 'p1' } });
    expect(keptFrom(asked, undefined, undefined, NOW)).toEqual({ talk: { conversationId: 'c1', by: ['bo'], at: NOW } });
    expect(keptFrom({ ...asked, aboutBuilds: true }, undefined, undefined, NOW)).toEqual({ talk: { conversationId: 'c1', by: ['bo'], at: NOW, aboutBuilds: true } });
  });

  it('is no room at all for a run that answers nobody in a chat, and none when the chat it was handed is gone', () => {
    expect(keptFrom(grant({}), undefined, undefined, NOW)).toEqual({});
    expect(keptFrom(undefined, undefined, undefined, NOW)).toEqual({});
    expect(keptFrom(keeper(0, 2), undefined, [1], NOW)).toEqual({});
  });
});
