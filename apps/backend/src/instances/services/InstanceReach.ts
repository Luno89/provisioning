import { CONNECT_MS } from '@koala/engine-core/http';
import { ignore } from '@koala/engine-core/failures';
import { Agent, buildConnector, fetch as undiciFetch, type RequestInit as UndiciInit } from 'undici';
import { publicAddressProblem, publicFetch } from '../../platform/index.js';
import { SIGN_IN_PATH, START_PATH } from '../lib/oidc.js';
import { instanceOrigin, notReachable, reachOf, throughOwnCaddy, type ReachedInstance, type ReachSettings, type ThroughCaddy } from '../lib/instance-reach.js';

export interface ReachFetchers {
  open: typeof fetch;
  public: typeof fetch;
  publicProblem: (url: string) => Promise<string | undefined>;
  viaCaddy: (url: URL, init: RequestInit | undefined, to: ThroughCaddy) => Promise<Response>;
}

export interface CaddyTransport {
  Agent: typeof Agent;
  buildConnector: typeof buildConnector;
  fetch: typeof undiciFetch;
}

const UNDICI: CaddyTransport = { Agent, buildConnector, fetch: undiciFetch };

export function caddyFetch(tls: { ca?: string | Buffer } = {}, transport: CaddyTransport = UNDICI): ReachFetchers['viaCaddy'] {
  const agents = new Map<string, Agent>();
  return async (url, init, to) => {
    const key = `${to.host}:${to.port}/${to.servername}`;
    let agent = agents.get(key);
    if (!agent) {
      const connect = transport.buildConnector({ timeout: CONNECT_MS, ...(tls.ca ? { ca: tls.ca } : {}) });
      agent = new transport.Agent({ headersTimeout: 0, bodyTimeout: 0, connect: (options, callback) => connect({ ...options, hostname: to.host, port: String(to.port), servername: to.servername }, callback) });
      agents.set(key, agent);
    }
    const answered = await transport.fetch(url.href, { ...(init as UndiciInit | undefined), dispatcher: agent });
    return answered as unknown as Response;
  };
}

const DEFAULT_FETCHERS: ReachFetchers = { open: globalThis.fetch, public: publicFetch, publicProblem: publicAddressProblem, viaCaddy: caddyFetch() };

export class InstanceReach {
  constructor(
    private readonly settings: ReachSettings,
    private readonly fetchers: ReachFetchers = DEFAULT_FETCHERS,
  ) {}

  async reportedUrl(raw: unknown, instance: ReachedInstance): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const parsed = instanceOrigin(raw);
    if ('problem' in parsed) return { ok: false, error: parsed.problem };
    const { origin } = parsed;
    if (reachOf(origin, instance, this.settings) !== 'public') return { ok: true, url: origin.origin };
    const problem = await this.fetchers.publicProblem(origin.origin);
    return problem ? { ok: false, error: notReachable(origin.origin, problem) } : { ok: true, url: origin.origin };
  }

  async answersAt(instance: ReachedInstance & { url: string }): Promise<string | undefined> {
    const asked = new URL(SIGN_IN_PATH, instance.url);
    let answered: Response;
    try {
      answered = await this.fetchFor(instance)(asked);
    } catch (err) {
      const cause = (err as { cause?: unknown }).cause;
      return `${asked.href} could not be reached: ${(err as Error).message}${cause instanceof Error ? `: ${cause.message}` : ''}`;
    }
    if (!answered.ok) return `${asked.href} answered ${answered.status}`;
    const said = await answered.json().catch(ignore('an answer that is not JSON is no Koala\'s sign-in, which the answer below says')) as { url?: unknown } | undefined;
    return said?.url === START_PATH ? undefined : `${asked.href} answered, but not as a Koala's sign-in`;
  }

  fetchFor(instance: ReachedInstance): typeof fetch {
    return async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const caddy = throughOwnCaddy(url, this.settings);
      if (caddy) return this.fetchers.viaCaddy(url, { ...init, redirect: 'manual' }, caddy);
      const reach = reachOf(url, instance, this.settings);
      if (reach === 'public') return this.fetchers.public(url, init);
      return this.fetchers.open(url, { ...init, redirect: 'manual' });
    };
  }
}

