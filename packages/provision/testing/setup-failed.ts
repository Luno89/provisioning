export const SETUP_FAILURE = 'koala.setup-failure';

interface Marked { failedIn: typeof SETUP_FAILURE }

export class SetupFailed extends Error {
  readonly failedIn = SETUP_FAILURE;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SetupFailed';
  }
}

export const isSetupFailure = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as Partial<Marked>).failedIn === SETUP_FAILURE;

export function setupFailure(err: unknown): Error {
  if (!(err instanceof Error)) return new SetupFailed(String(err), { cause: err });
  return Object.assign(err, { failedIn: SETUP_FAILURE });
}

export async function asSetup<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw setupFailure(err);
  }
}
