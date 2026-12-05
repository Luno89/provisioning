import type { ScriptAnswer } from './check-script.js';

export const SCRIPTED_MODEL = 'scripted';

export interface StreamFrame {
  data: string;
  pauseMs?: number | undefined;
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: Record<string, number>): string =>
  `data: ${JSON.stringify({ id: 'scripted', object: 'chat.completion.chunk', model: SCRIPTED_MODEL, choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;

export function scriptedFrames(answer: ScriptAnswer, sentCharacters: number, callId: (index: number) => string): StreamFrame[] {
  const frames: StreamFrame[] = [{ data: chunk({ role: 'assistant' }) }];
  for (const piece of answer.think?.match(/(?:\S+\s*){1,20}/g) ?? []) frames.push({ data: chunk({ reasoning_content: piece }) });
  if (answer.say && answer.paceMs) {
    for (const piece of answer.say.match(/\S+\s*/g) ?? [answer.say]) frames.push({ data: chunk({ content: piece }), pauseMs: answer.paceMs });
  } else if (answer.say) {
    frames.push({ data: chunk({ content: answer.say }) });
  }
  answer.calls.forEach((call, index) => {
    frames.push({ data: chunk({ tool_calls: [{ index, id: callId(index), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } }] }) });
  });
  const prompt = Math.ceil(sentCharacters / 4);
  frames.push({ data: chunk({}, answer.calls.length ? 'tool_calls' : 'stop', { prompt_tokens: prompt, completion_tokens: 20, total_tokens: prompt + 20 }) });
  frames.push({ data: 'data: [DONE]\n\n' });
  return frames;
}
