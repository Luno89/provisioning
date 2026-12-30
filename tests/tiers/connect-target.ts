export interface Target { path?: string; host: string; port?: number }

export function targetOf(args: unknown[]): Target {
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (typeof first === 'object' && first !== null) {
    const options = first as { path?: string | null; host?: string; port?: number | string };
    return { ...(typeof options.path === 'string' ? { path: options.path } : {}), host: options.host ?? 'localhost', ...(options.port !== undefined ? { port: Number(options.port) } : {}) };
  }
  if (typeof first === 'string' && second === undefined) return { path: first, host: 'localhost' };
  return { host: typeof second === 'string' ? second : 'localhost', port: Number(first) };
}

export const where = (target: Target): string => target.path ?? `${target.host}:${target.port ?? '?'}`;

export const answeredByMsw = (socket: object): boolean => Object.getOwnPropertySymbols(socket).some((symbol) => symbol.description === 'kPatched');
