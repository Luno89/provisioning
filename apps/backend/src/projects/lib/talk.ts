import { isTheirs, lastSaid, namesReader, shownTo, unreadIn, type RoomRead, type RoomReader } from '../../engine/lib/room-reads.js';
import { currentMemory } from '../../memory/lib/memory-writing.js';
import type { MemoryItem } from '../../memory/index.js';
import type { Conversation, ConversationMessage } from '../../engine/index.js';
import { inProject, plansOf } from './project-rooms.js';
import type { Tree } from './trees.js';

export interface LastSaid {
  by?: string | undefined;
  said: string;
  at: string;
}

export interface TalkRoom {
  conversationId: string;
  room: string;
  title: string;
  unread: number;
  named: number;
  last?: LastSaid | undefined;
}

export interface TalkProject {
  id: string;
  name: string;
  unread: number;
  named: number;
  last?: (LastSaid & { room: string }) | undefined;
  lastRoom?: { room: string; at: string } | undefined;
  rooms: TalkRoom[];
}

export interface Talk {
  projects: TalkProject[];
}

export interface NamedMessage extends LastSaid {
  conversationId: string;
  messageId: string;
  projectId: string;
  project: string;
  room: string;
  title: string;
}

export interface KeptFromTalk {
  id: string;
  text: string;
  by: string[];
  at: string;
  room?: string | undefined;
  title: string;
}

export interface FoundMessage extends LastSaid {
  conversationId: string;
  messageId?: string | undefined;
  room: string;
  title: string;
}

export interface FoundInTalk {
  found: FoundMessage[];
  more: number;
}

export interface TalkSource {
  project: { id: string; name: string; ownerId: string };
  reader: RoomReader;
  trees: readonly Pick<Tree, 'id' | 'ownerId' | 'projectIds'>[];
  conversations: readonly Conversation[];
  reads: readonly RoomRead[];
  emails: Readonly<Record<string, string>>;
}

interface RoomRow {
  conversation: Conversation;
  room: string;
  title: string;
  unread: ConversationMessage[];
  last: ConversationMessage | undefined;
  read: RoomRead | undefined;
}

const GENERAL = 'general';
const SAID_CHARS = 140;

const inOneLine = (message: ConversationMessage): string =>
  (message.content.replace(/\s+/g, ' ').trim() || (message.attachments ?? []).map((file) => file.name).join(', ')).slice(0, SAID_CHARS);

function whoSaid(message: ConversationMessage, { reader, emails, project }: TalkSource): string | undefined {
  if (message.role === 'notice') return undefined;
  if (message.role === 'assistant') return 'Koala';
  if (isTheirs(message, reader)) return 'You';
  return emails[message.author?.kind === 'person' ? message.author.id : project.ownerId] ?? 'Someone';
}

function saidIn(message: ConversationMessage, source: TalkSource): LastSaid {
  const by = whoSaid(message, source);
  return { ...(by ? { by } : {}), said: inOneLine(message), at: message.at };
}

export const placeOf = (conversation: Pick<Conversation, 'id' | 'kind' | 'title'>): { room: string; title: string } =>
  (conversation.kind === 'channel' ? { room: GENERAL, title: `# ${GENERAL}` } : { room: conversation.id, title: conversation.title });

export const ROOM_GONE = 'a room since deleted';

function roomsIn(source: TalkSource): RoomRow[] {
  const { project, reader, trees, conversations, reads } = source;
  const within = inProject(project, plansOf(project, trees), reader.owner);
  const held = conversations.filter(within);
  const readOf = new Map(reads.map((read) => [read.conversationId, read]));
  const cameAt = held.flatMap((conversation) => readOf.get(conversation.id)?.firstAt ?? []).sort()[0];
  return held.map((conversation) => {
    const read = readOf.get(conversation.id);
    return {
      conversation,
      ...placeOf(conversation),
      unread: unreadIn(conversation.messages, read, reader, cameAt),
      last: lastSaid(conversation.messages, reader),
      read,
    };
  });
}

const latest = <T extends { at: string }>(all: readonly T[]): T | undefined => all.toSorted((a, b) => b.at.localeCompare(a.at))[0];

