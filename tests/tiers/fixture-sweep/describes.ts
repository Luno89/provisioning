import { describedBy, type StepRecord } from '@koala/environments';

async function describes(): Promise<void> {
  const records = JSON.parse(process.argv[2] ?? '[]') as Pick<StepRecord, 'description' | 'module'>[];
  const found: Record<string, boolean> = {};
  for (const record of records) found[record.description] = (await describedBy(record)) !== undefined;
  console.log(JSON.stringify(found));
}

describes().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
