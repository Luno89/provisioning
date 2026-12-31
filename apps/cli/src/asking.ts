import { createInterface, type Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

export function askedAtTerminal(typed: Readable, shown: Writable): (question: string) => Promise<string> {
  const waiting: string[] = [];
  let lines: Interface | undefined;
  let closed = false;
  let heard: () => void = () => undefined;

  const opened = (): Interface => {
    const reading = createInterface({ input: typed, terminal: false });
    reading.on('line', (line) => { waiting.push(line); heard(); });
    reading.on('close', () => { closed = true; heard(); });
    return reading;
  };

  return async (question) => {
    shown.write(`${question} `);
    lines ??= opened();
    if (waiting.length === 0 && !closed) {
      await new Promise<void>((answered) => {
        heard = answered;
        lines!.resume();
      });
      if (!closed) lines.pause();
    }
    const answer = waiting.shift();
    if (answer === undefined) throw new Error(`nobody answered "${question}": this terminal takes no more input`);
    return answer.trim();
  };
}
