import { koalaAsked } from '../koalas.js';
import type { CliIo } from '../signed-in.js';
import { ON_A_KOALA, TAKES_A_KOALA, type Answer, type Command } from './command.js';

interface Conversation {
  id: string;
  title: string;
  updatedAt?: string;
  messageCount: number;
  projectId?: string;
  liveTurn?: { runId: string };
}

const chatLine = ({ id, title, updatedAt, liveTurn }: Conversation): string =>
  `${id}  ${title || 'no title yet'}${updatedAt ? `  changed ${updatedAt}` : ''}${liveTurn ? ', being answered now' : ''}`;

export async function chats(io: CliIo, address?: string | undefined): Promise<Answer> {
  const held = await (await koalaAsked(io, address)).ask<Conversation[]>('/conversations');
  return {
    record: held.map(({ id, title, updatedAt, messageCount, projectId, liveTurn }) => ({ id, title, updatedAt, messages: messageCount, project: projectId, run: liveTurn?.runId })),
    lines: held.length ? held.map(chatLine) : ['You have no chats there yet.'],
  };
}

export const CHAT: readonly Command[] = [
  { name: 'chat list', takes: TAKES_A_KOALA, about: 'your chats on a Koala, the last changed first', words: 0, options: ON_A_KOALA, run: (io, given) => chats(io, given.text('koala')) },
];
