import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { passedOn, PERSON_SESSION } from '@koala/engine-core/child-env';
import type { Named } from '@koala/engine-core/processes';
import { secretPlaces, startupPlaces } from './home-places.js';
import { holdsMoreThanItself, isWithin, koalaFolders } from './program-reach.js';

export interface AgentLaunch {
  env?: Record<string, string> | undefined;
  signInFolder?: string | undefined;
}

interface OwnPlaces {
  folder: string;
  beside: string[];
  env: readonly string[];
}

const GOOGLE_KEYS = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS'] as const;
const CLAUDE_KEYS = ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR'] as const;
const CODEX_KEYS = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'CODEX_HOME'] as const;
const GOOSE_KEYS = ['GOOSE_PROVIDER', 'GOOSE_MODEL'] as const;

export const AGENT_SIGN_IN = [...CLAUDE_KEYS, ...CODEX_KEYS, ...GOOGLE_KEYS, ...GOOSE_KEYS] as const;

const REACHES_THE_SESSION: readonly string[] = ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
export const CONFINED_SESSION = PERSON_SESSION.filter((name) => !REACHES_THE_SESSION.includes(name));

const placesOf: Readonly<Record<string, (env: Named, home: string) => OwnPlaces>> = {
  claude: (env, home) => ({
    folder: env['CLAUDE_CONFIG_DIR'] || path.join(home, '.claude'),
    beside: env['CLAUDE_CONFIG_DIR'] ? [] : [path.join(home, '.claude.json')],
    env: CLAUDE_KEYS,
  }),
  codex: (env, home) => ({ folder: env['CODEX_HOME'] || path.join(home, '.codex'), beside: [], env: CODEX_KEYS }),
  gemini: (_env, home) => ({
    folder: path.join(home, '.gemini'),
    beside: [],
    env: GOOGLE_KEYS,
  }),
  antigravity: (_env, home) => ({
    folder: path.join(home, '.gemini', 'antigravity-acp'),
    beside: [path.join(home, '.gemini', 'antigravity'), path.join(home, '.antigravity-ide'), path.join(home, '.antigravity')],
    env: GOOGLE_KEYS,
  }),
  goose: (env, home) => ({
    folder: path.join(env['XDG_CONFIG_HOME'] || path.join(home, '.config'), 'goose'),
    beside: [path.join(env['XDG_DATA_HOME'] || path.join(home, '.local', 'share'), 'goose'), path.join(env['XDG_STATE_HOME'] || path.join(home, '.local', 'state'), 'goose')],
    env: [...GOOSE_KEYS, 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', ...GOOGLE_KEYS],
  }),
};

const UNKNOWN_AGENTS = ['.config/github-copilot', '.copilot', '.cursor', '.codeium', '.config/opencode', '.local/share/opencode'];

export function agentPlaces(env: Named, home: string): string[] {
  const known = [env, {}].flatMap((settings) => Object.values(placesOf).flatMap((places) => {
    const { folder, beside } = places(settings, home);
    return [folder, ...beside];
  }));
  return [...new Set([...known, ...UNKNOWN_AGENTS.map((place) => path.join(home, place))])];
}

const SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/proc', '/root', '/run', '/sbin', '/sys', '/usr', '/var/lib', '/var/log', '/var/run'];
export const fromHome = (folder: string, home: string): string => (folder === '~' || folder.startsWith('~/') ? path.join(home, folder.slice(1)) : folder);

const opensMore = (agent: string, folder: string): string =>
  `${folder} cannot be the sign-in folder of ${agent}: it holds more than that agent's own sign-in, and the agent would reach all of it`;

export function signInFolderProblem(agent: string, folder: string, env: Named, home: string): string | undefined {
  const asked = path.resolve(home, fromHome(folder, home));
  const real = existsSync(asked) ? realpathSync(asked) : asked;
  const others = Object.entries(placesOf).filter(([id]) => id !== agent).flatMap(([, places]) => {
    const own = places(env, home);
    return [own.folder, ...own.beside];
  });
  const kept = [...SYSTEM, ...koalaFolders(home), ...secretPlaces(env, home).map(({ at }) => at), ...startupPlaces(env, home), ...others];
  const programs = (env['PATH'] ?? '').split(path.delimiter).filter((one) => path.isAbsolute(one));
  const tooMuch = holdsMoreThanItself(real, home) || kept.some((one) => isWithin(one, real) || isWithin(real, one)) || programs.some((one) => isWithin(one, real));
  return tooMuch ? opensMore(agent, folder) : undefined;
}

const made = (folder: string): string => {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
};

export function signInReach(agent: string | undefined, launch: AgentLaunch, env: Named, home: string): string[] {
  const known = agent === undefined ? undefined : placesOf[agent]?.(env, home);
  if (launch.signInFolder) {
    const problem = signInFolderProblem(agent ?? 'this agent', launch.signInFolder, env, home);
    if (problem) throw new Error(problem);
    return [made(path.resolve(home, fromHome(launch.signInFolder, home)))];
  }
  if (!known) return [];
  if (holdsMoreThanItself(path.resolve(known.folder), home)) throw new Error(opensMore(agent!, known.folder));
  return [made(known.folder), ...known.beside.filter((place) => existsSync(place))];
}

export function agentEnv(agent: string | undefined, launch: AgentLaunch, parent: Named = process.env): Record<string, string> {
  const keys = (agent === undefined ? undefined : placesOf[agent]?.(parent, ''))?.env ?? AGENT_SIGN_IN;
  return { ...passedOn([...CONFINED_SESSION, ...keys], parent), ...launch.env };
}
