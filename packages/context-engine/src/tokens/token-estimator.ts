export function estimateTokens(text: string): number {
  if (!text) return 0;

  const pattern = /[A-Z]?[a-z]+|[A-Z]+(?=[A-Z][a-z]|\b)|[0-9]+|[\s]+|[^\s\w]/g;
  const matches = text.match(pattern);
  if (!matches) return Math.ceil(text.length / 3.5);

  let tokens = 0;
  for (const piece of matches) {
    const len = piece.length;
    if (/^\s+$/.test(piece)) {
      tokens += Math.max(1, Math.floor(len / 4));
    } else if (/^[^\s\w]$/.test(piece)) {
      tokens += 1;
    } else if (/^[0-9]+$/.test(piece)) {
      tokens += Math.ceil(len / 3);
    } else {
      tokens += Math.max(1, Math.ceil(len / 4.2));
    }
  }

  return Math.max(1, tokens);
}

export function estimateMessageTokens(messages: readonly { role?: string | undefined; content?: unknown; tool_calls?: unknown }[]): number {
  let total = 0;
  for (const m of messages) {
    total += 4;
    if (typeof m.content === 'string') {
      total += estimateTokens(m.content);
    } else if (m.content && typeof m.content === 'object') {
      total += estimateTokens(JSON.stringify(m.content));
    }
    if (m.tool_calls) {
      total += estimateTokens(JSON.stringify(m.tool_calls));
    }
  }
  total += 3;
  return total;
}
