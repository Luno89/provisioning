import { until, waiting } from './until.js';

export interface RemovalAnswer { status: number; problem?: string | undefined }

export async function projectRemoved(projectId: string, removal: () => Promise<RemovalAnswer>): Promise<void> {
  let last: RemovalAnswer | undefined;
  await until(`project ${projectId} to be deleted`, async () => {
    last = await removal();
    return last.status === 404 ? true : waiting(`removal answers HTTP ${last.status}`);
  }, async () => (last?.problem ? `deleting the project is stuck: ${last.problem}` : undefined));
}

export const problemOf = (body: unknown): string | undefined =>
  (body as { deletion?: { progress?: { problem?: string } } } | undefined)?.deletion?.progress?.problem;
