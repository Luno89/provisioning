export interface ReadWatch {
  answers: unknown[];
  callback: (err: unknown, value: unknown) => void;
  outcome: Promise<{ crashed: unknown } | { answeredAgain: unknown }>;
}

export function watchedRead(thrown: Error): ReadWatch {
  const answers: unknown[] = [];
  const theirs = process.listeners('uncaughtException');
  const giveBack = (): void => {
    process.removeAllListeners('uncaughtException');
    for (const listener of theirs) process.on('uncaughtException', listener);
  };
  let settle: (outcome: { crashed: unknown } | { answeredAgain: unknown }) => void = () => undefined;
  const outcome = new Promise<{ crashed: unknown } | { answeredAgain: unknown }>((done) => { settle = done; });
  process.removeAllListeners('uncaughtException');
  process.once('uncaughtException', (failure) => { giveBack(); settle({ crashed: failure }); });
  return {
    answers,
    callback: (err, value) => {
      answers.push(err ?? value);
      if (answers.length > 1) { giveBack(); settle({ answeredAgain: err ?? value }); return; }
      throw thrown;
    },
    outcome,
  };
}
