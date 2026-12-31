import { aboutBuilds } from '../../engine/lib/conversations.js';
import type { Conversation, ConversationMessage, RunGrant } from '../../engine/index.js';
import type { MemoryTalk } from './memory-store.js';

export type KeptFrom = { talk?: MemoryTalk } | { refused: string };

export type GrantKeeping = Pick<RunGrant, 'ownerId' | 'personId' | 'scope' | 'remembers' | 'aboutBuilds'>;
export type TalkHeard = Pick<Conversation, 'id' | 'ownerId' | 'messages'>;

const refused = (why: string): KeptFrom => ({ refused: `${why}; nothing was saved` });

export function keptFrom(grant: GrantKeeping | undefined, conversation: TalkHeard | undefined, named: readonly number[] | undefined, now: string): KeptFrom {
  if (!grant) return {};
  if (!grant.remembers) {
    const { conversationId } = grant.scope;
    return conversationId ? { talk: { conversationId, by: [grant.personId], at: now, ...(grant.aboutBuilds ? { aboutBuilds: true } : {}) } } : {};
  }
  if (!conversation) return {};
  const { from, through } = grant.remembers;
  const handed = conversation.messages.slice(from, through);
  const heard = new Map(handed.flatMap((message, index) => (message.deletedAt ? [] : [[from + index + 1, message] as const])));
  const unknown = named?.find((number) => !heard.has(number));
  if (unknown !== undefined) return refused(`message ${unknown} is not one of the messages you were handed`);
  const whose = (messages: readonly ConversationMessage[]): string[] =>
    [...new Set(messages.filter((message) => message.role === 'user').map((message) => (message.author?.kind === 'person' ? message.author.id : conversation.ownerId)))];
  const everyone = whose([...heard.values()]);
  if (!named?.length && everyone.length > 1) return refused('several people talked here: give messages, the numbers of the messages this came from');
  const said = named?.length ? [...heard].filter(([number]) => named.includes(number)).map(([, message]) => message) : [...heard.values()];
  const by = whose(said);
  const last = said.findLast((message) => by.length === 0 || message.role === 'user');
  return { talk: { conversationId: conversation.id, by, at: last?.at ?? now, ...(handed.some(aboutBuilds) ? { aboutBuilds: true } : {}) } };
}
