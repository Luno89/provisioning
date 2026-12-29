import { isTheirs, lastSaid, namesReader, unreadIn, type RoomRead, type RoomReader } from '../../engine/lib/room-reads.js';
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

function roomsIn(source: TalkSource): RoomRow[] {
  const { project, reader, trees, conversations, reads } = source;
  const within = inProject(project, plansOf(project, trees), reader.owner);
  const held = conversations.filter(within);
  const readOf = new Map(reads.map((read) => [read.conversationId, read]));
  const cameAt = held.flatMap((conversation) => readOf.get(conversation.id)?.firstAt ?? []).sort()[0];
  return held.map((conversation) => {
    const read = readOf.get(conversation.id);
    const everyones = conversation.kind === 'channel';
    return {
      conversation,
      room: everyones ? GENERAL : conversation.id,
      title: everyones ? `# ${GENERAL}` : conversation.title,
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

export function namingIn(source: TalkSource): NamedMessage[] {
  const { project, reader } = source;
  return roomsIn(source).flatMap(({ conversation, room, title, unread }) => unread.flatMap((message) => (message.id && namesReader(message, reader)
    ? [{ conversationId: conversation.id, messageId: message.id, projectId: project.id, project: project.name, room, title, ...saidIn(message, source) }]
    : [])));
}
