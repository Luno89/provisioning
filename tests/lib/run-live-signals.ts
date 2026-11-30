export const STOPS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export function forwardStops(wrapper: { on(event: string, listener: () => void): unknown }, suite: { kill(signal: NodeJS.Signals): boolean }): void {
  for (const signal of STOPS) wrapper.on(signal, () => { suite.kill(signal); });
}
