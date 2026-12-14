import { fileURLToPath } from 'node:url';
import { localCommands, type CommandRunner, type Restarts } from '@koala/provision';
import { rootComposeProjects, rootServiceEnded, rootServicesRestarts, type RootServicePlaces } from '../platform/index.js';
import { rootServicesHere } from './root-services.js';

const USAGE = 'usage: root-services-ended.ts restarts | since <restarts it printed>';
const ROOT_COMPOSE = ['docker', 'compose'] as const;

export interface RootServicesEndedRun {
  places: RootServicePlaces;
  commands: CommandRunner;
}

function restartsFrom(printed: string): Restarts {
  const refused = new Error(`${printed} is not the restarts root-services-ended.ts printed; ${USAGE}`);
  let read: unknown;
  try {
    read = JSON.parse(printed);
  } catch {
    throw refused;
  }
  if (typeof read !== 'object' || read === null || Array.isArray(read)) throw refused;
  const entries = Object.entries(read);
  if (entries.some(([, count]) => typeof count !== 'number')) throw refused;
  return new Map(entries as [string, number][]);
}

export async function rootServicesEndedSaid(argv: readonly string[], run: RootServicesEndedRun): Promise<string> {
  const projects = rootComposeProjects(run.places, ROOT_COMPOSE);
  const ctx = { commands: run.commands };
  const [asked, printed, ...more] = argv;
  if (asked === 'restarts' && printed === undefined) return JSON.stringify(Object.fromEntries(await rootServicesRestarts(ctx, projects)));
  if (asked === 'since' && printed !== undefined && more.length === 0) return (await rootServiceEnded(ctx, projects, restartsFrom(printed), { line: () => undefined })) ?? '';
  throw new Error(USAGE);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const said = await rootServicesEndedSaid(process.argv.slice(2), { places: rootServicesHere(), commands: localCommands(process.env) });
    if (said !== '') console.log(said);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
