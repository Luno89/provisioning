import { aboutBuilds, type ConversationMessage } from './conversations.js';

export interface RoomRead {
  id: string;
  ownerId: string;
  conversationId: string;
  through: number;
  firstAt: string;
  seenAt: string;
}

export interface RoomMark {
  personId: string;
  conversationId: string;
  through: number;
  at: string;
}

export interface RoomReader {
  id: string;
  email: string;
  owner: boolean;
  seesBuilds: boolean;
}

export const roomReadId = ({ personId, conversationId }: Pick<RoomMark, 'personId' | 'conversationId'>): string => `${personId}:${conversationId}`;

export const isTheirs = (message: ConversationMessage, reader: Pick<RoomReader, 'id' | 'owner'>): boolean =>
  message.role === 'user' && (message.author === undefined ? reader.owner : message.author.kind === 'person' && message.author.id === reader.id);

export const shownTo = (message: ConversationMessage, reader: RoomReader): boolean =>
  !message.deletedAt && (reader.seesBuilds || !aboutBuilds(message));

const NAMED = /(?:^|[^\w.@+-])@([\w.+-]+(?:@[\w-]+(?:\.[\w-]+)+)?)/g;
const KOALA = 'koala';

export function names(text: string, email: string): boolean {
  const whole = email.toLowerCase();
  const short = whole.split('@')[0];
  return [...text.matchAll(NAMED)].some(([, name = '']) => {
    const named = name.toLowerCase().replace(/[.-]+$/, '');
    return named === whole || (named === short && short !== KOALA);
  });
}

export const namesReader = (message: ConversationMessage, reader: RoomReader): boolean =>
  message.role !== 'notice' && names(message.content, reader.email);

export function unreadIn(messages: readonly ConversationMessage[], read: Pick<RoomRead, 'through'> | undefined, reader: RoomReader, cameAt?: string): ConversationMessage[] {
  const waits = (message: ConversationMessage, index: number): boolean => {
    if (read) return index >= read.through;
    return reader.owner || (cameAt !== undefined && message.at > cameAt) || namesReader(message, reader);
  };
  return messages.filter((message, index) => waits(message, index) && !isTheirs(message, reader) && shownTo(message, reader));
}

export const lastSaid = (messages: readonly ConversationMessage[], reader: RoomReader): ConversationMessage | undefined =>
  messages.findLast((message) => shownTo(message, reader) && Boolean(message.content.trim() || message.attachments?.length));
