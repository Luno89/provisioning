import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { askedAtTerminal } from './asking.js';

const terminal = () => {
  const [typed, shown] = [new PassThrough(), new PassThrough({ encoding: 'utf8' })];
  return { typed, shown: () => String(shown.read() ?? ''), ask: askedAtTerminal(typed, shown) };
};

describe('asking the person at the terminal', () => {
  it('shows the question and gives back what they typed, without the spaces around it', async () => {
    const { typed, shown, ask } = terminal();
    const answer = ask('Replace a.txt? [y/N]');
    typed.write('  yes \n');
    expect(await answer).toBe('yes');
    expect(shown()).toBe('Replace a.txt? [y/N] ');
    expect(typed.isPaused(), 'the terminal is still being read, which keeps the program from ending').toBe(true);
  });

  it('takes an empty line as an empty answer, for the asker to judge', async () => {
    const { typed, ask } = terminal();
    const answer = ask('Go on?');
    typed.write('\n');
    expect(await answer).toBe('');
  });

  it('keeps for the next question what was already typed or piped in', async () => {
    const { typed, ask } = terminal();
    typed.end('one\ntwo\n');
    expect(await ask('First?')).toBe('one');
    expect(await ask('Second?')).toBe('two');
    await expect(ask('Third?')).rejects.toThrow('nobody answered "Third?"');
  });

  it('never takes silence for an answer: it fails when there is nobody to ask', async () => {
    const { typed, ask } = terminal();
    const answer = ask('Go on?');
    typed.end();
    await expect(answer).rejects.toThrow('nobody answered "Go on?": this terminal takes no more input');
    await expect(ask('Really?')).rejects.toThrow('nobody answered "Really?"');
  });
});
