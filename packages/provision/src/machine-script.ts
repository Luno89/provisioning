export const FETCHED_MARK = '__FETCHED__';

export function machineScript(template: string, fetched: string, koalaUrl: string): string {
  const lines = template.split('\n');
  const at = lines.indexOf(FETCHED_MARK);
  if (at < 0) throw new Error('the machine script does not ask for the shared fetch');
  lines[at] = fetched;
  return lines.join('\n').replaceAll('__KOALA_URL__', koalaUrl);
}
