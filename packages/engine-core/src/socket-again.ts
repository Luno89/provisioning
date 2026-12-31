export const SERVER_CLOSED = 'io server disconnect';

export const TRY_AGAIN = { tryAgain: true } as const;

export const DEPENDENCY_CHANGED = 'dependency:changed';

export const SESSION_CHANGED = 'session:changed';

export const SESSION_TOKEN = 'session:token';

export const SESSION_TOKEN_DUE = 'session:token-due';

export interface DependencyChanged {
  dependency: string;
  state: 'answering' | 'down' | 'refused';
}

export const refusedForNow = (message: string): Error & { data: typeof TRY_AGAIN } => Object.assign(new Error(message), { data: TRY_AGAIN });

export const tryAgainAfterRefusal = (err: unknown): boolean => {
  if (typeof err !== 'object' || err === null || !('data' in err)) return false;
  const { data } = err as { data?: unknown };
  return typeof data === 'object' && data !== null && (data as { tryAgain?: unknown }).tryAgain === true;
};
