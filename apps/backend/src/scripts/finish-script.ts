export interface ScriptIo {
  out: (text: string) => void;
  err: (text: string) => void;
  exit: (code: number) => void;
}

const processIo: ScriptIo = {
  out: (text) => { process.stdout.write(text); },
  err: (text) => { process.stderr.write(text); },
  exit: (code) => process.exit(code),
};

export async function finishScript(work: Promise<string | void>, failure: string, io: ScriptIo = processIo): Promise<void> {
  const ended = await work.then((said) => ({ said }), (error: unknown) => ({ error }));
  if ('error' in ended) {
    io.err(`${failure}: ${ended.error instanceof Error ? ended.error.message : String(ended.error)}\n`);
    io.exit(1);
    return;
  }
  if (ended.said) io.out(ended.said);
  io.exit(0);
}
