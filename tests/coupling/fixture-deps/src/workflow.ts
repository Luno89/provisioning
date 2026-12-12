import { proxyActivities } from '@temporalio/workflow';

interface Activities { save(text: string): Promise<void> }

export async function saving(text: string): Promise<void> {
  const { save } = proxyActivities<Activities>({});
  await save(text);
}
