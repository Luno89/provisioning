export const apiClientsText = (count: number): string =>
  count === 0 ? 'This revokes no API clients.' : `This revokes ${count} API ${count === 1 ? 'client' : 'clients'}.`
