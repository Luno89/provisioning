import { descriptionOf } from '@koala/environments';

async function oneRegistry(): Promise<void> {
  const imported = await import('@koala/environments');
  const { mongo } = await import('@koala/environments/mongo');
  console.log(JSON.stringify({ sameModule: imported.descriptionOf === descriptionOf, seesImported: descriptionOf(mongo.id) !== undefined }));
}

oneRegistry().catch((err: unknown) => {
  console.error(err);
  process.exit(2);
});
