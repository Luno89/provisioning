export function procedureSavePath(id: string, held: { status: number; body: string }): string {
  if (held.status === 404) return `/api/procedures/${id}`;
  if (held.status !== 200) throw new Error(`whether the Koala already holds the procedure ${id} could not be read: ${held.status} ${held.body}`);
  const { contentName } = JSON.parse(held.body) as { contentName?: string };
  return contentName === undefined ? `/api/procedures/${id}` : `/api/procedures/${id}?from=${contentName}`;
}
