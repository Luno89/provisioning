import type { SinceLastHere } from '../api/chat-pack'

const FIRST_WORDS = 80

export function catchUpAsk({ messages }: SinceLastHere, first: string): string {
  const words = first.replace(/\s+/g, ' ').trim().slice(0, FIRST_WORDS)
  const from = words ? `, from “${words}” on` : ''
  return messages === 1 ? `Catch me up on the last message here${from}.` : `Catch me up on the last ${messages} messages here${from}.`
}
