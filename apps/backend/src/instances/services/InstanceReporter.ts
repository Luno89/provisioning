import { reopening, untilAnswered, type Reopening } from '@koala/engine-core/reopening';
import type { ProvisionReport } from '@koala/engine-core/koala-install';
import type { InstanceStatus } from '../lib/instances.js';
import { SETUP_AGAIN_PATH } from '../lib/instance-setup.js';
import type { DeletionProgress } from '../../projects/index.js';

export interface InstanceReporterDeps {
  root: { url: string; instanceId: string; token: () => Promise<string> };
  fetch?: typeof fetch;
  wait?: Reopening;
  log?: (line: string) => void;
}

export interface InstanceStatusReport {
  status: InstanceStatus;
  detail: string;
  imageTag?: string | undefined;
  dataVersion?: number | undefined;
  revision?: number | undefined;
}

export type Reported = { ok: true } | { ok: false; status: number; error: string };

export class InstanceReporter {
  private readonly wait: Reopening;

  constructor(private readonly deps: InstanceReporterDeps) {
    this.wait = deps.wait ?? reopening();
  }

  status(report: InstanceStatusReport): Promise<Reported> {
    return this.send(`tells it it is ${report.status}`, { ...report, presence: true });
  }

  setup(report: ProvisionReport, signal: AbortSignal): Promise<Reported> {
    return this.send(`tells it how its setup goes at ${report.progress.stage}`, { provision: report }, signal);
  }

  async ownerRemoval(progress: DeletionProgress): Promise<Reported> {
    const answer = await this.call('tells it how the removal of its owner stands', '/api/instances/owner-removal', { method: 'PUT', body: JSON.stringify({ progress }) });
    if (answer.ok) return { ok: true };
    return { ok: false, status: answer.status, error: saidBy(await answer.text()) };
  }

  async ownerRemoving(): Promise<boolean> {
    const answer = await this.call('asks it whether its owner is being removed', '/api/instances/owner-removal', { method: 'GET' });
    if (!answer.ok) throw new Error(`root would not say whether this instance's owner is being removed: ${saidBy(await answer.text())}`);
    return ((await answer.json()) as { removing?: unknown }).removing === true;
  }

  async setupAsked(): Promise<{ at: string; revision?: number } | undefined> {
    const answer = await this.call('asks it whether its owner asked it to set itself up again', SETUP_AGAIN_PATH, { method: 'GET' });
    if (!answer.ok) throw new Error(`root would not say whether this Koala's owner asked it to set itself up again: ${saidBy(await answer.text())}`);
    const said = (await answer.json()) as { asked?: unknown; at?: unknown; revision?: unknown };
    if (said.asked !== true) return undefined;
    if (typeof said.at !== 'string' || said.at === '') throw new Error('root says this Koala\'s owner asked it to set itself up again but not when, so the ask cannot be told from one already answered');
    return { at: said.at, ...(typeof said.revision === 'number' ? { revision: said.revision } : {}) };
  }

  private async send(doing: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Reported> {
    const answer = await this.call(doing, '/api/instances/status', { method: 'POST', body: JSON.stringify(body) }, signal);
    if (answer.ok) return { ok: true };
    return { ok: false, status: answer.status, error: saidBy(await answer.text()) };
  }

  private call(doing: string, path: string, init: { method: string; body?: string }, signal?: AbortSignal): Promise<Response> {
    const call = this.deps.fetch ?? fetch;
    const log = this.deps.log ?? ((line: string) => console.log(line));
    const { url, instanceId, token } = this.deps.root;
    return untilAnswered(
      async () => call(`${url}${path}`, {
        ...init,
        headers: { 'X-Instance-Id': instanceId, Authorization: `Bearer ${await token()}`, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
        ...(signal ? { signal } : {}),
      }),
      this.wait,
      (why, seconds) => log(`root isn't answering when this instance ${doing} (${why}); asking again in ${seconds} s`),
      signal,
    );
  }
}

function saidBy(text: string): string {
  try {
    const body = JSON.parse(text) as unknown;
    if (typeof body === 'object' && body !== null && typeof (body as { error?: unknown }).error === 'string') return (body as { error: string }).error;
  } catch {
    return text;
  }
  return text;
}
