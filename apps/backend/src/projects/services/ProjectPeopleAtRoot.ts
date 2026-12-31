import { apiPath } from '@koala/engine-core/url-path';
import { rootAnswer } from '../../instances/index.js';
import type { ProjectShare } from '../../platform/index.js';

export type AtRoot<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

export interface RootPlace {
  rootUrl: string;
  instanceId: string;
  token: () => Promise<string>;
}

const causeOf = (err: unknown): string => {
  const failure = err as Error & { cause?: { code?: string; message?: string } };
  const cause = failure.cause?.code ?? failure.cause?.message;
  return cause ? `${failure.message}: ${cause}` : failure.message;
};

export class ProjectPeopleAtRoot {
  constructor(
    private readonly place: RootPlace,
    private readonly failed: (err: unknown) => void = () => undefined,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {}

  private async root<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', under: '/projects' | '/people' | '/apps', path: string, body?: unknown): Promise<AtRoot<T>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.place.rootUrl.replace(/\/+$/, '')}/api/instances${under}${path}`, {
        method,
        headers: { 'x-instance-id': this.place.instanceId, authorization: `Bearer ${await this.place.token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      this.failed(err);
      return { ok: false, status: 503, error: `root cannot be reached: ${causeOf(err)}` };
    }
    const answer = rootAnswer(response.ok, response.status, await response.text());
    if (!response.ok) return { ok: false, status: response.status, error: answer.error ?? `root answered ${response.status}` };
    return { ok: true, value: answer.body as T };
  }

  everyone<T>(): Promise<AtRoot<T>> {
    return this.root('GET', '/people', '');
  }

  signIns<T>(before: string | undefined): Promise<AtRoot<T>> {
    return this.root('GET', '/people', before === undefined ? '/sign-ins' : `/sign-ins?${new URLSearchParams({ before }).toString()}`);
  }

  removeEverywhere<T>(personId: string): Promise<AtRoot<T>> {
    return this.root('DELETE', '/people', apiPath`/${personId}`);
  }

  shareApp<T>(app: string, email: unknown, as: unknown): Promise<AtRoot<T>> {
    return this.root('POST', '/apps', apiPath`/${app}/people`, { email, ...(as === undefined ? {} : { as }) });
  }

  setAppRole<T>(app: string, personId: string, as: unknown): Promise<AtRoot<T>> {
    return this.root('PUT', '/apps', apiPath`/${app}/people/${personId}`, { as });
  }

  removeFromApp<T>(app: string, personId: string): Promise<AtRoot<T>> {
    return this.root('DELETE', '/apps', apiPath`/${app}/people/${personId}`);
  }

  withdrawAppInvite<T>(app: string, inviteId: string): Promise<AtRoot<T>> {
    return this.root('DELETE', '/apps', apiPath`/${app}/invites/${inviteId}`);
  }

  list<T>(projectId: string): Promise<AtRoot<T>> {
    return this.root('GET', '/projects', apiPath`/${projectId}/people`);
  }

  invite<T>(projectId: string, projectName: string, email: unknown, as?: string): Promise<AtRoot<T>> {
    return this.root('POST', '/projects', apiPath`/${projectId}/people`, { email, projectName, ...(as === undefined ? {} : { as }) });
  }

  withdraw<T>(projectId: string, inviteId: string): Promise<AtRoot<T>> {
    return this.root('DELETE', '/projects', apiPath`/${projectId}/invites/${inviteId}`);
  }

  setShare<T>(projectId: string, personId: string, change: ProjectShare & { narrowed: boolean }): Promise<AtRoot<T>> {
    return this.root('PUT', '/projects', apiPath`/${projectId}/people/${personId}`, change);
  }

  remove<T>(projectId: string, personId: string): Promise<AtRoot<T>> {
    return this.root('DELETE', '/projects', apiPath`/${projectId}/people/${personId}`);
  }

  deleted<T>(projectId: string): Promise<AtRoot<T>> {
    return this.root('POST', '/projects', apiPath`/${projectId}/deleted`, {});
  }
}
