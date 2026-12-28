const WRAPPER = /^(workflow execution (failed|terminated|timed out|canceled)|activity task failed|nested activity failed)/i;

const DEPTH = 8;

export function failureReason(status: string, err: unknown): string {
  const said: string[] = [];

  for (let walk: unknown = err; walk && said.length < DEPTH; walk = (walk as { cause?: unknown }).cause) {
    const message = (walk as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) said.push(message.trim());
  }

  const specific = said.find((message) => !WRAPPER.test(message));
  return specific ?? said.at(-1) ?? status.toLowerCase().replace(/_/g, ' ');
}