const total = (counts: readonly number[]): number => counts.reduce((sum, count) => sum + count, 0);

export function talkIn(source: TalkSource): TalkProject {
  const { project, reader } = source;
  const rows = roomsIn(source);
  const rooms = rows.map(({ conversation, room, title, unread, last }): TalkRoom => ({
    conversationId: conversation.id,
    room,
    title,
    unread: unread.length,
    named: unread.filter((message) => namesReader(message, reader)).length,
    ...(last ? { last: saidIn(last, source) } : {}),
  }));
  const last = latest(rooms.flatMap((one) => (one.last ? [{ ...one.last, room: one.room }] : [])));
  const lastRoom = latest(rows.flatMap(({ room, read }) => (read ? [{ room, at: read.seenAt }] : [])));
  return {
    id: project.id,
    name: project.name,
    unread: total(rooms.map((one) => one.unread)),
    named: total(rooms.map((one) => one.named)),
    ...(last ? { last } : {}),
    ...(lastRoom ? { lastRoom } : {}),
    rooms,
  };
}

const newestFirst = (a: { at: string }, b: { at: string }): number => b.at.localeCompare(a.at);

export function keptIn(source: TalkSource, memories: readonly MemoryItem[]): KeptFromTalk[] {
  const { project, reader, emails } = source;
  const rooms = new Map(roomsIn(source).map((row) => [row.conversation.id, row]));
  const held = new Set(source.conversations.map((conversation) => conversation.id));
  return memories.flatMap((memory): KeptFromTalk[] => {
    const talk = memory.provenance?.talk;
    if (!talk || memory.scope !== 'project' || memory.projectId !== project.id || !currentMemory(memory)) return [];
    if (talk.aboutBuilds && !reader.seesBuilds) return [];
    const row = rooms.get(talk.conversationId);
    if (!row && (!reader.owner || held.has(talk.conversationId))) return [];
    return [{
      id: memory.id,
      text: memory.text,
      by: talk.by.length ? talk.by.map((id) => (id === reader.id ? 'You' : emails[id] ?? 'Someone')) : ['Koala'],
      at: talk.at,
      ...(row ? { room: row.room, title: row.title } : { title: ROOM_GONE }),
    }];
  }).sort(newestFirst);
}

const FOUND_AT_MOST = 50;
const FOUND_CHARS = 200;
const BEFORE_WORDS = 60;

const searchable = (message: ConversationMessage): string =>
  [message.content, ...(message.attachments ?? []).map((file) => file.name)].join(' ').replace(/\s+/g, ' ').trim();

function around(text: string, words: readonly string[]): string {
  if (text.length <= FOUND_CHARS) return text;
  const lower = text.toLowerCase();
  const from = Math.max(0, Math.min(...words.map((word) => lower.indexOf(word))) - BEFORE_WORDS);
  const shown = text.slice(from, from + FOUND_CHARS - 2);
  return `${from > 0 ? '…' : ''}${shown}${from + shown.length < text.length ? '…' : ''}`;
}

export function searchIn(source: TalkSource, asked: string): FoundInTalk {
  const words = asked.toLowerCase().split(/\s+/).filter(Boolean);
  const found = roomsIn(source).flatMap(({ conversation, room, title }) => conversation.messages.flatMap((message): FoundMessage[] => {
    const text = searchable(message);
    if (!shownTo(message, source.reader) || !words.every((word) => text.toLowerCase().includes(word))) return [];
    return [{ ...saidIn(message, source), said: around(text, words), conversationId: conversation.id, ...(message.id ? { messageId: message.id } : {}), room, title }];
  })).sort(newestFirst);
  return { found: found.slice(0, FOUND_AT_MOST), more: Math.max(0, found.length - FOUND_AT_MOST) };
}

export function namingIn(source: TalkSource): NamedMessage[] {
  const { project, reader } = source;
  return roomsIn(source).flatMap(({ conversation, room, title, unread }) => unread.flatMap((message) => (message.id && namesReader(message, reader)
    ? [{ conversationId: conversation.id, messageId: message.id, projectId: project.id, project: project.name, room, title, ...saidIn(message, source) }]
    : [])));
}
