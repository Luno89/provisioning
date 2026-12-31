import { describe, expect, it } from 'vitest';
import type { ConversationMessage } from './conversations.js';
import { lastSaid, names, unreadIn, type RoomRead, type RoomReader } from './room-reads.js';

const at = (minute: number): string => `2026-12-28T10:${String(minute).padStart(2, '0')}:00.000Z`;
const by = (id: string, content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `m${minute}`, role: 'user', author: { kind: 'person', id }, content, at: at(minute), ...over });
const koala = (content: string, minute: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({ id: `m${minute}`, role: 'assistant', content, at: at(minute), ...over });
const released = (minute: number): ConversationMessage => ({ id: `m${minute}`, role: 'notice', author: { kind: 'platform' }, content: 'Live', at: at(minute), notice: { key: `k${minute}`, kind: 'release-live', text: 'Live', refs: {}, actions: [] } });

const ann: RoomReader = { id: 'ann', email: 'ann@example.com', owner: true, seesBuilds: true };
const bo: RoomReader = { id: 'bo', email: 'bo.smith@example.com', owner: false, seesBuilds: true };
const read = (through: number): RoomRead => ({ id: 'bo:c1', ownerId: 'bo', conversationId: 'c1', through, firstAt: at(0), seenAt: at(1) });
const ids = (messages: readonly ConversationMessage[]) => messages.map((message) => message.id);

describe('what someone has not read in a room', () => {
  const room = [by('ann', 'one', 1), by('bo', 'two', 2), koala('three', 3), by('ann', 'four', 4)];

  it('is what others said after how far they have read, and never their own words', () => {
    expect(ids(unreadIn(room, read(1), bo))).toEqual(['m3', 'm4']);
    expect(ids(unreadIn(room, read(4), bo))).toEqual([]);
    expect(ids(unreadIn(room, read(0), ann))).toEqual(['m2', 'm3']);
  });

  it('counts a message with no author as the owner\'s own', () => {
    const { author: _author, ...old } = by('ann', 'old', 1);
    expect(ids(unreadIn([old], read(0), ann))).toEqual([]);
    expect(ids(unreadIn([old], read(0), bo))).toEqual(['m1']);
  });

  it('leaves out a deleted message', () => {
    expect(ids(unreadIn([by('ann', '', 1, { deletedAt: at(2) }), by('ann', 'two', 2)], read(0), bo))).toEqual(['m2']);
  });

  it('leaves out what is about builds for someone whose role does not show them, a notice and an answer alike', () => {
    const builds = [released(1), koala('It is live', 2, { aboutBuilds: true }), by('ann', 'three', 3)];
    expect(ids(unreadIn(builds, read(0), { ...bo, seesBuilds: false }))).toEqual(['m3']);
    expect(ids(unreadIn(builds, read(0), bo))).toEqual(['m1', 'm2', 'm3']);
  });

  it('in a room never opened, is everything for the owner; for someone else what was said since they first came to the project, and whatever names them', () => {
    const never = [by('ann', 'before you, @bo.smith', 1), by('ann', 'before you', 2), by('ann', 'after you came', 5)];
    expect(ids(unreadIn(never, undefined, { ...ann, id: 'other-owner' }))).toEqual(['m1', 'm2', 'm5']);
    expect(ids(unreadIn(never, undefined, bo, at(3)))).toEqual(['m1', 'm5']);
    expect(ids(unreadIn(never, undefined, bo))).toEqual(['m1']);
  });
});

describe('a message that names someone', () => {
  it('has @ and the name before the @ of their email, or the whole email, whatever the case', () => {
    for (const text of ['@bo.smith can you look', 'can you, @Bo.Smith?', 'ask @bo.smith.', '(@bo.smith@example.com)', 'first\n@bo.smith']) expect(names(text, bo.email), text).toBe(true);
    for (const text of ['bo.smith', '@bo', '@bo.smithson', 'mail me at x@bo.smith', '@bo.smith@elsewhere.com', '']) expect(names(text, bo.email), text).toBe(false);
  });

  it('is never @koala, which asks Koala, unless it is the whole email', () => {
    expect(names('@koala is it live?', 'koala@example.com')).toBe(false);
    expect(names('@koala@example.com hello', 'koala@example.com')).toBe(true);
  });
});

describe('the last thing said in a room', () => {
  it('is the last message the reader may see that says something', () => {
    const room = [by('ann', 'hello', 1), by('ann', '', 2, { attachments: [{ fileId: 'f', name: 'party.gif' }] }), by('ann', '', 3, { deletedAt: at(4) }), koala('', 4, { interruptedReason: 'stopped' }), released(5)];
    expect(lastSaid(room, bo)?.id).toBe('m5');
    expect(lastSaid(room, { ...bo, seesBuilds: false })?.id).toBe('m2');
    expect(lastSaid([], bo)).toBeUndefined();
  });
});
