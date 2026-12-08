export const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export function forwardStops(wrapper: { on(event: string, listener: () => void): unknown }, suite: { kill(signal: NodeJS.Signals): boolean }): () => NodeJS.Signals | undefined {
  let heard: NodeJS.Signals | undefined;
  for (const signal of STOPS) wrapper.on(signal, () => { heard ??= signal; suite.kill(signal); });
  return () => heard;
}
