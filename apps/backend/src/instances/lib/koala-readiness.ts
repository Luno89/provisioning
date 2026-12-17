export const MY_KOALA_PATH = '/api/instances/mine';

export type KoalaReadiness =
  | { state: 'ready'; line: string; revision?: number | undefined }
  | { state: 'failed'; line: string; detail: string; revision?: number | undefined }
  | { state: 'not yet'; line: string; revision?: number | undefined };

const NO_KOALA_YET = 'waiting for this computer to put Koala on itself';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const revisionOf = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : undefined);

export function koalaReadinessOf(answer: unknown): KoalaReadiness {
  if (!isRecord(answer) || !('instance' in answer) || (answer.instance !== null && !isRecord(answer.instance))) {
    throw new Error(`root's answer about your Koala is not one it gives: ${JSON.stringify(answer)}`);
  }
  const { instance } = answer;
  if (instance === null) return { state: 'not yet', line: `waiting: ${NO_KOALA_YET}` };
  const revision = revisionOf(instance.setupRevision);
  const withRevision = revision === undefined ? {} : { revision };
  const status = textOf(instance.status) ?? 'waiting';
  if (status === 'ready') return { state: 'ready', line: `ready: ${textOf(instance.detail) ?? 'root gave no detail'}`, ...withRevision };
  if (status === 'failed') {
    const detail = textOf(instance.detail) ?? 'root gave no reason';
    return { state: 'failed', line: `failed: ${detail}`, detail, ...withRevision };
  }
  return { state: 'not yet', line: `${status}: ${textOf(instance.detail) ?? 'root gave no detail'}`, ...withRevision };
}

export function readinessForRevision(koala: KoalaReadiness, expectedRevision: number): KoalaReadiness {
  if (koala.state === 'ready' && koala.revision !== expectedRevision) {
    const line = koala.revision === undefined
      ? `waiting: waiting for chart revision ${expectedRevision}'s setup`
      : `waiting: root has chart revision ${koala.revision} ready, waiting for chart revision ${expectedRevision}'s setup`;
    return { state: 'not yet', line, ...(koala.revision === undefined ? {} : { revision: koala.revision }) };
  }
  if (koala.state === 'failed' && koala.revision !== undefined && koala.revision !== expectedRevision) {
    return { state: 'not yet', line: `waiting: root has chart revision ${koala.revision} failed, waiting for chart revision ${expectedRevision}'s setup`, revision: koala.revision };
  }
  return koala;
}
